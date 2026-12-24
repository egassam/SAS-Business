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

/**
 * The reminder a person sends from their own phone (owner, 2026-12-24). They read the answers, so it asks for a reply
 * and needs no opt-out words. Like every text: no client name, service or health details.
 */
export function handReminderText(v: { business: string; date: string; minutes: number[]; phone?: string | null; phoneVia?: string | null }): string {
  const business = v.business.replace(/\s+/g, " ").trim().slice(0, 40);
  const times = [...v.minutes].sort((a, b) => a - b).map(formatMinute);
  const at = times.length > 2 ? `${times.slice(0, -1).join(", ")} and ${times.at(-1)}` : times.join(" and ");
  const call = v.phone && v.phoneVia !== "text" ? ` or call ${v.phone}` : "";
  return `${business}: Reminder of your ${times.length > 1 ? "appointments" : "appointment"} ${textDate(v.date)} at ${at}. To change ${times.length > 1 ? "them" : "it"}, reply to this text${call}.`;
}
