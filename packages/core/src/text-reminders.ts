import { reachBy } from "./phone-contact.js";
import { formatMinute } from "./recurrence.js";

/**
 * Text message reminders (owner, 2026-12-10). Each business texts from its own number (2026-12-24), and each
 * text starts with the business's name. No client name, service or health details: the date, time and how to
 * change it only. Carriers require the opt-out words.
 */

/** A US phone number as +1XXXXXXXXXX, or null when it isn't a 10-digit US number. */
export function usPhoneE164(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  // Area codes and exchanges never start with 0 or 1.
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(ten) ? `+1${ten}` : null;
}

const SHORT_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHORT_MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Fri, Dec 11" for a "YYYY-MM-DD" date. */
export function textDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${SHORT_DOW[dow]}, ${SHORT_MONTH[m - 1]} ${d}`;
}

/** The reminder text. Kept short: a long text costs two or three messages. */
export function reminderText(v: { business: string; date: string; minute: number; changeLink?: string | null; phone?: string | null; phoneVia?: string | null }): string {
  const business = v.business.replace(/\s+/g, " ").trim().slice(0, 40);
  const when = `${textDate(v.date)} at ${formatMinute(v.minute)}`;
  const change = v.changeLink ? ` Change or cancel: ${v.changeLink}` : v.phone ? ` To change it, ${reachBy(v.phoneVia, v.phone)}.` : "";
  return `${business}: Reminder of your appointment ${when}.${change} Reply STOP to opt out.`;
}
