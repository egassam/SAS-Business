import type { PoolClient } from "pg";
import { findConflicts, fromDay, toDay, type Recurrence, type Schedule } from "@sas/core";
import { mayOccurOnOrAfter } from "./appointment-range.js";
import { HttpError } from "./auth.js";
import { classBlocks } from "./class-times.js";
import type { Db } from "./db.js";

type Q = Pick<Db, "query"> | PoolClient;

interface RoomRow {
  id: string;
  name: string;
}

/** The rooms a service can use, in order; null when the business has no rooms or the service doesn't need one. */
export async function roomsForService(q: Q, businessId: string, serviceId: string | null): Promise<RoomRow[] | null> {
  const rooms = (await q.query<RoomRow>("SELECT id, name FROM rooms WHERE business_id = $1 AND active ORDER BY position, created_at", [businessId])).rows;
  if (!rooms.length) return null;
  if (!serviceId) return rooms;
  const svc = (await q.query<{ uses_room: boolean; room_ids: string[] }>("SELECT uses_room, room_ids FROM services WHERE id = $1 AND business_id = $2", [serviceId, businessId])).rows[0];
  if (!svc || !svc.uses_room) return null;
  if (!svc.room_ids.length) return rooms;
  return rooms.filter((r) => svc.room_ids.includes(r.id));
}

/** Every visit and series in these rooms that may land on or after the day before `fromDate`. */
async function roomBookings(q: Q, businessId: string, roomIds: string[], fromDate: string, excludeId?: string) {
  if (!roomIds.length) return [];
  const fromDate1 = fromDay(toDay(fromDate) - 1);
  // Group classes in these rooms count as booked too (owner, 2026-12-11: a room is never double-booked).
  const classes = (await classBlocks(q, businessId, fromDate1, { roomIds })).map((blk) => ({
    id: blk.id, room_id: blk.roomId!, start_date: blk.schedule.startDate, start_minute: blk.schedule.startMinute, duration_minutes: blk.schedule.durationMinutes,
    recurrence: blk.schedule.recurrence, skip_dates: blk.schedule.skipDates ?? [],
  }));
  const appointments = (
    await q.query<{ id: string; room_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
      `SELECT id, room_id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments
        WHERE business_id = $1 AND room_id = ANY($2) AND cancelled_at IS NULL AND ($3::uuid IS NULL OR id <> $3) AND ${mayOccurOnOrAfter("", 4)}`,
      [businessId, roomIds, excludeId ?? null, fromDate1],
    )
  ).rows;
  return [...appointments, ...classes];
}

const toSchedule = (r: { start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }): Schedule => ({
  startDate: r.start_date,
  startMinute: r.start_minute,
  durationMinutes: r.duration_minutes,
  recurrence: r.recurrence,
  skipDates: r.skip_dates,
});

/**
 * Chooses the room for a visit (or every visit of a series), inside the booking's
 * transaction. `want`: a room the person chose (checked, never swapped). Otherwise
 * `prefer` (the room it was in) if still free, else the first free room the service
 * can use. Rooms are locked per business for the transaction, so two bookings never
 * take the same room. Returns null when the business has no rooms or the service
 * needs none. With `optional` (imports), a visit with no free room gets no room
 * instead of being refused.
 */
export async function assignRoom(
  c: PoolClient,
  businessId: string,
  o: { serviceId: string | null; schedule: Schedule; want?: string | null; prefer?: string | null; excludeId?: string; optional?: boolean },
): Promise<string | null> {
  const allowed = await roomsForService(c, businessId, o.serviceId);
  if (!allowed) {
    if (o.want) throw new HttpError(400, "invalid_input", "This service doesn't use a room. Choose Any room, or change the service's rooms on the Rooms page.");
    return null;
  }
  if (!allowed.length) {
    if (o.optional) return null;
    throw new HttpError(409, "room_conflict", "None of the rooms this service uses are open. Check the Rooms page.");
  }
  let candidates: RoomRow[];
  if (o.want) {
    const r = allowed.find((x) => x.id === o.want);
    if (!r) throw new HttpError(400, "invalid_input", "This service can't use that room. Choose another room.");
    candidates = [r];
  } else {
    const p = allowed.find((x) => x.id === o.prefer);
    candidates = p ? [p, ...allowed.filter((x) => x !== p)] : allowed;
  }
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`rooms:${businessId}`]);
  const rows = await roomBookings(c, businessId, candidates.map((r) => r.id), o.schedule.startDate, o.excludeId);
  let firstClash: string | null = null;
  for (const r of candidates) {
    const clashes = rows.filter((x) => x.room_id === r.id).flatMap((x) => findConflicts(o.schedule, toSchedule(x), 1));
    if (!clashes.length) return r.id;
    const first = clashes.map((x) => x.date).sort()[0]!;
    if (!firstClash || first < firstClash) firstClash = first;
  }
  if (o.optional) return null;
  throw new HttpError(
    409,
    "room_conflict",
    o.want ? `${candidates[0]!.name} is already booked at that time on ${firstClash}. Choose another room or time.` : `No room is free at that time on ${firstClash}. Choose another time.`,
  );
}

/**
 * For online booking: the rooms a service can use, each with its visits around `day`
 * (null when no room check is needed). `exclude`: a visit being moved, so its own
 * time counts as free.
 */
export async function roomCalendars(
  q: Q,
  businessId: string,
  serviceId: string | null,
  day: string,
  exclude?: { appointmentId: string; date: string },
): Promise<Array<{ id: string; booked: Schedule[] }> | null> {
  const rooms = await roomsForService(q, businessId, serviceId);
  if (!rooms) return null;
  const rows = (await roomBookings(q, businessId, rooms.map((r) => r.id), day)).filter((a) => a.start_date <= fromDay(toDay(day) + 1));
  return rooms.map((r) => ({
    id: r.id,
    booked: rows
      .filter((a) => a.room_id === r.id && !(exclude && a.id === exclude.appointmentId && !a.recurrence))
      .map((a) => ({ ...toSchedule(a), skipDates: exclude && a.id === exclude.appointmentId ? [...a.skip_dates, exclude.date] : a.skip_dates })),
  }));
}
