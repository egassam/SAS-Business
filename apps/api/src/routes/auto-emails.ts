import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AUTO_EMAIL_INFO, CAMPAIGN_LIMITS, campaignProblem, can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { autoEmailSettings, isAutoEmailKind } from "../auto-emails.js";
import { HttpError, requireMembership } from "../auth.js";
import { campaignEmail, unsubscribeHeaders } from "../campaigns.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendMail } from "../email.js";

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
      await sendMail(mail, to, `Test: ${msg.subject}`, msg.text, msg.html, [], unsubscribeHeaders(mail.fromAddress));
    } catch (err) {
      throw new HttpError(502, "email_failed", `The test email did not go out. ${mailErrorText(err)}`);
    }
    await recordAudit(db, { action: "auto_email.test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "auto_email", ip: req.ip, metadata: { kind } });
    return { ok: true };
  });
}
