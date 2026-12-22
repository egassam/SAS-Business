import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { CAMPAIGN_AUDIENCE_IDS, CAMPAIGN_DAYS, CAMPAIGN_LIMITS, campaignProblem, can, zonedToUtc, type CampaignAudience } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { campaignAudience, campaignContent, campaignEmail, sendCampaignBatch, startCampaign, unsubscribeHeaders } from "../campaigns.js";
import { requireClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendClientMail } from "../email.js";

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const body = z.object({
  subject: z.string().trim().max(CAMPAIGN_LIMITS.subject),
  body: z.string().trim().max(CAMPAIGN_LIMITS.body),
  buttonText: z.string().trim().max(CAMPAIGN_LIMITS.buttonText).default(""),
  buttonUrl: z.string().trim().max(CAMPAIGN_LIMITS.buttonUrl).default(""),
  audience: z.enum(CAMPAIGN_AUDIENCE_IDS as [string, ...string[]]),
  audienceDays: z.number().int().refine((d) => (CAMPAIGN_DAYS as readonly number[]).includes(d), "Choose how many days.").default(90),
});

/**
 * Email campaigns to the business's own customers. Needs marketing:write and client
 * details (phi:read): the owner, admins and managers. A campaign goes only to customers
 * the sender may see, who have an email address and haven't said no to marketing emails.
 * Audited with ids and counts only.
 */
export async function registerCampaigns(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = async (req: FastifyRequest, businessId: string) => {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "marketing:write") || !can(m.role, "phi:read")) throw new HttpError(403, "forbidden", "Only the owner, admins and managers can send campaigns.");
    return m;
  };
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  const audience = (businessId: string, userId: string, a: CampaignAudience, days: number) => campaignAudience(db, businessId, userId, a, days);

  const view = async (id: string, businessId: string) => {
    const c = (await db.query("SELECT * FROM campaigns WHERE id = $1 AND business_id = $2", [id, businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const counts = (
      await db.query<{ status: string; n: number }>("SELECT status, COUNT(*)::int AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY status", [id])
    ).rows.reduce<Record<string, number>>((o, r) => ({ ...o, [r.status]: r.n }), {});
    return {
      id: c.id,
      state: c.state as "draft" | "scheduled" | "sending" | "sent" | "cancelled",
      subject: crypto.decrypt(c.subject_enc),
      body: crypto.decrypt(c.body_enc),
      buttonText: dec(c.button_text_enc),
      buttonUrl: c.button_url ?? "",
      audience: c.audience as CampaignAudience,
      audienceDays: c.audience_days as number,
      createdAt: c.created_at,
      scheduledFor: c.scheduled_for,
      problem: c.problem as "email_off" | "nobody" | null,
      startedAt: c.started_at,
      finishedAt: c.finished_at,
      counts: { sent: counts.sent ?? 0, failed: counts.failed ?? 0, waiting: (counts.pending ?? 0) + (counts.sending ?? 0), skipped: counts.skipped ?? 0 },
    };
  };

  // ---- Settings: the mailing address on every campaign email ---------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/campaign-settings", async (req) => {
    const m = await member(req, req.params.id);
    const b = (await db.query("SELECT marketing_address_enc, marketing_weekly_cap, invoice_from_enc, booking_enabled, booking_slug FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const mail = await mailSettings(db, crypto, m.businessId);
    return {
      address: dec(b.marketing_address_enc),
      /** At most this many marketing emails per client in 7 days; null for no limit. */
      weeklyCap: b.marketing_weekly_cap as number | null,
      // Suggested from the invoice settings, if the address isn't set yet.
      suggestedAddress: dec(b.invoice_from_enc),
      emailReady: Boolean(mail),
      fromAddress: mail?.fromAddress ?? "",
      bookingPath: b.booking_enabled && b.booking_slug ? `/book/${b.booking_slug}` : null,
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/campaign-settings", async (req) => {
    const m = await member(req, req.params.id);
    const { address } = z.object({ address: z.string().trim().min(5, "Enter your mailing address.").max(300) }).parse(req.body);
    await db.query("UPDATE businesses SET marketing_address_enc = $2 WHERE id = $1", [m.businessId, crypto.encrypt(address)]);
    await recordAudit(db, { action: "campaign_settings.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  /** How often a client hears from the business: campaigns and automatic emails together (review idea 5). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/campaign-settings/limit", async (req) => {
    const m = await member(req, req.params.id);
    const { weeklyCap } = z.object({ weeklyCap: z.number().int().min(1).max(7).nullable() }).parse(req.body);
    await db.query("UPDATE businesses SET marketing_weekly_cap = $2 WHERE id = $1", [m.businessId, weeklyCap]);
    await recordAudit(db, { action: "campaign_settings.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { weeklyCap } });
    return { ok: true };
  });

  // ---- Who would get it ---------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { audience?: string; days?: string } }>("/api/businesses/:id/campaigns/audience", async (req) => {
    const m = await member(req, req.params.id);
    const q = z.object({ audience: z.enum(CAMPAIGN_AUDIENCE_IDS as [string, ...string[]]), days: z.coerce.number().int().refine((d) => (CAMPAIGN_DAYS as readonly number[]).includes(d)).default(90) }).parse(req.query);
    const a = await audience(m.businessId, m.userId, q.audience as CampaignAudience, q.days);
    return { count: a.ids.length, noEmail: a.noEmail, saidNo: a.saidNo, limited: a.limited.length };
  });

  // ---- Campaigns ------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/campaigns", async (req) => {
    const m = await member(req, req.params.id);
    const ids = (await db.query<{ id: string }>("SELECT id FROM campaigns WHERE business_id = $1 ORDER BY created_at DESC LIMIT 100", [m.businessId])).rows;
    return { campaigns: await Promise.all(ids.map((r) => view(r.id, m.businessId))) };
  });

  app.get<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId", async (req) => {
    const m = await member(req, req.params.id);
    return view(uuidParam(req.params.campaignId), m.businessId);
  });

  const parse = (raw: unknown) => {
    const b = body.parse(raw);
    const problem = campaignProblem(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    return b;
  };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/campaigns", async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = parse(req.body);
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO campaigns (business_id, subject_enc, body_enc, button_text_enc, button_url, audience, audience_days, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
        [m.businessId, crypto.encrypt(b.subject), crypto.encrypt(b.body), b.buttonText ? crypto.encrypt(b.buttonText) : null, b.buttonText ? b.buttonUrl : null, b.audience, b.audienceDays, m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "campaign.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    const b = parse(req.body);
    const r = await db.query(
      `UPDATE campaigns SET subject_enc = $3, body_enc = $4, button_text_enc = $5, button_url = $6, audience = $7, audience_days = $8, updated_at = now()
        WHERE id = $1 AND business_id = $2 AND state = 'draft'`,
      [id, m.businessId, crypto.encrypt(b.subject), crypto.encrypt(b.body), b.buttonText ? crypto.encrypt(b.buttonText) : null, b.buttonText ? b.buttonUrl : null, b.audience, b.audienceDays],
    );
    if (!r.rowCount) throw new HttpError(409, "not_draft", "Only drafts can be changed. Copy a sent campaign to send it again.");
    await recordAudit(db, { action: "campaign.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    const r = await db.query("DELETE FROM campaigns WHERE id = $1 AND business_id = $2 AND state = 'draft'", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(409, "not_draft", "Only drafts can be deleted.");
    await recordAudit(db, { action: "campaign.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** Sends a test copy (with "Test" before the subject) to one address, usually your own. */
  app.post<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId/test", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    const { to, name } = z.object({ to: z.email({ message: "Enter an email address like name@example.com." }).max(254), name: z.string().trim().max(120).default("") }).parse(req.body);
    await view(id, m.businessId);
    const mail = await mailSettings(db, crypto, m.businessId);
    if (!mail) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    const content = await campaignContent(db, crypto, id, mail);
    const msg = campaignEmail(content, name || "Test");
    try {
      await sendClientMail(mail, to, `Test: ${msg.subject}`, msg.text, msg.html, [], unsubscribeHeaders(content.replyTo));
    } catch (err) {
      throw new HttpError(502, "email_failed", `The test email did not go out. ${mailErrorText(err)}`);
    }
    await recordAudit(db, { action: "campaign.test", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** Sends the campaign now (chooses who gets it, then the emails go out a few at a time), or at a day and time. */
  app.post<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId/send", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    const at = z.object({ date: z.iso.date("Choose a day."), minute: z.number().int().min(0).max(1439) }).nullable().parse(req.body ?? null);
    const c = await view(id, m.businessId);
    if (c.state !== "draft") throw new HttpError(409, "not_draft", "This campaign was already sent.");
    if (!(await mailSettings(db, crypto, m.businessId))) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    const b = (await db.query("SELECT marketing_address_enc, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    if (!b.marketing_address_enc) throw new HttpError(400, "no_address", "Add your mailing address first. The law requires it on marketing emails.");
    if (at) {
      const [y, mo, d] = at.date.split("-").map(Number) as [number, number, number];
      const when = zonedToUtc(y, mo, d, Math.floor(at.minute / 60), at.minute % 60, 0, b.timezone);
      if (when < Date.now()) throw new HttpError(400, "past", "Choose a day and time that hasn't passed.");
      if (when > Date.now() + 180 * 86_400_000) throw new HttpError(400, "too_far", "Choose a day in the next 6 months.");
      const r = await db.query("UPDATE campaigns SET state = 'scheduled', scheduled_for = $3, sent_by = $2, problem = NULL WHERE id = $1 AND state = 'draft'", [id, m.userId, new Date(when)]);
      if (!r.rowCount) throw new HttpError(409, "not_draft", "This campaign was already sent.");
      await recordAudit(db, { action: "campaign.schedule", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
      return { ok: true, scheduledFor: new Date(when).toISOString() };
    }
    const a = await audience(m.businessId, m.userId, c.audience, c.audienceDays);
    if (!a.ids.length) {
      throw new HttpError(400, "no_recipients", a.limited.length ? "Everyone in this group already got as many marketing emails this week as you allow." : "Nobody in this group has an email address and wants marketing emails.");
    }
    if (!(await startCampaign(db, id, m.userId, a, "draft"))) throw new HttpError(409, "not_draft", "This campaign was already sent.");
    await recordAudit(db, { action: "campaign.send", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip, metadata: { recipients: a.ids.length } });
    // Start right away; the background job carries on with the rest.
    void sendCampaignBatch(db, crypto).catch(() => undefined);
    return { ok: true, recipients: a.ids.length };
  });

  /** Stops a campaign that is still going out (whoever hasn't been sent to yet won't be); a scheduled one becomes a draft again. */
  app.post<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId/cancel", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    const back = await db.query("UPDATE campaigns SET state = 'draft', scheduled_for = NULL, problem = NULL WHERE id = $1 AND business_id = $2 AND state = 'scheduled'", [id, m.businessId]);
    if (!back.rowCount) {
      const r = await db.query("UPDATE campaigns SET state = 'cancelled', finished_at = now() WHERE id = $1 AND business_id = $2 AND state = 'sending'", [id, m.businessId]);
      if (!r.rowCount) throw new HttpError(409, "not_sending", "This campaign isn't going out right now.");
      await db.query("UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'stopped' WHERE campaign_id = $1 AND status = 'pending'", [id]);
    }
    await recordAudit(db, { action: back.rowCount ? "campaign.unschedule" : "campaign.cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** The sent report: who it went to and when, who it didn't reach and why. Only clients the viewer may see. */
  app.get<{ Params: { id: string; campaignId: string } }>("/api/businesses/:id/campaigns/:campaignId/recipients", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.campaignId);
    await view(id, m.businessId);
    const rows = (
      await db.query<{ client_id: string; name_enc: string; status: string; skip_reason: string | null; error: string | null; sent_at: Date | null }>(
        `SELECT r.client_id, c.name_enc, r.status, r.skip_reason, r.error, r.sent_at FROM campaign_recipients r JOIN clients c ON c.id = r.client_id
          WHERE r.campaign_id = $1 AND ${visibleSql("c", 2)}`,
        [id, m.userId],
      )
    ).rows;
    const people = rows
      .map((r) => ({ clientId: r.client_id, name: crypto.decrypt(r.name_enc), status: r.status === "pending" ? "sending" : r.status, reason: r.status === "failed" ? (r.error ?? "") : r.skip_reason, sentAt: r.sent_at ? new Date(r.sent_at).toISOString() : null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    await recordAudit(db, { action: "campaign.report_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "campaign", resourceId: id, ip: req.ip, metadata: { count: people.length } });
    return { people };
  });

  /** A customer's choice about marketing emails (for example after they reply "unsubscribe"). */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/marketing", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await requireClient(db, m, req.params.clientId);
    await db.query("UPDATE clients SET marketing_emails = $3 WHERE id = $2 AND business_id = $1", [m.businessId, req.params.clientId, enabled]);
    await recordAudit(db, { action: "client.marketing_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { enabled } });
    return { enabled };
  });
}
