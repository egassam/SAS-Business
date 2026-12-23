import { portalHtml, portalText } from "./portal-link.js";
import { randomUUID } from "node:crypto";
import { personalize, redactPhi, utcToZoned, type CampaignAudience } from "@sas/core";
import { visibleSql } from "./client-access.js";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailErrorText, mailSettings, type MailSettings, sendClientMail } from "./email.js";
import { takeLease } from "./jobs.js";

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface CampaignContent {
  business: string;
  brandColor: string | null;
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
  address: string;
  replyTo: string;
}

/**
 * One person's copy of a campaign email: their first name filled in, the business's
 * mailing address, and how to stop these emails (reply "unsubscribe").
 */
export function campaignEmail(c: CampaignContent, name: string, portalLink?: string | null): { subject: string; text: string; html: string } {
  const p = (s: string) => personalize(s, { name, business: c.business });
  const subject = p(c.subject);
  const body = p(c.body);
  const stop = `You're getting this because you're a customer of ${c.business}. Don't want these emails? Reply with the word "unsubscribe" and we'll take you off the list.`;
  const text = [body, ...(c.buttonText && c.buttonUrl ? ["", `${p(c.buttonText)}: ${c.buttonUrl}`] : []), ...(portalLink ? ["", portalText(portalLink)] : []), "", c.business, c.address, "", stop].join("\n");
  const color = c.brandColor && /^#[0-9a-f]{6}$/i.test(c.brandColor) ? c.brandColor : "#1d4ed8";
  const paras = body
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 16px;line-height:1.5">${esc(para).replace(/\n/g, "<br>")}</p>`)
    .join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:600px;margin:0 auto">
<div style="background:${color};color:#ffffff;padding:16px 20px;border-radius:8px 8px 0 0;font-weight:bold;font-size:18px">${esc(c.business)}</div>
<div style="padding:20px;border:1px solid #e5e7eb;border-top:0;border-radius:0 0 8px 8px">
${paras}
${c.buttonText && c.buttonUrl ? `<p style="margin:8px 0 16px"><a href="${esc(c.buttonUrl)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:24px">${esc(p(c.buttonText))}</a></p>` : ""}
${portalLink ? portalHtml(portalLink, esc) : ""}
</div>
<p style="color:#4b5563;font-size:13px;line-height:1.5;margin:16px 4px">${esc(c.business)}${c.address ? `<br>${esc(c.address).replace(/\n/g, "<br>")}` : ""}</p>
<p style="color:#4b5563;font-size:13px;line-height:1.5;margin:0 4px 16px">${esc(stop)}</p>
</div>`;
  return { subject, text, html };
}

/** Headers that let email apps show an "Unsubscribe" button (it emails the business). */
export function unsubscribeHeaders(replyTo: string): Record<string, string> {
  return { "List-Unsubscribe": `<mailto:${replyTo}?subject=unsubscribe>` };
}

export async function campaignContent(db: Pick<Db, "query">, crypto: FieldCrypto, campaignId: string, settings: MailSettings): Promise<CampaignContent & { businessId: string }> {
  const r = (
    await db.query(
      `SELECT c.business_id, c.subject_enc, c.body_enc, c.button_text_enc, c.button_url, b.name, b.display_name, b.brand_color, b.marketing_address_enc
         FROM campaigns c JOIN businesses b ON b.id = c.business_id WHERE c.id = $1`,
      [campaignId],
    )
  ).rows[0]!;
  return {
    businessId: r.business_id,
    business: r.display_name || r.name,
    brandColor: r.brand_color,
    subject: crypto.decrypt(r.subject_enc),
    body: crypto.decrypt(r.body_enc),
    buttonText: r.button_text_enc ? crypto.decrypt(r.button_text_enc) : "",
    buttonUrl: r.button_url ?? "",
    address: r.marketing_address_enc ? crypto.decrypt(r.marketing_address_enc) : "",
    replyTo: settings.fromAddress,
  };
}

/** Marketing emails each client got in the last 7 days: campaigns and automatic ones together. */
export async function marketingCounts(db: Pick<Db, "query">, businessId: string): Promise<Map<string, number>> {
  const rows = (
    await db.query<{ client_id: string; n: number }>(
      `SELECT client_id, COUNT(*)::int AS n FROM (
         SELECT r.client_id FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
          WHERE c.business_id = $1 AND (r.sent_at > now() - interval '7 days' OR r.status IN ('pending','sending'))
         UNION ALL
         SELECT client_id FROM auto_email_log WHERE business_id = $1 AND status = 'sent' AND sent_at > now() - interval '7 days') x GROUP BY client_id`,
      [businessId],
    )
  ).rows;
  return new Map(rows.map((r) => [r.client_id, r.n]));
}

/** The business's limit on marketing emails per client in 7 days (null: none). */
export const marketingCap = async (db: Pick<Db, "query">, businessId: string): Promise<number | null> =>
  (await db.query<{ cap: number | null }>("SELECT marketing_weekly_cap AS cap FROM businesses WHERE id = $1", [businessId])).rows[0]?.cap ?? null;

export interface Audience {
  /** Who gets it. */
  ids: string[];
  /** Who would, but already got as many marketing emails this week as the business allows. */
  limited: string[];
  noEmail: number;
  saidNo: number;
}

/**
 * The customers an audience reaches, of those the sender may see. "Came in" means checked out (a sale with them),
 * since that is when a visit really happened. Buying a gift certificate online isn't coming in.
 */
export async function campaignAudience(db: Pick<Db, "query">, businessId: string, userId: string, a: CampaignAudience, days: number): Promise<Audience> {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  const since = new Date(Date.parse(`${utcToZoned(Date.now(), tz).date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const last = "(SELECT MAX(s.sale_date) FROM sales s WHERE s.client_id = c.id AND NOT EXISTS (SELECT 1 FROM online_gift_orders o WHERE o.sale_id = s.id))";
  const filter = a === "lapsed" ? `AND ${last} < $3` : a === "recent" ? `AND ${last} >= $3` : "";
  const rows = (
    await db.query<{ id: string; email: boolean; ok: boolean }>(
      `SELECT c.id, c.email_enc IS NOT NULL AS email, c.marketing_emails AS ok FROM clients c
        WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)} ${filter}`,
      a === "all" ? [businessId, userId] : [businessId, userId, since],
    )
  ).rows;
  const cap = await marketingCap(db, businessId);
  const got = cap === null ? new Map<string, number>() : await marketingCounts(db, businessId);
  const can = rows.filter((r) => r.email && r.ok).map((r) => r.id);
  const over = (id: string) => cap !== null && (got.get(id) ?? 0) >= cap;
  return { ids: can.filter((id) => !over(id)), limited: can.filter(over), noEmail: rows.filter((r) => !r.email).length, saidNo: rows.filter((r) => r.email && !r.ok).length };
}

/** Starts a campaign going out to these people; the ones past the weekly limit are on its report as skipped. False when it isn't waiting anymore. */
export async function startCampaign(db: Db, id: string, userId: string | null, a: Audience, from: "draft" | "scheduled"): Promise<boolean> {
  const q = await db.connect();
  try {
    await q.query("BEGIN");
    const r = await q.query("UPDATE campaigns SET state = 'sending', started_at = now(), sent_by = $2, problem = NULL WHERE id = $1 AND state = $3", [id, userId, from]);
    if (r.rowCount) {
      await q.query("INSERT INTO campaign_recipients (campaign_id, client_id) SELECT $1, unnest($2::uuid[])", [id, a.ids]);
      await q.query("INSERT INTO campaign_recipients (campaign_id, client_id, status, skip_reason) SELECT $1, unnest($2::uuid[]), 'skipped', 'limit'", [id, a.limited]);
    }
    await q.query("COMMIT");
    return !!r.rowCount;
  } catch (err) {
    await q.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    q.release();
  }
}

/** Scheduled campaigns whose time has come: who gets each one is chosen now, not when it was scheduled. */
async function startDueCampaigns(db: Db, crypto: FieldCrypto): Promise<void> {
  const due = (
    await db.query<{ id: string; business_id: string; sent_by: string | null; audience: CampaignAudience; audience_days: number; member: boolean }>(
      `SELECT c.id, c.business_id, c.sent_by, c.audience, c.audience_days,
              EXISTS (SELECT 1 FROM memberships m WHERE m.business_id = c.business_id AND m.user_id = c.sent_by) AS member
         FROM campaigns c JOIN businesses b ON b.id = c.business_id
        WHERE c.state = 'scheduled' AND c.scheduled_for <= now() AND b.closed_at IS NULL ORDER BY c.scheduled_for LIMIT 20`,
    )
  ).rows;
  for (const c of due) {
    try {
      if (!(await mailSettings(db, crypto, c.business_id))) {
        // Goes out once email is set up again; its page says so.
        await db.query("UPDATE campaigns SET problem = 'email_off' WHERE id = $1 AND state = 'scheduled'", [c.id]);
        continue;
      }
      // Scheduled by someone who has since left: the owner's clients, as if the owner had scheduled it.
      const by = c.member ? c.sent_by! : (await db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [c.business_id])).rows[0]?.user_id;
      if (!by) continue;
      const a = await campaignAudience(db, c.business_id, by, c.audience, c.audience_days);
      if (!(await startCampaign(db, c.id, by, a, "scheduled"))) continue;
      if (!a.ids.length) await db.query("UPDATE campaigns SET problem = 'nobody' WHERE id = $1", [c.id]);
      await recordAudit(db, { action: "campaign.send", outcome: "success", actorUserId: by, businessId: c.business_id, resourceType: "campaign", resourceId: c.id, metadata: { recipients: a.ids.length, scheduled: true } });
    } catch {
      // One campaign's problem never stops the others; it's tried again in a minute.
    }
  }
}

/**
 * Sends the next emails of campaigns that are going out, a few at a time (email
 * providers limit how fast one mailbox may send). Each person is claimed before
 * sending, so an email is never sent twice; their choice and address are checked
 * again just before. A failed email is tried up to 3 times.
 */
export async function sendCampaignBatch(db: Db, crypto: FieldCrypto, limit = 40): Promise<{ sent: number; failed: number }> {
  // One sender at a time (the background job and a "send now" can overlap): a short lease.
  const holder = `campaigns:${randomUUID()}`;
  if (!(await takeLease(db, holder, 300, "campaign-sender"))) return { sent: 0, failed: 0 };
  try {
    // Anyone left "sending" by a sender that stopped part-way is tried again.
    await db.query("UPDATE campaign_recipients SET status = 'pending' WHERE status = 'sending'");
    await startDueCampaigns(db, crypto);
    return await sendBatch(db, crypto, limit);
  } finally {
    await db.query("DELETE FROM job_leases WHERE name = 'campaign-sender' AND holder = $1", [holder]);
  }
}

async function sendBatch(db: Db, crypto: FieldCrypto, limit: number): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const campaigns = (await db.query<{ id: string; business_id: string }>("SELECT c.id, c.business_id FROM campaigns c JOIN businesses b ON b.id = c.business_id WHERE c.state = 'sending' AND b.closed_at IS NULL ORDER BY c.started_at")).rows;
  for (const camp of campaigns) {
    if (sent + failed >= limit) break;
    const settings = await mailSettings(db, crypto, camp.business_id);
    if (!settings) continue; // email was turned off; try again later
    const content = await campaignContent(db, crypto, camp.id, settings);
    const batch = (
      await db.query<{ client_id: string }>(
        `UPDATE campaign_recipients SET status = 'sending', attempts = attempts + 1
          WHERE (campaign_id, client_id) IN (
            SELECT campaign_id, client_id FROM campaign_recipients WHERE campaign_id = $1 AND status = 'pending' LIMIT $2 FOR UPDATE SKIP LOCKED)
          RETURNING client_id`,
        [camp.id, limit - sent - failed],
      )
    ).rows;
    for (const { client_id } of batch) {
      const cl = (await db.query("SELECT name_enc, email_enc, marketing_emails FROM clients WHERE id = $1", [client_id])).rows[0];
      if (!cl || !cl.email_enc || !cl.marketing_emails) {
        await db.query("UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'said_no' WHERE campaign_id = $1 AND client_id = $2", [camp.id, client_id]);
        continue;
      }
      const msg = campaignEmail(content, crypto.decrypt(cl.name_enc));
      try {
        await sendClientMail(settings, crypto.decrypt(cl.email_enc), msg.subject, msg.text, msg.html, [], unsubscribeHeaders(content.replyTo));
        await db.query("UPDATE campaign_recipients SET status = 'sent', sent_at = now(), error = NULL WHERE campaign_id = $1 AND client_id = $2", [camp.id, client_id]);
        sent++;
      } catch (err) {
        const error = mailErrorText(err).slice(0, 400);
        await db.query("UPDATE campaign_recipients SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END, error = $3 WHERE campaign_id = $1 AND client_id = $2", [
          camp.id, client_id, error,
        ]);
        failed++;
      }
    }
    // Finished when nobody is waiting or being sent to.
    await db.query(
      `UPDATE campaigns SET state = 'sent', finished_at = now() WHERE id = $1 AND state = 'sending'
         AND NOT EXISTS (SELECT 1 FROM campaign_recipients WHERE campaign_id = $1 AND status IN ('pending','sending'))`,
      [camp.id],
    );
  }
  return { sent, failed };
}
