import { greeting, parentNameSql } from "./family.js";
import { visitWhere } from "./addresses.js";
import { businessAddress, calendarNote, emailCalendarFile, visitUid } from "./visit-calendar.js";
import nodemailer from "nodemailer";
import { formatCents, fromDay, occurrenceDays, redactPhi, reminderText, toDay, usPhoneE164, utcToZoned, zonedToUtc, formatMinute, textParts, type Recurrence, phoneVerb } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { emailFormsLink } from "./intake-links.js";
import { emailChangeLink } from "./visit-links.js";
import { cancelPolicyFor } from "./cancel-policy.js";
import { mayOccurOnOrAfter } from "./appointment-range.js";
import { noteService } from "./service-health.js";
import { recordAudit } from "./audit.js";
import { OptedOutError, textErrorText, type SmsSender } from "./sms.js";
import { textingNow } from "./texting.js";
import { portalHtml, portalText, portalUrl } from "./portal-link.js";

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
  /** False when nobody reads replies to fromAddress (a send-only address). */
  repliesRead?: boolean;
  /** The business's address (the business page's, else the marketing one), at the foot of every client email. */
  address?: string;
  /** Told whether each email went (review idea 21): the server not answering, or refusing the sign-in, not one bad address. */
  answered?: (ok: boolean) => void;
}

export async function mailSettings(db: Db, crypto: FieldCrypto, businessId: string): Promise<MailSettings | null> {
  const b = (
    await db.query(
      "SELECT smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, email_from_name, email_from_address, email_replies_read, name, display_name, plan_status, page, marketing_address_enc FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  // The practice business never sends email.
  if (!b?.smtp_host || !b.smtp_port || !b.email_from_address || b.plan_status === "practice") return null;
  return {
    host: b.smtp_host,
    port: b.smtp_port,
    secure: b.smtp_secure,
    user: b.smtp_user ?? "",
    pass: b.smtp_pass_enc ? crypto.decrypt(b.smtp_pass_enc) : "",
    fromName: b.email_from_name || b.display_name || b.name,
    fromAddress: b.email_from_address,
    repliesRead: b.email_replies_read,
    address: (typeof b.page?.address === "string" && b.page.address.trim()) || (b.marketing_address_enc ? crypto.decrypt(b.marketing_address_enc).trim() : "") || undefined,
    answered: (ok) => void noteService(db, "email", businessId, ok).catch(() => undefined),
  };
}

export async function sendMail(
  s: MailSettings,
  to: string,
  subject: string,
  text: string,
  html: string,
  attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [],
  headers: Record<string, string> = {},
): Promise<void> {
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
    await transport.sendMail({ from: { name: s.fromName, address: s.fromAddress }, to, subject, text, html, ...(attachments.length ? { attachments } : {}), ...(Object.keys(headers).length ? { headers } : {}) });
    s.answered?.(true);
  } catch (err) {
    const e = err as { code?: string; responseCode?: number };
    if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ENOTFOUND", "ECONNREFUSED", "EDNS", "EAUTH"].includes(e.code ?? "") || e.responseCode === 535) s.answered?.(false);
    throw err;
  } finally {
    transport.close();
  }
}

/**
 * The business's name and address at the foot of an email to a client (owner, 2026-12-21: "Please put [the
 * address] into all emails to clients"). Left off when the email already shows the address (marketing emails).
 */
export function withAddress(s: MailSettings, text: string, html: string): { text: string; html: string } {
  const address = s.address?.trim();
  if (!address || text.includes(address)) return { text, html };
  const lines = address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const foot = `<p style="color:#4b5563;font-size:13px;line-height:1.5">${esc(s.fromName)}<br>${lines.map(esc).join("<br>")}</p>`;
  return {
    text: `${text}\n\n${s.fromName}\n${lines.join("\n")}`,
    html: html.includes("</body>") ? html.replace("</body>", `${foot}</body>`) : `${html}${foot}`,
  };
}

/** An email to a client: the same as sendMail, with the business's address at the foot. */
export async function sendClientMail(
  s: MailSettings,
  to: string,
  subject: string,
  text: string,
  html: string,
  attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [],
  headers: Record<string, string> = {},
): Promise<void> {
  const body = withAddress(s, text, html);
  await sendMail(s, to, subject, body.text, body.html, attachments, headers);
}

/**
 * What went wrong sending an email, in plain words with what to do. Common problems
 * (an untrusted certificate, a wrong password, an unreachable server) are explained;
 * anything else keeps the provider's message (with health details removed).
 */
export function mailErrorText(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  const code = e?.code ?? "";
  const msg = String(e?.message ?? err ?? "");
  if (/SELF_SIGNED|CERT_|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ALTNAME/i.test(code) || /self[- ]signed|certificate/i.test(msg)) {
    return "The email server's security certificate couldn't be trusted, so nothing was sent. This usually means antivirus software on this computer (for example Avast, AVG, Norton or McAfee) is checking outgoing email. Turn off its outgoing email scanning (often called Mail Shield or Email protection), or try on another network.";
  }
  if (code === "EAUTH" || e?.responseCode === 535 || /auth|username and password|invalid login/i.test(msg)) {
    return "Your email provider didn't accept the sign-in. Check the email address and the app password in More, Email and reminders.";
  }
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "ENOTFOUND", "ECONNREFUSED", "EDNS"].includes(code) || /timeout|ENOTFOUND|ECONNREFUSED/i.test(msg)) {
    return "Couldn't reach the email server. Check the outgoing mail server and port in More, Email and reminders, and that this computer is online.";
  }
  return `The email could not be sent (${redactPhi(msg).text.slice(0, 160)}).`;
}

const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function longDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * Whether client emails may say "reply to this email": not from a no-reply address, and not when the
 * business says nobody reads replies to its address (a send-only address such as info@ without a mailbox).
 */
export function acceptsReplies(s: Pick<MailSettings, "fromAddress" | "repliesRead">): boolean {
  return s.repliesRead !== false && !/^(no-?reply|do-?not-?reply)@/i.test(s.fromAddress.trim());
}

/** The words of an appointment email. Deliberately general: no service or health details. */
export function appointmentEmail(
  kind: "reminder" | "confirmation" | "moved" | "cancelled",
  v: { clientName: string; /** The student, when the email goes to their parent. */ forName?: string; business: string; date: string; minute: number; phone?: string | null; phoneVia?: string | null; formsLink?: string | null; changeLink?: string | null; canReply?: boolean; policy?: string[]; surcharge?: string | null; portalLink?: string | null; /** Where the job is, when the business comes to the client. */ where?: string | null; /** Moved: the visit's new length in minutes, when that changed. */ newLength?: number | null; /** Reminder: the client's other visits that day, in the same email. */ also?: Array<{ minute: number; changeLink: string | null; where?: string | null }> },
) {
  const when = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  const first = v.clientName.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const [whose, Whose] = v.forName ? [`${v.forName}'s`, `${v.forName}'s`] : ["your", "Your"];
  const subject = {
    reminder: `Reminder: your ${v.also?.length ? "appointments" : "appointment"} on ${longDate(v.date)}`,
    confirmation: `Your appointment is booked for ${longDate(v.date)}`,
    moved: `Your appointment is now on ${longDate(v.date)}`,
    cancelled: `Your appointment on ${longDate(v.date)} is cancelled`,
  }[kind];
  const [lead, tail] = {
    reminder: [`This is a reminder of ${whose} appointment with`, "on"],
    confirmation: [`Thank you for booking. ${Whose} appointment with`, "is confirmed for"],
    moved: [`${Whose} appointment with`, "is now on"],
    cancelled: [`${Whose} appointment with`, "is cancelled. It was on"],
  }[kind] as [string, string];
  // The private link to cancel or change the visit (until 24 hours before); after that, call or reply.
  // "Reply to this email" only when replies reach the business (not from a no-reply address).
  const replies = v.canReply ?? true;
  const ways = (p: (s: string) => string) =>
    v.phone ? (replies ? `${phoneVerb(v.phoneVia)} ${p(v.phone)} or reply to this email` : `${phoneVerb(v.phoneVia)} ${p(v.phone)}`) : replies ? "reply to this email" : `contact ${p(v.business)}`;
  const plain = (s: string) => s;
  const contact =
    kind === "cancelled"
      ? `To book again, please ${ways(plain)}.`
      : v.changeLink
        ? `Need to cancel or change the time? You can do it here until 24 hours before your appointment:\n${v.changeLink}\n\nAfter that, please ${ways(plain)}.`
        : `If you need to change it, please ${ways(plain)}.`;
  const contactHtml =
    kind !== "cancelled" && v.changeLink
      ? `<p>Need to cancel or change the time? You can do it until 24 hours before your appointment: <a href="${esc(v.changeLink)}">Cancel or change my appointment</a></p><p>After that, please ${ways(esc)}.</p>`
      : `<p>${esc(contact)}</p>`;
  // Another visit the same day (one email for the day, review idea 5), each with its own link.
  const also = kind === "reminder" ? (v.also ?? []) : [];
  const where = kind !== "cancelled" && v.where ? v.where : "";
  const whereText = where ? `Where: ${where}\n\n` : "";
  const whereHtml = where ? `<p><strong>Where:</strong> ${esc(where)}</p>` : "";
  const alsoText = also.map((x) => `You also have an appointment that day at ${formatMinute(x.minute)}${x.where ? ` (${x.where})` : ""}.${x.changeLink ? ` To cancel or change that one:\n${x.changeLink}` : ""}\n\n`).join("");
  const alsoHtml = also.map((x) => `<p>You also have an appointment that day at <strong>${esc(formatMinute(x.minute))}</strong>${x.where ? ` (${esc(x.where)})` : ""}.${x.changeLink ? ` <a href="${esc(x.changeLink)}">Cancel or change the ${esc(formatMinute(x.minute))} appointment</a>` : ""}</p>`).join("");
  // When the client still needs forms: a private link (works once). Wording stays general.
  const forms = v.formsLink ? `Before your visit, please fill in your forms (about 5 minutes):\n${v.formsLink}\n\n` : "";
  const formsHtml = v.formsLink ? `<p>Before your visit, please fill in your forms (about 5 minutes): <a href="${esc(v.formsLink)}">Fill in my forms</a></p>` : "";
  // The business's cancellation policy, on every email about an upcoming visit.
  const policy = kind !== "cancelled" && v.policy?.length ? v.policy.join(" ") : "";
  const policyText = policy ? `\n\nCancellation policy: ${policy}` : "";
  const policyHtml = policy ? `<p><strong>Cancellation policy:</strong> ${esc(policy)}</p>` : "";
  // The credit card surcharge notice (told in advance, as card rules require), on booking confirmations.
  const surcharge = kind === "confirmation" && v.surcharge ? v.surcharge : "";
  const surchargeText = surcharge ? `\n\nPaying by card: ${surcharge}` : "";
  const surchargeHtml = surcharge ? `<p><strong>Paying by card:</strong> ${esc(surcharge)}</p>` : "";
  // The business's client portal (owner, 2026-12-13), when it is on.
  const portal = v.portalLink ? `\n\n${portalText(v.portalLink)}` : "";
  const portalPart = v.portalLink ? portalHtml(v.portalLink, esc) : "";
  const length = kind === "moved" && v.newLength ? ` ${Whose} visit is now ${v.newLength} minutes.` : "";
  const text = `Hi ${first},\n\n${lead} ${v.business} ${tail} ${when}.${length}\n\n${whereText}${alsoText}${forms}${contact}${policyText}${surchargeText}${portal}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>${esc(lead)} <strong>${esc(v.business)}</strong> ${esc(tail)} <strong>${esc(when)}</strong>.${esc(length)}</p>${whereHtml}${alsoHtml}${formsHtml}${contactHtml}${policyHtml}${surchargeHtml}${portalPart}<p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * When an online booking was not made because of an unpaid cancellation or no-show charge. Sent only to the
 * address the business has on file for that client (never to the address typed on the booking page), and the
 * booking page shows the same "check your email" screen as for any booking, so the page says nothing about
 * who is a client (owner, 2026-12-10). No amounts, dates of the charge, service or health details.
 */
export function bookingNotMadeEmail(v: { business: string; date: string; minute: number; phone?: string | null; phoneVia?: string | null; canReply?: boolean }) {
  const when = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  const replies = v.canReply ?? true;
  const ways = (p: (s: string) => string) =>
    v.phone ? (replies ? `${phoneVerb(v.phoneVia)} ${p(v.phone)} or reply to this email` : `${phoneVerb(v.phoneVia)} ${p(v.phone)}`) : replies ? "reply to this email" : `contact ${p(v.business)}`;
  const subject = `Your booking request for ${longDate(v.date)}`;
  const line = `We couldn't book the appointment you asked for on ${when} online. If you have an unpaid cancellation or no-show charge, it needs to be paid before booking again.`;
  const text = `Hello,\n\n${line}\n\nTo pay it or to book, please ${ways((x) => x)}.\n\n${v.business}`;
  const html = `<p>Hello,</p><p>${esc(line)}</p><p>To pay it or to book, please ${ways(esc)}.</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * An opening offered to someone on the waitlist (owner, 2026-12-11: everyone who fits is emailed at once; the
 * first to tap books it). General like every client email: the business, the date and time, no service or health
 * details. The link opens a page to book it, or to leave the waitlist.
 */
export function waitlistOfferEmail(v: { name: string; business: string; date: string; minute: number; link: string; phone?: string | null; phoneVia?: string | null; canReply?: boolean }) {
  const when = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const subject = `A time opened up: ${longDate(v.date)}`;
  const line = `A time you were waiting for at ${v.business} just opened up: ${when}.`;
  const rule = "Other people on the waitlist got this email too, so the first to book it gets it.";
  const text = `Hi ${first},\n\n${line}\n\n${rule}\n\nBook it here:\n${v.link}\n\nNo longer need it? The same link lets you leave the waitlist.\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>${esc(line)}</p><p>${esc(rule)}</p><p><a href="${esc(v.link)}">Book this time</a></p><p>No longer need it? The same link lets you leave the waitlist.</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/** "You're on the waitlist", after joining from the booking page. Dates only; no service or health details. */
export function waitlistJoinedEmail(v: { name: string; business: string; fromDate: string; toDate: string }) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const range = v.fromDate === v.toDate ? longDate(v.fromDate) : `${longDate(v.fromDate)} to ${longDate(v.toDate)}`;
  const subject = `You're on the waitlist at ${v.business}`;
  const line = `You're on the waitlist for ${range}. If a time that fits opens up, we'll email you right away with a link to book it. The first person to book an opening gets it.`;
  const text = `Hi ${first},\n\n${line}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>${esc(line)}</p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * The notice to the business when a client books online, or cancels or moves a visit from their link.
 * Sent to the business's own mailbox. No client name, service or health details:
 * only the date and time and who it was with; the schedule shows the rest.
 */
export function businessNoticeEmail(v: { kind: "booked" | "waitlist" | "cancelled" | "moved"; staffName: string; date: string; minute: number; newDate?: string; newMinute?: number }) {
  const old = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  const subject =
    v.kind === "booked" || v.kind === "waitlist"
      ? `New online booking for ${longDate(v.date)}`
      : v.kind === "cancelled"
        ? `A client cancelled a visit on ${longDate(v.date)}`
        : `A client moved a visit from ${longDate(v.date)}`;
  const line =
    v.kind === "booked"
      ? `A client booked a visit with ${v.staffName} on ${old}, using your online booking page.`
      : v.kind === "waitlist"
      ? `A client on your waitlist booked the opening with ${v.staffName} on ${old}.`
      : v.kind === "cancelled"
      ? `A client cancelled their visit with ${v.staffName} on ${old}, using the link in their email.`
      : `A client moved their visit with ${v.staffName} from ${old} to ${longDate(v.newDate!)} at ${formatMinute(v.newMinute!)}, using the link in their email.`;
  const text = `${line}\n\nOpen No SAS Business to see who it was. Your schedule is up to date.`;
  const html = `<p>${esc(line)}</p><p>Open No SAS Business to see who it was. Your schedule is up to date.</p>`;
  return { subject, text, html };
}

/**
 * Sends reminders that are due, by email and (owner, 2026-12-10) by text. A visit is due when it starts within the
 * business's reminder window (for example 24 hours) and has not been reminded on that channel. Works for repeating
 * series too, because visits are expanded from their rules. Email and text share one change-or-cancel link (making
 * a second link would switch the first one off).
 */
export async function sendDueReminders(
  db: Db,
  crypto: FieldCrypto,
  now = Date.now(),
  /** businessId: only this business (tests share one database). sms: the text sender, when texting is set up. */
  opts: { publicUrl?: string; businessId?: string; sms?: SmsSender | null } = {},
): Promise<{ sent: number; failed: number; texts?: { sent: number; failed: number } }> {
  let sent = 0;
  let failed = 0;
  const texts = { sent: 0, failed: 0 };
  const sms = opts.sms ?? null;
  const businesses = (
    await db.query<{ id: string; timezone: string; reminder_hours: number; name: string; display_name: string | null; contact_phone: string | null; phone_contact: string; email_on: boolean; text_on: boolean; text_number_id: string | null }>(
      `SELECT id, timezone, reminder_hours, name, display_name, contact_phone, phone_contact,
              (reminders_enabled AND smtp_host IS NOT NULL) AS email_on, (text_reminders AND text_number_id IS NOT NULL) AS text_on, text_number_id
         FROM businesses
        WHERE closed_at IS NULL AND plan_status <> 'practice' AND ((reminders_enabled AND smtp_host IS NOT NULL)${sms ? " OR (text_reminders AND text_number_id IS NOT NULL)" : ""})${opts.businessId ? " AND id = $1" : ""}`,
      opts.businessId ? [opts.businessId] : [],
    )
  ).rows;
  for (const b of businesses) {
    // One business's unreadable settings never stop the others' reminders.
    const settings = b.email_on ? await mailSettings(db, crypto, b.id).catch(() => null) : null;
    const texting = sms && b.text_on ? await textingNow(db, b.id, b.timezone, now) : null;
    const textOn = !!sms && !!texting?.on;
    let textsLeft = texting?.left ?? null;
    if (!settings && !textOn) continue;
    const policy = settings ? await cancelPolicyFor(db, b.id) : [];
    const portalLink = settings ? await portalUrl(db, b.id, opts.publicUrl).catch(() => null) : null;
    const today = toDay(utcToZoned(now, b.timezone).date);
    const appts = (
      await db.query<{
        id: string; client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[];
        name_enc: string; parent_name_enc: string | null; email_enc: string | null; email_reminders: boolean; phone_enc: string | null; text_ok: boolean; staff_name_enc: string | null;
      }>(
        `SELECT a.id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, c.name_enc, ${parentNameSql("c")}, c.email_enc, c.email_reminders, c.phone_enc, c.text_ok,
                u.name_enc AS staff_name_enc
           FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN users u ON u.id = a.staff_user_id
          WHERE a.business_id = $1 AND a.cancelled_at IS NULL AND a.start_date <= $2
            AND ((c.email_enc IS NOT NULL AND c.email_reminders) OR (c.text_ok AND c.phone_enc IS NOT NULL))
            AND ${mayOccurOnOrAfter("a", 3)}
          ORDER BY a.start_minute`,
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
        // Claim each reminder first, so two runs can never send it twice.
        const claim = async (x: { id: string; client_id: string }) =>
          (
            await db.query<{ id: string }>(
              `INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts)
               VALUES ($1, 'reminder', $2, $3, $4, 'sending', 1)
               ON CONFLICT (appointment_id, visit_date) WHERE kind = 'reminder'
               DO UPDATE SET status = 'sending', attempts = email_log.attempts + 1
                 WHERE email_log.status = 'failed' AND email_log.attempts < 3
               RETURNING id`,
              [b.id, x.client_id, x.id, date],
            )
          ).rows[0];
        const emailRow =
          settings && a.email_enc && a.email_reminders
            ? await claim(a)
            : undefined;
        const textRow =
          textOn && a.text_ok && a.phone_enc
            ? (
                await db.query<{ id: string }>(
                  `INSERT INTO text_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts)
                   VALUES ($1, 'reminder', $2, $3, $4, 'sending', 1)
                   ON CONFLICT (appointment_id, visit_date) WHERE kind = 'reminder'
                   DO UPDATE SET status = 'sending', attempts = text_log.attempts + 1
                     WHERE text_log.status = 'failed' AND text_log.attempts < 3
                   RETURNING id`,
                  [b.id, a.client_id, a.id, date],
                )
              ).rows[0]
            : undefined;
        if (!emailRow && !textRow) continue; // already sent, being sent, or given up
        // A text sent on its own after the email reminder went out gives the phone number, not a new link
        // (a new link would switch off the one in the email).
        const emailAlreadySent =
          !emailRow &&
          (await db.query("SELECT 1 FROM email_log WHERE kind = 'reminder' AND appointment_id = $1 AND visit_date = $2 AND status = 'sent'", [a.id, date])).rowCount! > 0;
        const changeLink = emailAlreadySent
          ? null
          : await emailChangeLink(db, { businessId: b.id, appointmentId: a.id, visitDate: date, startMinute: a.start_minute, timezone: b.timezone, publicUrl: opts.publicUrl, now }).catch(() => null);
        if (emailRow && settings) {
          // The forms link, if the client still needs forms (the reminder goes out either way).
          const formsLink = await emailFormsLink(db, { businessId: b.id, clientId: a.client_id, visitDate: date, source: "reminder", publicUrl: opts.publicUrl }).catch(() => null);
          // The client's other visits that day go in the same email, not one of their own (review idea 5).
          const rowIds = [emailRow.id];
          const also: Array<{ minute: number; changeLink: string | null; where: string | null }> = [];
          const files: ReturnType<typeof emailCalendarFile>[] = [];
          const address = await businessAddress(db, b.id);
          const calendar = (x: typeof a, where: string | null) =>
            // Add to calendar (owner, 2026-12-20): the provider and time, never the service.
            emailCalendarFile({
              uid: visitUid(x.id, date), date, startMinute: x.start_minute, durationMinutes: x.duration_minutes, timezone: b.timezone,
              business: b.display_name || b.name, staffName: x.staff_name_enc ? crypto.decrypt(x.staff_name_enc) : null, address: where ?? address, note: calendarNote(b.contact_phone),
            });
          for (const o of appts) {
            if (o === a || o.client_id !== a.client_id || o.start_minute < a.start_minute) continue;
            if (!occurrenceDays({ startDate: o.start_date, startMinute: o.start_minute, durationMinutes: o.duration_minutes, recurrence: o.recurrence, skipDates: o.skip_dates }, day, day + 1).includes(day)) continue;
            const row = await claim(o);
            if (!row) continue;
            rowIds.push(row.id);
            const there = await visitWhere(db, crypto, o.id);
            also.push({
              minute: o.start_minute,
              where: there,
              changeLink: await emailChangeLink(db, { businessId: b.id, appointmentId: o.id, visitDate: date, startMinute: o.start_minute, timezone: b.timezone, publicUrl: opts.publicUrl, now }).catch(() => null),
            });
            files.push(calendar(o, there));
          }
          const where = await visitWhere(db, crypto, a.id);
          try {
            const message = appointmentEmail("reminder", {
              where,
              also,
              formsLink,
              changeLink,
              ...greeting(crypto, a),
              business: b.display_name || b.name,
              date,
              minute: a.start_minute,
              phone: b.contact_phone,
              phoneVia: b.phone_contact,
              canReply: acceptsReplies(settings),
              policy,
              portalLink,
            });
            await sendClientMail(settings, crypto.decrypt(a.email_enc!), message.subject, message.text, message.html, [calendar(a, where), ...files]);
            await db.query("UPDATE email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = ANY($1)", [rowIds]);
            sent++;
          } catch (err) {
            await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = ANY($1)", [rowIds, mailErrorText(err).slice(0, 300)]);
            failed++;
          }
        }
        if (textRow && sms) {
          const to = usPhoneE164(crypto.decrypt(a.phone_enc!));
          if (!to) {
            // Not retried: the number needs fixing on the client's page.
            await db.query("UPDATE text_log SET status = 'failed', attempts = 3, error = $2 WHERE id = $1", [textRow.id, "The phone number isn't a 10-digit US number."]);
            texts.failed++;
            continue;
          }
          const body = reminderText({ business: b.display_name || b.name, date, minute: a.start_minute, changeLink, phone: b.contact_phone, phoneVia: b.phone_contact });
          const parts = textParts(body);
          if (textsLeft !== null && parts > textsLeft) {
            // The month's texts are used up and the business chose to stop there; the email still goes.
            await db.query("UPDATE text_log SET status = 'over_limit', error = $2 WHERE id = $1", [textRow.id, "This month's texts are used up."]);
            continue;
          }
          try {
            await sms.send(to, body, b.text_number_id!);
            await db.query("UPDATE text_log SET status = 'sent', sent_at = to_timestamp($2), parts = $3, error = NULL WHERE id = $1", [textRow.id, now / 1000, parts]);
            if (textsLeft !== null) textsLeft -= parts;
            texts.sent++;
          } catch (err) {
            if (err instanceof OptedOutError) {
              // They replied STOP: no more texts until they agree again.
              await db.query("UPDATE text_log SET status = 'opted_out', error = $2 WHERE id = $1", [textRow.id, "The client replied STOP to texts."]);
              await db.query("UPDATE clients SET text_ok = false WHERE id = $1", [a.client_id]);
              await recordAudit(db, { action: "client.text_opt_out", outcome: "success", businessId: b.id, resourceType: "client", resourceId: a.client_id });
            } else {
              await db.query("UPDATE text_log SET status = 'failed', error = $2 WHERE id = $1", [textRow.id, textErrorText(err)]);
            }
            texts.failed++;
          }
        }
      }
    }
  }
  return sms ? { sent, failed, texts } : { sent, failed };
}

/**
 * Membership emails (owner, 2026-12-11). Business name, amounts, dates and the member's own link only:
 * never the plan's details, visits or anything about health. The link's token is after "#", so it never
 * reaches a server log.
 */
export function membershipEmail(
  kind: "welcome" | "receipt" | "failed" | "renewal" | "freeze_approved" | "freeze_declined" | "link",
  v: { name: string; business: string; link: string; amountCents?: number; date?: string; until?: string; card?: string; final?: boolean },
) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const amount = v.amountCents !== undefined ? formatCents(v.amountCents) : "";
  let subject: string;
  let lines: string[];
  let button: string;
  switch (kind) {
    case "welcome":
      subject = `Welcome to ${v.business}`;
      lines = ["Thank you for joining. Your membership page has your check-in code to show at the front desk, what you pay and when, and your card on file."];
      button = "Open my membership";
      break;
    case "link":
      subject = `Your membership at ${v.business}`;
      lines = ["Here is your membership page. It has your check-in code, what you pay and when, and a place to save a card so your payments are made automatically."];
      button = "Open my membership";
      break;
    case "receipt":
      subject = `Receipt from ${v.business}`;
      lines = [`Your membership payment of ${amount}${v.card ? ` was charged to your ${v.card}` : " was received"}${v.date ? ` on ${longDate(v.date)}` : ""}. Thank you.`];
      button = "See my membership";
      break;
    case "failed":
      subject = "Your membership payment didn't go through";
      lines = [
        `We couldn't charge ${amount} to your ${v.card ?? "card"} for your membership at ${v.business}.`,
        v.final
          ? "We won't try this card again. Please update your card to keep your membership going."
          : "We'll try again in a few days. To pay now or use a different card, update your card.",
      ];
      button = "Update my card";
      break;
    case "renewal":
      subject = `Your membership at ${v.business} renews soon`;
      lines = [`Your yearly membership renews on ${v.date ? longDate(v.date) : "its renewal date"}${amount ? ` for ${amount}` : ""}.${v.card ? ` It will be charged to your ${v.card}.` : ""}`];
      button = "See my membership";
      break;
    case "freeze_approved":
      subject = "Your membership freeze is approved";
      lines = [`Your membership at ${v.business} is frozen from ${v.date ? longDate(v.date) : "today"} until ${v.until ? longDate(v.until) : "the day you chose"}. You won't be charged while it's frozen.`];
      button = "See my membership";
      break;
    case "freeze_declined":
      subject = "About your membership freeze";
      lines = [`${v.business} couldn't approve your request to freeze your membership. Please contact them with any questions.`];
      button = "See my membership";
      break;
  }
  const text = `Hi ${first},\n\n${lines.join("\n\n")}\n\n${button}:\n${v.link}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${esc(v.link)}">${esc(button)}</a></p><p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * Group class emails (owner, 2026-12-11): booked, a waitlist spot came through, and cancelled by the gym.
 * 2026-12-22: also when staff move one person to another class ("moved") or cancel one person's booking ("unbooked").
 * `className` is left out (null) where HIPAA applies, so the email never says what kind of class it is.
 */
export function classEmail(
  kind: "booked" | "spot" | "cancelled" | "unbooked" | "moved",
  v: {
    name: string; business: string; className: string | null; date: string; minute: number; link?: string | null; refundCents?: number; paidAtDesk?: boolean;
    /** Unbooked: they were only on the waitlist. */
    waiting?: boolean;
    /** Moved: the class they were in before. */
    from?: { className: string | null; date: string; minute: number } | null;
  },
) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const what = v.className ? `${v.className} class` : "class";
  const when = `${longDate(v.date)} at ${formatMinute(v.minute)}`;
  let subject: string;
  const lines: string[] = [];
  switch (kind) {
    case "booked":
      subject = `You're booked: ${longDate(v.date)}`;
      lines.push(`You're booked for the ${what} at ${v.business} on ${when}.`);
      if (v.paidAtDesk) lines.push("Please pay the drop-in price at the front desk when you arrive.");
      break;
    case "spot":
      subject = `A spot opened up: ${longDate(v.date)}`;
      lines.push(`Good news: a spot opened up in the ${what} at ${v.business} on ${when}, and it's yours. You're booked.`);
      if (v.paidAtDesk) lines.push("Please pay the drop-in price at the front desk when you arrive.");
      lines.push("Can't make it after all? Please cancel so the next person can have the spot.");
      break;
    case "cancelled":
      subject = `Class cancelled: ${longDate(v.date)}`;
      lines.push(`We're sorry: ${v.business} had to cancel the ${what} on ${when}.`);
      if (v.refundCents) lines.push(`Your payment of ${formatCents(v.refundCents)} is being refunded to your card. It can take 5 to 10 days to show up.`);
      else lines.push("Nothing was used up or charged for it.");
      break;
    case "unbooked":
      subject = v.waiting ? `You're off the waitlist: ${longDate(v.date)}` : `Your booking is cancelled: ${longDate(v.date)}`;
      if (v.waiting) lines.push(`You're no longer on the waitlist for the ${what} at ${v.business} on ${when}.`);
      else lines.push(`Your booking for the ${what} at ${v.business} on ${when} is cancelled.`);
      if (v.refundCents) lines.push(`Your payment of ${formatCents(v.refundCents)} is being refunded to your card. It can take 5 to 10 days to show up.`);
      break;
    case "moved":
      subject = `Your class was moved: ${longDate(v.date)}`;
      lines.push(`You're now booked for the ${what} at ${v.business} on ${when}.`);
      if (v.from) lines.push(`This replaces the ${v.from.className ? `${v.from.className} class` : "class"} on ${longDate(v.from.date)} at ${formatMinute(v.from.minute)}.`);
      if (v.paidAtDesk) lines.push("Please pay the drop-in price at the front desk when you arrive.");
      break;
  }
  const button = kind === "cancelled" || kind === "unbooked" ? "See other classes" : "See or cancel my booking";
  const text = `Hi ${first},\n\n${lines.join("\n\n")}${v.link ? `\n\n${button}:\n${v.link}` : ""}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${v.link ? `<p><a href="${esc(v.link)}">${esc(button)}</a></p>` : ""}<p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * Class reminder (owner, 2026-12-17): sent the owner's hours before class to everyone booked. The class's name
 * is left out where HIPAA applies (className null).
 */
export function classReminderEmail(v: { name: string; business: string; className: string | null; date: string; minute: number; link: string | null; cancelHours: number; fromPack: boolean }) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const what = v.className ? `${v.className} class` : "class";
  const subject = `Reminder: class on ${longDate(v.date)}`;
  const lines = [`This is a reminder that you're booked for the ${what} at ${v.business} on ${longDate(v.date)} at ${formatMinute(v.minute)}.`];
  lines.push(
    v.cancelHours > 0
      ? `Can't make it? Please cancel at least ${v.cancelHours} hour${v.cancelHours === 1 ? "" : "s"} before class so someone else can have the spot.${v.fromPack ? " A late cancel or no-show uses a class from your pack." : ""}`
      : "Can't make it? Please cancel so someone else can have the spot.",
  );
  const button = "See or cancel my booking";
  const text = `Hi ${first},\n\n${lines.join("\n\n")}${v.link ? `\n\n${button}:\n${v.link}` : ""}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${v.link ? `<p><a href="${esc(v.link)}">${esc(button)}</a></p>` : ""}<p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/** A trainer answered a form check (owner, 2026-12-23): only that an answer is waiting, never what about. */
export function formCheckReplyEmail(v: { name: string; business: string; link: string | null }) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const subject = `You have a reply from ${v.business}`;
  const line = `Someone at ${v.business} wrote back to you. Open your page to read it.`;
  const text = `Hi ${first},\n\n${line}${v.link ? `\n\nRead the reply:\n${v.link}` : ""}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p><p>${esc(line)}</p>${v.link ? `<p><a href="${esc(v.link)}">Read the reply</a></p>` : ""}<p>${esc(v.business)}</p>`;
  return { subject, text, html };
}

/**
 * Class pack emails (owner, 2026-12-17): the purchase (with the private link to the pack's page), 1 class
 * left, and 7 days before it expires (with a link to buy another). The pack's name is left out where HIPAA
 * applies (packName null).
 */
export function classPackEmail(
  kind: "bought" | "low" | "expiring",
  v: { name: string; business: string; packName: string | null; classes: number; left: number; expiresOn: string | null; link: string | null; buyLink: string | null; paidCents?: number },
) {
  const first = v.name.split(/[\s,]+/).filter(Boolean)[0] ?? "there";
  const pack = v.packName ? `${v.packName} class pack` : "class pack";
  const classes = (n: number) => `${n} class${n === 1 ? "" : "es"}`;
  let subject: string;
  const lines: string[] = [];
  switch (kind) {
    case "bought":
      subject = `Your class pack from ${v.business}`;
      lines.push(`Thank you! Your ${pack} has ${classes(v.classes)}${v.expiresOn ? ` to use by ${longDate(v.expiresOn)}` : ""}.`);
      if (v.paidCents) lines.push(`You paid ${formatCents(v.paidCents)}.`);
      lines.push("Use the private link below to book classes from your pack, see how many are left and cancel. Please keep it to yourself: anyone with the link can book with your pack.");
      break;
    case "low":
      subject = "1 class left in your pack";
      lines.push(`You have 1 class left in your ${pack} at ${v.business}${v.expiresOn ? `, to use by ${longDate(v.expiresOn)}` : ""}.`);
      break;
    case "expiring":
      subject = `Your class pack expires ${longDate(v.expiresOn ?? "")}`;
      lines.push(`Your ${pack} at ${v.business} expires on ${longDate(v.expiresOn ?? "")} with ${classes(v.left)} left. Classes not used by then can't be used after.`);
      break;
  }
  const parts: Array<{ label: string; url: string }> = [];
  if (v.link) parts.push({ label: kind === "bought" ? "Open my class pack" : "Book a class from my pack", url: v.link });
  if (kind !== "bought" && v.buyLink) parts.push({ label: "Buy another pack", url: v.buyLink });
  const text = `Hi ${first},\n\n${lines.join("\n\n")}${parts.map((p) => `\n\n${p.label}:\n${p.url}`).join("")}\n\n${v.business}`;
  const html = `<p>Hi ${esc(first)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}${parts.map((p) => `<p><a href="${esc(p.url)}">${esc(p.label)}</a></p>`).join("")}<p>${esc(v.business)}</p>`;
  return { subject, text, html };
}
