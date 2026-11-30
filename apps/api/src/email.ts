import nodemailer from "nodemailer";
import { fromDay, occurrenceDays, redactPhi, toDay, utcToZoned, zonedToUtc, formatMinute, type Recurrence } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { emailFormsLink } from "./intake-links.js";
import { mayOccurOnOrAfter } from "./appointment-range.js";

/**
 * Sends email through the business's own mailbox (SMTP). Messages carry only
 * the business name, the date and time, and how to reach the business: never
 * the service, notes or anything about health.
 */

export interface MailSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName: string;
  fromAddress: string;
}

export async function mailSettings(db: Db, crypto: FieldCrypto, businessId: string): Promise<MailSettings | null> {
  const b = (
    await db.query(
      "SELECT smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, email_from_name, email_from_address, name, display_name FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  if (!b?.smtp_host || !b.smtp_port || !b.email_from_address) return null;
  return {
    host: b.smtp_host,
    port: b.smtp_port,
    secure: b.smtp_secure,
    user: b.smtp_user ?? "",
    pass: b.smtp_pass_enc ? crypto.decrypt(b.smtp_pass_enc) : "",
    fromName: b.email_from_name || b.display_name || b.name,
    fromAddress: b.email_from_address,
  };
}

export async function sendMail(s: MailSettings, to: string, subject: string, text: string, html: string): Promise<void> {
  const transport = nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    ...(s.user ? { auth: { user: s.user, pass: s.pass } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 20_000,
    // Plain connections are only allowed to this computer (for testing); everything else must use TLS.
    requireTLS: !s.secure && !["localhost", "127.0.0.1"].includes(s.host),
    tls: { rejectUnauthorized: !["localhost", "127.0.0.1"].includes(s.host) },
  });
  try {
    await transport.sendMail({ from: { name: s.fromName, address: s.fromAddress }, to, subject, text, html });
  } finally {
    transport.close();
  }
}

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function longDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${date}T00:00:00Z`));
}

/** The words of an appointment email. Deliberately general: no service or health details. */
export function appointmentEmail(
  kind: "reminder" | "confirmation",
  v: { clientName: string; business: string; date: string; minute: number; phone?: string | null; formsLink?: string | null },
) {
  const when = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  const first = v.clientName.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const subject = kind === "reminder" ? `Reminder: your appointment on ${longDate(v.date)}` : `Your appointment is booked for ${longDate(v.date)}`;
  const lead = kind === "reminder" ? "This is a reminder of your appointment with" : "Thank you for booking. Your appointment with";
  const tail = kind === "reminder" ? "is" : "is confirmed for";
  const contact = v.phone ? `If you need to change it, please call ${v.phone} or reply to this email.` : "If you need to change it, please reply to this email.";
  // When the client still needs forms: a private link (works once). Wording stays general.
  const forms = v.formsLink ? `Before your visit, please fill in your forms (about 5 minutes):\n${v.formsLink}\n\n` : "";
  const formsHtml = v.formsLink ? `<p>Before your visit, please fill in your forms (about 5 minutes): <a href="${esc(v.formsLink)}">Fill in my forms</a></p>` : "";
  const text = `Hi ${first},\n\n${lead} ${v.business} ${tail} ${when}.\n\n${forms}${contact}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>${esc(lead)} <strong>${esc(v.business)}</strong> ${esc(tail)} <strong>${esc(when)}</strong>.</p>${formsHtml}<p>${esc(contact)}</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * Sends reminders that are due. A visit is due when it starts within the
 * business's reminder window (for example 24 hours) and has not been reminded.
 * Works for repeating series too, because visits are expanded from their rules.
 */
export async function sendDueReminders(db: Db, crypto: FieldCrypto, now = Date.now(), opts: { publicUrl?: string } = {}): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const businesses = (
    await db.query<{ id: string; timezone: string; reminder_hours: number; name: string; display_name: string | null; contact_phone: string | null }>(
      "SELECT id, timezone, reminder_hours, name, display_name, contact_phone FROM businesses WHERE reminders_enabled AND smtp_host IS NOT NULL",
    )
  ).rows;
  for (const b of businesses) {
    const settings = await mailSettings(db, crypto, b.id);
    if (!settings) continue;
    const today = toDay(utcToZoned(now, b.timezone).date);
    const appts = (
      await db.query<{
        id: string; client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[];
        name_enc: string; email_enc: string | null; email_reminders: boolean;
      }>(
        `SELECT a.id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, c.name_enc, c.email_enc, c.email_reminders
           FROM appointments a JOIN clients c ON c.id = a.client_id
          WHERE a.business_id = $1 AND a.cancelled_at IS NULL AND c.email_enc IS NOT NULL AND c.email_reminders AND a.start_date <= $2
            AND ${mayOccurOnOrAfter("a", 3)}`,
        [b.id, fromDay(today + 4), fromDay(today - 1)],
      )
    ).rows;
    for (const a of appts) {
      const schedule = { startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates };
      for (const day of occurrenceDays(schedule, today, today + 4)) {
        const date = fromDay(day);
        const [y, m, d] = date.split("-").map(Number) as [number, number, number];
        const startsAt = zonedToUtc(y, m, d, Math.floor(a.start_minute / 60), a.start_minute % 60, 0, b.timezone);
        if (startsAt <= now || startsAt - now > b.reminder_hours * 3_600_000) continue;
        // Claim the reminder first, so two runs can never send it twice.
        const claim = await db.query<{ id: string; attempts: number }>(
          `INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts)
           VALUES ($1, 'reminder', $2, $3, $4, 'sending', 1)
           ON CONFLICT (appointment_id, visit_date) WHERE kind = 'reminder'
           DO UPDATE SET status = 'sending', attempts = email_log.attempts + 1
             WHERE email_log.status = 'failed' AND email_log.attempts < 3
           RETURNING id, attempts`,
          [b.id, a.client_id, a.id, date],
        );
        const row = claim.rows[0];
        if (!row) continue; // already sent, being sent, or given up
        // The forms link, if the client still needs forms (the reminder goes out either way).
        const formsLink = await emailFormsLink(db, { businessId: b.id, clientId: a.client_id, visitDate: date, source: "reminder", publicUrl: opts.publicUrl }).catch(() => null);
        const message = appointmentEmail("reminder", {
          formsLink,
          clientName: crypto.decrypt(a.name_enc),
          business: b.display_name || b.name,
          date,
          minute: a.start_minute,
          phone: b.contact_phone,
        });
        try {
          await sendMail(settings, crypto.decrypt(a.email_enc!), message.subject, message.text, message.html);
          await db.query("UPDATE email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [row.id]);
          sent++;
        } catch (err) {
          await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [row.id, redactPhi(String((err as Error).message ?? err)).text.slice(0, 300)]);
          failed++;
        }
      }
    }
  }
  return { sent, failed };
}
