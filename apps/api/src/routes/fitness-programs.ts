import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { PROGRAM_GOALS, PROGRAM_LEVELS, STARTER_PROGRAMS, type AskExercise, type Program } from "@sas/core";
import type { AiProvider } from "../ai/index.js";
import { requireAiLeft } from "../ai/limit.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext } from "../auth.js";
import { canSeeClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { endPlans, planOf, readProgram, saveSets, setsBody, startPlan } from "../fitness.js";
import { requireWorkouts } from "./fitness.js";
import { businessToday } from "./memberships.js";
import { inTransaction } from "./scheduling.js";

/**
 * Programs (owner, 2026-12-22): built by hand and reused, ready-made, or drafted by AI and checked by the trainer
 * before it's saved. A person gets their own copy. And the trainer logging sets during a session.
 */
export function registerFitnessPrograms(app: FastifyInstance, { db, crypto, ai, aiLimit }: { db: Db; crypto: FieldCrypto; ai: AiProvider; aiLimit: number }): void {
  type P = { Params: { id: string } };
  type PG = { Params: { id: string; programId: string } };
  type PC = { Params: { id: string; clientId: string } };
  const editor = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "notes:write");
  const audit = (req: FastifyRequest, m: MembershipContext, action: string, resourceType: string, resourceId?: string, metadata?: Record<string, string | number | boolean>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType, ...(resourceId ? { resourceId } : {}), ip: req.ip, ...(metadata ? { metadata } : {}) });
  const flag = z.object({ forMembers: z.boolean().default(false) });
  async function programIn(m: MembershipContext, id: string): Promise<{ id: string; program: Program }> {
    const r = z.uuid().safeParse(id).success ? (await db.query("SELECT id, program_enc FROM fitness_programs WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [id, m.businessId])).rows[0] : null;
    if (!r) throw new HttpError(404, "not_found", "That program isn't there any more.");
    return { id: r.id, program: JSON.parse(crypto.decrypt(r.program_enc)) };
  }

  app.get<P>("/api/businesses/:id/fitness/programs", async (req) => {
    const m = await editor(req, req.params.id);
    const rows = (await db.query("SELECT id, program_enc, for_members FROM fitness_programs WHERE business_id = $1 AND archived_at IS NULL", [m.businessId])).rows;
    await audit(req, m, "fitness.programs_view", "fitness_program", undefined, { count: rows.length });
    return { programs: rows.map((r) => ({ id: r.id, forMembers: r.for_members, ...(JSON.parse(crypto.decrypt(r.program_enc)) as Program) })).sort((a, b) => a.name.localeCompare(b.name)) };
  });

  app.post<P>("/api/businesses/:id/fitness/programs", async (req, reply) => {
    const m = await editor(req, req.params.id);
    const { forMembers } = flag.parse(req.body);
    const p = await readProgram(db, m.businessId, req.body);
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_programs (business_id, program_enc, for_members, created_by) VALUES ($1,$2,$3,$4) RETURNING id", [m.businessId, crypto.encrypt(JSON.stringify(p)), forMembers, m.userId])).rows[0]!.id;
    await audit(req, m, "fitness.program_add", "fitness_program", id);
    return reply.status(201).send({ id });
  });

  /** The ready-made ones, offered to members too. Ones added before (also ones removed since) are left alone. */
  app.post<P>("/api/businesses/:id/fitness/programs/starter", async (req) => {
    const m = await editor(req, req.params.id);
    const ids = new Map((await db.query<{ id: string; starter_key: string }>("SELECT id, starter_key FROM fitness_exercises WHERE business_id = $1 AND starter_key IS NOT NULL AND archived_at IS NULL", [m.businessId])).rows.map((r) => [r.starter_key, r.id]));
    let added = 0;
    for (const s of STARTER_PROGRAMS) {
      const days = s.days.map((d) => ({ name: d.name, items: d.items.filter(([k]) => ids.has(k)).map(([k, sets, target]) => ({ exerciseId: ids.get(k)!, sets, target, note: "" })) }));
      // Left out when the list no longer has something for each of its days.
      if (days.some((d) => !d.items.length)) continue;
      const p: Program = { name: s.name, about: s.about, days };
      added += (
        await db.query("INSERT INTO fitness_programs (business_id, starter_key, program_enc, for_members, created_by) VALUES ($1,$2,$3,true,$4) ON CONFLICT (business_id, starter_key) WHERE starter_key IS NOT NULL DO NOTHING", [m.businessId, s.key, crypto.encrypt(JSON.stringify(p)), m.userId])
      ).rowCount ?? 0;
    }
    if (!added && !ids.size) throw new HttpError(409, "conflict", "The ready-made programs use the app's exercise list. Add that first.");
    await audit(req, m, "fitness.starter_programs", "fitness_program", undefined, { count: added });
    return { added };
  });

  /** A draft to check and change. Nothing is saved until the trainer saves it, and nothing about a client is sent. */
  app.post<P>("/api/businesses/:id/fitness/programs/draft", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const m = await editor(req, req.params.id);
    const ask = z.strictObject({ goal: z.enum(PROGRAM_GOALS), level: z.enum(PROGRAM_LEVELS), days: z.number().int().min(1).max(6), minutes: z.number().int().min(15).max(120) }).parse(req.body);
    await requireAiLeft(db, m.businessId, aiLimit);
    const exercises = (await db.query<AskExercise>("SELECT id, name, equipment, measure, areas FROM fitness_exercises WHERE business_id = $1 AND archived_at IS NULL ORDER BY lower(name) LIMIT 150", [m.businessId])).rows;
    if (exercises.length < 3) throw new HttpError(409, "conflict", "Add at least 3 exercises first. The draft uses only yours.");
    const r = await ai.programDraft({ ask, exercises });
    await audit(req, m, "ai.program_draft", "fitness_program", undefined, { provider: r.provider });
    return { program: r.program, provider: r.provider };
  });

  app.put<PG>("/api/businesses/:id/fitness/programs/:programId", async (req) => {
    const m = await editor(req, req.params.id);
    const { id } = await programIn(m, req.params.programId);
    const { forMembers } = flag.parse(req.body);
    const p = await readProgram(db, m.businessId, req.body);
    await db.query("UPDATE fitness_programs SET program_enc = $2, for_members = $3 WHERE id = $1", [id, crypto.encrypt(JSON.stringify(p)), forMembers]);
    await audit(req, m, "fitness.program_update", "fitness_program", id);
    return { ok: true };
  });

  app.delete<PG>("/api/businesses/:id/fitness/programs/:programId", async (req) => {
    const m = await editor(req, req.params.id);
    const { id } = await programIn(m, req.params.programId);
    await db.query("UPDATE fitness_programs SET archived_at = now() WHERE id = $1", [id]);
    await audit(req, m, "fitness.program_remove", "fitness_program", id);
    return { ok: true };
  });

  // ---- A person's program ------------------------------------------------------------------
  /**
   * Gives a program (a saved one, or this person's own version), or ends it with null. Giving one to a client with no
   * trainer makes the giver their trainer, which is also what lets a client without a membership use workouts.
   */
  app.put<PC>("/api/businesses/:id/fitness/people/:clientId/plan", async (req) => {
    const m = await editor(req, req.params.id);
    const clientId = req.params.clientId;
    if (!z.uuid().safeParse(clientId).success) throw new HttpError(404, "not_found");
    const hasTrainer = (await db.query("SELECT 1 FROM fitness_trainers t JOIN memberships mb ON mb.business_id = t.business_id AND mb.user_id = t.user_id WHERE t.client_id = $1 AND t.business_id = $2", [clientId, m.businessId])).rowCount;
    // With a trainer already, only that trainer and the owner; without one, anyone who can see the client.
    if (hasTrainer || !(await canSeeClient(db, m.businessId, m.userId, clientId))) await requireWorkouts(db, m, clientId);
    const b = z.object({ programId: z.uuid().optional(), program: z.unknown().optional() }).parse(req.body);
    const program = b.programId ? (await programIn(m, b.programId)).program : b.program ? await readProgram(db, m.businessId, b.program) : null;
    const planId = await inTransaction(db, async (c) => {
      if (!program) return void (await endPlans(c, clientId));
      if (!hasTrainer) await c.query("INSERT INTO fitness_trainers (client_id, user_id, business_id, created_by) VALUES ($1,$2,$3,$2) ON CONFLICT DO NOTHING", [clientId, m.userId, m.businessId]);
      return startPlan(c, crypto, m.businessId, clientId, program, m.userId);
    });
    await audit(req, m, program ? "fitness.plan_start" : "fitness.plan_end", "client", clientId, planId ? { plan: planId } : undefined);
    return { plan: await planOf(db, crypto, clientId) };
  });

  /** The trainer logs during a session. */
  app.post<PC>("/api/businesses/:id/fitness/people/:clientId/sets", async (req) => {
    const m = await editor(req, req.params.id);
    const clientId = await requireWorkouts(db, m, req.params.clientId);
    const { sets } = setsBody.parse(req.body);
    const timezone = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const r = await saveSets(db, crypto, { businessId: m.businessId, timezone, clientId, loggedBy: m.userId }, sets);
    if (r.refused.length) throw new HttpError(400, "invalid_input", r.refused[0]!.message);
    await audit(req, m, "fitness.sets_add", "client", clientId, { count: r.saved });
    return { saved: r.saved };
  });

  /** Takes back one of today's sets. */
  app.delete<{ Params: { id: string; clientId: string; setId: string } }>("/api/businesses/:id/fitness/people/:clientId/sets/:setId", async (req) => {
    const m = await editor(req, req.params.id);
    const clientId = await requireWorkouts(db, m, req.params.clientId);
    const ok = z.uuid().safeParse(req.params.setId).success && (await db.query("DELETE FROM fitness_sets WHERE id = $1 AND client_id = $2 AND day = $3", [req.params.setId, clientId, await businessToday(db, m.businessId)])).rowCount;
    if (!ok) throw new HttpError(404, "not_found", "That set isn't there any more.");
    await audit(req, m, "fitness.set_remove", "client", clientId, { set: req.params.setId });
    return { ok: true };
  });
}
