import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  HR_OFFER_COPY_DAYS,
  PAYROLL_STATE_CODES,
  brandPalette,
  cleanOfferDetails,
  hrLetterDate,
  hrOfferAcceptProblems,
  hrOfferLetter,
  hrOfferProblems,
  hrOfferRows,
  hrOfferState,
  offerDocKind,
  utcToZoned,
  type HrKind,
  type HrOfferDetails,
  type HrOfferStatus,
  type HrOfferTerms,
  type HrSignature,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailSettings, sendMail, type MailSettings } from "../email.js";
import { detectReceipt } from "./accounting-extras.js";

/**
 * Job offers (owner, 2026-12-25). The owner (payroll:manage, as the rest of HR) sends an offer; the person
 * reads it from a private link (the token travels in request bodies, never in URLs; only its SHA-256 is
 * stored), and accepts with a signature, declines or asks a question. Every change or answer makes a new
 * link and stops the old one, so nobody can accept terms that were changed. Everything personal is encrypted,
 * and every read or change is in the activity log with ids only.
 */

const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Questions one person can send about one offer. */
const MAX_QUESTIONS = 20;
const NO_MAILBOX = "Set up Email and reminders first, or copy the link and send it yourself.";
const BAD_LINK = "This link no longer works. The offer may have been changed or closed. Open the newest link you were sent, or contact the business.";

const cents = z.number().int().min(0).max(1_000_000_000);
const text = (n: number) => z.string().trim().max(n).default("");
const emailTo = z.object({ base: z.url().max(300) }).optional();
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

const offerBody = z.object({
  name: text(120),
  email: text(254),
  jobTitle: text(120),
  startDate: text(10),
  workState: z.enum(["", ...PAYROLL_STATE_CODES] as [string, ...string[]]),
  hourlyCents: cents.default(0),
  salaryCents: cents.default(0),
  perServiceCents: cents.default(0),
  commissionBps: z.number().int().min(0).max(10_000).default(0),
  replyBy: text(10),
  details: z.object({ schedule: text(1000), location: text(300), reportsTo: text(120), benefits: text(3000), conditions: text(2000), note: text(2000) }),
  /** A PDF to go with it. Left out: keep the one there. null: take it off. */
  file: z.object({ name: z.string().trim().min(1).max(150), dataBase64: z.string().min(16).max(11_500_000) }).nullable().optional(),
  /** An answer to their question, or a word about what changed. */
  message: text(2000),
  emailTo,
});
const newOfferBody = offerBody.extend({ kind: z.enum(["employee", "contractor"], { message: "Choose employee or contractor." }) });

class FormProblems extends HttpError {
  constructor(readonly problems: Record<string, string>) {
    super(400, "form_problems", "Some answers need attention.");
  }
}

interface OfferRow {
  id: string;
  business_id: string;
  kind: HrKind;
  name_enc: string;
  email_enc: string;
  job_title_enc: string;
  start_date: string;
  work_state: string;
  hourly_cents: number;
  salary_cents: number;
  per_service_cents: number;
  commission_bps: number;
  reply_by: string;
  details_enc: string;
  letter_enc: string;
  file_name_enc: string | null;
  size_bytes: number | null;
  status: HrOfferStatus;
  question_open: boolean;
  signature_enc: string | null;
  sent_at: Date;
  answered_at: Date | null;
  created_at: Date;
  packet_id: string | null;
  packet_open: boolean;
}
/** Everything but the attached file, and whether it has a packet that isn't cancelled. */
const COLUMNS = `o.id, o.business_id, o.kind, o.name_enc, o.email_enc, o.job_title_enc, o.start_date, o.work_state, o.hourly_cents, o.salary_cents, o.per_service_cents,
  o.commission_bps, o.reply_by, o.details_enc, o.letter_enc, o.file_name_enc, o.size_bytes, o.status, o.question_open, o.signature_enc, o.sent_at, o.answered_at, o.created_at, o.packet_id,
  EXISTS (SELECT 1 FROM hr_packets p WHERE p.id = o.packet_id AND p.status <> 'cancelled') AS packet_open`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const firstName = (name: string) => name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";

/** The email with the link, kept short (owner, 2026-12-25: "to wordy"). Never the pay or the terms: those are behind the link. */
export function offerEmail(v: { business: string; name: string; kind: HrKind; link: string; replyBy: string; again: boolean }) {
  const what = v.kind === "employee" ? "job offer" : "offer of work";
  const subject = v.again ? `Your updated ${what} from ${v.business}` : `Your ${what} from ${v.business}`;
  const line = `Here is your ${v.again ? "updated " : ""}${what}. Please answer by ${hrLetterDate(v.replyBy)}.`;
  return {
    subject,
    text: `Hi ${firstName(v.name)},\n\n${line}\n\n${v.link}\n\n${v.business}`,
    html: `<p>Hi ${esc(firstName(v.name))},</p><p>${esc(line)}</p><p><a href="${esc(v.link)}">Read my offer</a></p><p>${esc(v.business)}</p>`,
  };
}

/** Tells them the offer is closed. */
export function offerClosedEmail(v: { business: string; name: string; kind: HrKind }) {
  const what = v.kind === "employee" ? "job offer" : "offer of work";
  const line = `The ${what} from ${v.business} is no longer open, and its link no longer works. If you have questions, please contact ${v.business}.`;
  return { subject: `Your ${what} from ${v.business} is closed`, text: `Hi ${firstName(v.name)},\n\n${line}\n\n${v.business}`, html: `<p>Hi ${esc(firstName(v.name))},</p><p>${esc(line)}</p><p>${esc(v.business)}</p>` };
}

/** Tells the owners someone answered. No name, job or pay: those are in the app. */
export function offerAnswerEmail(v: { business: string; what: "accepted" | "declined" | "question"; link: string | null }) {
  const line = v.what === "question" ? "Someone asked a question about an offer you sent." : `Someone ${v.what} an offer you sent.`;
  const next = v.what === "accepted" ? " Their new-hire paperwork is ready for you to check and send." : "";
  return {
    subject: `${v.business}: ${v.what === "question" ? "a question about your offer" : `your offer was ${v.what}`}`,
    text: `${line}${next}\n\nSee it in HR${v.link ? `: ${v.link}` : " in the app."}\n\nSAS Business`,
    html: `<p>${line}${next}</p><p>${v.link ? `<a href="${esc(v.link)}">See it in HR</a>` : "See it in HR in the app."}</p><p>SAS Business</p>`,
  };
}

export async function registerHrOffers(app: FastifyInstance, { db, crypto, publicUrl }: { db: Db; crypto: FieldCrypto; publicUrl?: string }): Promise<void> {
  const dec = (v: string | null | undefined) => (v ? crypto.decrypt(v) : "");
  const encJson = (v: unknown) => crypto.encrypt(JSON.stringify(v));
  const member = (req: Parameters<typeof requireMembership>[1], id: string) => requireMembership(db, req, id, "payroll:manage");
  const business = async (id: string) => {
    const b = (await db.query<{ name: string; display_name: string | null; timezone: string }>("SELECT name, display_name, timezone FROM businesses WHERE id = $1", [id])).rows[0]!;
    return { name: b.display_name || b.name, today: utcToZoned(Date.now(), b.timezone).date };
  };
  const offerOf = async (businessId: string, id: string) => {
    const o = (await db.query<OfferRow>(`SELECT ${COLUMNS} FROM hr_offers o WHERE o.id = $1 AND o.business_id = $2`, [uuidParam(id), businessId])).rows[0];
    if (!o) throw new HttpError(404, "not_found");
    return o;
  };
  const termsOf = (o: OfferRow): HrOfferTerms => ({
    kind: o.kind, name: dec(o.name_enc), jobTitle: dec(o.job_title_enc), startDate: o.start_date, workState: o.work_state,
    hourlyCents: o.hourly_cents, salaryCents: o.salary_cents, perServiceCents: o.per_service_cents, commissionBps: o.commission_bps,
  });
  const detailsOf = (o: OfferRow) => JSON.parse(dec(o.details_enc)) as HrOfferDetails;
  const stateOf = (o: OfferRow, today: string) => hrOfferState({ status: o.status, replyBy: o.reply_by, question: o.question_open, hasPacket: o.packet_open }, today);
  const messagesOf = async (offerId: string) =>
    (await db.query<{ id: string; from_them: boolean; body_enc: string; created_at: Date }>("SELECT id, from_them, body_enc, created_at FROM hr_offer_messages WHERE offer_id = $1 ORDER BY created_at, id", [offerId])).rows.map((r) => ({
      id: r.id, fromThem: r.from_them, text: dec(r.body_enc), at: r.created_at.toISOString(),
    }));
  const addMessage = (q: Pick<Db, "query">, businessId: string, offerId: string, fromThem: boolean, body: string) =>
    q.query("INSERT INTO hr_offer_messages (business_id, offer_id, from_them, body_enc) VALUES ($1,$2,$3,$4)", [businessId, offerId, fromThem, crypto.encrypt(body)]);

  async function tx<T>(run: (q: Pick<Db, "query">) => Promise<T>): Promise<T> {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const out = await run(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  /** The mailbox, checked before anything is saved, so a missing one never leaves an offer half sent. */
  async function mailboxFor(businessId: string, to: { base: string } | undefined): Promise<MailSettings | null> {
    if (!to) return null;
    if (!["http:", "https:"].includes(new URL(to.base).protocol)) throw new HttpError(400, "invalid_input", "Use the page's web address.");
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) throw new HttpError(400, "no_mailbox", NO_MAILBOX);
    return mail;
  }
  async function send(businessId: string, mail: MailSettings, to: string, msg: { subject: string; text: string; html: string }): Promise<boolean> {
    const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, status, attempts) VALUES ($1,'hr_offer','sending',1) RETURNING id", [businessId])).rows[0]!.id;
    try {
      await sendMail(mail, to, msg.subject, msg.text, msg.html);
      await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      return true;
    } catch {
      await db.query("UPDATE email_log SET status = 'failed', error = 'offer email could not be sent' WHERE id = $1", [log]);
      return false;
    }
  }
  const linkFor = (base: string, token: string) => `${new URL(base).origin}/offer#${token}`;

  /** Emails the owners that someone answered. The answer is saved either way. */
  async function tellOwners(o: OfferRow, what: "accepted" | "declined" | "question") {
    try {
      const mail = await mailSettings(db, crypto, o.business_id);
      if (!mail) return;
      const msg = offerAnswerEmail({ business: (await business(o.business_id)).name, what, link: publicUrl ? `${publicUrl.replace(/\/$/, "")}/hr/offers/${o.id}` : null });
      const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [o.business_id])).rows;
      for (const w of owners) await send(o.business_id, mail, dec(w.email_enc), msg);
    } catch {
      // It still shows on the HR screen.
    }
  }

  function pdf(file: { name: string; dataBase64: string }) {
    const bytes = Buffer.from(file.dataBase64, "base64");
    if (bytes.length > MAX_FILE_BYTES) throw new HttpError(400, "invalid_file", "The file is too big. Use a PDF under 8 MB.");
    if (detectReceipt(bytes) !== "application/pdf") throw new HttpError(400, "invalid_file", "Attach a PDF.");
    return { sealed: crypto.sealFile(bytes), name: crypto.encrypt(file.name), size: bytes.length };
  }

  /** Checks an offer and writes its letter from the business's wording as it reads now. */
  async function prepare(businessId: string, kind: HrKind, b: z.infer<typeof offerBody>) {
    const biz = await business(businessId);
    const terms: HrOfferTerms = { kind, name: b.name, jobTitle: b.jobTitle, startDate: b.startDate, workState: b.workState, hourlyCents: b.hourlyCents, salaryCents: b.salaryCents, perServiceCents: b.perServiceCents, commissionBps: b.commissionBps };
    const problems = hrOfferProblems({ ...terms, email: b.email, replyBy: b.replyBy }, biz.today);
    if (Object.keys(problems).length) throw new FormProblems(problems);
    const doc = (await db.query<{ body_enc: string }>("SELECT body_enc FROM hr_documents WHERE business_id = $1 AND kind = $2 AND archived_at IS NULL AND body_enc IS NOT NULL ORDER BY created_at LIMIT 1", [businessId, offerDocKind(kind)])).rows[0];
    return {
      biz,
      // In the order of the columns both saves use.
      values: [
        crypto.encrypt(b.name), crypto.encrypt(b.email.toLowerCase()), crypto.encrypt(b.jobTitle), b.startDate, b.workState, b.hourlyCents, b.salaryCents, b.perServiceCents, b.commissionBps,
        b.replyBy, encJson(cleanOfferDetails(kind, b.details)), crypto.encrypt(hrOfferLetter(doc ? dec(doc.body_enc) : null, terms, biz.name)),
      ],
    };
  }

  // ---- The owner's side ---------------------------------------------------------------------------

  const summary = (o: OfferRow, today: string) => ({
    id: o.id, kind: o.kind, name: dec(o.name_enc), jobTitle: dec(o.job_title_enc), startDate: o.start_date, replyBy: o.reply_by,
    status: o.status, state: stateOf(o, today), sentAt: o.sent_at.toISOString(), answeredAt: o.answered_at?.toISOString() ?? null,
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/hr/offers", async (req) => {
    const m = await member(req, req.params.id);
    const { today } = await business(m.businessId);
    const rows = (await db.query<OfferRow>(`SELECT ${COLUMNS} FROM hr_offers o WHERE o.business_id = $1 ORDER BY o.created_at DESC`, [m.businessId])).rows;
    await recordAudit(db, { action: "hr.offer_list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { offers: rows.length } });
    return { today, offers: rows.map((o) => summary(o, today)) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/hr/offers", { bodyLimit: 12 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = newOfferBody.parse(req.body);
    const { biz, values } = await prepare(m.businessId, b.kind, b);
    const file = b.file ? pdf(b.file) : null;
    const mail = await mailboxFor(m.businessId, b.emailTo);
    const token = randomToken(32);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO hr_offers (name_enc, email_enc, job_title_enc, start_date, work_state, hourly_cents, salary_cents, per_service_cents, commission_bps, reply_by, details_enc, letter_enc,
           business_id, kind, file_enc, file_name_enc, size_bytes, mime, token_hash, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [...values, m.businessId, b.kind, file?.sealed ?? null, file?.name ?? null, file?.size ?? null, file ? "application/pdf" : null, sha256(token), m.userId],
      )
    ).rows[0]!.id;
    const emailed = mail ? await send(m.businessId, mail, b.email, offerEmail({ business: biz.name, name: b.name, kind: b.kind, link: linkFor(b.emailTo!.base, token), replyBy: b.replyBy, again: false })) : false;
    await recordAudit(db, { action: "hr.offer_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: id, ip: req.ip, metadata: { kind: b.kind, file: !!file, emailed } });
    return reply.status(201).send({ id, token, emailed });
  });

  app.get<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId", async (req) => {
    const m = await member(req, req.params.id);
    const o = await offerOf(m.businessId, req.params.offerId);
    const { today } = await business(m.businessId);
    await recordAudit(db, { action: "hr.offer_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip });
    return {
      ...summary(o, today), today, email: dec(o.email_enc), workState: o.work_state,
      pay: { hourlyCents: o.hourly_cents, salaryCents: o.salary_cents, perServiceCents: o.per_service_cents, commissionBps: o.commission_bps },
      details: detailsOf(o), rows: hrOfferRows(termsOf(o), detailsOf(o)), letter: dec(o.letter_enc),
      file: o.file_name_enc ? { name: dec(o.file_name_enc), sizeBytes: o.size_bytes } : null,
      messages: await messagesOf(o.id),
      signature: o.signature_enc ? (JSON.parse(dec(o.signature_enc)) as HrSignature & { signedOn: string }) : null,
      packetId: o.packet_open ? o.packet_id : null,
    };
  });

  /** Changes the offer (or opens a declined one again) and makes a new link. The old one stops working. */
  app.put<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId", { bodyLimit: 12 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id);
    const b = offerBody.parse(req.body);
    const o = await offerOf(m.businessId, req.params.offerId);
    const { biz, values } = await prepare(m.businessId, o.kind, b);
    const file = b.file ? pdf(b.file) : null;
    const mail = await mailboxFor(m.businessId, b.emailTo);
    const token = randomToken(32);
    await tx(async (q) => {
      const r = await q.query(
        `UPDATE hr_offers SET name_enc=$1, email_enc=$2, job_title_enc=$3, start_date=$4, work_state=$5, hourly_cents=$6, salary_cents=$7, per_service_cents=$8, commission_bps=$9, reply_by=$10, details_enc=$11, letter_enc=$12,
                file_enc = CASE WHEN $15 THEN $16 ELSE file_enc END, file_name_enc = CASE WHEN $15 THEN $17 ELSE file_name_enc END,
                size_bytes = CASE WHEN $15 THEN $18::int ELSE size_bytes END, mime = CASE WHEN $15 THEN $19 ELSE mime END,
                token_hash = $20, status = 'sent', question_open = false, answered_at = NULL, sent_at = now()
          WHERE id = $13 AND business_id = $14 AND status IN ('sent','declined')`,
        [...values, o.id, m.businessId, b.file !== undefined, file?.sealed ?? null, file?.name ?? null, file?.size ?? null, file ? "application/pdf" : null, sha256(token)],
      );
      if (!r.rowCount) throw new HttpError(409, "not_open", "This offer can't be changed any more. It was accepted or closed.");
      if (b.message) await addMessage(q, m.businessId, o.id, false, b.message);
    });
    const emailed = mail ? await send(m.businessId, mail, b.email, offerEmail({ business: biz.name, name: b.name, kind: o.kind, link: linkFor(b.emailTo!.base, token), replyBy: b.replyBy, again: true })) : false;
    await recordAudit(db, { action: "hr.offer_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { emailed, message: !!b.message } });
    return { id: o.id, token, emailed };
  });

  /** Sends the same offer again with a new link: with an answer to their question, more time, or neither. */
  app.post<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId/send", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id);
    const b = z.object({ message: text(2000), replyBy: text(10), emailTo }).parse(req.body ?? {});
    const o = await offerOf(m.businessId, req.params.offerId);
    if (o.status !== "sent") throw new HttpError(409, "not_open", "This offer isn't open any more.");
    const biz = await business(m.businessId);
    const terms = termsOf(o);
    const replyBy = b.replyBy || o.reply_by;
    const problems = hrOfferProblems({ ...terms, email: dec(o.email_enc), replyBy }, biz.today);
    if (problems.startDate) throw new HttpError(409, "start_passed", "The start date has passed. Change the offer to choose a new one.");
    if (problems.replyBy) throw new FormProblems({ replyBy: problems.replyBy });
    const mail = await mailboxFor(m.businessId, b.emailTo);
    const token = randomToken(32);
    await tx(async (q) => {
      const r = await q.query("UPDATE hr_offers SET token_hash = $2, reply_by = $3, sent_at = now(), question_open = question_open AND NOT $4 WHERE id = $1 AND status = 'sent'", [o.id, sha256(token), replyBy, !!b.message]);
      if (!r.rowCount) throw new HttpError(409, "not_open", "This offer isn't open any more.");
      if (b.message) await addMessage(q, m.businessId, o.id, false, b.message);
    });
    const emailed = mail ? await send(m.businessId, mail, dec(o.email_enc), offerEmail({ business: biz.name, name: terms.name, kind: o.kind, link: linkFor(b.emailTo!.base, token), replyBy, again: true })) : false;
    await recordAudit(db, { action: "hr.offer_send", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { emailed, message: !!b.message } });
    return { id: o.id, token, emailed };
  });

  /** Closes an offer. The link stops working; a signed copy is kept. */
  app.post<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId/withdraw", async (req) => {
    const m = await member(req, req.params.id);
    const { tell } = z.object({ tell: z.boolean().default(false) }).parse(req.body ?? {});
    const o = await offerOf(m.businessId, req.params.offerId);
    const mail = tell ? await mailSettings(db, crypto, m.businessId) : null;
    if (tell && !mail) throw new HttpError(400, "no_mailbox", "Set up Email and reminders first, or uncheck the email box and tell them yourself.");
    const r = await db.query(
      `UPDATE hr_offers SET status = 'withdrawn', withdrawn_at = now(), token_hash = NULL, question_open = false
        WHERE id = $1 AND status <> 'withdrawn' AND NOT EXISTS (SELECT 1 FROM hr_packets p WHERE p.id = hr_offers.packet_id AND p.status <> 'cancelled')`,
      [o.id],
    );
    if (!r.rowCount) throw new HttpError(409, "not_open", "This offer can't be closed. If their paperwork has started, cancel the packet first.");
    const emailed = mail ? await send(m.businessId, mail, dec(o.email_enc), offerClosedEmail({ business: (await business(m.businessId)).name, name: dec(o.name_enc), kind: o.kind })) : false;
    await recordAudit(db, { action: "hr.offer_withdraw", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { was: o.status, emailed } });
    return { emailed };
  });

  /** Deletes an offer and its messages for good. Not a signed one: that's an employment record, so it can only be closed. */
  app.delete<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId", async (req) => {
    const m = await member(req, req.params.id);
    const o = await offerOf(m.businessId, req.params.offerId);
    const r = await db.query("DELETE FROM hr_offers WHERE id = $1 AND signature_enc IS NULL", [o.id]);
    if (!r.rowCount) throw new HttpError(409, "signed", "They signed this offer, so it's kept. You can close it instead.");
    await recordAudit(db, { action: "hr.offer_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { was: o.status } });
    return { ok: true };
  });

  const PDF_HEADERS = { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="offer-attachment.pdf"', "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };
  const fileOf = async (offerId: string) => {
    const f = (await db.query<{ file_enc: Buffer | null }>("SELECT file_enc FROM hr_offers WHERE id = $1", [offerId])).rows[0]?.file_enc;
    if (!f) throw new HttpError(404, "not_found");
    return crypto.openFile(f);
  };
  app.get<{ Params: { id: string; offerId: string } }>("/api/businesses/:id/hr/offers/:offerId/file", async (req, reply) => {
    const m = await member(req, req.params.id);
    const o = await offerOf(m.businessId, req.params.offerId);
    const bytes = await fileOf(o.id);
    await recordAudit(db, { action: "hr.offer_file_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "hr_offer", resourceId: o.id, ip: req.ip });
    return reply.headers(PDF_HEADERS).send(bytes);
  });

  // ---- Their page (no sign-in; the token is the key) ------------------------------------------------

  type LinkRow = OfferRow & { biz: string; display_name: string | null; brand_color: string | null; logo: Buffer | null; logo_mime: string | null; timezone: string; contact_phone: string | null };
  async function openLink(token: string): Promise<{ o: LinkRow; today: string }> {
    // An answered offer still opens for a while, as their copy; so does one whose date has passed, so they can ask for more time.
    const o = (
      await db.query<LinkRow>(
        `SELECT ${COLUMNS}, b.name AS biz, b.display_name, b.brand_color, b.logo, b.logo_mime, b.timezone, b.contact_phone
           FROM hr_offers o JOIN businesses b ON b.id = o.business_id
          WHERE o.token_hash = $1 AND o.status <> 'withdrawn' AND b.closed_at IS NULL
            AND COALESCE(o.answered_at, o.reply_by::date) > now() - $2 * interval '1 day'`,
        [sha256(token), HR_OFFER_COPY_DAYS],
      )
    ).rows[0];
    if (!o) throw new HttpError(404, "link_not_valid", BAD_LINK);
    return { o, today: utcToZoned(Date.now(), o.timezone).date };
  }
  const tokenOnly = z.object({ token: z.string().min(20).max(100) });
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

  app.post("/api/offer/open", limit(30), async (req) => {
    const { token } = tokenOnly.parse(req.body);
    const { o, today } = await openLink(token);
    const details = detailsOf(o);
    await recordAudit(db, { action: "hr.offer_link_open", outcome: "success", businessId: o.business_id, resourceType: "hr_offer", resourceId: o.id, ip: req.ip });
    return {
      business: o.display_name || o.biz,
      palette: o.brand_color ? brandPalette(o.brand_color) : null,
      logoDataUrl: o.logo_mime && o.logo ? `data:${o.logo_mime};base64,${Buffer.from(o.logo).toString("base64")}` : null,
      phone: o.contact_phone ?? "",
      kind: o.kind, name: dec(o.name_enc), today, replyBy: o.reply_by,
      status: o.status, expired: o.status === "sent" && o.reply_by < today, questionOpen: o.question_open,
      note: details.note, rows: hrOfferRows(termsOf(o), details), letter: dec(o.letter_enc),
      fileName: o.file_name_enc ? dec(o.file_name_enc) : null,
      messages: (await messagesOf(o.id)).map(({ fromThem, text: t, at }) => ({ fromThem, text: t, at })),
      signature: o.signature_enc ? (JSON.parse(dec(o.signature_enc)) as HrSignature & { signedOn: string }) : null,
    };
  });

  app.post("/api/offer/file", limit(30), async (req, reply) => {
    const { o } = await openLink(tokenOnly.parse(req.body).token);
    const bytes = await fileOf(o.id);
    await recordAudit(db, { action: "hr.offer_link_file_view", outcome: "success", businessId: o.business_id, resourceType: "hr_offer", resourceId: o.id, ip: req.ip });
    return reply.headers(PDF_HEADERS).send(bytes);
  });

  // Each answer is saved only while the same link is still the offer's: terms changed a moment ago can't be accepted unseen.
  const STILL = "id = $1 AND token_hash = $2 AND status = 'sent'";

  app.post("/api/offer/accept", limit(10), async (req) => {
    const s = tokenOnly
      .extend({ agree: z.boolean(), signature: z.object({ name: text(120), method: z.enum(["typed", "drawn"]), drawing: z.string().max(60_000).optional() }) })
      .parse(req.body);
    const { o, today } = await openLink(s.token);
    if (o.status !== "sent") throw new HttpError(409, "already_answered", "You've already answered this offer.");
    if (o.reply_by < today) throw new HttpError(409, "expired", "The date to answer by has passed. You can ask for more time below.");
    const problems = hrOfferAcceptProblems(s);
    if (Object.keys(problems).length) throw new FormProblems(problems);
    const signature = { name: s.signature.name, method: s.signature.method, ...(s.signature.method === "drawn" ? { drawing: s.signature.drawing } : {}), signedOn: today };
    const r = await db.query(`UPDATE hr_offers SET status = 'accepted', answered_at = now(), question_open = false, signature_enc = $3 WHERE ${STILL}`, [o.id, sha256(s.token), encJson(signature)]);
    if (!r.rowCount) throw new HttpError(409, "changed", BAD_LINK);
    await recordAudit(db, { action: "hr.offer_accept", outcome: "success", businessId: o.business_id, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { signature: s.signature.method } });
    await tellOwners(o, "accepted");
    return { signature };
  });

  app.post("/api/offer/decline", limit(10), async (req) => {
    const s = tokenOnly.extend({ reason: text(2000) }).parse(req.body);
    const { o } = await openLink(s.token);
    if (o.status !== "sent") throw new HttpError(409, "already_answered", "You've already answered this offer.");
    await tx(async (q) => {
      const r = await q.query(`UPDATE hr_offers SET status = 'declined', answered_at = now(), question_open = false WHERE ${STILL}`, [o.id, sha256(s.token)]);
      if (!r.rowCount) throw new HttpError(409, "changed", BAD_LINK);
      if (s.reason) await addMessage(q, o.business_id, o.id, true, s.reason);
    });
    await recordAudit(db, { action: "hr.offer_decline", outcome: "success", businessId: o.business_id, resourceType: "hr_offer", resourceId: o.id, ip: req.ip, metadata: { reason: !!s.reason } });
    await tellOwners(o, "declined");
    return { ok: true };
  });

  app.post("/api/offer/ask", limit(5), async (req) => {
    const s = tokenOnly.extend({ message: z.string().trim().min(1, "Type your question.").max(2000) }).parse(req.body);
    const { o } = await openLink(s.token);
    if (o.status !== "sent") throw new HttpError(409, "already_answered", "You've already answered this offer.");
    if (Number((await db.query("SELECT count(*) AS n FROM hr_offer_messages WHERE offer_id = $1 AND from_them", [o.id])).rows[0].n) >= MAX_QUESTIONS) throw new HttpError(400, "too_many", "That's a lot of questions for one page. Please contact the business.");
    await tx(async (q) => {
      const r = await q.query(`UPDATE hr_offers SET question_open = true WHERE ${STILL}`, [o.id, sha256(s.token)]);
      if (!r.rowCount) throw new HttpError(409, "changed", BAD_LINK);
      await addMessage(q, o.business_id, o.id, true, s.message);
    });
    await recordAudit(db, { action: "hr.offer_ask", outcome: "success", businessId: o.business_id, resourceType: "hr_offer", resourceId: o.id, ip: req.ip });
    await tellOwners(o, "question");
    return { ok: true };
  });
}
