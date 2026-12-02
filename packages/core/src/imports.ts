/**
 * Reading other systems' exports: QuickBooks customer lists (CSV or the rows of
 * an Excel sheet) and Google Calendar (.ics). Everything here runs on the
 * person's own device; nothing is sent anywhere until they confirm the import.
 */
import { lastDay, occurrenceDays, toDay, validateSchedule, fromDay, type Recurrence, type Schedule, type Weekday } from "./recurrence.js";

// ---- CSV ----------------------------------------------------------------------

/** RFC 4180 CSV (quotes, doubled quotes, line breaks in quotes), comma, semicolon or tab separated. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.indexOf("\n") === -1 ? undefined : src.indexOf("\n"));
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  const delimiter = counts.sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ---- Client lists (QuickBooks and similar) ----------------------------------------

export interface ClientColumns {
  name: number | null;
  firstName: number | null;
  lastName: number | null;
  phone: number | null;
  email: number | null;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Guesses which columns hold the name, phone and email from the header row. */
export function detectClientColumns(header: string[]): ClientColumns {
  const h = header.map(norm);
  const find = (...tests: Array<(s: string) => boolean>) => {
    for (const t of tests) {
      const i = h.findIndex(t);
      if (i !== -1) return i;
    }
    return null;
  };
  return {
    name: find(
      (s) => s === "customer" || s === "customer name" || s === "customer full name" || s === "display name" || s === "full name" || s === "name" || s === "client" || s === "client name",
      (s) => s.endsWith(" name") && !s.includes("first") && !s.includes("last") && !s.includes("company"),
    ),
    firstName: find((s) => s === "first name" || s === "given name" || s === "first"),
    lastName: find((s) => s === "last name" || s === "family name" || s === "surname" || s === "last"),
    phone: find((s) => s === "phone" || s === "phone numbers" || s === "mobile" || s === "phone number", (s) => s.includes("mobile"), (s) => s.includes("phone")),
    email: find((s) => s === "email" || s === "e mail" || s === "email address", (s) => s.includes("email")),
  };
}

/**
 * Finds the header row. QuickBooks reports start with a title, the company
 * name and blank rows before the real column headings.
 */
export function findHeaderRow(rows: string[][]): number {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const c = detectClientColumns(rows[i]!);
    if (c.name !== null || (c.firstName !== null && c.lastName !== null)) return i;
  }
  return -1;
}

export interface ImportedClient {
  name: string;
  phone: string;
  email: string;
}

/** Turns sheet rows into clients, skipping blanks, totals and repeated names. */
export function rowsToClients(rows: string[][], headerRow: number, columns: ClientColumns): ImportedClient[] {
  const out: ImportedClient[] = [];
  const seen = new Set<string>();
  const cell = (r: string[], i: number | null) => (i === null ? "" : String(r[i] ?? "").trim());
  for (const r of rows.slice(headerRow + 1)) {
    let name = cell(r, columns.name);
    if (!name) name = [cell(r, columns.firstName), cell(r, columns.lastName)].filter(Boolean).join(" ");
    name = name.replace(/\s+/g, " ").trim();
    if (!name || /^total\b/i.test(name)) continue;
    const key = norm(name);
    if (seen.has(key)) continue;
    seen.add(key);
    // QuickBooks can put several numbers in one cell ("Phone: 555-1234 Mobile: 555-9876"); keep the first.
    const phoneRaw = cell(r, columns.phone);
    const phone = (/[+()\d][\d\s().+-]{6,}\d/.exec(phoneRaw)?.[0] ?? phoneRaw).trim();
    const email = (/[^\s,;<>]+@[^\s,;<>]+\.[a-z]{2,}/i.exec(cell(r, columns.email))?.[0] ?? "").trim();
    out.push({ name: name.slice(0, 120), phone: phone.slice(0, 40), email: email.slice(0, 254) });
  }
  return out;
}

export function sameClientName(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

// ---- Time zones ------------------------------------------------------------------

function zoneParts(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

/** The wall-clock date and minute of an instant in a time zone. */
export function utcToZoned(ms: number, timeZone: string): { date: string; minute: number } {
  const p = zoneParts(ms, timeZone);
  return { date: `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`, minute: p.h * 60 + p.mi };
}

/** The instant of a wall-clock time in a time zone. */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, s: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  const offset = (ms: number) => {
    const p = zoneParts(ms, timeZone);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - ms;
  };
  let result = guess - offset(guess);
  result = guess - offset(result);
  return result;
}

// ---- iCalendar (Google Calendar export) ---------------------------------------------

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter((l) => l.length);
}

function parseProp(line: string): Prop {
  // NAME;PARAM=VALUE;PARAM="VALUE":value (the value may contain colons).
  let i = 0;
  let inQuotes = false;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) break;
  }
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const [name, ...rawParams] = head.split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name!.toUpperCase(), params, value };
}

function unescapeText(v: string): string {
  return v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();
}

interface When {
  allDay: boolean;
  ms: number;
  /** Wall time in the business time zone. */
  date: string;
  minute: number;
}

function parseWhen(value: string, params: Record<string, string>, businessTz: string): When | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (params.VALUE === "DATE" || m[4] === undefined) {
    return { allDay: true, ms: Date.UTC(y, mo - 1, d), date: `${m[1]}-${m[2]}-${m[3]}`, minute: 0 };
  }
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6])];
  let ms: number;
  if (m[7]) ms = Date.UTC(y, mo - 1, d, h, mi, s);
  else {
    let tz = params.TZID ?? businessTz;
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      tz = businessTz;
    }
    ms = zonedToUtc(y, mo, d, h, mi, s, tz);
  }
  const local = utcToZoned(ms, businessTz);
  return { allDay: false, ms, date: local.date, minute: local.minute };
}

function parseDuration(v: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  return (Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0)) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

const ICS_DAYS: Record<string, Weekday> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Maps a calendar repeat rule to ours, or explains why it cannot be. */
function mapRrule(rrule: string, start: When, businessTz: string): { recurrence: Recurrence } | { problem: string } {
  const parts = Object.fromEntries(rrule.split(";").map((p) => p.split("=") as [string, string]).map(([k, v]) => [k.toUpperCase(), v ?? ""]));
  const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
  let end: Recurrence["end"] = { type: "never" };
  if (parts.COUNT) end = { type: "count", count: Number(parts.COUNT) };
  else if (parts.UNTIL) {
    const until = parseWhen(parts.UNTIL, {}, businessTz);
    if (!until) return { problem: "Its end date could not be read." };
    end = { type: "until", date: until.date };
  }
  const unsupported = ["BYSETPOS", "BYYEARDAY", "BYWEEKNO", "BYHOUR", "BYMINUTE"].find((k) => parts[k]);
  if (unsupported) return { problem: "It uses a repeat pattern No SAS Business does not support yet." };
  const startWeekday = new Date(`${start.date}T00:00:00Z`).getUTCDay() as Weekday;
  switch (parts.FREQ) {
    case "DAILY":
      if (interval !== 1 || parts.BYDAY) return { problem: "It repeats every few days, which is not supported. Use a weekly pattern instead." };
      return { recurrence: { freq: "daily", interval: 1, end } };
    case "WEEKLY": {
      const days = (parts.BYDAY ? parts.BYDAY.split(",") : [Object.keys(ICS_DAYS)[startWeekday]!]).map((d) => ICS_DAYS[d.slice(-2)]);
      if (days.some((d) => d === undefined)) return { problem: "Its days of the week could not be read." };
      return { recurrence: { freq: "weekly", interval, weekdays: days as Weekday[], end } };
    }
    case "MONTHLY":
    case "YEARLY": {
      const months = parts.FREQ === "YEARLY" ? interval * 12 : interval;
      if (parts.BYMONTH && parts.FREQ === "MONTHLY") return { problem: "It repeats only in some months, which is not supported." };
      if (parts.BYDAY) {
        const m = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(parts.BYDAY);
        if (!m || !m[1]) return { problem: "It uses a repeat pattern No SAS Business does not support yet." };
        const nth = Number(m[1]);
        const startNth = Math.ceil(Number(start.date.slice(8, 10)) / 7);
        const lastOfMonth = Number(start.date.slice(8, 10)) + 7 > new Date(Date.UTC(Number(start.date.slice(0, 4)), Number(start.date.slice(5, 7)), 0)).getUTCDate();
        const matches = ICS_DAYS[m[2]!] === startWeekday && (nth === -1 ? lastOfMonth && startNth >= 4 : nth === startNth && nth <= 4);
        if (!matches) return { problem: "Its monthly pattern does not match its first date." };
        if (nth === -1 && startNth === 4) return { problem: "It repeats on the last weekday of the month starting from a fourth weekday, which is not supported yet." };
        return { recurrence: { freq: "monthly", interval: months, monthlyBy: "weekdayOfMonth", end } };
      }
      return { recurrence: { freq: "monthly", interval: months, monthlyBy: "dayOfMonth", end } };
    }
    default:
      return { problem: "It uses a repeat pattern No SAS Business does not support yet." };
  }
}

export interface ImportedEvent {
  /** Stable key for the preview. */
  key: string;
  title: string;
  schedule: Schedule;
  /** Set when the event cannot be imported; it is shown but not selectable. */
  problem?: string;
}

/**
 * Reads a calendar file into appointments in the business's time zone.
 * Repeating events with no end become series that repeat forever. Events and
 * visits before `fromDate` are left out (history stays in Google Calendar).
 */
export function parseIcs(text: string, businessTz: string, fromDate: string): ImportedEvent[] {
  const lines = unfold(text);
  const events: Prop[][] = [];
  let current: Prop[] | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") current = [];
    else if (line === "END:VEVENT") {
      if (current) events.push(current);
      current = null;
    } else if (current) current.push(parseProp(line));
  }

  const fromN = toDay(fromDate);
  const masters = new Map<string, ImportedEvent>();
  const overrides: Array<{ uid: string; originalDate: string; event: ImportedEvent | null }> = [];
  const out: ImportedEvent[] = [];

  events.forEach((props, index) => {
    const get = (n: string) => props.find((p) => p.name === n);
    const all = (n: string) => props.filter((p) => p.name === n);
    const uid = get("UID")?.value ?? `event-${index}`;
    const title = unescapeText(get("SUMMARY")?.value ?? "(no title)") || "(no title)";
    const status = get("STATUS")?.value.toUpperCase();
    const dtstart = get("DTSTART");
    const start = dtstart ? parseWhen(dtstart.value, dtstart.params, businessTz) : null;
    const key = `${uid}#${index}`;
    const recurrenceId = get("RECURRENCE-ID");

    let durationMinutes = 60;
    const dtend = get("DTEND");
    const end = dtend ? parseWhen(dtend.value, dtend.params, businessTz) : null;
    if (start && end) durationMinutes = Math.round((end.ms - start.ms) / 60000);
    else if (get("DURATION")) durationMinutes = parseDuration(get("DURATION")!.value) ?? 60;

    const make = (schedule: Schedule, problem?: string): ImportedEvent => ({ key, title, schedule, ...(problem ? { problem } : {}) });
    const placeholder: Schedule = { startDate: start?.date ?? fromDate, startMinute: start?.minute ?? 0, durationMinutes, recurrence: null };

    if (recurrenceId) {
      const orig = parseWhen(recurrenceId.value, recurrenceId.params, businessTz);
      if (!orig) return;
      const moved = status === "CANCELLED" || !start || start.allDay ? null : make({ ...placeholder, startDate: start.date, startMinute: start.minute });
      overrides.push({ uid, originalDate: orig.date, event: moved });
      return;
    }
    if (status === "CANCELLED") return;
    if (!start) return out.push(make(placeholder, "Its start time could not be read."));
    if (start.allDay) return out.push(make(placeholder, "All-day events are not appointments."));

    const rrule = get("RRULE");
    let schedule: Schedule = { startDate: start.date, startMinute: start.minute, durationMinutes, recurrence: null };
    if (rrule) {
      const mapped = mapRrule(rrule.value, start, businessTz);
      if ("problem" in mapped) return out.push(make(schedule, mapped.problem));
      const skipDates = all("EXDATE")
        .flatMap((p) => p.value.split(",").map((v) => parseWhen(v, p.params, businessTz)?.date))
        .filter((d): d is string => !!d);
      schedule = { ...schedule, recurrence: mapped.recurrence, skipDates };
    }
    const problem = validateSchedule(schedule);
    if (problem) return out.push(make(schedule, problem));
    const ev = make(schedule);
    masters.set(uid, ev);
    out.push(ev);
  });

  // Moved or cancelled single visits of a series.
  for (const o of overrides) {
    const master = masters.get(o.uid);
    if (master?.schedule.recurrence) master.schedule.skipDates = [...(master.schedule.skipDates ?? []), o.originalDate];
    if (o.event && (!validateSchedule(o.event.schedule))) out.push({ ...o.event, title: master?.title ?? o.event.title });
  }

  // Leave out history: past one-time visits, and series that ended. Weekly and
  // daily series that started earlier now start at their first visit from `fromDate`.
  return out.flatMap((ev): ImportedEvent[] => {
    if (ev.problem) return toDay(ev.schedule.startDate) >= fromN || ev.schedule.recurrence ? [ev] : [];
    const s = ev.schedule;
    if (!s.recurrence) return toDay(s.startDate) >= fromN ? [ev] : [];
    const last = lastDay(s);
    if (last !== null && last < fromN) return [];
    if (toDay(s.startDate) >= fromN || s.recurrence.freq === "monthly") return [ev];
    const next = occurrenceDays({ ...s, skipDates: [] }, fromN, fromN + 7 * 8 + 1)[0];
    if (next === undefined) return [];
    let recurrence = s.recurrence;
    if (recurrence.end.type === "count") {
      const before = occurrenceDays({ ...s, skipDates: [] }, toDay(s.startDate), next).length;
      recurrence = { ...recurrence, end: { type: "count", count: recurrence.end.count - before } };
    }
    const skipDates = (s.skipDates ?? []).filter((d) => toDay(d) >= next);
    return [{ ...ev, schedule: { ...s, startDate: fromDay(next), recurrence, skipDates } }];
  });
}

/** The client whose name appears in an event title (the longest match wins), or null. */
export function matchClientByTitle<T extends { name: string }>(title: string, clients: T[]): T | null {
  const t = ` ${norm(title)} `;
  let best: T | null = null;
  for (const c of clients) {
    const n = norm(c.name);
    if (n.length >= 3 && t.includes(` ${n} `) && (!best || n.length > norm(best.name).length)) best = c;
  }
  return best;
}

// ---- Customer balances (QuickBooks "Customer Balance Summary" or customer list) --------

/** "-125.00", "(125.00)", "$1,250.50", "-$5" -> signed cents; null when it is not an amount. */
export function parseAmountCents(text: string): number | null {
  let t = String(text ?? "").trim().replace(/\s/g, "");
  if (!t) return null;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  t = t.replace(/^\$-/, "-").replace(/^-\$/, "-").replace(/^\$/, "").replace(/,/g, "");
  if (t.startsWith("-")) {
    negative = !negative;
    t = t.slice(1);
  }
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  const cents = Number(w) * 100 + Number(f.padEnd(2, "0"));
  return negative ? -cents : cents;
}

export interface CustomerBalance {
  name: string;
  /** Signed: below zero is credit the customer has (they paid ahead); above zero is what they owe. */
  cents: number;
}

/**
 * Reads customer balances from a QuickBooks export: the Customer Balance Summary report
 * (Online or Desktop) or a customer list with a Balance / Open balance column.
 * Skips titles, blank rows and totals. Returns null when no balance column is found.
 */
export function parseCustomerBalances(rows: string[][]): CustomerBalance[] | null {
  const isBalance = (s: string) => ["total", "balance", "open balance", "balance total", "customer balance", "amount"].includes(norm(s));
  let headerRow = -1;
  let balanceCol: number | null = null;
  for (let i = 0; i < Math.min(rows.length, 15) && headerRow === -1; i++) {
    const idx = (rows[i] ?? []).findIndex((c) => isBalance(String(c ?? "")));
    if (idx > 0) {
      headerRow = i;
      balanceCol = idx;
    }
  }
  // QuickBooks Desktop heads the column with the report date ("Dec 1, 26"): use the rightmost column of amounts.
  if (balanceCol === null) {
    const width = Math.max(0, ...rows.map((r) => r.length));
    for (let c = width - 1; c > 0 && balanceCol === null; c--) {
      const vals = rows.map((r) => String(r[c] ?? "").trim()).filter(Boolean);
      if (vals.length && vals.filter((v) => parseAmountCents(v) !== null).length >= Math.max(1, vals.length * 0.6)) balanceCol = c;
    }
    if (balanceCol === null) return null;
    headerRow = rows.findIndex((r) => parseAmountCents(String(r[balanceCol!] ?? "")) !== null) - 1;
  }
  const header = rows[headerRow] ?? [];
  const named = headerRow >= 0 ? detectClientColumns(header).name : null;
  const nameCol = named !== null && named !== balanceCol ? named : 0;
  const out: CustomerBalance[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(headerRow + 1)) {
    const name = String(r[nameCol] ?? "").replace(/\s+/g, " ").trim();
    if (!name || /^total\b/i.test(name)) continue;
    const cents = parseAmountCents(String(r[balanceCol!] ?? ""));
    if (cents === null || cents === 0) continue;
    const key = norm(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: name.slice(0, 120), cents });
  }
  return out;
}
