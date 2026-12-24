import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { LEVEL_STARTERS, MAX_LEVELS, levelNameProblem, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { Db } from "../db.js";
import type { PortalSessions } from "../portal-session.js";
import { inTransaction } from "./scheduling.js";

const name = z.string().transform((v) => v.trim()).superRefine((v, ctx) => {
  const problem = levelNameProblem(v);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/**
 * Levels or belts (owner, 2026-12-24: "simple levels now"): the studio's own list, in order, and each student's level with
 * the date they reached it. Everyone who sees the student sees their level; the student (or their parent) sees it in the portal.
 */
export async function registerLevels(app: FastifyInstance, { db, portal }: { db: Db; portal: Pick<PortalSessions, "business" | "session"> }): Promise<void> {
  type P = { Params: { id: string } };
  type PL = { Params: { id: string; levelId: string } };
  type PC = { Params: { id: string; clientId: string } };
  const uuid = (v: string) => {
    const r = z.uuid().safeParse(v);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };
  const taken = (err: unknown) => {
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "duplicate", "There is already a level with that name.");
    throw err;
  };
  const isOn = async (businessId: string) => !!(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND NOT 'levels' = ANY(menu_off)", [businessId])).rowCount;
  const history = async (clientId: string) =>
    (
      await db.query<{ id: string; level_id: string; name: string; reached_on: string }>(
        "SELECT cl.id, cl.level_id, l.name, cl.reached_on FROM client_levels cl JOIN levels l ON l.id = cl.level_id WHERE cl.client_id = $1 ORDER BY cl.reached_on DESC, cl.created_at DESC", [clientId],
      )
    ).rows.map((r) => ({ id: r.id, levelId: r.level_id, name: r.name, reachedOn: r.reached_on }));

  app.get<P>("/api/businesses/:id/levels", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const rows = (
      await db.query<{ id: string; name: string }>("SELECT id, name FROM levels WHERE business_id = $1 AND removed_at IS NULL ORDER BY position, created_at", [m.businessId])
    ).rows;
    return { levels: rows };
  });

  app.post<P>("/api/businesses/:id/levels", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z.union([z.object({ starter: z.enum(LEVEL_STARTERS.map((s) => s.id) as [string, ...string[]]) }).strict(), z.object({ name }).strict()]).parse(req.body);
    const names = "starter" in b ? LEVEL_STARTERS.find((s) => s.id === b.starter)!.levels : [b.name];
    const ids = await inTransaction(db, async (c) => {
      await c.query("SELECT 1 FROM businesses WHERE id = $1 FOR UPDATE", [m.businessId]);
      const have = (await c.query<{ n: number; last: number }>("SELECT COUNT(*)::int AS n, COALESCE(MAX(position), -1)::int AS last FROM levels WHERE business_id = $1 AND removed_at IS NULL", [m.businessId])).rows[0]!;
      if ("starter" in b && have.n) throw new HttpError(409, "has_levels", "You already have levels. Add new ones one at a time.");
      if (have.n + names.length > MAX_LEVELS) throw new HttpError(400, "invalid_input", `You can have up to ${MAX_LEVELS} levels.`);
      const out: string[] = [];
      for (const [i, n] of names.entries()) out.push((await c.query<{ id: string }>("INSERT INTO levels (business_id, name, position) VALUES ($1,$2,$3) RETURNING id", [m.businessId, n, have.last + 1 + i]).catch(taken)).rows[0]!.id);
      return out;
    });
    await recordAudit(db, { action: "level.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "level", resourceId: ids[0]!, ip: req.ip, metadata: { count: ids.length } });
    return reply.status(201).send({ ids });
  });

  app.put<PL>("/api/businesses/:id/levels/:levelId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z.object({ name }).parse(req.body);
    const r = await db.query("UPDATE levels SET name = $3 WHERE id = $1 AND business_id = $2 AND removed_at IS NULL", [uuid(req.params.levelId), m.businessId, b.name]).catch(taken);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "level.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "level", resourceId: req.params.levelId, ip: req.ip });
    return { ok: true };
  });

  /** Puts the list in a new order: every level on it, lowest first. */
  app.put<P>("/api/businesses/:id/levels-order", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { ids } = z.object({ ids: z.array(z.uuid()).max(MAX_LEVELS) }).parse(req.body);
    await inTransaction(db, async (c) => {
      const have = (await c.query<{ id: string }>("SELECT id FROM levels WHERE business_id = $1 AND removed_at IS NULL FOR UPDATE", [m.businessId])).rows.map((r) => r.id);
      if (new Set(ids).size !== ids.length || ids.length !== have.length || !ids.every((i) => have.includes(i))) throw new HttpError(409, "changed", "The list changed. Reload the page and try again.");
      for (const [i, id] of ids.entries()) await c.query("UPDATE levels SET position = $2 WHERE id = $1", [id, i]);
    });
    await recordAudit(db, { action: "level.reorder", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { ok: true };
  });

  /** Off the list. A level a student reached stays in their history. */
  app.delete<PL>("/api/businesses/:id/levels/:levelId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const r = await db.query("UPDATE levels SET removed_at = now() WHERE id = $1 AND business_id = $2 AND removed_at IS NULL", [uuid(req.params.levelId), m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "level.remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "level", resourceId: req.params.levelId, ip: req.ip });
    return { ok: true };
  });

  // ---- A student's level -------------------------------------------------------------
  app.get<PC>("/api/businesses/:id/clients/:clientId/levels", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    await requireClient(db, m, req.params.clientId);
    const list = await history(req.params.clientId);
    await recordAudit(db, { action: "client.levels_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return { history: list };
  });

  app.post<PC>("/api/businesses/:id/clients/:clientId/levels", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    await requireClient(db, m, req.params.clientId);
    const b = z.object({ levelId: z.uuid("Choose a level."), reachedOn: z.iso.date("Choose the date.") }).parse(req.body);
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    if (b.reachedOn > utcToZoned(Date.now(), tz).date) throw new HttpError(400, "invalid_input", "The date can't be after today.");
    const level = (await db.query("SELECT 1 FROM levels WHERE id = $1 AND business_id = $2 AND removed_at IS NULL", [b.levelId, m.businessId])).rowCount;
    if (!level) throw new HttpError(400, "invalid_input", "Choose a level from your list.");
    await db.query("INSERT INTO client_levels (business_id, client_id, level_id, reached_on, set_by) VALUES ($1,$2,$3,$4,$5)", [m.businessId, req.params.clientId, b.levelId, b.reachedOn, m.userId]);
    await recordAudit(db, { action: "client.level_set", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { level: b.levelId } });
    return reply.status(201).send({ history: await history(req.params.clientId) });
  });

  /** Takes one back out (set by mistake). */
  app.delete<{ Params: { id: string; clientId: string; entryId: string } }>("/api/businesses/:id/clients/:clientId/levels/:entryId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:write");
    await requireClient(db, m, req.params.clientId);
    const r = await db.query("DELETE FROM client_levels WHERE id = $1 AND client_id = $2 AND business_id = $3", [uuid(req.params.entryId), req.params.clientId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "client.level_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return { history: await history(req.params.clientId) };
  });

  /** The student's level in the client portal, and the ones before it. */
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/levels", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    if (!(await isOn(b.id))) return { people: [] };
    const people = [];
    for (const c of s.clients) {
      const list = await history(c.id);
      if (!list.length) continue;
      await recordAudit(db, { action: "portal.levels_view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: c.id, ip: req.ip });
      people.push({ id: c.id, name: c.name, levels: list.map((l) => ({ name: l.name, reachedOn: l.reachedOn })) });
    }
    return { people };
  });
}
