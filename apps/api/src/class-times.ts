import type { PoolClient } from "pg";
import { classSchedule, fromDay, toDay, type Schedule, type Weekday } from "@sas/core";
import type { Db } from "./db.js";

type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

/** A class's time on the calendar of its instructor and its room: the weekly series, or one changed date. */
export interface ClassBlock {
  /** The class id (weekly series) or the session id (a changed date). */
  id: string;
  classId: string;
  name: string;
  staffUserId: string;
  roomId: string | null;
  schedule: Schedule;
}

interface ClassRow {
  id: string; name: string; instructor_user_id: string; room_id: string | null; weekdays: number[]; start_minute: number; duration_minutes: number; starts_on: string; ends_on: string | null;
}
interface SessionRow {
  id: string; class_id: string; class_date: string; instructor_user_id: string | null; room_id: string | null; start_minute: number | null; cancelled: boolean;
}

/**
 * Group classes as calendar blocks from `fromDate` on (owner, 2026-12-11: no double-booking of an
 * instructor or a room). A date that was changed (another instructor, room or time) or cancelled is left
 * out of the weekly series; a changed date is its own block. Only blocks for the instructor or rooms
 * asked for are returned. `exclude`: a class being changed (its whole series), or one date of it.
 */
export async function classBlocks(
  q: Q,
  businessId: string,
  fromDate: string,
  o: { staffUserId?: string; roomIds?: string[]; excludeClassId?: string; excludeSession?: { classId: string; date: string } } = {},
): Promise<ClassBlock[]> {
  const classes = (
    await q.query<ClassRow>(
      `SELECT id, name, instructor_user_id, room_id, weekdays, start_minute, duration_minutes, starts_on, ends_on FROM gym_classes
        WHERE business_id = $1 AND (ends_on IS NULL OR ends_on >= $2) AND ($3::uuid IS NULL OR id <> $3)`,
      [businessId, fromDate, o.excludeClassId ?? null],
    )
  ).rows;
  if (!classes.length) return [];
  const sessions = (
    await q.query<SessionRow>(
      `SELECT id, class_id, class_date, instructor_user_id, room_id, start_minute, cancelled_at IS NOT NULL AS cancelled FROM class_sessions
        WHERE business_id = $1 AND class_date >= $2 AND (cancelled_at IS NOT NULL OR instructor_user_id IS NOT NULL OR room_id IS NOT NULL OR start_minute IS NOT NULL)`,
      [businessId, fromDate],
    )
  ).rows;
  const wantsStaff = (id: string) => !o.staffUserId || id === o.staffUserId;
  const wantsRoom = (id: string | null) => !o.roomIds || (!!id && o.roomIds.includes(id));
  const out: ClassBlock[] = [];
  for (const c of classes) {
    const input = { weekdays: c.weekdays as Weekday[], startMinute: c.start_minute, durationMinutes: c.duration_minutes, startsOn: c.starts_on, endsOn: c.ends_on };
    const changed = sessions.filter((s) => s.class_id === c.id);
    const skip = changed.map((s) => s.class_date);
    if (o.excludeSession?.classId === c.id) skip.push(o.excludeSession.date);
    if (wantsStaff(c.instructor_user_id) && wantsRoom(c.room_id)) {
      out.push({ id: c.id, classId: c.id, name: c.name, staffUserId: c.instructor_user_id, roomId: c.room_id, schedule: classSchedule(input, skip) });
    }
    for (const s of changed) {
      if (s.cancelled || (o.excludeSession?.classId === c.id && o.excludeSession.date === s.class_date)) continue;
      const staff = s.instructor_user_id ?? c.instructor_user_id;
      const room = s.room_id ?? c.room_id;
      if (!wantsStaff(staff) || !wantsRoom(room)) continue;
      out.push({
        id: s.id, classId: c.id, name: c.name, staffUserId: staff, roomId: room,
        schedule: { startDate: s.class_date, startMinute: s.start_minute ?? c.start_minute, durationMinutes: c.duration_minutes, recurrence: null },
      });
    }
  }
  return out;
}

/** The day before a date, where clash checks start (a block that began the night before can run into it). */
export const dayBefore = (date: string): string => fromDay(toDay(date) - 1);
