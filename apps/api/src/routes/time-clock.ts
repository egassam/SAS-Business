import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { can, hoursWorked, utcToZoned, workweekStart, zonedToUtc, type ClockShift } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { inTransaction } from "./scheduling.js";

type Q = Pick<Db, "query">;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Choose a date.");
const minute = z.number().int().min(0).max(1439);
const DAY_MS = 86_400_000;
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

interface Row {
  id: string;
  user_id: string;
  started_at: Date;
  ended_at: Date | null;
  changed_by: string | null;
  breaks: Array<{ start: number; end: number | null; paid: boolean }> | null;
}

const toShift = (r: Row): ClockShift => ({ start: r.started_at.getTime(), end: r.ended_at?.getTime() ?? null, breaks: (r.breaks ?? []).map((b) => ({ ...b })) });

/** Shifts touching these days (in the business's time zone), of everyone or one person. */
async function shiftsBetween(q: Q, businessId: string, from: string, to: string, timeZone: string, userId?: string): Promise<Row[]> {
  const ms = (d: string) => new Date(zonedToUtc(Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10)), 0, 0, 0, timeZone));
  return (
    await q.query<Row>(
      `SELECT e.id, e.user_id, e.started_at, e.ended_at, e.changed_by,
              (SELECT json_agg(json_build_object('start', (extract(epoch FROM b.started_at) * 1000)::bigint, 'end', (extract(epoch FROM b.ended_at) * 1000)::bigint, 'paid', b.paid) ORDER BY b.started_at)
                 FROM time_breaks b WHERE b.entry_id = e.id) AS breaks
         FROM time_entries e
        WHERE e.business_id = $1 AND e.removed_at IS NULL AND e.started_at < $3 AND (e.ended_at IS NULL OR e.ended_at > $2) AND ($4::uuid IS NULL OR e.user_id = $4)
        ORDER BY e.started_at`,
      [businessId, ms(from), ms(plus(to, 1)), userId ?? null],
    )
  ).rows;
}

/** For payroll: one person's finished shifts in a pay period, or null when they have none. */
export async function clockHours(q: Q, businessId: string, userId: string | null, from: string, to: string): Promise<{ hours: number; overtimeHours: number } | null> {
  if (!userId) return null;
  const tz = (await q.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  const shifts = (await shiftsBetween(q, businessId, workweekStart(from), to, tz, userId)).filter((r) => r.ended_at).map(toShift);
  const h = hoursWorked(shifts, from, to, tz, Date.now());
  return h.days.length ? { hours: h.regular, overtimeHours: h.overtime } : null;
}

export function registerTimeClock(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  type P = { Params: { id: string } };
  const manages = (m: MembershipContext) => can(m.role, "members:manage");
  const tzOf = async (businessId: string) => (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  const audit = (req: FastifyRequest, m: MembershipContext, action: string, resourceId?: string, metadata?: Record<string, string | number | boolean>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "time_entry", ...(resourceId ? { resourceId } : {}), ip: req.ip, ...(metadata ? { metadata } : {}) });
  /** One change at a time for a person, so two taps can't make two shifts. */
  const lock = (c: Q, businessId: string, userId: string) => c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 19))", [`${businessId}:${userId}`]);

  async function mine(m: MembershipContext) {
    const on = (await db.query<{ time_clock: boolean }>("SELECT time_clock FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId])).rows[0]!.time_clock;
    const e = (await db.query("SELECT id, started_at FROM time_entries WHERE business_id = $1 AND user_id = $2 AND ended_at IS NULL AND removed_at IS NULL", [m.businessId, m.userId])).rows[0];
    const b = e && (await db.query("SELECT started_at, paid FROM time_breaks WHERE entry_id = $1 AND ended_at IS NULL", [e.id])).rows[0];
    return {
      // Turned off while clocked in: they can still clock out.
      on: on || !!e,
      manages: manages(m),
      current: e ? { startedAt: e.started_at as Date, break: b ? { startedAt: b.started_at as Date, paid: b.paid as boolean } : null } : null,
    };
  }

  app.get<P>("/api/businesses/:id/time-clock", async (req) => mine(await requireMembership(db, req, req.params.id, null)));

  app.post<P>("/api/businesses/:id/time-clock", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const { action } = z.object({ action: z.enum(["in", "out", "paid_break", "unpaid_break", "end_break"]) }).parse(req.body);
    const entryId = await inTransaction(db, async (c) => {
      await lock(c, m.businessId, m.userId);
      const open = (await c.query<{ id: string }>("SELECT id FROM time_entries WHERE business_id = $1 AND user_id = $2 AND ended_at IS NULL AND removed_at IS NULL", [m.businessId, m.userId])).rows[0];
      if (action === "in") {
        if (open) throw new HttpError(409, "already_in", "You're already clocked in.");
        const on = (await c.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2 AND time_clock", [m.businessId, m.userId])).rowCount;
        if (!on) throw new HttpError(403, "clock_off", "The time clock isn't on for you. Ask the owner to turn it on.");
        // A shift the owner added that covers right now: starting another would count the time twice.
        const over = (await c.query("SELECT 1 FROM time_entries WHERE business_id = $1 AND user_id = $2 AND removed_at IS NULL AND ended_at > now()", [m.businessId, m.userId])).rowCount;
        if (over) throw new HttpError(409, "overlap", "Your hours already have a shift that covers right now. Ask the owner to check it.");
        return (await c.query<{ id: string }>("INSERT INTO time_entries (business_id, user_id, started_at) VALUES ($1,$2,clock_timestamp()) RETURNING id", [m.businessId, m.userId])).rows[0]!.id;
      }
      if (!open) throw new HttpError(409, "not_in", "You're not clocked in.");
      const onBreak = (await c.query<{ id: string }>("SELECT id FROM time_breaks WHERE entry_id = $1 AND ended_at IS NULL", [open.id])).rows[0];
      if (action === "paid_break" || action === "unpaid_break") {
        if (onBreak) throw new HttpError(409, "on_break", "You're already on a break.");
        await c.query("INSERT INTO time_breaks (entry_id, started_at, paid) VALUES ($1, clock_timestamp(), $2)", [open.id, action === "paid_break"]);
        return open.id;
      }
      if (action === "end_break" && !onBreak) throw new HttpError(409, "not_on_break", "You're not on a break.");
      // Clocking out also ends a break.
      await c.query("UPDATE time_breaks SET ended_at = clock_timestamp() WHERE entry_id = $1 AND ended_at IS NULL", [open.id]);
      if (action === "out") await c.query("UPDATE time_entries SET ended_at = clock_timestamp() WHERE id = $1", [open.id]);
      return open.id;
    });
    await audit(req, m, `time_clock.${action}`, entryId);
    return mine(m);
  });

  /** Hours by person: your own, or everyone's for an owner or admin. */
  app.get<P & { Querystring: { from?: string; to?: string; all?: string } }>("/api/businesses/:id/time-clock/hours", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const { from, to } = z.object({ from: day, to: day }).parse({ from: req.query.from, to: req.query.to });
    if (to < from) throw new HttpError(400, "invalid_input", "The last day is before the first day.");
    if (Date.parse(to) - Date.parse(from) > 400 * DAY_MS) throw new HttpError(400, "invalid_input", "Choose a year or less.");
    const all = req.query.all === "true";
    if (all && !manages(m)) throw new HttpError(403, "forbidden");
    const tz = await tzOf(m.businessId);
    const rows = await shiftsBetween(db, m.businessId, workweekStart(from), to, tz, all ? undefined : m.userId);
    const people = (
      await db.query<{ id: string; name_enc: string; time_clock: boolean | null }>(
        `SELECT u.id, u.name_enc, ms.time_clock FROM users u LEFT JOIN memberships ms ON ms.user_id = u.id AND ms.business_id = $1
          WHERE ($2::boolean AND ms.user_id IS NOT NULL) OR u.id = ANY($3::uuid[]) OR u.id = $4`,
        [m.businessId, all, [...new Set(rows.map((r) => r.user_id))], m.userId],
      )
    ).rows;
    const now = Date.now();
    const result = people
      .map((p) => {
        const own = rows.filter((r) => r.user_id === p.id);
        const h = hoursWorked(own.map(toShift), from, to, tz, now);
        return {
          userId: p.id, name: crypto.decrypt(p.name_enc), on: !!p.time_clock, left: p.time_clock === null, regular: h.regular, overtime: h.overtime,
          shifts: own
            .filter((r) => utcToZoned((r.ended_at?.getTime() ?? now) - 1, tz).date >= from)
            .map((r) => ({ id: r.id, startedAt: r.started_at, endedAt: r.ended_at, changed: !!r.changed_by, breaks: (r.breaks ?? []).map((b) => ({ startedAt: new Date(b.start), endedAt: b.end ? new Date(b.end) : null, paid: b.paid })) }))
            .reverse(),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    if (all) await audit(req, m, "time_clock.hours_view", undefined, { people: result.length });
    return { from, to, people: result };
  });

  /** Who uses the clock. */
  app.put<P & { Params: { userId: string } }>("/api/businesses/:id/time-clock/people/:userId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    const userId = z.uuid().safeParse(req.params.userId);
    const r = userId.success ? await db.query("UPDATE memberships SET time_clock = $3 WHERE business_id = $1 AND user_id = $2", [m.businessId, userId.data, on]) : null;
    if (!r?.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "time_clock.person_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId.data!, ip: req.ip, metadata: { on } });
    return { ok: true };
  });

  // ---- Corrections, by an owner or admin ----
  const shiftBody = z.object({
    date: day,
    startMinute: minute,
    /** At or before the start means the next day. */
    endMinute: minute,
    unpaidBreakMinutes: z.number().int().min(0).max(720).default(0),
  });

  async function saveShift(req: FastifyRequest, m: MembershipContext, userId: string, entryId: string | null, body: unknown): Promise<string> {
    const b = shiftBody.parse(body);
    const tz = await tzOf(m.businessId);
    const at = (d: string, min: number) => zonedToUtc(Number(d.slice(0, 4)), Number(d.slice(5, 7)), Number(d.slice(8, 10)), Math.floor(min / 60), min % 60, 0, tz);
    const start = at(b.date, b.startMinute);
    const end = at(b.endMinute <= b.startMinute ? plus(b.date, 1) : b.date, b.endMinute);
    if (end <= start) throw new HttpError(400, "invalid_input", "The end is before the start.");
    if (end > Date.now()) throw new HttpError(400, "invalid_input", "That shift ends in the future. Check the date and times.");
    if (b.unpaidBreakMinutes * 60_000 >= end - start) throw new HttpError(400, "invalid_input", "The unpaid break is as long as the shift.");
    const id = await inTransaction(db, async (c) => {
      await lock(c, m.businessId, userId);
      const clash = (
        await c.query("SELECT 1 FROM time_entries WHERE business_id = $1 AND user_id = $2 AND removed_at IS NULL AND id IS DISTINCT FROM $3::uuid AND started_at < $5 AND COALESCE(ended_at, 'infinity') > $4 LIMIT 1", [
          m.businessId, userId, entryId, new Date(start), new Date(end),
        ])
      ).rowCount;
      if (clash) throw new HttpError(409, "overlap", "That overlaps another of their shifts.");
      let id = entryId;
      let keep = false;
      if (id) {
        const old = (await c.query("SELECT started_at, ended_at, before_change FROM time_entries WHERE id = $1 AND business_id = $2 AND user_id = $3 AND removed_at IS NULL FOR UPDATE", [id, m.businessId, userId])).rows[0];
        if (!old) throw new HttpError(404, "not_found");
        const breaks = (await c.query("SELECT started_at, ended_at, paid FROM time_breaks WHERE entry_id = $1 ORDER BY started_at", [id])).rows;
        const unpaid = Math.round(breaks.filter((x) => !x.paid).reduce((t, x) => t + ((x.ended_at ?? new Date(end)) as Date).getTime() - (x.started_at as Date).getTime(), 0) / 60_000);
        // The breaks as they were clocked stay when the minutes weren't changed and they still fit.
        keep = unpaid === b.unpaidBreakMinutes && breaks.every((x) => x.ended_at && x.started_at.getTime() >= start && x.ended_at.getTime() <= end);
        // What was first clocked is kept, however many times it's corrected.
        const before = old.before_change ?? { startedAt: old.started_at, endedAt: old.ended_at, breaks: breaks.map((x) => ({ startedAt: x.started_at, endedAt: x.ended_at, paid: x.paid })) };
        await c.query("UPDATE time_entries SET started_at = $2, ended_at = $3, changed_by = $4, changed_at = now(), before_change = $5 WHERE id = $1", [id, new Date(start), new Date(end), m.userId, JSON.stringify(before)]);
      } else {
        id = (
          await c.query<{ id: string }>("INSERT INTO time_entries (business_id, user_id, started_at, ended_at, changed_by, changed_at) VALUES ($1,$2,$3,$4,$5,now()) RETURNING id", [m.businessId, userId, new Date(start), new Date(end), m.userId])
        ).rows[0]!.id;
      }
      if (!keep) {
        await c.query("DELETE FROM time_breaks WHERE entry_id = $1", [id]);
        if (b.unpaidBreakMinutes) {
          const from = start + Math.floor((end - start - b.unpaidBreakMinutes * 60_000) / 2);
          await c.query("INSERT INTO time_breaks (entry_id, started_at, ended_at, paid) VALUES ($1,$2,$3,false)", [id, new Date(from), new Date(from + b.unpaidBreakMinutes * 60_000)]);
        }
      }
      return id!;
    });
    await audit(req, m, entryId ? "time_clock.shift_update" : "time_clock.shift_add", id);
    return id;
  }

  app.post<P>("/api/businesses/:id/time-clock/shifts", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const { userId } = z.object({ userId: z.uuid() }).parse(req.body);
    if (!(await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, userId])).rowCount) throw new HttpError(404, "not_found");
    return reply.status(201).send({ id: await saveShift(req, m, userId, null, req.body) });
  });

  const entryOf = async (m: MembershipContext, entryId: string) => {
    const id = z.uuid().safeParse(entryId);
    const e = id.success ? (await db.query<{ user_id: string }>("SELECT user_id FROM time_entries WHERE id = $1 AND business_id = $2 AND removed_at IS NULL", [id.data, m.businessId])).rows[0] : undefined;
    if (!e) throw new HttpError(404, "not_found");
    return { id: id.data!, userId: e.user_id };
  };
  app.put<P & { Params: { entryId: string } }>("/api/businesses/:id/time-clock/shifts/:entryId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const e = await entryOf(m, req.params.entryId);
    await saveShift(req, m, e.userId, e.id, req.body);
    return { ok: true };
  });
  app.delete<P & { Params: { entryId: string } }>("/api/businesses/:id/time-clock/shifts/:entryId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "members:manage");
    const e = await entryOf(m, req.params.entryId);
    await db.query("UPDATE time_entries SET removed_at = now(), changed_by = $2, changed_at = now() WHERE id = $1", [e.id, m.userId]);
    await audit(req, m, "time_clock.shift_remove", e.id);
    return { ok: true };
  });
}
