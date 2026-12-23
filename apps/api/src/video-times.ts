import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { NON_PROVIDER_ROLES, can, fromDay, toDay, weekdayOf } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import type { Db } from "./db.js";

/** Time set aside each week to answer form-check videos (owner, 2026-12-23), as blocks on the schedule. */
export interface VideoBlock {
  id: string;
  userId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
}

/** The blocks from one date to another (both included), for one person or everyone on the team. None while workouts are off. */
export async function videoBlocks(db: Pick<Db, "query">, businessId: string, from: string, to: string, userId?: string): Promise<VideoBlock[]> {
  const rows = (
    await db.query<{ id: string; user_id: string; weekday: number; start_minute: number; duration_minutes: number }>(
      `SELECT v.id, v.user_id, v.weekday, v.start_minute, v.duration_minutes FROM staff_video_times v
         JOIN businesses b ON b.id = v.business_id AND b.workouts_on JOIN memberships m ON m.business_id = v.business_id AND m.user_id = v.user_id
        WHERE v.business_id = $1 AND ($2::uuid IS NULL OR v.user_id = $2) ORDER BY v.start_minute`,
      [businessId, userId ?? null],
    )
  ).rows;
  const out: VideoBlock[] = [];
  if (rows.length) for (let d = toDay(from); d <= toDay(to); d++) for (const r of rows) if (r.weekday === weekdayOf(d)) out.push({ id: r.id, userId: r.user_id, date: fromDay(d), startMinute: r.start_minute, durationMinutes: r.duration_minutes });
  return out;
}

const MAX_TIMES = 14;

export function registerVideoTimes(app: FastifyInstance, { db }: { db: Db }): void {
  type P = { Params: { id: string; userId: string } };
  /** Yourself, or anyone for owners and admins (the same as working hours). */
  async function whose(req: FastifyRequest, id: string, user: string) {
    const m = await requireMembership(db, req, id, "notes:write");
    const u = z.uuid().safeParse(user);
    if (!u.success) throw new HttpError(404, "not_found");
    if (m.userId !== u.data && !can(m.role, "members:manage")) throw new HttpError(403, "forbidden", "Only owners and admins can change someone else's time.");
    if (!(await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2 AND NOT role = ANY($3)", [m.businessId, u.data, NON_PROVIDER_ROLES])).rowCount) throw new HttpError(404, "not_found");
    return { m, userId: u.data };
  }
  app.get<P>("/api/businesses/:id/staff/:userId/video-times", async (req) => {
    const { m, userId } = await whose(req, req.params.id, req.params.userId);
    const rows = (await db.query("SELECT id, weekday, start_minute, duration_minutes FROM staff_video_times WHERE business_id = $1 AND user_id = $2 ORDER BY weekday, start_minute", [m.businessId, userId])).rows;
    return { times: rows.map((r) => ({ id: r.id, weekday: r.weekday, startMinute: r.start_minute, durationMinutes: r.duration_minutes })) };
  });
  app.post<P>("/api/businesses/:id/staff/:userId/video-times", async (req, reply) => {
    const { m, userId } = await whose(req, req.params.id, req.params.userId);
    const b = z.object({ weekday: z.number().int().min(0).max(6), startMinute: z.number().int().min(0, "Choose a start time.").max(1439), durationMinutes: z.number().int().min(5).max(240) }).parse(req.body);
    if (b.startMinute + b.durationMinutes > 1440) throw new HttpError(400, "invalid_input", "It has to end by midnight.");
    const have = (await db.query("SELECT weekday, start_minute, duration_minutes FROM staff_video_times WHERE business_id = $1 AND user_id = $2", [m.businessId, userId])).rows;
    if (have.length >= MAX_TIMES) throw new HttpError(409, "too_many", `That's the most there can be (${MAX_TIMES}). Remove one first.`);
    if (have.some((h) => h.weekday === b.weekday && h.start_minute < b.startMinute + b.durationMinutes && b.startMinute < h.start_minute + h.duration_minutes)) throw new HttpError(409, "overlap", "There's already time set aside then.");
    const id = (await db.query("INSERT INTO staff_video_times (business_id, user_id, weekday, start_minute, duration_minutes) VALUES ($1,$2,$3,$4,$5) RETURNING id", [m.businessId, userId, b.weekday, b.startMinute, b.durationMinutes])).rows[0].id as string;
    await recordAudit(db, { action: "staff.video_time_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId, ip: req.ip });
    return reply.status(201).send({ id });
  });
  app.delete<{ Params: { id: string; userId: string; timeId: string } }>("/api/businesses/:id/staff/:userId/video-times/:timeId", async (req) => {
    const { m, userId } = await whose(req, req.params.id, req.params.userId);
    const id = z.uuid().safeParse(req.params.timeId);
    if (!id.success || !(await db.query("DELETE FROM staff_video_times WHERE id = $1 AND business_id = $2 AND user_id = $3", [id.data, m.businessId, userId])).rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "staff.video_time_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "user", resourceId: userId, ip: req.ip });
    return { ok: true };
  });
}
