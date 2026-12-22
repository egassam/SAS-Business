import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  CONDITIONS,
  CUSTOM_QUESTION_KINDS,
  DEFAULT_CONSENT_TEXT,
  cleanCustomQuestions,
  customAnswerProblems,
  customAnswerRecords,
  customQuestionsProblem,
  type CustomAnswer,
  type CustomQuestion,
  INTAKE_KINDS,
  PRESSURE_CHOICES,
  brandPalette,
  can,
  cautionConditions,
  consentProblems,
  healthHistoryDue,
  healthHistoryProblems,
  signatureProblems,
  utcToZoned,
  type Consent,
  type HealthHistory,
  type IntakeKind,
  type Signature, reachBy } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import { requireFullClient, seesFullClient, requireClient } from "../client-access.js";

const kindSchema = z.enum(["health_history", "consent"]);
const healthHistorySchema = z.object({
  dateOfBirth: z.string().max(10),
  emergencyName: z.string().max(200),
  emergencyPhone: z.string().max(60),
  reason: z.string().max(4000),
  painAreas: z.string().max(4000),
  pressure: z.enum(PRESSURE_CHOICES),
  hadMassageBefore: z.boolean().nullable(),
  conditions: z.array(z.string().max(40)).max(CONDITIONS.length),
  conditionDetails: z.string().max(4000),
  medications: z.string().max(4000),
  allergies: z.string().max(4000),
  physicianCare: z.string().max(4000),
  other: z.string().max(4000),
  /** Where it hurts, tapped on a body map (2026-12-20; optional). Checked in full by healthHistoryProblems. */
  painMarks: z.array(z.object({ region: z.string().max(40), kind: z.string().max(20), x: z.number().optional(), y: z.number().optional() })).max(60).optional(),
});
const signatureSchema = z.object({
  name: z.string().max(200),
  signer: z.enum(["client", "guardian"]),
  relationship: z.string().max(80),
  /** The client chooses to type their name or draw (owner, 2026-12-14). */
  method: z.enum(["typed", "drawn"]).optional(),
  drawing: z.string().max(40_000).optional(),
});
const questionSchema = z.object({
  id: z.string().max(20),
  kind: z.enum(CUSTOM_QUESTION_KINDS),
  label: z.string().max(400),
  options: z.array(z.string().max(200)).max(20).default([]),
  required: z.boolean().default(false),
});
const submitSchema = z.object({
  token: z.string().min(20).max(100),
  healthHistory: healthHistorySchema.optional(),
  consent: z.object({ agreed: z.boolean(), privacyNoticeReceived: z.boolean(), shareWithPractice: z.boolean().optional() }).optional(),
  signature: signatureSchema,
  /** Answers to the owner's own questions, by question id. */
  customAnswers: z.record(z.string().max(20), z.union([z.boolean(), z.string().max(4000), z.array(z.string().max(200)).max(20), z.null()])).optional(),
});

/** Why the forms could not be accepted, by field, in the client's words. */
class FormProblems extends HttpError {
  constructor(readonly problems: Record<string, string>) {
    super(400, "form_problems", "Some answers need attention.");
  }
}

/**
 * Intake forms (health history and consent). Staff see and request them; clients
 * fill them in through a private link or on the business's device. The link's
 * token travels in request bodies (the page keeps it after "#", which browsers
 * never send), so it does not appear in URLs, logs or referrers. Only its SHA-256
 * is stored.
 */
export async function registerIntake(
  app: FastifyInstance,
  { db, crypto, submitLimit = 10, publicUrl }: { db: Db; crypto: FieldCrypto; submitLimit?: number; publicUrl?: string },
): Promise<void> {
  const businessToday = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };
  const consentText = (b: { intake_consent_text: string | null }) => b.intake_consent_text ?? DEFAULT_CONSENT_TEXT;

  /** Staff who can ask for or take forms: they see client details and book visits. */
  const canTakeForms = async (req: FastifyRequest, businessId: string) => {
    const m = await requireMembership(db, req, businessId, "phi:read");
    if (!can(m.role, "schedule:write")) throw new HttpError(403, "forbidden");
    return m;
  };

  // ---- Settings (owner) ---------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/intake/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (await db.query("SELECT intake_consent_text, intake_privacy_notice, intake_link_days, intake_link_in_emails, intake_questions FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return {
      consentText: consentText(b),
      usingDefault: b.intake_consent_text === null,
      defaultConsentText: DEFAULT_CONSENT_TEXT,
      privacyNotice: b.intake_privacy_notice,
      linkDays: b.intake_link_days,
      linkInEmails: b.intake_link_in_emails,
      questions: b.intake_questions as CustomQuestion[],
      /** Where emailed links point (null: not known yet, so emails go without the link). */
      linkAddress: await publicBase(db, m.businessId, publicUrl),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/intake/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z
      .object({
        consentText: z.string().trim().min(20, "Write the consent wording (at least a sentence).").max(10_000),
        privacyNotice: z.boolean(),
        linkDays: z.number().int().min(1).max(60),
        linkInEmails: z.boolean().optional(),
        /** The owner's own questions; left out: unchanged. */
        questions: z.array(questionSchema).max(40).optional(),
      })
      .parse(req.body);
    const questions = b.questions ? cleanCustomQuestions(b.questions as CustomQuestion[]) : null;
    const qProblem = questions ? customQuestionsProblem(questions) : null;
    if (qProblem) throw new HttpError(400, "invalid_input", qProblem);
    const custom = b.consentText === DEFAULT_CONSENT_TEXT ? null : b.consentText;
    await db.query(
      "UPDATE businesses SET intake_consent_text = $2, intake_privacy_notice = $3, intake_link_days = $4, intake_link_in_emails = COALESCE($5, intake_link_in_emails), intake_questions = COALESCE($6::jsonb, intake_questions) WHERE id = $1",
      [m.businessId, custom, b.privacyNotice, b.linkDays, b.linkInEmails ?? null, questions ? JSON.stringify(questions) : null],
    );
    await recordAudit(db, {
      action: "intake.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip,
      metadata: { customConsent: custom !== null, privacyNotice: b.privacyNotice, linkDays: b.linkDays, linkInEmails: b.linkInEmails ?? null, ...(questions ? { questions: questions.length } : {}) },
    });
    return { ok: true };
  });

  // ---- A client's forms (staff) ----------------------------------------------------
  async function clientSummary(businessId: string, clientId: string) {
    const forms = (
      await db.query<{ id: string; kind: IntakeKind; signed_at: Date; signed_date: string; mode: string; content_enc: string; signature_enc: string }>(
        "SELECT id, kind, signed_at, signed_date, mode, content_enc, signature_enc FROM intake_forms WHERE client_id = $1 AND business_id = $2 ORDER BY signed_at DESC",
        [clientId, businessId],
      )
    ).rows;
    const today = await businessToday(businessId);
    const latest = (k: IntakeKind) => forms.find((f) => f.kind === k) ?? null;
    const hh = latest("health_history");
    const consent = latest("consent");
    const cautions = hh ? cautionConditions(JSON.parse(crypto.decrypt(hh.content_enc)) as HealthHistory).map((c) => c.label) : [];
    const open = (
      await db.query<{ id: string; kinds: string[]; mode: string; expires_at: Date }>(
        "SELECT id, kinds, mode, expires_at FROM intake_requests WHERE client_id = $1 AND business_id = $2 AND completed_at IS NULL AND expires_at > now() AND mode = 'link' ORDER BY created_at DESC",
        [clientId, businessId],
      )
    ).rows;
    return {
      healthHistory: hh ? { id: hh.id, date: hh.signed_date, due: healthHistoryDue(hh.signed_date, today) } : null,
      consent: consent ? { id: consent.id, date: consent.signed_date } : null,
      needed: [...(!hh || healthHistoryDue(hh.signed_date, today) ? ["health_history"] : []), ...(!consent ? ["consent"] : [])] as IntakeKind[],
      cautions,
      forms: forms.map((f) => ({
        id: f.id,
        kind: f.kind,
        date: f.signed_date,
        mode: f.mode,
        signedBy: (JSON.parse(crypto.decrypt(f.signature_enc)) as Signature).name,
      })),
      openLinks: open.map((r) => ({ id: r.id, kinds: r.kinds, expiresAt: r.expires_at.toISOString() })),
    };
  }

  const clientIdParam = (v: string) => {
    const r = z.uuid().safeParse(v);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };
  /** The client, if this person may see them (otherwise "not found"). */
  const assertClient = async (m: { businessId: string; userId: string }, clientId: string) => {
    await requireClient(db, m, clientId);
    const businessId = m.businessId;
    const c = (await db.query("SELECT id, email_enc, name_enc FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    return c as { id: string; email_enc: string | null; name_enc: string };
  };

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/intake", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const clientId = clientIdParam(req.params.clientId);
    await assertClient(m, clientId);
    const summary = await clientSummary(m.businessId, clientId);
    // The front desk sees whether forms are signed or needed, not what is in them.
    if (!(await seesFullClient(db, m.businessId, m.userId, clientId))) {
      summary.cautions = [];
      (summary as { limited?: boolean }).limited = true;
    }
    await recordAudit(db, { action: "intake.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { count: summary.forms.length } });
    return summary;
  });

  app.get<{ Params: { id: string; formId: string } }>("/api/businesses/:id/intake/forms/:formId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const formId = clientIdParam(req.params.formId);
    const f = (
      await db.query("SELECT id, client_id, kind, content_enc, signature_enc, signed_at, signed_date, mode FROM intake_forms WHERE id = $1 AND business_id = $2", [formId, m.businessId])
    ).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    // Form answers are clinical: only people who see the client's whole record (never the front desk).
    await requireFullClient(db, m, f.client_id);
    const client = await assertClient(m, f.client_id);
    await recordAudit(db, { action: "intake.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_form", resourceId: f.id, ip: req.ip });
    return {
      id: f.id,
      clientId: f.client_id,
      clientName: crypto.decrypt(client.name_enc),
      kind: f.kind,
      date: f.signed_date,
      signedAt: new Date(f.signed_at).toISOString(),
      mode: f.mode,
      content: JSON.parse(crypto.decrypt(f.content_enc)),
      signature: JSON.parse(crypto.decrypt(f.signature_enc)),
    };
  });

  /**
   * Asks a client for forms: a private link (copied, shown as a QR code, or emailed)
   * or a front-desk session on this device. Returns the token once; only its hash is kept.
   */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/intake/requests", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await canTakeForms(req, req.params.id);
    const clientId = clientIdParam(req.params.clientId);
    const client = await assertClient(m, clientId);
    const b = z
      .object({
        kinds: z.array(kindSchema).min(1).max(2),
        mode: z.enum(["link", "in_person"]),
        /** Email the link to the client, to this page address (the one staff are using). */
        emailTo: z.object({ base: z.url().max(300) }).optional(),
      })
      .parse(req.body);
    const kinds = INTAKE_KINDS.filter((k) => b.kinds.includes(k));
    const biz = (await db.query("SELECT name, display_name, intake_link_days, contact_phone, phone_contact FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const token = randomToken(32);
    // A front-desk session is short; a link lasts the business's chosen number of days.
    const expiresSql = b.mode === "in_person" ? "now() + interval '2 hours'" : "now() + $6 * interval '1 day'";
    const params: unknown[] = [m.businessId, clientId, kinds, sha256(token), b.mode];
    if (b.mode === "link") params.push(biz.intake_link_days);
    const row = (
      await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO intake_requests (business_id, client_id, kinds, token_hash, mode, expires_at, created_by)
         VALUES ($1,$2,$3,$4,$5,${expiresSql},${b.mode === "link" ? "$7" : "$6"}) RETURNING id, expires_at`,
        [...params, m.userId],
      )
    ).rows[0]!;
    let emailed = false;
    if (b.emailTo) {
      const base = new URL(b.emailTo.base);
      if (!["http:", "https:"].includes(base.protocol)) throw new HttpError(400, "invalid_input", "Use the page's web address.");
      const to = client.email_enc ? crypto.decrypt(client.email_enc) : "";
      if (!to) throw new HttpError(400, "no_email", "This client has no email address. Add one on the client page, or copy the link.");
      const mail = await mailSettings(db, crypto, m.businessId);
      if (!mail) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first, or copy the link.");
      const link = `${base.origin}/intake#${token}`;
      const msg = intakeEmail({ business: biz.display_name || biz.name, clientName: crypto.decrypt(client.name_enc), link, days: biz.intake_link_days, phone: biz.contact_phone, phoneVia: biz.phone_contact });
      const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,'intake',$2,'sending',1) RETURNING id", [m.businessId, clientId])).rows[0]!.id;
      try {
        await sendClientMail(mail, to, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
        emailed = true;
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'intake link could not be sent' WHERE id = $1", [log]);
        throw new HttpError(502, "email_failed", "The email could not be sent. Copy the link instead, or check Email and reminders.");
      }
    }
    await recordAudit(db, {
      action: "intake.request", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_request", resourceId: row.id, ip: req.ip,
      metadata: { mode: b.mode, kinds: kinds.join(","), emailed },
    });
    return reply.status(201).send({ id: row.id, token, expiresAt: row.expires_at.toISOString(), emailed });
  });

  /** Stops a link from working (for example, sent to the wrong person). */
  app.post<{ Params: { id: string; requestId: string } }>("/api/businesses/:id/intake/requests/:requestId/cancel", async (req) => {
    const m = await canTakeForms(req, req.params.id);
    const id = clientIdParam(req.params.requestId);
    const r = await db.query("UPDATE intake_requests SET expires_at = now() WHERE id = $1 AND business_id = $2 AND completed_at IS NULL RETURNING id", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "intake.request_cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "intake_request", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- The client's page (no sign-in; the token is the key) ------------------------------
  async function openRequest(token: string) {
    const r = (
      await db.query(
        `SELECT r.id, r.business_id, r.client_id, r.kinds, r.mode, b.name, b.display_name, b.brand_color, b.logo, b.logo_mime, b.timezone,
                b.intake_consent_text, b.intake_privacy_notice, b.intake_questions, b.contact_phone, b.phone_contact,
                (SELECT count(*) FROM memberships ms WHERE ms.business_id = b.id AND ms.role NOT IN ('bookkeeper','accountant','front_desk')) > 1 AS several_providers
           FROM intake_requests r JOIN businesses b ON b.id = r.business_id
          WHERE r.token_hash = $1 AND r.completed_at IS NULL AND r.expires_at > now() AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, "link_not_valid", "This link has expired or was already used. Please ask the business for a new one.");
    return r;
  }

  app.post("/api/intake/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body);
    const r = await openRequest(token);
    await recordAudit(db, { action: "intake.link_open", outcome: "success", businessId: r.business_id, resourceType: "intake_request", resourceId: r.id, ip: req.ip });
    return {
      business: r.display_name || r.name,
      palette: r.brand_color ? brandPalette(r.brand_color) : null,
      logoDataUrl: r.logo_mime ? `data:${r.logo_mime};base64,${Buffer.from(r.logo).toString("base64")}` : null,
      phone: r.contact_phone ?? "",
      phoneVia: r.phone_contact,
      kinds: r.kinds as IntakeKind[],
      consentText: consentText(r),
      privacyNotice: r.intake_privacy_notice,
      /** The owner's own questions, at the end of the health history. */
      questions: (r.kinds as IntakeKind[]).includes("health_history") ? (r.intake_questions as CustomQuestion[]) : [],
      /** With more than one provider here, the consent form asks whether they may all see the client's information. */
      askSharing: r.several_providers && (r.kinds as IntakeKind[]).includes("consent"),
      today: utcToZoned(Date.now(), r.timezone).date,
      inPerson: r.mode === "in_person",
    };
  });

  app.post("/api/intake/submit", { config: { rateLimit: { max: submitLimit, timeWindow: "1 minute" } } }, async (req) => {
    const body = submitSchema.parse(req.body);
    const r = await openRequest(body.token);
    const today = utcToZoned(Date.now(), r.timezone).date;
    const kinds = r.kinds as IntakeKind[];
    const problems: Record<string, string> = {};
    const hh = body.healthHistory as HealthHistory | undefined;
    if (kinds.includes("health_history")) {
      if (!hh) throw new HttpError(400, "invalid_input", "The health history is missing.");
      Object.assign(problems, prefix("healthHistory", healthHistoryProblems(hh, today)));
      Object.assign(problems, prefix("healthHistory.custom", customAnswerProblems(r.intake_questions as CustomQuestion[], (body.customAnswers ?? {}) as Record<string, CustomAnswer>)));
    }
    let consent: Consent | null = null;
    if (kinds.includes("consent")) {
      if (!body.consent) throw new HttpError(400, "invalid_input", "The consent form is missing.");
      consent = { text: consentText(r), agreed: body.consent.agreed, privacyNoticeReceived: r.intake_privacy_notice ? body.consent.privacyNoticeReceived : false };
      Object.assign(problems, prefix("consent", consentProblems(consent)));
      if (r.intake_privacy_notice && !body.consent.privacyNoticeReceived) problems["consent.privacyNoticeReceived"] = "Check the box to confirm you received the Notice of Privacy Practices.";
    }
    const drawn = body.signature.method === "drawn";
    const signature: Signature = {
      name: body.signature.name.trim(), signer: body.signature.signer, relationship: body.signature.signer === "guardian" ? body.signature.relationship.trim() : "",
      ...(drawn ? { method: "drawn" as const, drawing: body.signature.drawing ?? "" } : {}),
    };
    Object.assign(problems, prefix("signature", signatureProblems(signature)));
    if (Object.keys(problems).length) throw new FormProblems(problems);

    const client = await db.connect();
    const ids: string[] = [];
    try {
      await client.query("BEGIN");
      // Claim the request first, so the same link can never be submitted twice.
      const claimed = await client.query("UPDATE intake_requests SET completed_at = now() WHERE id = $1 AND completed_at IS NULL RETURNING id", [r.id]);
      if (!claimed.rowCount) throw new HttpError(409, "already_submitted", "These forms were already sent. Thank you.");
      const sig = crypto.encrypt(JSON.stringify(signature));
      const share = body.consent?.shareWithPractice === true;
      for (const kind of kinds) {
        const qs = r.intake_questions as CustomQuestion[];
        const content =
          kind === "health_history"
            ? { ...cleanHealthHistory(hh!), ...(qs.length ? { custom: customAnswerRecords(qs, (body.customAnswers ?? {}) as Record<string, CustomAnswer>) } : {}) }
            : consent!;
        const row = await client.query<{ id: string }>(
          "INSERT INTO intake_forms (business_id, client_id, kind, content_enc, signature_enc, signed_date, request_id, mode, share_with_practice) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
          [r.business_id, r.client_id, kind, crypto.encrypt(JSON.stringify(content)), sig, today, r.id, r.mode, kind === "consent" && r.several_providers ? share : null],
        );
        ids.push(row.rows[0]!.id);
      }
      // The client's own signed answer decides whether every provider here may see their information.
      if (kinds.includes("consent") && r.several_providers) {
        await client.query("UPDATE clients SET share_all = $2, share_all_source = 'consent_form', share_all_at = now(), share_all_by = NULL WHERE id = $1", [r.client_id, share]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    for (const id of ids) {
      await recordAudit(db, { action: "intake.submit", outcome: "success", businessId: r.business_id, resourceType: "intake_form", resourceId: id, ip: req.ip, metadata: { mode: r.mode, signature: drawn ? "drawn" : "typed" } });
    }
    return { ok: true, inPerson: r.mode === "in_person" };
  });
}

function prefix(p: string, o: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}.${k}`, v]));
}

/** Trims answers and keeps only known conditions, in list order. */
function cleanHealthHistory(h: HealthHistory): HealthHistory {
  const t = (s: string) => s.trim();
  return {
    dateOfBirth: h.dateOfBirth,
    emergencyName: t(h.emergencyName),
    emergencyPhone: t(h.emergencyPhone),
    reason: t(h.reason),
    painAreas: t(h.painAreas),
    pressure: h.pressure,
    hadMassageBefore: h.hadMassageBefore,
    conditions: CONDITIONS.map((c) => c.id).filter((id) => h.conditions.includes(id)),
    conditionDetails: t(h.conditionDetails),
    medications: t(h.medications),
    allergies: t(h.allergies),
    physicianCare: t(h.physicianCare),
    other: t(h.other),
    ...(h.painMarks?.length ? { painMarks: h.painMarks.map((m) => ({ region: m.region, kind: m.kind, ...(m.x !== undefined && m.y !== undefined ? { x: Math.round(m.x * 10) / 10, y: Math.round(m.y * 10) / 10 } : {}) })) } : {}),
  };
}

/** The email with the link. General wording: no health details. */
export function intakeEmail(v: { business: string; clientName: string; link: string; days: number; phone?: string | null; phoneVia?: string | null }) {
  const first = v.clientName.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const subject = `Forms to fill in before your visit with ${v.business}`;
  const contact = v.phone ? ` If you have questions, ${reachBy(v.phoneVia, v.phone)}.` : "";
  const text = `Hi ${first},\n\nPlease fill in your forms before your visit with ${v.business}. It takes about 5 minutes:\n\n${v.link}\n\nThe link works for ${v.days} ${v.days === 1 ? "day" : "days"} and only once.${contact}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>Please fill in your forms before your visit with <strong>${esc(v.business)}</strong>. It takes about 5 minutes:</p><p><a href="${esc(v.link)}">Fill in my forms</a></p><p>The link works for ${v.days} ${v.days === 1 ? "day" : "days"} and only once.${esc(contact)}</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}
