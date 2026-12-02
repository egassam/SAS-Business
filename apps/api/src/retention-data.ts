import { fromDay, occurrenceDays, toDay, type ClientHistory, type Recurrence } from "@sas/core";
import type { Db } from "./db.js";

/** How far back visits are read: enough for a year's gap plus the numbers' look-back. */
const HISTORY_DAYS = 730;
const AHEAD_DAYS = 400;

export type History = ClientHistory & { latest?: { date: string; serviceId: string | null; staffUserId: string } };

/** Each client's visits and bookings, plus the service and provider of their latest visit. */
export async function loadHistories(db: Pick<Db, "query">, businessId: string, tz: string, today: string, clients: Array<{ id: string; retention_snooze_until: string | null; retention_off: boolean }>) {
  const ids = clients.map((c) => c.id);
  const t = toDay(today);
  const appts = (
    await db.query<{
      id: string; client_id: string; staff_user_id: string; service_id: string | null; start_date: string; start_minute: number; duration_minutes: number;
      recurrence: Recurrence | null; skip_dates: string[]; booked_on: string;
    }>(
      `SELECT a.id, a.client_id, a.staff_user_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates,
              to_char(a.created_at AT TIME ZONE $3, 'YYYY-MM-DD') AS booked_on
         FROM appointments a WHERE a.business_id = $1 AND a.client_id = ANY($2) AND a.cancelled_at IS NULL`,
      [businessId, ids, tz],
    )
  ).rows;
  const missed = new Set(
    (await db.query<{ k: string }>("SELECT appointment_id || ':' || visit_date AS k FROM visit_outcomes WHERE business_id = $1 AND client_id = ANY($2)", [businessId, ids])).rows.map((r) => r.k),
  );
  const sales = (
    await db.query<{ client_id: string; d: string }>(
      `SELECT s.client_id, COALESCE(s.visit_date, s.sale_date) AS d FROM sales s
        WHERE s.business_id = $1 AND s.client_id = ANY($2)
          AND (s.appointment_id IS NOT NULL OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.kind = 'service'))`,
      [businessId, ids],
    )
  ).rows;
  const out = new Map<string, ClientHistory & { latest?: { date: string; serviceId: string | null; staffUserId: string } }>();
  for (const c of clients) out.set(c.id, { visits: [], bookings: [], snoozeUntil: c.retention_snooze_until, off: c.retention_off });
  for (const a of appts) {
    const h = out.get(a.client_id)!;
    const schedule = { startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates };
    for (const day of occurrenceDays(schedule, t - HISTORY_DAYS, t + AHEAD_DAYS)) {
      const date = fromDay(day);
      h.bookings.push({ date, bookedOn: a.booked_on });
      if (day > t || missed.has(`${a.id}:${date}`)) continue;
      // Today's visit counts once it's checked out (a sale), but its service and provider are the ones to suggest.
      if (day < t) h.visits.push(date);
      if (!h.latest || date > h.latest.date) h.latest = { date, serviceId: a.service_id, staffUserId: a.staff_user_id };
    }
  }
  for (const s of sales) out.get(s.client_id)!.visits.push(s.d);
  return out;
}

