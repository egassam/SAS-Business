import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_ROOMS, roomNameProblem, type Schedule } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { Db } from "../db.js";
import { assignRoom } from "../rooms.js";
import { inTransaction } from "./scheduling.js";

const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const roomName = z.string().transform((v) => v.trim()).superRefine((v, ctx) => {
  const problem = roomNameProblem(v);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/**
 * Rooms: the business's treatment rooms. Seeing them needs schedule:read; adding,
 * renaming or closing them and choosing which services use them needs business:manage;
 * choosing a visit's room needs schedule:write. Room names hold no client data.
 */
export async function registerRooms(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  const uniqueName = (err: unknown) => {
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "duplicate", "There is already a room with that name.");
    throw err;
  };

  app.get<{ Params: { id: string } }>("/api/businesses/:id/rooms", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const rows = (await db.query("SELECT id, name, active FROM rooms WHERE business_id = $1 ORDER BY active DESC, position, created_at", [m.businessId])).rows;
    return { rooms: rows.map((r) => ({ id: r.id as string, name: r.name as string, active: r.active as boolean })) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/rooms", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z.object({ name: roomName }).parse(req.body);
    const count = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM rooms WHERE business_id = $1", [m.businessId])).rows[0]!.n;
    if (count >= MAX_ROOMS) throw new HttpError(400, "invalid_input", `A business can have up to ${MAX_ROOMS} rooms.`);
    const id = (
      await db
        .query<{ id: string }>("INSERT INTO rooms (business_id, name, position) VALUES ($1, $2, $3) RETURNING id", [m.businessId, b.name, count])
        .catch(uniqueName)
    ).rows[0]!.id;
    await recordAudit(db, { action: "room.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "room", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  /** Rename a room, or close it (no new visits; visits already in it stay there) and open it again. */
  app.put<{ Params: { id: string; roomId: string } }>("/api/businesses/:id/rooms/:roomId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const roomId = uuidParam(req.params.roomId);
    const b = z.object({ name: roomName, active: z.boolean() }).parse(req.body);
    const r = await db.query("UPDATE rooms SET name = $3, active = $4 WHERE id = $1 AND business_id = $2", [roomId, m.businessId, b.name, b.active]).catch(uniqueName);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "room.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "room", resourceId: roomId, ip: req.ip, metadata: { active: b.active } });
    return { ok: true };
  });

  /** Whether a service needs a room, and which rooms it can use (none chosen: any room). */
  app.put<{ Params: { id: string; serviceId: string } }>("/api/businesses/:id/services/:serviceId/rooms", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const serviceId = uuidParam(req.params.serviceId);
    const b = z.object({ usesRoom: z.boolean(), roomIds: z.array(z.uuid()).max(MAX_ROOMS).default([]) }).parse(req.body);
    const ids = [...new Set(b.roomIds)];
    if (ids.length) {
      const found = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM rooms WHERE business_id = $1 AND id = ANY($2)", [m.businessId, ids])).rows[0]!.n;
      if (found !== ids.length) throw new HttpError(400, "invalid_input", "One of the rooms was not found. Choose again.");
    }
    const r = await db.query("UPDATE services SET uses_room = $3, room_ids = $4 WHERE id = $1 AND business_id = $2", [serviceId, m.businessId, b.usesRoom, b.usesRoom ? ids : []]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "service.rooms", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: serviceId, ip: req.ip, metadata: { usesRoom: b.usesRoom, rooms: ids.length } });
    return { ok: true };
  });

  /**
   * Puts a visit (every visit, for a series) in a room, or in the first free one.
   * Checked like a booking: the room must be free at every visit.
   */
  app.put<{ Params: { id: string; appointmentId: string } }>("/api/businesses/:id/appointments/:appointmentId/room", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const id = uuidParam(req.params.appointmentId);
    const b = z.object({ roomId: z.uuid().nullable() }).parse(req.body);
    const row = (
      await db.query("SELECT id, client_id, service_id, start_date, start_minute, duration_minutes, recurrence, skip_dates, room_id FROM appointments WHERE id = $1 AND business_id = $2 AND cancelled_at IS NULL", [id, m.businessId])
    ).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    await requireClient(db, m, row.client_id);
    const schedule: Schedule = { startDate: row.start_date, startMinute: row.start_minute, durationMinutes: row.duration_minutes, recurrence: row.recurrence, skipDates: row.skip_dates };
    const roomId = await inTransaction(db, async (c) => {
      const chosen = await assignRoom(c, m.businessId, { serviceId: row.service_id, schedule, want: b.roomId, prefer: b.roomId ? null : row.room_id, excludeId: row.id });
      await c.query("UPDATE appointments SET room_id = $2 WHERE id = $1", [id, chosen]);
      return chosen;
    });
    const name = roomId ? (await db.query<{ name: string }>("SELECT name FROM rooms WHERE id = $1", [roomId])).rows[0]!.name : null;
    await recordAudit(db, { action: "appointment.room", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "appointment", resourceId: id, ip: req.ip, metadata: { roomId: roomId ?? "none" } });
    return { roomId, roomName: name };
  });
}
