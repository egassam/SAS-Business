import { parseIcs, zonedToUtc } from "./imports.js";
import { fromDay, occurrenceDays, toDay } from "./recurrence.js";

/**
 * Calendar sync (owner, 2026-12-10): both ways, through calendar addresses ("subscribe links").
 * Out: each person's appointments (or the whole business, for the owner and front desk) as a private
 * address that Google, Apple and Outlook calendars subscribe to. Client names are health information,
 * so by default an event says only "Appointment"; initials or full names only after the owner confirms
 * their calendar is covered by a business associate agreement (BAA).
 * In: the secret address of a person's own calendar; its events become Busy times that block online
 * booking and warn staff.
 */

/** What an event in an outside calendar shows. */
export type FeedDetail = "none" | "initials" | "full";
export const FEED_DETAILS: readonly FeedDetail[] = ["none", "initials", "full"];
export const FEED_DETAIL_LABELS: Record<FeedDetail, string> = {
  none: "Just “Appointment” (no client information)",
  initials: "Client initials, like “Appointment – J.R.” (needs a BAA)",
  full: "Client name and service (needs a BAA)",
};

/** "Jamie Rivera" -> "J.R."; "Lakeside Senior Center" -> "L.S.C." */
export function nameInitials(name: string): string {
  return (
    name
      .split(/[\s,]+/)
      .filter((w) => /\p{L}/u.test(w))
      .slice(0, 3)
      .map((w) => `${[...w.replace(/[^\p{L}]/gu, "")][0]!.toUpperCase()}.`)
      .join("") || "?"
  );
}

/** The title of an appointment in an outside calendar. Without `client`, there is no client detail to show. */
export function feedEventTitle(detail: FeedDetail, opts: { client?: { name: string; service: string | null } | null; staffName?: string | null }): string {
  const with_ = opts.staffName ? ` with ${opts.staffName}` : "";
  if (!opts.client || detail === "none") return `Appointment${with_}`;
  if (detail === "initials") return `Appointment – ${nameInitials(opts.client.name)}${with_}`;
  return `${opts.client.name}${opts.client.service ? ` – ${opts.client.service}` : ""}${with_}`;
}

export interface FeedEvent {
  uid: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  title: string;
  url?: string | null;
}

/** RFC 5545 text: backslash, semicolon, comma and new lines escaped. */
function escapeText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Lines longer than 75 octets are folded (continued on the next line after a space). */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curBytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (curBytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
      curBytes = 0;
    }
    cur += ch;
    curBytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const utcStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** A calendar file for subscribing: times in UTC, so every calendar app places them right. */
export function buildIcsCalendar(opts: { name: string; timezone: string; events: FeedEvent[]; now?: number }): string {
  const stamp = utcStamp(opts.now ?? Date.now());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//No SAS Business//Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(opts.name)}`,
    `X-WR-TIMEZONE:${opts.timezone}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT15M",
    "X-PUBLISHED-TTL:PT15M",
  ];
  for (const e of opts.events) {
    const [y, m, d] = e.date.split("-").map(Number) as [number, number, number];
    const start = zonedToUtc(y, m, d, Math.floor(e.startMinute / 60), e.startMinute % 60, 0, opts.timezone);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${utcStamp(start)}`,
      `DTEND:${utcStamp(start + e.durationMinutes * 60_000)}`,
      `SUMMARY:${escapeText(e.title)}`,
      "TRANSP:OPAQUE",
      ...(e.url ? [`URL:${e.url}`, `DESCRIPTION:${escapeText(`Open in No SAS Business: ${e.url}`)}`] : []),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---- Busy times in ----------------------------------------------------------------------------

/** Calendar services whose secret addresses can be added (nothing else is fetched). */
export const CALENDAR_HOSTS: readonly string[] = ["calendar.google.com", "outlook.office365.com", "outlook.office.com", "outlook.live.com"];

export function calendarHostAllowed(host: string): boolean {
  const h = host.toLowerCase();
  return CALENDAR_HOSTS.includes(h) || h === "icloud.com" || h.endsWith(".icloud.com");
}

/** Checks and tidies a pasted calendar address: webcal:// becomes https://; only known calendar services. */
export function normalizeCalendarUrl(input: string): { url: string } | { error: string } {
  let text = input.trim();
  if (/^webcals?:\/\//i.test(text)) text = text.replace(/^webcals?:\/\//i, "https://");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { error: "That doesn't look like a calendar address. Copy the whole address, starting with https:// or webcal://." };
  }
  if (u.protocol !== "https:") return { error: "Use the address that starts with https:// or webcal://." };
  if (u.username || u.password || (u.port && u.port !== "443")) return { error: "That address can't be used." };
  if (!calendarHostAllowed(u.hostname)) return { error: "Use the secret address from Google Calendar, Apple iCloud Calendar or Outlook." };
  u.hash = "";
  return { url: u.toString() };
}

export interface BusyBlock {
  date: string;
  startMinute: number;
  durationMinutes: number;
  title: string;
}

/** Drops events marked "free" (TRANSP:TRANSPARENT): they don't block time in the calendar they came from. */
function dropFreeEvents(text: string): string {
  return text.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g, (block) => (/\r?\nTRANSP:TRANSPARENT\s*\r?\n/i.test(block.replace(/\r?\n[ \t]/g, "")) ? "" : block));
}

/**
 * Busy times from a calendar file, in the business's time zone, from `fromDate` to `toDate` (inclusive).
 * All-day events, free events and repeat patterns that can't be read don't block anything.
 */
export function busyFromIcs(text: string, timezone: string, fromDate: string, toDate: string, max = 5000): { blocks: BusyBlock[]; unreadable: number } {
  const events = parseIcs(dropFreeEvents(text), timezone, fromDate);
  const blocks: BusyBlock[] = [];
  let unreadable = 0;
  const from = toDay(fromDate);
  const to = toDay(toDate);
  for (const ev of events) {
    if (ev.problem) {
      if (!/all-day/i.test(ev.problem)) unreadable++;
      continue;
    }
    for (const d of occurrenceDays(ev.schedule, from, to + 1)) {
      if (blocks.length >= max) break;
      blocks.push({ date: fromDay(d), startMinute: ev.schedule.startMinute, durationMinutes: ev.schedule.durationMinutes, title: ev.title.slice(0, 200) });
    }
  }
  blocks.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
  return { blocks, unreadable };
}

/** Whether a visit (date, start, length) overlaps any busy block, counting blocks that run past midnight. */
export function overlapsBusy(visit: { date: string; startMinute: number; durationMinutes: number }, blocks: Array<Pick<BusyBlock, "date" | "startMinute" | "durationMinutes">>): boolean {
  const v0 = toDay(visit.date) * 1440 + visit.startMinute;
  const v1 = v0 + visit.durationMinutes;
  return blocks.some((b) => {
    const b0 = toDay(b.date) * 1440 + b.startMinute;
    return b0 < v1 && v0 < b0 + b.durationMinutes;
  });
}

// ---- A client's own visit (owner, 2026-12-20: "You're booked" with Add to calendar) ------------

export interface ClientVisitEvent {
  /** The same for the booking screen's file and the emails' files, so a calendar keeps one entry. */
  uid: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  timezone: string;
  business: string;
  staffName?: string | null;
  /** A class instead of an appointment (what it's called when its name is left out). */
  kind?: "class";
  /** Only in the file downloaded on the booking screen (owner, 2026-12-20): never in an email or a link to Google. */
  serviceName?: string | null;
  address?: string | null;
  /** What to do to change or cancel (plain words, or a link). */
  note?: string | null;
}

/** "60-minute massage with Casey at BCS Wellness", or "Appointment with Casey at BCS Wellness" without a service. */
export function clientVisitTitle(e: Pick<ClientVisitEvent, "business" | "staffName" | "serviceName" | "kind">): string {
  return `${e.serviceName || (e.kind === "class" ? "Class" : "Appointment")}${e.staffName ? ` with ${e.staffName}` : ""} at ${e.business}`;
}

function visitStart(e: ClientVisitEvent): number {
  const [y, m, d] = e.date.split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, Math.floor(e.startMinute / 60), e.startMinute % 60, 0, e.timezone);
}

/** A calendar file (.ics) with one visit, for Apple, Outlook and most phones. Times in UTC. */
export function clientVisitIcs(e: ClientVisitEvent, now = Date.now()): string {
  const start = visitStart(e);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//No SAS Business//Booking//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(start)}`,
    `DTEND:${utcStamp(start + e.durationMinutes * 60_000)}`,
    `SUMMARY:${escapeText(clientVisitTitle(e))}`,
    ...(e.address ? [`LOCATION:${escapeText(e.address)}`] : []),
    ...(e.note ? [`DESCRIPTION:${escapeText(e.note)}`] : []),
    "TRANSP:OPAQUE",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeText(clientVisitTitle(e))}`,
    "TRIGGER:-PT1H",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** Google Calendar's "add this" link. The text goes to Google, so callers leave the service out. */
export function googleCalendarLink(e: ClientVisitEvent): string {
  const start = visitStart(e);
  const p = new URLSearchParams({ action: "TEMPLATE", text: clientVisitTitle({ ...e, serviceName: null }), dates: `${utcStamp(start)}/${utcStamp(start + e.durationMinutes * 60_000)}` });
  if (e.address) p.set("location", e.address);
  if (e.note) p.set("details", e.note);
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}
