import { portalHtml, portalText } from "./portal-link.js";
import { randomUUID } from "node:crypto";
import { personalize, redactPhi } from "@sas/core";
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
        await db.query("UPDATE campaign_recipients SET status = 'skipped' WHERE campaign_id = $1 AND client_id = $2", [camp.id, client_id]);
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
