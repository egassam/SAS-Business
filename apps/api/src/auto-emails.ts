import { randomUUID } from "node:crypto";
import { AUTO_EMAIL_KINDS, VISIT_WORD, autoEmailDefaults, autoEmailDue, reviewRequestDue, utcToZoned, type AutoEmailKind, type AutoEmailSetting } from "@sas/core";
import { campaignEmail, marketingCap, marketingCounts, unsubscribeHeaders } from "./campaigns.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailErrorText, mailSettings, sendClientMail } from "./email.js";
import { takeLease } from "./jobs.js";
import { portalUrl } from "./portal-link.js";
import { loadHistories } from "./retention-data.js";
import { pageReviewUrl, reviewFacts } from "./review-requests.js";

/** Emails go out in the business's daytime only. */
const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 20;

/** A business's automatic email settings: saved ones, or the ready-written wording (off). */
export async function autoEmailSettings(db: Pick<Db, "query">, crypto: FieldCrypto, businessId: string): Promise<AutoEmailSetting[]> {
  const b = (await db.query<{ name: string; display_name: string | null; template_id: string }>("SELECT name, display_name, template_id FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  const rows = (await db.query("SELECT * FROM auto_emails WHERE business_id = $1", [businessId])).rows;
  // The review request's button goes to the business's review link (Business page) until another is saved.
  const reviewUrl = rows.some((x) => x.kind === "review") ? "" : await pageReviewUrl(db, businessId);
  return AUTO_EMAIL_KINDS.map((kind) => {
    const r = rows.find((x) => x.kind === kind);
    if (!r) return { ...autoEmailDefaults(kind, b.display_name || b.name, VISIT_WORD[b.template_id] ?? "visit"), enabled: false, buttonUrl: kind === "review" ? reviewUrl : "" };
    return {
      kind,
      enabled: r.enabled,
      days: r.days,
      subject: crypto.decrypt(r.subject_enc),
      body: crypto.decrypt(r.body_enc),
      buttonText: r.button_text_enc ? crypto.decrypt(r.button_text_enc) : "",
      buttonUrl: r.button_url ?? "",
    };
  });
}

/**
 * Sends the automatic emails that are due: "we miss you", the first-visit thank-you and
 * birthdays. Only to clients with an email who haven't said no to specials and news, from
 * the business's own mailbox, with its mailing address and how to unsubscribe. Each
 * client gets each email once per occasion (claimed before sending); a failure is tried
 * up to 3 times. No health details are in any email.
 */
export async function sendAutoEmails(db: Db, crypto: FieldCrypto, now = Date.now(), limit = 40, publicUrl?: string): Promise<{ sent: number; failed: number }> {
  const holder = `auto-emails:${randomUUID()}`;
  if (!(await takeLease(db, holder, 300, "auto-email-sender"))) return { sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  try {
    // Anything left "sending" by a sender that stopped part-way can be tried again.
    await db.query("UPDATE auto_email_log SET status = 'failed', error = 'Stopped before it was sent.' WHERE status = 'sending'");
    const businesses = (
      await db.query<{ id: string; timezone: string; name: string; display_name: string | null; brand_color: string | null; marketing_address_enc: string | null }>(
        `SELECT b.id, b.timezone, b.name, b.display_name, b.brand_color, b.marketing_address_enc FROM businesses b
          WHERE b.closed_at IS NULL AND b.marketing_address_enc IS NOT NULL AND EXISTS (SELECT 1 FROM auto_emails a WHERE a.business_id = b.id AND a.enabled)`,
      )
    ).rows;
    for (const b of businesses) {
      if (sent + failed >= limit) break;
      try {
        const local = utcToZoned(now, b.timezone);
        const hour = Math.floor(local.minute / 60);
        if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) continue;
        const settings = await mailSettings(db, crypto, b.id);
        if (!settings) continue;
        const on = (await autoEmailSettings(db, crypto, b.id)).filter((s) => s.enabled);
        const clients = (
          await db.query<{ id: string; name_enc: string; email_enc: string; birthday_enc: string | null; retention_snooze_until: string | null; retention_off: boolean; review_requests_off: boolean }>(
            `SELECT id, name_enc, email_enc, birthday_enc, retention_snooze_until, retention_off, review_requests_off FROM clients
              WHERE business_id = $1 AND archived_at IS NULL AND email_enc IS NOT NULL AND marketing_emails`,
            [b.id],
          )
        ).rows;
        if (!clients.length) continue;
        const histories = await loadHistories(db, b.id, b.timezone, local.date, clients);
        // Review requests (owner, 2026-12-20) need more than visits: no-shows, money owed, Don't ask, when last asked.
        const facts = on.some((s) => s.kind === "review") ? await reviewFacts(db, b.id, b.timezone, local.date, clients, histories) : null;
        const address = crypto.decrypt(b.marketing_address_enc!);
        // The first-visit thank-you links the client portal when it is on (owner, 2026-12-13).
        const portalLink = on.some((s) => s.kind === "first_visit") ? await portalUrl(db, b.id, publicUrl).catch(() => null) : null;
        // A client thanked for their first visit in this run isn't asked for a review in the same run.
        const thanked = new Set<string>();
        // At most so many marketing emails a week for each client (review idea 5). A birthday email can't wait, so it always goes.
        const cap = await marketingCap(db, b.id);
        const got = cap === null ? new Map<string, number>() : await marketingCounts(db, b.id);
        for (const c of clients) {
          for (const s of on) {
            if (sent + failed >= limit) break;
            let birthday: string | null = null;
            if (s.kind === "birthday") {
              if (!c.birthday_enc) continue;
              birthday = crypto.decrypt(c.birthday_enc);
            }
            const occasion = s.kind === "review" ? (s.buttonUrl ? reviewRequestDue(facts!.get(c.id)!, local.date) : null) : autoEmailDue(s.kind, s.days, { ...histories.get(c.id)!, birthday }, local.date);
            if (!occasion || (s.kind === "review" && thanked.has(c.id))) continue;
            if (cap !== null && s.kind !== "birthday" && (got.get(c.id) ?? 0) >= cap) continue; // tried again tomorrow
            if (s.kind === "first_visit") thanked.add(c.id);
            const claim = (
              await db.query<{ id: string }>(
                `INSERT INTO auto_email_log (business_id, client_id, kind, occasion, status) VALUES ($1, $2, $3, $4, 'sending')
                 ON CONFLICT (client_id, kind, occasion) DO UPDATE SET status = 'sending', attempts = auto_email_log.attempts + 1
                   WHERE auto_email_log.status = 'failed' AND auto_email_log.attempts < 3
                 RETURNING id`,
                [b.id, c.id, s.kind, occasion],
              )
            ).rows[0];
            if (!claim) continue; // already sent, being sent, or given up
            try {
              const msg = campaignEmail(
                { business: b.display_name || b.name, brandColor: b.brand_color, subject: s.subject, body: s.body, buttonText: s.buttonText, buttonUrl: s.buttonUrl, address, replyTo: settings.fromAddress },
                crypto.decrypt(c.name_enc),
                s.kind === "first_visit" ? portalLink : null,
              );
              await sendClientMail(settings, crypto.decrypt(c.email_enc), msg.subject, msg.text, msg.html, [], unsubscribeHeaders(settings.fromAddress));
              await db.query("UPDATE auto_email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [claim.id]);
              got.set(c.id, (got.get(c.id) ?? 0) + 1);
              sent++;
            } catch (err) {
              await db.query("UPDATE auto_email_log SET status = 'failed', error = $2 WHERE id = $1", [claim.id, mailErrorText(err).slice(0, 300)]);
              failed++;
            }
          }
        }
      } catch {
        failed++; // one business's problem never stops the others
      }
    }
  } finally {
    await db.query("DELETE FROM job_leases WHERE name = 'auto-email-sender' AND holder = $1", [holder]);
  }
  return { sent, failed };
}

export const isAutoEmailKind = (k: string): k is AutoEmailKind => (AUTO_EMAIL_KINDS as readonly string[]).includes(k);
