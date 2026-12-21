import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AUTO_EMAIL_INFO, CAMPAIGN_LIMITS, campaignProblem, can, reviewRequestBlocked, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { autoEmailSettings, isAutoEmailKind } from "../auto-emails.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import { loadHistories } from "../retention-data.js";
import { reviewFacts } from "../review-requests.js";
import { campaignEmail, unsubscribeHeaders } from "../campaigns.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendClientMail } from "../email.js";

/**
 * Automatic emails ("we miss you", first-visit thank-you, birthday): settings, a test
 * copy, and how many went out. For the owner, admins and managers (marketing:write).
 */
export async function registerAutoEmails(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function member(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "marketing:write")) throw new HttpError(403, "forbidden", "Only the owner, admins and managers can change automatic emails.");
    return m;
  }
  const kindParam = (k: string) => {
    if (!isAutoEmailKind(k)) throw new HttpError(404, "not_found");
    return k;
  };

  app.get<{ Params: { id: string } }>("/api/businesses/:id/auto-emails", async (req) => {
    const m = await member(req, req.params.id);
    const counts = (
      await db.query<{ kind: string; status: string; n: number }>(
        "SELECT kind, status, COUNT(*)::int AS n FROM auto_email_log WHERE business_id = $1 AND created_at > now() - interval '30 days' GROUP BY kind, status",
        [m.businessId],
      )
    ).rows;
    const settings = await autoEmailSettings(db, crypto, m.businessId);
    return {
      emails: settings.map((s) => ({
        ...s,
        sentLast30Days: counts.find((c) => c.kind === s.kind && c.status === "sent")?.n ?? 0,
        failedLast30Days: counts.find((c) => c.kind === s.kind && c.status === "failed")?.n ?? 0,
      })),
    };
  });

  const body = z.object({
    enabled: z.boolean(),
    days: z.number().int().min(0).max(60),
    subject: z.string().max(CAMPAIGN_LIMITS.subject),
    body: z.string().max(CAMPAIGN_LIMITS.body),
    buttonText: z.string().trim().max(CAMPAIGN_LIMITS.buttonText).default(""),
    buttonUrl: z.string().trim().max(CAMPAIGN_LIMITS.buttonUrl).default(""),
  });

  app.put<{ Params: { id: string; kind: string } }>("/api/businesses/:id/auto-emails/:kind", async (req) => {
    const m = await member(req, req.params.id);
    const kind = kindParam(req.params.kind);
    const b = body.parse(req.body);
    if (b.enabled && kind === "review" && !(b.buttonText && b.buttonUrl)) {
      throw new HttpError(400, "invalid_input", "Add your review link first (for example your Google review link).");
    }
    const problem = campaignProblem(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (!AUTO_EMAIL_INFO[kind].dayChoices.includes(b.days)) throw new HttpError(400, "invalid_input", "Choose one of the listed days.");
    if (b.enabled) {
      if (!(await mailSettings(db, crypto, m.businessId))) throw new HttpError(409, "email_not_set_up", "Set up email first: More, then Email and reminders.");
      const addr = (await db.query("SELECT marketing_address_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.marketing_address_enc;
      if (!addr) throw new HttpError(409, "address_needed", "Add your mailing address first. The law (CAN-SPAM) asks for it in every marketing email.");
    }
    await db.query(
      `INSERT INTO auto_emails (business_id, kind, enabled, days, subject_enc, body_enc, button_text_enc, button_url, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (business_id, kind) DO UPDATE SET enabled = $3, days = $4, subject_enc = $5, body_enc = $6, button_text_enc = $7, button_url = $8, updated_at = now()`,
      [m.businessId, kind, b.enabled, b.days, crypto.encrypt(b.subject), crypto.encrypt(b.body), b.buttonText ? crypto.encrypt(b.buttonText) : null, b.buttonText ? b.buttonUrl : null],
    );
    await recordAudit(db, { action: "auto_email.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "auto_email", ip: req.ip, metadata: { kind, enabled: b.enabled } });
    return { ok: true };
  });

  /** A test copy of the saved wording, to one address (usually your own). */
  app.post<{ Params: { id: string; kind: string } }>("/api/businesses/:id/auto-emails/:kind/test", async (req) => {
    const m = await member(req, req.params.id);
    const kind = kindParam(req.params.kind);
    const { to } = z.object({ to: z.email({ message: "Enter an email address like name@example.com." }).max(254) }).parse(req.body);
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    const s = (await autoEmailSettings(db, crypto, m.businessId)).find((x) => x.kind === kind)!;
    const b = (await db.query("SELECT name, display_name, brand_color, marketing_address_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const msg = campaignEmail(
      {
        business: b.display_name || b.name, brandColor: b.brand_color, subject: s.subject, body: s.body, buttonText: s.buttonText, buttonUrl: s.buttonUrl,
        address: b.marketing_address_enc ? crypto.decrypt(b.marketing_address_enc) : "", replyTo: mail.fromAddress,
      },
      "Test",
    );
    try {
      await sendClientMail(mail, to, `Test: ${msg.subject}`, msg.text, msg.html, [], unsubscribeHeaders(mail.fromAddress));
    } catch (err) {
      throw new HttpError(502, "email_failed", `The test email did not go out. ${mailErrorText(err)}`);
    }
    await recordAudit(db, { action: "auto_email.test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "auto_email", ip: req.ip, metadata: { kind } });
    return { ok: true };
  });

  // ---- Review requests on the client's page (owner, 2026-12-20) ----------------------------
  /** The client's review request state: Don't ask, when last asked, and why they can't be asked now. */
  async function reviewState(m: { businessId: string; userId: string; role: string }, clientId: string) {
    if (!z.uuid().safeParse(clientId).success) throw new HttpError(404, "not_found");
    await requireClient(db, m, clientId);
    const b = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const today = utcToZoned(Date.now(), b.timezone).date;
    const c = (
      await db.query<{ id: string; email: boolean; marketing_emails: boolean; retention_snooze_until: string | null; retention_off: boolean; review_requests_off: boolean }>(
        "SELECT id, email_enc IS NOT NULL AS email, marketing_emails, retention_snooze_until, retention_off, review_requests_off FROM clients WHERE id = $1 AND business_id = $2",
        [clientId, m.businessId],
      )
    ).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const facts = (await reviewFacts(db, m.businessId, b.timezone, today, [c], await loadHistories(db, m.businessId, b.timezone, today, [c]))).get(c.id)!;
    const setting = (await autoEmailSettings(db, crypto, m.businessId)).find((x) => x.kind === "review")!;
    const blocked =
      reviewRequestBlocked(facts) ??
      (!c.email ? "This client has no email address." : !c.marketing_emails ? "This client said no to emails about specials and news." : !setting.buttonUrl ? "Add your review link first: Customer retention, then Automatic emails, then Ask for a review." : null);
    return { c, facts, setting, today, blocked };
  }

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/review-request", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const { facts, setting, blocked } = await reviewState(m, req.params.clientId);
    await recordAudit(db, { action: "client.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { for: "review_request" } });
    return { off: facts.off, lastAsked: facts.lastAsked, autoOn: setting.enabled, blocked, canSend: can(m.role, "marketing:write") };
  });

  /** "Don't ask this client for reviews". */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/review-request", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const { off } = z.object({ off: z.boolean() }).parse(req.body);
    await reviewState(m, req.params.clientId);
    await db.query("UPDATE clients SET review_requests_off = $3 WHERE id = $2 AND business_id = $1", [m.businessId, req.params.clientId, off]);
    await recordAudit(db, { action: "client.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { fields: "review_requests_off" } });
    return { off };
  });

  /** Ask for a review now, by hand (the same wording as the automatic one). Once a day at most. */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/review-request", async (req) => {
    const m = await member(req, req.params.id);
    const { c, setting, today, blocked } = await reviewState(m, req.params.clientId);
    if (blocked) throw new HttpError(409, "cannot_ask", blocked);
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) throw new HttpError(409, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    const b = (await db.query("SELECT name, display_name, brand_color, marketing_address_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    if (!b.marketing_address_enc) throw new HttpError(409, "address_needed", "Add your mailing address first. The law (CAN-SPAM) asks for it in every marketing email.");
    const claim = (
      await db.query<{ id: string }>(
        `INSERT INTO auto_email_log (business_id, client_id, kind, occasion, status) VALUES ($1, $2, 'review', $3, 'sending')
         ON CONFLICT (client_id, kind, occasion) DO UPDATE SET status = 'sending', attempts = auto_email_log.attempts + 1 WHERE auto_email_log.status = 'failed'
         RETURNING id`,
        [m.businessId, c.id, `manual-${today}`],
      )
    ).rows[0];
    if (!claim) throw new HttpError(409, "already_asked", "This client was already asked today.");
    const who = (await db.query<{ name_enc: string; email_enc: string }>("SELECT name_enc, email_enc FROM clients WHERE id = $1", [c.id])).rows[0]!;
    try {
      const msg = campaignEmail(
        { business: b.display_name || b.name, brandColor: b.brand_color, subject: setting.subject, body: setting.body, buttonText: setting.buttonText, buttonUrl: setting.buttonUrl, address: crypto.decrypt(b.marketing_address_enc), replyTo: mail.fromAddress },
        crypto.decrypt(who.name_enc),
      );
      await sendClientMail(mail, crypto.decrypt(who.email_enc), msg.subject, msg.text, msg.html, [], unsubscribeHeaders(mail.fromAddress));
      await db.query("UPDATE auto_email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [claim.id]);
    } catch (err) {
      await db.query("UPDATE auto_email_log SET status = 'failed', error = $2 WHERE id = $1", [claim.id, mailErrorText(err).slice(0, 300)]);
      throw new HttpError(502, "email_failed", `The email did not go out. ${mailErrorText(err)}`);
    }
    await recordAudit(db, { action: "auto_email.manual", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: c.id, ip: req.ip, metadata: { kind: "review" } });
    return { ok: true, lastAsked: today };
  });
}
