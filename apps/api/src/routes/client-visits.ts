import type { FastifyInstance } from "fastify";
import { describeSchedule, fromDay, occurrenceDays, toDay, utcToZoned, type Recurrence } from "@sas/core";
import { recordAudit } from "../audit.js";
import { requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { Db } from "../db.js";

/** How far ahead a repeating series is listed. */
const AHEAD_DAYS = 365;
/** The most visits listed in each group (upcoming and past). */
export const CLIENT_VISITS_MAX = 300;

export type ClientVisitStatus = "booked" | "past" | "checked_out" | "no_show" | "late_cancel" | "cancelled" | "skipped";

export interface ClientVisit {
  appointmentId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  staffUserId: string;
  serviceName: string | null;
  status: ClientVisitStatus;
  /** "Every week on Tuesday, no end" for a repeating series; "" for a single visit. */
  repeats: string;
}

/**
 * One client's visits (owner, 2026-12-12: "a search for client so I can see all appointments of a
 * particular client"): upcoming (repeating series up to a year ahead) and past, with cancelled,
 * late cancels and no-shows marked. Anyone who can see the schedule and may see this client.
 */
export async function registerClientVisits(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/visits", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    await requireClient(db, m, req.params.clientId);
    const clientId = req.params.clientId;
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const today = utcToZoned(Date.now(), tz).date;
    const rows = (
      await db.query<{
        id: string; staff_user_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; cancelled_at: Date | null; service_name: string | null;
      }>(
        `SELECT a.id, a.staff_user_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, a.cancelled_at, s.name AS service_name
           FROM appointments a LEFT JOIN services s ON s.id = a.service_id WHERE a.business_id = $1 AND a.client_id = $2`,
        [m.businessId, clientId],
      )
    ).rows;
    const outcomes = new Map(
      (await db.query<{ appointment_id: string; visit_date: string; kind: string }>("SELECT appointment_id, visit_date, kind FROM visit_outcomes WHERE business_id = $1 AND appointment_id = ANY($2)", [m.businessId, rows.map((r) => r.id)])).rows.map(
        (r) => [`${r.appointment_id}:${r.visit_date}`, r.kind],
      ),
    );
    const sales = new Set(
      (await db.query<{ appointment_id: string; visit_date: string }>("SELECT appointment_id, visit_date FROM sales WHERE business_id = $1 AND appointment_id = ANY($2)", [m.businessId, rows.map((r) => r.id)])).rows.map(
        (r) => `${r.appointment_id}:${r.visit_date}`,
      ),
    );

    const lastDay = toDay(today) + AHEAD_DAYS;
    const visits: ClientVisit[] = [];
    for (const r of rows) {
      const schedule = { startDate: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, recurrence: r.recurrence, skipDates: r.skip_dates };
      // A whole series that was removed is gone from the schedule; a single cancelled visit is listed as cancelled.
      if (r.cancelled_at && r.recurrence) continue;
      const days = r.cancelled_at ? [toDay(r.start_date)] : occurrenceDays(schedule, toDay(r.start_date), lastDay + 1, { includeSkipped: true });
      const skipped = new Set(r.skip_dates);
      for (const d of days) {
        const date = fromDay(d);
        const key = `${r.id}:${date}`;
        const outcome = outcomes.get(key);
        const status: ClientVisitStatus =
          outcome === "late_cancel" ? "late_cancel"
          : r.cancelled_at ? "cancelled"
          : skipped.has(date) ? "skipped"
          : outcome === "no_show" ? "no_show"
          : sales.has(key) ? "checked_out"
          : date < today ? "past"
          : "booked";
        visits.push({ appointmentId: r.id, date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, staffUserId: r.staff_user_id, serviceName: r.service_name, status, repeats: r.recurrence ? describeSchedule(schedule) : "" });
      }
    }
    const upcoming = visits.filter((v) => v.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
    const past = visits.filter((v) => v.date < today).sort((a, b) => b.date.localeCompare(a.date) || b.startMinute - a.startMinute);
    await recordAudit(db, { action: "client.visits_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { count: visits.length } });
    return {
      today,
      upcoming: upcoming.slice(0, CLIENT_VISITS_MAX),
      past: past.slice(0, CLIENT_VISITS_MAX),
      /** More visits than are listed (very long repeating series). */
      more: upcoming.length > CLIENT_VISITS_MAX || past.length > CLIENT_VISITS_MAX,
    };
  });
}
