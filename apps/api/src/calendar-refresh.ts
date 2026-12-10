import { busyFromIcs, calendarHostAllowed, fromDay, toDay, utcToZoned } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { inTransaction } from "./routes/scheduling.js";

/**
 * Busy times from people's own calendars (Google, Apple iCloud, Outlook): each calendar's secret address
 * is read every 15 minutes, and its events become Busy times for that person. Only known calendar
 * services are contacted, over HTTPS, with a time and size limit; redirects must stay on them.
 */

export class CalendarFetchError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

const MAX_BYTES = 5_000_000;
const REFRESH_EVERY_MS = 15 * 60_000;
/** Busy times are kept from yesterday to this many days ahead. */
export const BUSY_DAYS_AHEAD = 400;

async function fetchCalendarText(address: string): Promise<string> {
  let url = new URL(address);
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" || !calendarHostAllowed(url.hostname)) throw new CalendarFetchError("The calendar sent us somewhere else. Copy its address again.");
    let res: Response;
    try {
      res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { accept: "text/calendar, */*;q=0.5", "user-agent": "NoSASBusiness-CalendarSync/1.0" } });
    } catch {
      throw new CalendarFetchError("Couldn't reach the calendar just now. We'll try again in a few minutes.");
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url);
      continue;
    }
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
      throw new CalendarFetchError("This calendar address no longer works (it may have been reset). Copy the new secret address and add it again.");
    }
    if (!res.ok || !res.body) throw new CalendarFetchError("Couldn't reach the calendar just now. We'll try again in a few minutes.");
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new CalendarFetchError("This calendar is too big to read (over 5 MB).");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  throw new CalendarFetchError("The calendar sent us somewhere else. Copy its address again.");
}

/** How calendars are fetched (tests replace `get`). */
export const calendarFetcher: { get: (url: string) => Promise<string> } = { get: fetchCalendarText };

/** Reads one calendar now and replaces its Busy times. Never throws for the calendar's own problems. */
export async function refreshCalendarLink(db: Db, crypto: FieldCrypto, linkId: string): Promise<{ ok: boolean; busyCount: number; error: string | null; unreadable: number }> {
  const link = (
    await db.query<{ id: string; business_id: string; user_id: string; url_enc: string; timezone: string }>(
      "SELECT l.id, l.business_id, l.user_id, l.url_enc, b.timezone FROM calendar_links l JOIN businesses b ON b.id = l.business_id WHERE l.id = $1",
      [linkId],
    )
  ).rows[0];
  if (!link) return { ok: false, busyCount: 0, error: "This calendar was removed.", unreadable: 0 };
  const today = utcToZoned(Date.now(), link.timezone).date;
  let error: string | null = null;
  let blocks: ReturnType<typeof busyFromIcs>["blocks"] = [];
  let unreadable = 0;
  try {
    const text = await calendarFetcher.get(crypto.decrypt(link.url_enc));
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new CalendarFetchError("That address isn't a calendar. Use the secret address in iCal format.");
    ({ blocks, unreadable } = busyFromIcs(text, link.timezone, fromDay(toDay(today) - 1), fromDay(toDay(today) + BUSY_DAYS_AHEAD)));
  } catch (err) {
    error = err instanceof CalendarFetchError ? err.reason : "This calendar couldn't be read.";
  }
  if (error) {
    // Busy times already read stay until the calendar can be read again.
    await db.query("UPDATE calendar_links SET checked_at = now(), error = $2 WHERE id = $1", [link.id, error]);
    return { ok: false, busyCount: 0, error, unreadable: 0 };
  }
  await inTransaction(db, async (c) => {
    await c.query("DELETE FROM calendar_busy WHERE link_id = $1", [link.id]);
    if (blocks.length) {
      await c.query(
        `INSERT INTO calendar_busy (business_id, user_id, link_id, start_date, start_minute, duration_minutes, title_enc)
         SELECT $1, $2, $3, d, s, n, t FROM unnest($4::text[], $5::int[], $6::int[], $7::text[]) AS x(d, s, n, t)`,
        [link.business_id, link.user_id, link.id, blocks.map((b) => b.date), blocks.map((b) => b.startMinute), blocks.map((b) => b.durationMinutes), blocks.map((b) => crypto.encrypt(b.title))],
      );
    }
    await c.query("UPDATE calendar_links SET checked_at = now(), ok_at = now(), error = NULL, busy_count = $2 WHERE id = $1", [link.id, blocks.length]);
  });
  return { ok: true, busyCount: blocks.length, error: null, unreadable };
}

/** Background job: calendars not read in the last 15 minutes, a few at a time. */
export async function refreshDueCalendars(db: Db, crypto: FieldCrypto, limit = 25): Promise<{ ok: number; failed: number }> {
  const due = (
    await db.query<{ id: string }>("SELECT id FROM calendar_links WHERE checked_at IS NULL OR checked_at < now() - make_interval(secs => $1) ORDER BY checked_at NULLS FIRST LIMIT $2", [
      REFRESH_EVERY_MS / 1000,
      limit,
    ])
  ).rows;
  let ok = 0, failed = 0;
  for (const d of due) {
    const r = await refreshCalendarLink(db, crypto, d.id);
    if (r.ok) ok++;
    else failed++;
  }
  return { ok, failed };
}
