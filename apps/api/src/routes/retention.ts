import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  RETENTION, can, fromDay, needsFollowUp, occurrenceDays, retentionNumbers, retentionStatus, suggestedNextVisit, toDay, utcToZoned,
  type ClientHistory, type Recurrence,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

/** How far back visits are read: enough for a year's gap plus the numbers' look-back. */
const HISTORY_DAYS = 730;
const AHEAD_DAYS = 400;

interface Row { id: string; name_enc: string; phone_enc: string | null; email_enc: string | null; retention_snooze_until: string | null; retention_off: boolean }

/**
 * Customer retention: who is due for a visit and hasn't booked, the next visit to
 * suggest at checkout, and a few numbers. For anyone who books (schedule:write), and
 * only for clients they may see. Audited with ids and counts only.
 */
export async function registerRetention(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function member(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "schedule:write")) throw new HttpError(403, "forbidden");
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    return { ...m, tz, today: utcToZoned(Date.now(), tz).date };
  }

  /** Each client's visits and bookings, plus the service and provider of their latest visit. */
  async function histories(businessId: string, tz: string, today: string, clients: Row[]) {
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

  const clientRows = (businessId: string, userId: string, one?: string) =>
    db.query<Row>(
      `SELECT c.id, c.name_enc, c.phone_enc, c.email_enc, c.retention_snooze_until, c.retention_off FROM clients c
        WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)} ${one ? "AND c.id = $3" : ""}`,
      one ? [businessId, userId, one] : [businessId, userId],
    );

  app.get<{ Params: { id: string } }>("/api/businesses/:id/retention", async (req) => {
    const m = await member(req, req.params.id);
    const clients = (await clientRows(m.businessId, m.userId)).rows;
    const all = await histories(m.businessId, m.tz, m.today, clients);
    const list: Array<Record<string, unknown>> = [];
    const notSuggested: Array<{ clientId: string; name: string }> = [];
    for (const c of clients) {
      const s = retentionStatus(all.get(c.id)!, m.today);
      if (needsFollowUp(s)) {
        list.push({
          clientId: c.id,
          name: crypto.decrypt(c.name_enc),
          phone: c.phone_enc ? crypto.decrypt(c.phone_enc) : null,
          email: c.email_enc ? crypto.decrypt(c.email_enc) : null,
          ...s,
        });
      } else if (s.state === "off") notSuggested.push({ clientId: c.id, name: crypto.decrypt(c.name_enc) });
    }
    list.sort((a, b) => (b.daysLate as number) - (a.daysLate as number));
    notSuggested.sort((a, b) => a.name.localeCompare(b.name));
    await recordAudit(db, {
      action: "retention.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip,
      metadata: { count: list.length },
    });
    return { today: m.today, clients: list, notSuggested, numbers: retentionNumbers([...all.values()], m.today) };
  });

  /** One client: where they stand, and the next visit to suggest (used after checkout). */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/retention/:clientId", async (req) => {
    const m = await member(req, req.params.id);
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    const c = (await clientRows(m.businessId, m.userId, req.params.clientId)).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    const h = (await histories(m.businessId, m.tz, m.today, [c])).get(c.id)!;
    await recordAudit(db, { action: "retention.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: c.id, ip: req.ip });
    return {
      ...retentionStatus(h, m.today),
      suggestedDate: suggestedNextVisit(h, m.today),
      serviceId: h.latest?.serviceId ?? null,
      staffUserId: h.latest?.staffUserId ?? null,
    };
  });

  /** "Skip for now" (30 days), "Don't suggest", or "Suggest again". */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/retention/:clientId", async (req) => {
    const m = await member(req, req.params.id);
    const { action } = z.object({ action: z.enum(["skip", "off", "on"]) }).parse(req.body);
    if (!z.uuid().safeParse(req.params.clientId).success) throw new HttpError(404, "not_found");
    const until = action === "skip" ? fromDay(toDay(m.today) + RETENTION.snoozeDays) : null;
    const r = await db.query(
      `UPDATE clients c SET retention_snooze_until = $4, retention_off = $5
        WHERE c.business_id = $1 AND c.id = $3 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`,
      [m.businessId, m.userId, req.params.clientId, until, action === "off"],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, {
      action: "client.retention_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip,
      metadata: { action },
    });
    return { ok: true, snoozeUntil: until };
  });
}
