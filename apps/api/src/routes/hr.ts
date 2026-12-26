import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  EMPTY_I9_SECTION1,
  EMPTY_W9,
  FILING_STATUSES,
  HR_FILE_KINDS,
  HR_LINK_DAYS,
  I9_STATUSES,
  PAYROLL_STATE_CODES,
  W9_CLASSES,
  brandPalette,
  expiryState,
  fillHrDoc,
  hrDocTemplates,
  hrLetterDate,
  hrPayText,
  hrSubmitProblems,
  hrToDo,
  i9Section2Due,
  i9Section2Problems,
  maskLast4,
  oldOfferLetter,
  newHireReportDue,
  normalizeEin,
  normalizeSsn,
  payrollState,
  stateDetailsProblem,
  toFederalW4,
  utcToZoned,
  NO_STATE_W4,
  type HrAnswers,
  type HrI9Section2,
  type HrKind,
  type HrStatus,
  type StateW4,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendMail } from "../email.js";
import { detectReceipt } from "./accounting-extras.js";
import { ownRates } from "./payroll-taxes.js";
import { savePayrollPerson, type PayrollPersonInput } from "./payroll.js";

/**
 * HR (owner, 2026-12-18): onboarding packets for a new employee or 1099 contractor.
 * The owner (payroll:manage, the narrowest permission that already covers Social Security
 * numbers and pay) starts a packet; the new hire fills it in from a private link (the token
 * travels in request bodies, never in URLs; only its SHA-256 is stored); the owner reviews it,
 * finishes the I-9 and adds them to payroll. Everything personal is encrypted, and every read
 * or change is in the activity log with ids only.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const cents = z.number().int().min(0).max(100_000_000_00);
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 12;
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };
const NO_MAILBOX = "Set up Email and reminders first, or copy the link and send it yourself.";
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const str = (n: number) => z.string().max(n).default("");

class FormProblems extends HttpError {
  constructor(readonly problems: Record<string, string>) {
    super(400, "form_problems", "Some answers need attention.");
  }
}

const packetBody = z.object({
  kind: z.enum(["employee", "contractor"], { message: "Choose employee or contractor." }),
  name: z.string().trim().min(1, "Enter their name.").max(120),
  email: z.email("Enter their email address.").max(254),
  jobTitle: z.string().trim().max(120).default(""),
  startDate: day,
  workState: z.enum(PAYROLL_STATE_CODES as [string, ...string[]], { message: "Choose the state they work in." }),
  hourlyCents: cents.default(0),
  salaryCents: cents.default(0),
  perServiceCents: cents.default(0),
  commissionBps: z.number().int().min(0).max(10_000).default(0),
  askLicense: z.boolean().default(false),
  askInsurance: z.boolean().default(false),
  documentIds: z.array(z.uuid()).max(20).default([]),
  /** The accepted offer this packet starts from. */
  offerId: z.uuid().optional(),
  emailTo: z.object({ base: z.url().max(300) }).optional(),
});

const docBody = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(120),
  appliesTo: z.enum(["employee", "contractor", "both"]),
  body: z.string().trim().max(30_000).optional(),
  dataBase64: z.string().min(16).max(11_500_000).optional(),
});

const contactSchema = z.object({
  legalName: str(120), otherLastNames: str(120), street: str(200), apt: str(40), city: str(80), state: str(2), zip: str(10), phone: str(40), email: str(254),
  dateOfBirth: str(10), emergencyName: str(120), emergencyRelationship: str(60), emergencyPhone: str(40),
});
const stateW4Schema = z.object({
  onFile: z.boolean(), status: str(20), allowances: z.number().int().min(0).max(99).default(0), allowances2: z.number().int().min(0).max(99).default(0),
  allowances3: z.number().int().min(0).max(99).default(0), allowances4: z.number().int().min(0).max(99).default(0), allowanceCents: cents.default(0),
  percentBps: z.number().int().min(0).max(10_000).default(0), extraCents: cents.default(0), exempt: z.boolean().default(false),
  locality: z.string().max(20).regex(/^[a-z0-9_]*$/).default(""), localExtraCents: cents.default(0), rateTable: z.enum(["", "A", "B", "C", "D", "E"]).default(""),
});
const submitSchema = z.object({
  token: z.string().min(20).max(100),
  answers: z.object({
    contact: contactSchema,
    w4: z.object({ filingStatus: z.enum(FILING_STATUSES), multipleJobs: z.boolean(), dependentsCents: cents, otherIncomeCents: cents, deductionsCents: cents, extraCents: cents, exempt: z.boolean() }).optional(),
    stateW4: stateW4Schema.optional(),
    i9: z
      .object({
        status: z.enum(["", ...I9_STATUSES]), uscisNumber: str(20), workUntil: str(10), noEndDate: z.boolean(), numberKind: z.enum(["", "uscis", "i94", "passport"]),
        i94Number: str(20), passportNumber: str(30), passportCountry: str(80), preparerUsed: z.boolean(), preparerName: str(120), preparerAddress: str(300),
      })
      .optional(),
    w9: z
      .object({
        name: str(120), businessName: str(120), taxClass: z.enum(["", ...W9_CLASSES]), llcClass: z.enum(["", "C", "S", "P"]), otherClass: str(80),
        taxIdKind: z.enum(["ssn", "ein"]), backupWithholding: z.boolean(),
      })
      .optional(),
    pay: z.object({ method: z.enum(["direct_deposit", "check"]), holder: str(120), accountType: z.enum(["checking", "savings"]) }),
    licenseNumber: str(60),
    licenseState: str(2),
    agreed: z.array(z.string().max(40)).max(30),
  }),
  taxId: str(20),
  routing: str(20),
  account: str(30),
  signature: z.object({ name: str(120), method: z.enum(["typed", "drawn"]), drawing: z.string().max(60_000).optional() }),
  attest: z.boolean(),
});

const i9DocSchema = z.object({ title: str(120), issuer: str(120), number: str(60), expires: str(10) });
const section2Schema = z.object({
  firstDay: str(10), list: z.enum(["A", "BC"]), docA: i9DocSchema, docB: i9DocSchema, docC: i9DocSchema,
  examinerName: str(120), examinerTitle: str(80), notes: str(1000), attest: z.boolean(),
});

interface DocSnapshot {
  id: string;
  title: string;
  /** Filled-in wording, or null for an uploaded file (see docId). */
  text: string | null;
  docId: string;
}

interface PacketRow {
  id: string;
  business_id: string;
  kind: HrKind;
  name_enc: string;
  email_enc: string;
  job_title_enc: string | null;
  start_date: string;
  work_state: string;
  hourly_cents: number;
  salary_cents: number;
  per_service_cents: number;
  commission_bps: number;
  ask_license: boolean;
  ask_insurance: boolean;
  docs_enc: string;
  expires_at: Date;
  status: HrStatus;
  answers_enc: string | null;
  draft_enc: string | null;
  tax_id_enc: string | null;
  tax_id_last4_enc: string | null;
  routing_enc: string | null;
  account_enc: string | null;
  signature_enc: string | null;
  submitted_at: Date | null;
  i9_section2_enc: string | null;
  i9_section2_at: Date | null;
  new_hire_reported_on: string | null;
  approved_at: Date | null;
  payroll_person_id: string | null;
  vendor_id: string | null;
  created_at: Date;
}

/** The new hire's email: a link only. No pay, no tax details. */
export function hrInviteEmail(v: { business: string; name: string; link: string; days: number }) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const subject = `Your new-hire paperwork for ${v.business}`;
  const text = `Hi ${first},\n\nWelcome to ${v.business}! Please fill in and sign your new-hire paperwork here. It takes about 15 minutes and works on your phone:\n\n${v.link}\n\nHave your Social Security number and your bank's routing and account numbers handy. The link works for ${v.days} days.\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>Welcome to <strong>${esc(v.business)}</strong>! Please fill in and sign your new-hire paperwork. It takes about 15 minutes and works on your phone:</p><p><a href="${esc(v.link)}">Fill in my paperwork</a></p><p>Have your Social Security number and your bank's routing and account numbers handy. The link works for ${v.days} days.</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/** The owner's reminder: how many licenses or insurance copies expire soon or have expired. Counts only. */
export function hrExpiryEmail(v: { business: string; soon: number; expired: number; link: string }) {
  const n = (k: number, what: string) => `${k} ${k === 1 ? "copy" : "copies"} ${what}`;
  const parts = [v.expired ? n(v.expired, "expired") : "", v.soon ? n(v.soon, "expire within 30 days") : ""].filter(Boolean);
  const subject = `${v.business}: staff licenses or insurance to renew`;
  const text = `On file in HR: ${parts.join(", ")} (licenses or insurance).\n\nSee them in HR: ${v.link}\n\nSAS Business`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<p>On file in HR: ${esc(parts.join(", "))} (licenses or insurance).</p><p><a href="${esc(v.link)}">See them in HR</a></p><p>SAS Business</p>`;
  return { subject, text, html };
}

/** Background: emails the owners once when a license or insurance copy will expire within 30 days, and once when it has. */
export async function remindHrExpiries(db: Db, crypto: FieldCrypto, publicUrl: string): Promise<{ sent: number }> {
  let sent = 0;
  const rows = (
    await db.query<{ id: string; business_id: string; expires_on: string; reminded_soon_at: Date | null; reminded_expired_at: Date | null; timezone: string; name: string; display_name: string | null }>(
      `SELECT f.id, f.business_id, f.expires_on, f.reminded_soon_at, f.reminded_expired_at, b.timezone, b.name, b.display_name
         FROM hr_files f JOIN hr_packets p ON p.id = f.packet_id JOIN businesses b ON b.id = f.business_id
        WHERE f.deleted_at IS NULL AND f.expires_on IS NOT NULL AND f.kind IN ('license','insurance') AND p.status <> 'cancelled' AND b.closed_at IS NULL
          AND (f.reminded_soon_at IS NULL OR f.reminded_expired_at IS NULL) AND f.expires_on <= to_char(now() + interval '31 days', 'YYYY-MM-DD')
        LIMIT 500`,
    )
  ).rows;
  const byBusiness = new Map<string, typeof rows>();
  for (const r of rows) byBusiness.set(r.business_id, [...(byBusiness.get(r.business_id) ?? []), r]);
  for (const [businessId, files] of byBusiness) {
    const today = utcToZoned(Date.now(), files[0]!.timezone).date;
    const expired = files.filter((f) => expiryState(f.expires_on, today) === "expired" && !f.reminded_expired_at);
    const soon = files.filter((f) => expiryState(f.expires_on, today) === "soon" && !f.reminded_soon_at);
    if (!expired.length && !soon.length) continue;
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) continue;
    const email = hrExpiryEmail({ business: files[0]!.display_name || files[0]!.name, soon: soon.length, expired: expired.length, link: `${publicUrl.replace(/\/$/, "")}/hr` });
    const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
    let ok = 0;
    for (const o of owners) {
      try {
        await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
        ok++;
      } catch {
        // Tried again on the next run.
      }
    }
    if (!ok) continue;
    sent += ok;
    if (expired.length) await db.query("UPDATE hr_files SET reminded_expired_at = now(), reminded_soon_at = COALESCE(reminded_soon_at, now()) WHERE id = ANY($1)", [expired.map((f) => f.id)]);
    if (soon.length) await db.query("UPDATE hr_files SET reminded_soon_at = now() WHERE id = ANY($1)", [soon.map((f) => f.id)]);
    await recordAudit(db, { action: "hr.expiry_reminder_sent", outcome: "success", businessId, metadata: { soon: soon.length, expired: expired.length } });
  }
  return { sent };
}

export async function registerHr(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const dec = (v: string | null | undefined) => (v ? crypto.decrypt(v) : "");
  const json = <T>(v: string | null | undefined, fallback: T): T => (v ? (JSON.parse(crypto.decrypt(v)) as T) : fallback);
  const member = (req: Parameters<typeof requireMembership>[1], id: string) => requireMembership(db, req, id, "payroll:manage");
  const today = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]?.timezone ?? "UTC";
    return utcToZoned(Date.now(), tz).date;
  };
  const businessName = async (businessId: string) => {
    const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
    return (b?.display_name || b?.name || "") as string;
  };

  /** The first time HR is opened, the app's ready-made documents are added for the owner to change. */
  async function seedDocuments(businessId: string, userId: string) {
    let add = hrDocTemplates(await businessName(businessId));
    const have = (await db.query<{ id: string; kind: string; applies_to: string; body_enc: string | null }>("SELECT id, kind, applies_to, body_enc FROM hr_documents WHERE business_id = $1", [businessId])).rows;
    if (have.length) {
      // The offer letter's next step was reworded (owner, 2026-12-25). One the owner changed is left as it is.
      const letter = have.find((d) => d.kind === "offer_letter");
      const words = add.find((t) => t.kind === "offer_letter")!.body;
      if (letter?.body_enc && dec(letter.body_enc) === oldOfferLetter(words)) await db.query("UPDATE hr_documents SET body_enc = $2, updated_at = now() WHERE id = $1 AND body_enc = $3", [letter.id, crypto.encrypt(words), letter.body_enc]);
      // Set up before contractors had an offer letter (2026-12-25): it's added, once.
      const offer = add.find((t) => t.kind === "contractor_offer")!;
      if (!have.some((d) => d.kind === offer.kind))
        await db.query(
          "INSERT INTO hr_documents (business_id, kind, applies_to, title_enc, body_enc, created_by) SELECT $1,$2,$3,$4,$5,$6 WHERE NOT EXISTS (SELECT 1 FROM hr_documents WHERE business_id = $1 AND kind = $2)",
          [businessId, offer.kind, offer.appliesTo, crypto.encrypt(offer.title), crypto.encrypt(offer.body), userId],
        );
      // Set up before contractors had their own confidentiality agreement (2026-12-24): it's added, and the one for everyone
      // becomes the employees'. One the owner reworded or already gave to someone else is left as it is.
      const old = have.find((d) => d.kind === "confidentiality");
      if (have.some((d) => d.kind === "confidentiality_contractor") || old?.applies_to !== "both" || !old.body_enc || dec(old.body_enc) !== add.find((t) => t.kind === "confidentiality")!.body) return;
      if (!(await db.query("UPDATE hr_documents SET applies_to = 'employee' WHERE id = $1 AND applies_to = 'both'", [old.id])).rowCount) return;
      add = add.filter((t) => t.kind === "confidentiality_contractor");
    }
    for (const t of add) {
      await db.query("INSERT INTO hr_documents (business_id, kind, applies_to, title_enc, body_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [businessId, t.kind, t.appliesTo, crypto.encrypt(t.title), crypto.encrypt(t.body), userId]);
    }
  }

  const packetOf = async (businessId: string, id: string) => {
    const p = (await db.query<PacketRow>("SELECT * FROM hr_packets WHERE id = $1 AND business_id = $2", [id, businessId])).rows[0];
    if (!p) throw new HttpError(404, "not_found");
    return p;
  };

  const filesOf = async (packetId: string) =>
    (
      await db.query<{ id: string; kind: string; label_enc: string | null; expires_on: string | null; mime: string; size_bytes: number; from_hire: boolean; created_at: Date }>(
        "SELECT id, kind, label_enc, expires_on, mime, size_bytes, from_hire, created_at FROM hr_files WHERE packet_id = $1 AND deleted_at IS NULL ORDER BY created_at",
        [packetId],
      )
    ).rows;

  const summary = (p: PacketRow, t: string) => {
    const s2 = p.i9_section2_enc ? json<HrI9Section2>(p.i9_section2_enc, null as unknown as HrI9Section2) : null;
    return {
      id: p.id,
      kind: p.kind,
      name: dec(p.name_enc),
      jobTitle: dec(p.job_title_enc),
      startDate: p.start_date,
      workState: p.work_state,
      status: p.status,
      linkExpired: p.status === "sent" && p.expires_at.getTime() < Date.now(),
      expiresAt: p.expires_at.toISOString(),
      submittedAt: p.submitted_at?.toISOString() ?? null,
      i9Done: !!s2,
      i9Due: p.kind === "employee" ? i9Section2Due(s2?.firstDay || p.start_date) : null,
      i9Late: p.kind === "employee" && !s2 && p.status !== "cancelled" && i9Section2Due(p.start_date) < t,
      newHireReportedOn: p.new_hire_reported_on,
      newHireReportDue: p.kind === "employee" ? newHireReportDue(p.start_date, p.work_state) : null,
      payrollPersonId: p.payroll_person_id,
      toDo: hrToDo({ kind: p.kind, status: p.status, i9Done: !!s2, reportedOn: p.new_hire_reported_on, inPayroll: !!p.payroll_person_id }),
    };
  };

  // ---- Overview ---------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/hr", async (req) => {
    const m = await member(req, req.params.id);
    const t = await today(m.businessId);
    const packets = (await db.query<PacketRow>("SELECT * FROM hr_packets WHERE business_id = $1 ORDER BY created_at DESC", [m.businessId])).rows;
    const files = (
      await db.query<{ id: string; packet_id: string; kind: string; label_enc: string | null; expires_on: string }>(
        `SELECT f.id, f.packet_id, f.kind, f.label_enc, f.expires_on FROM hr_files f JOIN hr_packets p ON p.id = f.packet_id
          WHERE f.business_id = $1 AND f.deleted_at IS NULL AND f.expires_on IS NOT NULL AND p.status <> 'cancelled' ORDER BY f.expires_on`,
        [m.businessId],
      )
    ).rows.filter((f) => expiryState(f.expires_on, t));
    const names = new Map(packets.map((p) => [p.id, dec(p.name_enc)]));
    await recordAudit(db, { action: "hr.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { packets: packets.length } });
    return {
      today: t,
      packets: packets.map((p) => summary(p, t)),
      expiring: files.map((f) => ({ id: f.id, packetId: f.packet_id, name: names.get(f.packet_id) ?? "", kind: f.kind, label: dec(f.label_enc), expiresOn: f.expires_on, state: expiryState(f.expires_on, t) })),
    };
  });

  // ---- Documents to sign ------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/hr/documents", async (req) => {
    const m = await member(req, req.params.id);
    await seedDocuments(m.businessId, m.userId);
    const rows = (
      await db.query("SELECT id, kind, applies_to, title_enc, body_enc, file_enc IS NOT NULL AS is_file, mime, size_bytes, updated_at FROM hr_documents WHERE business_id = $1 AND archived_at IS NULL ORDER BY created_at", [m.businessId])
    ).rows;
    const defaults = hrDocTemplates(await businessName(m.businessId));
    return {
      documents: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        appliesTo: r.applies_to,
        title: dec(r.title_enc),
        body: r.is_file ? null : dec(r.body_enc),
        isFile: r.is_file,
        sizeBytes: r.size_bytes,
        /** For the app's ready-made ones: whether the wording was changed from the app's. */
        changed: r.kind !== "custom" && !r.is_file ? defaults.find((d) => d.kind === r.kind)?.body !== dec(r.body_enc) : false,
        updatedAt: new Date(r.updated_at).toISOString(),
      })),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/hr/documents", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = docBody.parse(req.body);
    let file: { bytes: Buffer; mime: string } | null = null;
    if (b.dataBase64) {
      const bytes = Buffer.from(b.dataBase64, "base64");
      if (bytes.length > MAX_FILE_BYTES) throw new HttpError(400, "invalid_file", "The file is too big. Use a PDF or photo under 8 MB.");
      const mime = detectReceipt(bytes);
      if (!mime) throw new HttpError(400, "invalid_file", "Use a PDF or a photo (JPG, PNG, WebP or HEIC).");
      file = { bytes, mime };
    } else if (!b.body) throw new HttpError(400, "invalid_input", "Type the wording, or choose a file to upload.");
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO hr_documents (business_id, kind, applies_to, title_enc, body_enc, file_enc, mime, size_bytes, created_by) VALUES ($1,'custom',$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [m.businessId, b.appliesTo, crypto.encrypt(b.title), file ? null : crypto.encrypt(b.body!), file ? crypto.sealFile(file.bytes) : null, file?.mime ?? null, file?.bytes.length ?? null, m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "hr.document_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_document", resourceId: id, ip: req.ip, metadata: { file: !!file } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; docId: string } }>("/api/businesses/:id/hr/documents/:docId", async (req) => {
    const m = await member(req, req.params.id);
    const docId = uuidParam(req.params.docId);
    const b = docBody.omit({ dataBase64: true }).parse(req.body);
    const cur = (await db.query("SELECT file_enc IS NOT NULL AS is_file FROM hr_documents WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [docId, m.businessId])).rows[0];
    if (!cur) throw new HttpError(404, "not_found");
    if (!cur.is_file && !b.body) throw new HttpError(400, "invalid_input", "Type the wording.");
    await db.query("UPDATE hr_documents SET title_enc = $3, applies_to = $4, body_enc = CASE WHEN file_enc IS NULL THEN $5 ELSE NULL END, updated_at = now() WHERE id = $1 AND business_id = $2", [
      docId, m.businessId, crypto.encrypt(b.title), b.appliesTo, b.body ? crypto.encrypt(b.body) : null,
    ]);
    await recordAudit(db, { action: "hr.document_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_document", resourceId: docId, ip: req.ip });
    return { ok: true };
  });

  /** The app's wording again, for one of its ready-made documents. */
  app.post<{ Params: { id: string; docId: string } }>("/api/businesses/:id/hr/documents/:docId/reset", async (req) => {
    const m = await member(req, req.params.id);
    const docId = uuidParam(req.params.docId);
    const cur = (await db.query("SELECT kind FROM hr_documents WHERE id = $1 AND business_id = $2 AND archived_at IS NULL AND file_enc IS NULL", [docId, m.businessId])).rows[0];
    const t = cur && hrDocTemplates(await businessName(m.businessId)).find((d) => d.kind === cur.kind);
    if (!t) throw new HttpError(404, "not_found");
    await db.query("UPDATE hr_documents SET body_enc = $3, updated_at = now() WHERE id = $1 AND business_id = $2", [docId, m.businessId, crypto.encrypt(t.body)]);
    await recordAudit(db, { action: "hr.document_reset", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_document", resourceId: docId, ip: req.ip });
    return { ok: true, body: t.body };
  });

  app.post<{ Params: { id: string; docId: string } }>("/api/businesses/:id/hr/documents/:docId/archive", async (req) => {
    const m = await member(req, req.params.id);
    const docId = uuidParam(req.params.docId);
    const r = await db.query("UPDATE hr_documents SET archived_at = now() WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [docId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.document_archive", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_document", resourceId: docId, ip: req.ip });
    return { ok: true };
  });

  app.get<{ Params: { id: string; docId: string } }>("/api/businesses/:id/hr/documents/:docId/file", async (req, reply) => {
    const m = await member(req, req.params.id);
    const f = (await db.query("SELECT id, mime, file_enc FROM hr_documents WHERE id = $1 AND business_id = $2 AND file_enc IS NOT NULL", [uuidParam(req.params.docId), m.businessId])).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.document_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_document", resourceId: f.id, ip: req.ip });
    return reply.header("Content-Type", f.mime).header("Content-Disposition", `inline; filename="document.${EXTENSION[f.mime]}"`).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "no-store").send(crypto.openFile(f.file_enc));
  });

  // ---- Packets ------------------------------------------------------------------------------------

  async function emailLink(businessId: string, to: string, name: string, token: string, base: string): Promise<boolean> {
    const u = new URL(base);
    if (!["http:", "https:"].includes(u.protocol)) throw new HttpError(400, "invalid_input", "Use the page's web address.");
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) throw new HttpError(400, "no_mailbox", NO_MAILBOX);
    const msg = hrInviteEmail({ business: await businessName(businessId), name, link: `${u.origin}/hr-packet#${token}`, days: HR_LINK_DAYS });
    const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, status, attempts) VALUES ($1,'hr_packet','sending',1) RETURNING id", [businessId])).rows[0]!.id;
    try {
      await sendMail(mail, to, msg.subject, msg.text, msg.html);
      await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      return true;
    } catch {
      await db.query("UPDATE email_log SET status = 'failed', error = 'new-hire link could not be sent' WHERE id = $1", [log]);
      return false;
    }
  }

  /** An accepted offer with no packet yet (or only a cancelled one). */
  const OFFER_READY = "status = 'accepted' AND NOT EXISTS (SELECT 1 FROM hr_packets p WHERE p.id = hr_offers.packet_id AND p.status <> 'cancelled')";
  async function openOffer(businessId: string, offerId: string) {
    const o = (await db.query(`SELECT (${OFFER_READY}) AS ready FROM hr_offers WHERE id = $1 AND business_id = $2`, [offerId, businessId])).rows[0];
    if (!o) throw new HttpError(404, "not_found");
    if (!o.ready) throw new HttpError(409, "not_ready", "This offer isn't accepted, or already has its new-hire packet.");
  }

  app.post<{ Params: { id: string } }>("/api/businesses/:id/hr/packets", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = packetBody.parse(req.body);
    const docs = b.documentIds.length
      ? (await db.query("SELECT id, title_enc, body_enc, applies_to FROM hr_documents WHERE business_id = $1 AND id = ANY($2) AND archived_at IS NULL", [m.businessId, b.documentIds])).rows
      : [];
    if (docs.length !== new Set(b.documentIds).size) throw new HttpError(400, "invalid_input", "One of the documents is no longer there. Reload and choose again.");
    if (b.emailTo && !(await mailSettings(db, crypto, m.businessId))) throw new HttpError(400, "no_mailbox", NO_MAILBOX);
    if (b.offerId) await openOffer(m.businessId, b.offerId);
    const vars = {
      name: b.name, business: await businessName(m.businessId), jobTitle: b.jobTitle, startDate: hrLetterDate(b.startDate),
      pay: hrPayText(b), state: payrollState(b.workState)?.name ?? b.workState,
    };
    // Each document as it reads now, with this person's details filled in (kept in the order chosen).
    const snapshot: DocSnapshot[] = b.documentIds.map((id, i) => {
      const d = docs.find((x) => x.id === id)!;
      return { id: `d${i + 1}`, docId: d.id, title: dec(d.title_enc), text: d.body_enc ? fillHrDoc(dec(d.body_enc), vars) : null };
    });
    const token = randomToken(32);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO hr_packets (business_id, kind, name_enc, email_enc, job_title_enc, start_date, work_state, hourly_cents, salary_cents, per_service_cents, commission_bps,
           ask_license, ask_insurance, docs_enc, token_hash, expires_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now() + $16 * interval '1 day', $17) RETURNING id`,
        [
          m.businessId, b.kind, crypto.encrypt(b.name), crypto.encrypt(b.email.trim().toLowerCase()), b.jobTitle ? crypto.encrypt(b.jobTitle) : null, b.startDate, b.workState,
          b.hourlyCents, b.salaryCents, b.perServiceCents, b.commissionBps, b.askLicense, b.askInsurance, crypto.encrypt(JSON.stringify(snapshot)), sha256(token), HR_LINK_DAYS, m.userId,
        ],
      )
    ).rows[0]!.id;
    if (b.offerId) {
      // Claimed here, so one offer never has two packets open.
      const linked = await db.query(`UPDATE hr_offers SET packet_id = $3 WHERE id = $1 AND business_id = $2 AND ${OFFER_READY}`, [b.offerId, m.businessId, id]);
      if (!linked.rowCount) {
        await db.query("DELETE FROM hr_packets WHERE id = $1", [id]);
        throw new HttpError(409, "not_ready", "This offer already has its new-hire packet.");
      }
    }
    const emailed = b.emailTo ? await emailLink(m.businessId, b.email, b.name, token, b.emailTo.base) : false;
    await recordAudit(db, { action: "hr.packet_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: id, ip: req.ip, metadata: { kind: b.kind, documents: snapshot.length, emailed, fromOffer: !!b.offerId } });
    return reply.status(201).send({ id, token, emailed });
  });

  app.get<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId", async (req) => {
    const m = await member(req, req.params.id);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    const t = await today(m.businessId);
    const answers = json<HrAnswers | null>(p.answers_enc, null);
    const settings = (await db.query("SELECT legal_name_enc, ein_enc, address_enc, tax_id_kind FROM payroll_settings WHERE business_id = $1", [m.businessId])).rows[0];
    const offer = (await db.query<{ id: string }>("SELECT id FROM hr_offers WHERE packet_id = $1", [p.id])).rows[0];
    await recordAudit(db, { action: "hr.packet_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip });
    return {
      ...summary(p, t),
      today: t,
      email: dec(p.email_enc),
      pay: { hourlyCents: p.hourly_cents, salaryCents: p.salary_cents, perServiceCents: p.per_service_cents, commissionBps: p.commission_bps },
      askLicense: p.ask_license,
      askInsurance: p.ask_insurance,
      documents: json<DocSnapshot[]>(p.docs_enc, []).map((d) => ({ id: d.id, title: d.title, text: d.text, docId: d.text === null ? d.docId : null, agreed: !!answers?.agreed.includes(d.id) })),
      answers,
      // Secret numbers: masked here; the whole number only through "Show" (logged).
      taxIdMasked: p.tax_id_last4_enc ? `•••-••-${dec(p.tax_id_last4_enc)}` : "",
      routingMasked: p.routing_enc ? maskLast4(dec(p.routing_enc)) : "",
      accountMasked: p.account_enc ? maskLast4(dec(p.account_enc)) : "",
      signature: json(p.signature_enc, null),
      i9Section2: json<HrI9Section2 | null>(p.i9_section2_enc, null),
      i9Section2At: p.i9_section2_at?.toISOString() ?? null,
      approvedAt: p.approved_at?.toISOString() ?? null,
      vendorId: p.vendor_id,
      offerId: offer?.id ?? null,
      files: (await filesOf(p.id)).map((f) => ({ id: f.id, kind: f.kind, label: dec(f.label_enc), expiresOn: f.expires_on, state: expiryState(f.expires_on, t), mime: f.mime, sizeBytes: f.size_bytes, fromHire: f.from_hire, addedAt: f.created_at.toISOString() })),
      employer: settings ? { legalName: dec(settings.legal_name_enc), taxId: dec(settings.ein_enc), taxIdKind: settings.tax_id_kind, address: dec(settings.address_enc) } : null,
    };
  });

  /** The whole Social Security number / EIN or bank numbers, when the owner asks to see them. */
  app.post<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/reveal", async (req) => {
    const m = await member(req, req.params.id);
    const { what } = z.object({ what: z.enum(["taxId", "bank"]) }).parse(req.body);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    await recordAudit(db, { action: "hr.reveal", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { what } });
    return what === "taxId" ? { taxId: dec(p.tax_id_enc) } : { routing: dec(p.routing_enc), account: dec(p.account_enc) };
  });

  /** A fresh link (the old one stops working). What they already filled in is kept, so they only fix what's needed. */
  app.post<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/resend", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id);
    const { emailTo } = z.object({ emailTo: z.object({ base: z.url().max(300) }).optional() }).parse(req.body ?? {});
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.status !== "sent" && p.status !== "submitted") throw new HttpError(409, "not_open", p.status === "approved" ? "They're already in payroll. Change their details in Payroll." : "This packet was cancelled. Start a new one.");
    const token = randomToken(32);
    await db.query("UPDATE hr_packets SET token_hash = $2, expires_at = now() + $3 * interval '1 day', status = 'sent' WHERE id = $1", [p.id, sha256(token), HR_LINK_DAYS]);
    const emailed = emailTo ? await emailLink(m.businessId, dec(p.email_enc), dec(p.name_enc), token, emailTo.base) : false;
    await recordAudit(db, { action: "hr.packet_resend", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { emailed } });
    return { token, emailed };
  });

  app.post<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/cancel", async (req) => {
    const m = await member(req, req.params.id);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.status === "approved" || p.status === "cancelled") throw new HttpError(409, "not_open", "This packet can't be cancelled.");
    await db.query("UPDATE hr_packets SET status = 'cancelled', cancelled_at = now(), token_hash = NULL, draft_enc = NULL WHERE id = $1", [p.id]);
    await recordAudit(db, { action: "hr.packet_cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip });
    return { ok: true };
  });

  app.put<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/i9", async (req) => {
    const m = await member(req, req.params.id);
    const s = section2Schema.parse(req.body);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.kind !== "employee") throw new HttpError(400, "invalid_input", "Form I-9 is for employees only.");
    if (p.status !== "submitted" && p.status !== "approved") throw new HttpError(409, "not_ready", "They need to fill in their part (Section 1) first.");
    const problems = i9Section2Problems(s, await today(m.businessId));
    if (Object.keys(problems).length) throw new FormProblems(problems);
    const clean: HrI9Section2 = s.list === "A" ? { ...s, docB: { title: "", issuer: "", number: "", expires: "" }, docC: { title: "", issuer: "", number: "", expires: "" } } : { ...s, docA: { title: "", issuer: "", number: "", expires: "" } };
    await db.query("UPDATE hr_packets SET i9_section2_enc = $2, i9_section2_at = now(), i9_section2_by = $3 WHERE id = $1", [p.id, crypto.encrypt(JSON.stringify(clean)), m.userId]);
    await recordAudit(db, { action: "hr.i9_section2", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { list: s.list } });
    return { ok: true };
  });

  app.put<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/new-hire-report", async (req) => {
    const m = await member(req, req.params.id);
    const { reportedOn } = z.object({ reportedOn: day.nullable() }).parse(req.body);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.kind !== "employee") throw new HttpError(400, "invalid_input", "New-hire reports are for employees only.");
    await db.query("UPDATE hr_packets SET new_hire_reported_on = $2 WHERE id = $1", [p.id, reportedOn]);
    await recordAudit(db, { action: "hr.new_hire_report", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { reported: !!reportedOn } });
    return { ok: true };
  });

  /** Adds them to payroll from what they filled in (and, for a contractor paid through Bills, as a 1099 vendor). */
  app.post<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/approve", async (req) => {
    const m = await member(req, req.params.id);
    const b = z.object({ userId: z.uuid().nullable().default(null), alsoVendor: z.boolean().default(false) }).parse(req.body ?? {});
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.status !== "submitted") throw new HttpError(409, "not_ready", p.status === "approved" ? "They're already in payroll." : "They haven't sent their packet yet.");
    const a = json<HrAnswers>(p.answers_enc, null as unknown as HrAnswers);
    const c = a.contact;
    const address = [`${c.street}${c.apt ? ` ${c.apt}` : ""}`, `${c.city}, ${c.state} ${c.zip}`].join(", ");
    const s2 = json<HrI9Section2 | null>(p.i9_section2_enc, null);
    const personId = await savePayrollPerson(db, crypto, m.businessId, {
      kind: p.kind,
      name: c.legalName,
      email: c.email,
      address,
      tin: dec(p.tax_id_enc),
      workState: p.work_state,
      userId: b.userId,
      hourlyCents: p.hourly_cents,
      salaryCents: p.salary_cents,
      perServiceCents: p.per_service_cents,
      commissionBps: p.commission_bps,
      tipsThroughPayroll: true,
      ...(p.kind === "employee" ? { w4: toFederalW4(a.w4!), stateW4: { ...NO_STATE_W4, ...(a.stateW4 ?? {}) } as PayrollPersonInput["stateW4"] } : {}),
      hireDate: s2?.firstDay || p.start_date,
      endDate: null,
    });
    let vendorId: string | null = null;
    if (p.kind === "contractor" && b.alsoVendor) {
      const tin = dec(p.tax_id_enc);
      vendorId = (
        await db.query<{ id: string }>(
          "INSERT INTO vendors (business_id, name_enc, email_enc, phone_enc, address_enc, is_1099, tin_enc, tin_last4, created_by) VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8) RETURNING id",
          [m.businessId, crypto.encrypt(a.w9?.businessName || c.legalName), crypto.encrypt(c.email), crypto.encrypt(c.phone), crypto.encrypt(address), tin ? crypto.encrypt(tin) : null, tin ? tin.slice(-4) : null, m.userId],
        )
      ).rows[0]!.id;
      await recordAudit(db, { action: "vendor.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "vendor", resourceId: vendorId, ip: req.ip, metadata: { is1099: true, tin: !!tin, from: "hr" } });
    }
    await db.query("UPDATE hr_packets SET status = 'approved', approved_at = now(), approved_by = $2, payroll_person_id = $3, vendor_id = $4, token_hash = NULL WHERE id = $1", [p.id, m.userId, personId, vendorId]);
    await recordAudit(db, { action: "payroll.person_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "payroll_person", resourceId: personId, ip: req.ip, metadata: { from: "hr" } });
    await recordAudit(db, { action: "hr.packet_approve", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { vendor: !!vendorId } });
    return { payrollPersonId: personId, vendorId };
  });

  // ---- Files (owner) -------------------------------------------------------------------------------

  const fileBody = z.object({
    kind: z.enum(HR_FILE_KINDS),
    label: z.string().trim().max(120).default(""),
    expiresOn: day.nullable().default(null),
    dataBase64: z.string().min(16).max(11_500_000),
  });

  async function addFile(businessId: string, packetId: string, b: z.infer<typeof fileBody>, by: { userId: string | null; fromHire: boolean }) {
    const bytes = Buffer.from(b.dataBase64, "base64");
    if (bytes.length > MAX_FILE_BYTES) throw new HttpError(400, "invalid_file", "The file is too big. Use a photo or PDF under 8 MB.");
    const mime = detectReceipt(bytes);
    if (!mime) throw new HttpError(400, "invalid_file", "Use a photo (JPG, PNG, WebP or HEIC) or a PDF.");
    if (Number((await db.query("SELECT count(*) AS n FROM hr_files WHERE packet_id = $1 AND deleted_at IS NULL", [packetId])).rows[0].n) >= MAX_FILES) throw new HttpError(400, "too_many", `Up to ${MAX_FILES} files per person.`);
    return (
      await db.query<{ id: string }>(
        "INSERT INTO hr_files (business_id, packet_id, kind, label_enc, expires_on, mime, size_bytes, file_enc, from_hire, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        [businessId, packetId, b.kind, b.label ? crypto.encrypt(b.label) : null, b.expiresOn, mime, bytes.length, crypto.sealFile(bytes), by.fromHire, by.userId],
      )
    ).rows[0]!.id;
  }

  app.post<{ Params: { id: string; packetId: string } }>("/api/businesses/:id/hr/packets/:packetId/files", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const m = await member(req, req.params.id);
    const p = await packetOf(m.businessId, uuidParam(req.params.packetId));
    if (p.status === "cancelled") throw new HttpError(409, "not_open", "This packet was cancelled.");
    const id = await addFile(m.businessId, p.id, fileBody.parse(req.body), { userId: m.userId, fromHire: false });
    await recordAudit(db, { action: "hr.file_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_file", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; packetId: string; fileId: string } }>("/api/businesses/:id/hr/packets/:packetId/files/:fileId", async (req) => {
    const m = await member(req, req.params.id);
    const b = z.object({ label: z.string().trim().max(120).default(""), expiresOn: day.nullable() }).parse(req.body);
    const fileId = uuidParam(req.params.fileId);
    // A new date is reminded about again.
    const r = await db.query(
      "UPDATE hr_files SET label_enc = $4, expires_on = $5, reminded_soon_at = CASE WHEN expires_on IS DISTINCT FROM $5 THEN NULL ELSE reminded_soon_at END, reminded_expired_at = CASE WHEN expires_on IS DISTINCT FROM $5 THEN NULL ELSE reminded_expired_at END WHERE id = $1 AND packet_id = $2 AND business_id = $3 AND deleted_at IS NULL",
      [fileId, uuidParam(req.params.packetId), m.businessId, b.label ? crypto.encrypt(b.label) : null, b.expiresOn],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.file_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_file", resourceId: fileId, ip: req.ip });
    return { ok: true };
  });

  app.get<{ Params: { id: string; packetId: string; fileId: string } }>("/api/businesses/:id/hr/packets/:packetId/files/:fileId", async (req, reply) => {
    const m = await member(req, req.params.id);
    const f = (await db.query("SELECT id, mime, file_enc FROM hr_files WHERE id = $1 AND packet_id = $2 AND business_id = $3 AND deleted_at IS NULL", [uuidParam(req.params.fileId), uuidParam(req.params.packetId), m.businessId])).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.file_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_file", resourceId: f.id, ip: req.ip });
    return reply.header("Content-Type", f.mime).header("Content-Disposition", `inline; filename="hr-file.${EXTENSION[f.mime]}"`).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "no-store").send(crypto.openFile(f.file_enc));
  });

  app.delete<{ Params: { id: string; packetId: string; fileId: string } }>("/api/businesses/:id/hr/packets/:packetId/files/:fileId", async (req) => {
    const m = await member(req, req.params.id);
    const fileId = uuidParam(req.params.fileId);
    const r = await db.query("UPDATE hr_files SET deleted_at = now() WHERE id = $1 AND packet_id = $2 AND business_id = $3 AND deleted_at IS NULL", [fileId, uuidParam(req.params.packetId), m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.file_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_file", resourceId: fileId, ip: req.ip });
    return { ok: true };
  });

  // ---- The new hire's page (no sign-in; the token is the key) -------------------------------------

  async function openPacket(token: string) {
    const p = (
      await db.query<PacketRow & { biz: string; display_name: string | null; brand_color: string | null; logo: Buffer | null; logo_mime: string | null; timezone: string; contact_phone: string | null }>(
        `SELECT p.*, b.name AS biz, b.display_name, b.brand_color, b.logo, b.logo_mime, b.timezone, b.contact_phone
           FROM hr_packets p JOIN businesses b ON b.id = p.business_id
          WHERE p.token_hash = $1 AND p.status = 'sent' AND p.expires_at > now() AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!p) throw new HttpError(404, "link_not_valid", "This link has expired or was already used. Please ask for a new one.");
    return p;
  }
  const tokenOnly = z.object({ token: z.string().min(20).max(100) });

  app.post("/api/hr/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { token } = tokenOnly.parse(req.body);
    const p = await openPacket(token);
    const answers = json<HrAnswers | null>(p.answers_enc, null);
    await recordAudit(db, { action: "hr.link_open", outcome: "success", businessId: p.business_id, resourceType: "hr_packet", resourceId: p.id, ip: req.ip });
    return {
      business: p.display_name || p.biz,
      palette: p.brand_color ? brandPalette(p.brand_color) : null,
      logoDataUrl: p.logo_mime && p.logo ? `data:${p.logo_mime};base64,${Buffer.from(p.logo).toString("base64")}` : null,
      phone: p.contact_phone ?? "",
      kind: p.kind,
      name: dec(p.name_enc),
      email: dec(p.email_enc),
      jobTitle: dec(p.job_title_enc),
      startDate: p.start_date,
      workState: p.work_state,
      askLicense: p.ask_license,
      askInsurance: p.ask_insurance,
      documents: json<DocSnapshot[]>(p.docs_enc, []).map((d) => ({ id: d.id, title: d.title, text: d.text, isFile: d.text === null })),
      // Filled in before (the link was sent again to fix something). Secret numbers are never sent back.
      answers,
      // Filled in so far but not sent yet (saved as they type).
      draft: json<Record<string, unknown> | null>(p.draft_enc, null),
      hasTaxId: !!p.tax_id_enc,
      hasAccount: !!p.account_enc,
      files: (await filesOf(p.id)).filter((f) => f.from_hire).map((f) => ({ id: f.id, kind: f.kind, label: dec(f.label_enc), expiresOn: f.expires_on })),
      today: utcToZoned(Date.now(), p.timezone).date,
    };
  });

  app.post("/api/hr/document", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { token, id } = tokenOnly.extend({ id: z.string().max(10) }).parse(req.body);
    const p = await openPacket(token);
    const d = json<DocSnapshot[]>(p.docs_enc, []).find((x) => x.id === id && x.text === null);
    const f = d && (await db.query("SELECT mime, file_enc FROM hr_documents WHERE id = $1 AND business_id = $2", [d.docId, p.business_id])).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.link_document_view", outcome: "success", businessId: p.business_id, resourceType: "hr_packet", resourceId: p.id, ip: req.ip });
    return reply.header("Content-Type", f.mime).header("Content-Disposition", `inline; filename="document.${EXTENSION[f.mime]}"`).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "no-store").send(crypto.openFile(f.file_enc));
  });

  app.post("/api/hr/files", { bodyLimit: 12 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = tokenOnly.merge(fileBody).parse(req.body);
    if (body.kind !== "license" && body.kind !== "insurance") throw new HttpError(400, "invalid_input", "Choose license or insurance.");
    const p = await openPacket(body.token);
    const id = await addFile(p.business_id, p.id, body, { userId: null, fromHire: true });
    await recordAudit(db, { action: "hr.link_file_add", outcome: "success", businessId: p.business_id, resourceType: "hr_file", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.post("/api/hr/files/remove", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { token, fileId } = tokenOnly.extend({ fileId: z.uuid() }).parse(req.body);
    const p = await openPacket(token);
    const r = await db.query("UPDATE hr_files SET deleted_at = now() WHERE id = $1 AND packet_id = $2 AND from_hire AND deleted_at IS NULL", [fileId, p.id]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "hr.link_file_remove", outcome: "success", businessId: p.business_id, resourceType: "hr_file", resourceId: fileId, ip: req.ip });
    return { ok: true };
  });

  /**
   * Saves what's filled in so far, so closing the page loses nothing. Only these parts are taken: Social Security, tax
   * ID and bank numbers and the signature are refused, so they're never kept before the new hire sends them.
   */
  app.post("/api/hr/draft", { bodyLimit: 100 * 1024, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const part = z.record(z.string().max(60), z.union([z.string().max(400), z.boolean()]));
    const b = tokenOnly
      .extend({
        draft: z.strictObject({
          contact: part, w4: part, stateW4: part, i9: part, w9: part, pay: z.strictObject({ method: z.string().max(20), holder: str(120), accountType: z.string().max(20) }),
          licenseNumber: str(60), licenseState: str(2), agreed: z.array(z.string().max(40)).max(30),
        }),
      })
      .parse(req.body);
    const p = await openPacket(b.token);
    await db.query("UPDATE hr_packets SET draft_enc = $2 WHERE id = $1 AND status = 'sent'", [p.id, crypto.encrypt(JSON.stringify(b.draft))]);
    await recordAudit(db, { action: "hr.link_draft_save", outcome: "success", businessId: p.business_id, resourceType: "hr_packet", resourceId: p.id, ip: req.ip });
    return { ok: true };
  });

  app.post("/api/hr/submit", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const s = submitSchema.parse(req.body);
    const p = await openPacket(s.token);
    const t = utcToZoned(Date.now(), p.timezone).date;
    const docs = json<DocSnapshot[]>(p.docs_enc, []);
    const files = await filesOf(p.id);
    const a: HrAnswers = {
      ...s.answers,
      stateW4: s.answers.stateW4 ? { ...NO_STATE_W4, ...s.answers.stateW4, ownTaxes: [], ownExtraCents: 0, ownExempt: false } : undefined,
      contact: { ...s.answers.contact, state: s.answers.contact.state.toUpperCase(), email: s.answers.contact.email.trim().toLowerCase() },
      agreed: s.answers.agreed.filter((id) => docs.some((d) => d.id === id)),
      ...(p.kind === "employee" ? { w9: undefined, i9: s.answers.i9 ?? EMPTY_I9_SECTION1 } : { w4: undefined, stateW4: undefined, i9: undefined, w9: s.answers.w9 ?? EMPTY_W9 }),
    };
    const problems = hrSubmitProblems(
      { ...s, answers: a },
      {
        kind: p.kind, today: t, docIds: docs.map((d) => d.id), hasTaxId: !!p.tax_id_enc, hasAccount: !!p.account_enc,
        askLicense: p.ask_license, askInsurance: p.ask_insurance,
        files: { license: files.filter((f) => f.kind === "license" && f.from_hire).length, insurance: files.filter((f) => f.kind === "insurance" && f.from_hire).length },
      },
      (v) => !!normalizeSsn(v),
      (v) => !!normalizeEin(v),
    );
    if (p.kind === "employee") {
      if (!a.w4) problems["w4.filingStatus"] = "Fill in your W-4.";
      const st: StateW4 = { ...NO_STATE_W4, ...(a.stateW4 ?? {}) };
      const sp = stateDetailsProblem(p.work_state, st, await ownRates(db, p.business_id));
      if (sp) problems.stateW4 = sp;
    }
    if (Object.keys(problems).length) throw new FormProblems(problems);
    const taxId = s.taxId ? (normalizeSsn(s.taxId) ?? normalizeEin(s.taxId)!.replace("-", "")) : null;
    const bank = a.pay.method === "direct_deposit" && s.routing ? { routing: s.routing.replace(/\D/g, ""), account: s.account.replace(/[\s-]/g, "") } : null;
    // Claim the link first, so the same packet is never sent twice.
    const r = await db.query(
      `UPDATE hr_packets SET status = 'submitted', submitted_at = now(), token_hash = NULL, draft_enc = NULL, answers_enc = $2, signature_enc = $3,
              tax_id_enc = COALESCE($4, tax_id_enc), tax_id_last4_enc = COALESCE($5, tax_id_last4_enc),
              routing_enc = CASE WHEN $8 THEN NULL ELSE COALESCE($6, routing_enc) END, account_enc = CASE WHEN $8 THEN NULL ELSE COALESCE($7, account_enc) END
        WHERE id = $1 AND status = 'sent' RETURNING id`,
      [
        p.id, crypto.encrypt(JSON.stringify(a)), crypto.encrypt(JSON.stringify({ ...s.signature, name: s.signature.name.trim(), signedOn: t })),
        taxId ? crypto.encrypt(taxId) : null, taxId ? crypto.encrypt(taxId.slice(-4)) : null,
        bank ? crypto.encrypt(bank.routing) : null, bank ? crypto.encrypt(bank.account) : null, a.pay.method === "check",
      ],
    );
    if (!r.rowCount) throw new HttpError(409, "already_submitted", "Your paperwork was already sent. Thank you.");
    await recordAudit(db, { action: "hr.submit", outcome: "success", businessId: p.business_id, resourceType: "hr_packet", resourceId: p.id, ip: req.ip, metadata: { kind: p.kind, signature: s.signature.method } });
    return { ok: true };
  });

}
