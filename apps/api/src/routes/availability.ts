import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, describeSchedule, fromDay, occurrenceDays, toDay, validateHours, type HoursRange, type Recurrence } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { HIDDEN_CLIENT, visibleClientIds } from "../client-access.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");

export async function registerAvailability(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  /** Owners and admins manage everyone's hours; staff manage their own. */
  async function canManageStaff(businessId: string, req: Parameters<typeof requireMembership>[1], userId: string) {
    const m = await requireMembership(db, req, businessId, "schedule:read");
    if (m.userId !== userId && !can(m.role, "members:manage")) throw new HttpError(403, "forbidden", "Only owners and admins can change someone else's hours.");
    const ok = await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, userId]);
    if (!ok.rowCount) throw new HttpError(404, "not_found");
    return m;
  }

  app.get<{ Params: { id: string; userId: string } }>("/api/businesses/:id/staff/:userId/hours", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const userId = z.uuid().parse(req.params.userId);
    const { rows } = await db.query(
      "SELECT weekday, start_minute, end_minute FROM staff_hours WHERE business_id = $1 AND user_id = $2 ORDER BY weekday, start_minute",
      [m.businessId, userId],
    );
    return { hours: rows.map((r) => ({ weekday: r.weekday, startMinute: r.start_minute, endMinute: r.end_minute })) };
  });

  app.put<{ Params: { id: string; userId: string } }>("/api/businesses/:id/staff/:userId/hours", async (req) => {
    const userId = z.uuid().parse(req.params.userId);
    const m = await canManageStaff(req.params.id, req, userId);
    const { hours } = z
      .object({ hours: z.array(z.object({ weekday: z.number().int(), startMinute: z.number().int(), endMinute: z.number().int() })).max(28) })
      .parse(req.body);
    const problem = validateHours(hours as HoursRange[]);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM staff_hours WHERE business_id = $1 AND user_id = $2", [m.businessId, userId]);
      for (const h of hours) {
        await client.query("INSERT INTO staff_hours (business_id, user_id, weekday, start_minute, end_minute) VALUES ($1,$2,$3,$4,$5)", [
          m.businessId, userId, h.weekday, h.startMinute, h.endMinute,
        ]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "staff.hours_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId, ip: req.ip });
    return { hours };
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/time-off", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const { rows } = await db.query(
      "SELECT id, user_id, start_date, end_date, label FROM staff_time_off WHERE business_id = $1 AND end_date >= $2 ORDER BY start_date",
      [m.businessId, fromDay(Math.floor(Date.now() / 86400000) - 1)],
    );
    return { timeOff: rows.map((t) => ({ id: t.id, userId: t.user_id, startDate: t.start_date, endDate: t.end_date, label: t.label })) };
  });

  /**
   * Adds time off and lists the visits that fall in it (for example from a
   * never-ending series), so they can be moved or cancelled. Nothing is cancelled
   * automatically.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/time-off", async (req, reply) => {
    const b = z
      .object({ userId: z.uuid(), startDate: date, endDate: date, label: z.string().trim().max(80).optional().default("") })
      .parse(req.body);
    const m = await canManageStaff(req.params.id, req, b.userId);
    if (b.endDate < b.startDate) throw new HttpError(400, "invalid_input", "The last day off must be on or after the first.");
    if (toDay(b.endDate) - toDay(b.startDate) > 366) throw new HttpError(400, "invalid_input", "Add time off one year at a time at most.");
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO staff_time_off (business_id, user_id, start_date, end_date, label, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [m.businessId, b.userId, b.startDate, b.endDate, b.label, m.userId],
    );
    const appts = await db.query<{
      id: string; client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; client_name_enc: string;
    }>(
      `SELECT a.id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, c.name_enc AS client_name_enc
         FROM appointments a JOIN clients c ON c.id = a.client_id
        WHERE a.business_id = $1 AND a.staff_user_id = $2 AND a.cancelled_at IS NULL AND a.start_date <= $3
          AND ${mayOccurOnOrAfter("a", 4)}`,
      [m.businessId, b.userId, b.endDate, fromDay(toDay(b.startDate) - 1)],
    );
    const showNames = can(m.role, "phi:read");
    const visible = showNames ? await visibleClientIds(db, m.businessId, m.userId) : new Set<string>();
    const affected = appts.rows
      .flatMap((a) => {
        const schedule = { startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates };
        return occurrenceDays(schedule, toDay(b.startDate), toDay(b.endDate) + 1).map((d) => ({
          appointmentId: a.id,
          date: fromDay(d),
          startMinute: a.start_minute,
          clientName: visible.has(a.client_id) ? crypto.decrypt(a.client_name_enc) : showNames ? HIDDEN_CLIENT : "Client",
          summary: describeSchedule(schedule),
        }));
      })
      .sort((x, y) => x.date.localeCompare(y.date) || x.startMinute - y.startMinute);
    await recordAudit(db, { action: "staff.time_off_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "time_off", resourceId: rows[0]!.id, ip: req.ip, metadata: { affected: affected.length } });
    return reply.status(201).send({ id: rows[0]!.id, affected });
  });

  app.delete<{ Params: { id: string; timeOffId: string } }>("/api/businesses/:id/time-off/:timeOffId", async (req) => {
    const id = z.uuid().safeParse(req.params.timeOffId);
    if (!id.success) throw new HttpError(404, "not_found");
    const m0 = await requireMembership(db, req, req.params.id, "schedule:read");
    const row = (await db.query("SELECT user_id FROM staff_time_off WHERE id = $1 AND business_id = $2", [id.data, m0.businessId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    const m = await canManageStaff(req.params.id, req, row.user_id);
    await db.query("DELETE FROM staff_time_off WHERE id = $1", [id.data]);
    await recordAudit(db, { action: "staff.time_off_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "time_off", resourceId: id.data, ip: req.ip });
    return { ok: true };
  });
}
