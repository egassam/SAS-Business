import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { BODY_MEASURES, bestText, bestsOf, bodyProblem, bodyText, checkinText, goalText, setText, type BodyEntry, type Goal } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { csvCell } from "../export.js";
import { keptUntil, setsOf } from "../fitness.js";
import { jpegSize } from "../social.js";
import { checkinsOf } from "./fitness-team.js";
import { businessToday } from "./memberships.js";
import { inTransaction } from "./scheduling.js";

/**
 * Personal bests, goals, body measurements and progress photos (owner, 2026-12-22), the same for the person on their
 * phone and for their trainer or the owner. `who` lets the caller in (or throws) and says who they are.
 *
 * Photos are the person's: added and removed only by them, and seen on the team only by those they chose, and only
 * while they're still this person's trainer or the owner. Under 18: no measurements and no photos.
 */
export interface ProgressWho {
  businessId: string;
  clientId: string;
  /** The team member, or null for the person themselves. */
  userId: string | null;
  /** False: their access ended, so they only look, download and delete. */
  canAdd: boolean;
}
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTOS_MAX = 300;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Choose a date.");

/** Under 18: their form-check videos go; what the trainer wrote back stays. */
export const deleteFormVideos = (q: Pick<Db, "query">, clientId: string) => q.query("DELETE FROM fitness_videos WHERE check_id IN (SELECT id FROM fitness_form_checks WHERE client_id = $1)", [clientId]);

/** Marks someone under 18 (deleting any measurements, photos and form-check videos), or not. */
export async function setMinor(db: Db, businessId: string, clientId: string, minor: boolean): Promise<void> {
  await inTransaction(db, async (c) => {
    await c.query(
      "INSERT INTO fitness_people (client_id, business_id, minor) VALUES ($1,$2,$3) ON CONFLICT (client_id) DO UPDATE SET minor = $3, adult_at = CASE WHEN $3 THEN NULL ELSE fitness_people.adult_at END",
      [clientId, businessId, minor],
    );
    if (!minor) return;
    for (const t of ["fitness_measures", "fitness_photos", "fitness_photo_viewers"]) await c.query(`DELETE FROM ${t} WHERE client_id = $1`, [clientId]);
    await deleteFormVideos(c, clientId);
  });
}

export function registerProgress(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }, base: string, who: (req: FastifyRequest) => Promise<ProgressWho>): void {
  const audit = (req: FastifyRequest, w: ProgressWho, action: string, metadata: Record<string, string | number | boolean> = {}) =>
    recordAudit(db, { action, outcome: "success", ...(w.userId ? { actorUserId: w.userId } : {}), businessId: w.businessId, resourceType: "client", resourceId: w.clientId, ip: req.ip, metadata: w.userId ? metadata : { byMember: true, ...metadata } });
  async function adding(req: FastifyRequest): Promise<ProgressWho> {
    const w = await who(req);
    if (!w.canAdd) throw new HttpError(403, "look_only", "Your membership isn't active, so you can look at your workouts but not add to them.");
    return w;
  }
  const itemId = (req: FastifyRequest) => {
    const r = z.uuid().safeParse((req.params as { itemId: string }).itemId);
    if (!r.success) throw new HttpError(404, "not_found");
    return r.data;
  };
  type Body = "ok" | "ask" | "minor";
  async function bodyState(w: ProgressWho): Promise<Body> {
    const p = (await db.query<{ minor: boolean; adult_at: Date | null }>("SELECT minor, adult_at FROM fitness_people WHERE client_id = $1", [w.clientId])).rows[0];
    return p?.minor ? "minor" : p?.adult_at ? "ok" : "ask";
  }
  async function needAdult(w: ProgressWho): Promise<void> {
    if ((await bodyState(w)) !== "ok") throw new HttpError(403, "adults_only", "Measurements and photos are only for people 18 or older.");
  }
  /** The person always; a team member only when the person chose them. */
  const seesPhotos = async (w: ProgressWho) => !w.userId || !!(await db.query("SELECT 1 FROM fitness_photo_viewers WHERE client_id = $1 AND user_id = $2", [w.clientId, w.userId])).rowCount;
  const measures = async (w: ProgressWho) =>
    (await db.query("SELECT id, day::text AS day, body_enc, added_by FROM fitness_measures WHERE client_id = $1 ORDER BY day DESC, created_at DESC", [w.clientId])).rows.map((r) => ({
      id: r.id as string, day: r.day as string, body: JSON.parse(crypto.decrypt(r.body_enc)) as BodyEntry, byTrainer: !!r.added_by,
    }));
  const goals = async (w: ProgressWho) =>
    (await db.query("SELECT id, goal_enc, reached_on::text AS reached_on FROM fitness_goals WHERE client_id = $1 ORDER BY reached_on IS NOT NULL, created_at", [w.clientId])).rows.map((r) => ({
      id: r.id as string, goal: JSON.parse(crypto.decrypt(r.goal_enc)) as Goal, reachedOn: r.reached_on as string | null,
    }));

  app.get(`${base}/progress`, async (req) => {
    const w = await who(req);
    const [sets, body, today] = [await setsOf(db, crypto, w.clientId, { limit: 50_000 }), await bodyState(w), await businessToday(db, w.businessId)];
    const photosOpen = body === "ok" && (await seesPhotos(w));
    const photos = photosOpen ? (await db.query("SELECT id, day::text AS day FROM fitness_photos WHERE client_id = $1 ORDER BY day DESC, created_at DESC", [w.clientId])).rows : [];
    const viewers = w.userId
      ? []
      : (
          await db.query(
            `SELECT u.id, u.name_enc, v.user_id IS NOT NULL AS sees FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN fitness_photo_viewers v ON v.user_id = u.id AND v.client_id = $2
              WHERE m.business_id = $1 AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = $2 AND t.user_id = u.id)) ORDER BY m.created_at`,
            [w.businessId, w.clientId],
          )
        ).rows.map((r) => ({ userId: r.id as string, name: crypto.decrypt(r.name_enc), sees: r.sees as boolean }));
    await audit(req, w, "fitness.progress_view");
    return {
      today, canAdd: w.canAdd, body, keptUntil: w.canAdd ? null : await keptUntil(db, w.businessId, w.clientId),
      bests: bestsOf(sets), goals: await goals(w), measures: body === "ok" ? await measures(w) : [], photosOpen, photos, viewers,
    };
  });

  /** Asked once, before the first measurement or photo. "Under 18" can only be undone by the team. */
  app.post(`${base}/age`, async (req) => {
    const w = await adding(req);
    const { adult } = z.object({ adult: z.boolean() }).parse(req.body);
    const state = await bodyState(w);
    if (state === "minor") throw new HttpError(403, "adults_only", "Measurements and photos are only for people 18 or older.");
    if (adult) await db.query("INSERT INTO fitness_people (client_id, business_id, adult_at) VALUES ($1,$2,now()) ON CONFLICT (client_id) DO UPDATE SET adult_at = COALESCE(fitness_people.adult_at, now())", [w.clientId, w.businessId]);
    else await setMinor(db, w.businessId, w.clientId, true);
    await audit(req, w, "fitness.age_set", { adult });
    return { ok: true };
  });

  // ---- Measurements ----------------------------------------------------------------------
  app.post(`${base}/measures`, async (req, reply) => {
    const w = await adding(req);
    await needAdult(w);
    const b = z.object({ day, body: z.object(Object.fromEntries(BODY_MEASURES.map((m) => [m, z.number().optional()]))) }).parse(req.body);
    const entry = b.body as BodyEntry;
    const problem = bodyProblem(entry);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (b.day > (await businessToday(db, w.businessId))) throw new HttpError(400, "invalid_input", "Choose today or an earlier day.");
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_measures (business_id, client_id, day, body_enc, added_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [w.businessId, w.clientId, b.day, crypto.encrypt(JSON.stringify(entry)), w.userId])).rows[0]!.id;
    await audit(req, w, "fitness.measure_add", { measure: id });
    return reply.status(201).send({ id });
  });
  app.delete(`${base}/measures/:itemId`, async (req) => {
    const w = await who(req);
    const id = itemId(req);
    if (!(await db.query("DELETE FROM fitness_measures WHERE id = $1 AND client_id = $2", [id, w.clientId])).rowCount) throw new HttpError(404, "not_found", "That isn't there any more.");
    await audit(req, w, "fitness.measure_remove", { measure: id });
    return { ok: true };
  });

  // ---- Goals -------------------------------------------------------------------------------
  app.post(`${base}/goals`, async (req, reply) => {
    const w = await adding(req);
    const by = day.nullable().default(null);
    const b = z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("own"), text: z.string().trim().min(1, "Write the goal.").max(200), by }),
        z.object({ kind: z.literal("lift"), exerciseId: z.uuid("Choose an exercise."), weight: z.number("Enter the weight, from 1 to 2,000 pounds.").min(1, "Enter the weight, from 1 to 2,000 pounds.").max(2000, "Enter the weight, from 1 to 2,000 pounds."), by }),
      ])
      .parse(req.body);
    if (Number((await db.query("SELECT count(*) FROM fitness_goals WHERE client_id = $1 AND reached_on IS NULL", [w.clientId])).rows[0].count) >= 20) throw new HttpError(400, "invalid_input", "That's 20 goals already. Finish or remove one first.");
    let goal: Goal;
    if (b.kind === "lift") {
      const e = (await db.query<{ name: string }>("SELECT name FROM fitness_exercises WHERE id = $1 AND business_id = $2 AND measure = 'weight_reps' AND archived_at IS NULL", [b.exerciseId, w.businessId])).rows[0];
      if (!e) throw new HttpError(400, "invalid_input", "Choose an exercise from the list.");
      goal = { ...b, name: e.name };
    } else goal = b;
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_goals (business_id, client_id, goal_enc, added_by) VALUES ($1,$2,$3,$4) RETURNING id", [w.businessId, w.clientId, crypto.encrypt(JSON.stringify(goal)), w.userId])).rows[0]!.id;
    await audit(req, w, "fitness.goal_add", { goal: id });
    return reply.status(201).send({ id });
  });
  app.put(`${base}/goals/:itemId`, async (req) => {
    const w = await adding(req);
    const id = itemId(req);
    const { reached } = z.object({ reached: z.boolean() }).parse(req.body);
    const r = await db.query("UPDATE fitness_goals SET reached_on = $3 WHERE id = $1 AND client_id = $2", [id, w.clientId, reached ? await businessToday(db, w.businessId) : null]);
    if (!r.rowCount) throw new HttpError(404, "not_found", "That isn't there any more.");
    await audit(req, w, "fitness.goal_update", { goal: id, reached });
    return { ok: true };
  });
  app.delete(`${base}/goals/:itemId`, async (req) => {
    const w = await who(req);
    const id = itemId(req);
    if (!(await db.query("DELETE FROM fitness_goals WHERE id = $1 AND client_id = $2", [id, w.clientId])).rowCount) throw new HttpError(404, "not_found", "That isn't there any more.");
    await audit(req, w, "fitness.goal_remove", { goal: id });
    return { ok: true };
  });

  // ---- Photos --------------------------------------------------------------------------------
  const onlyThem = (w: ProgressWho) => {
    if (w.userId) throw new HttpError(403, "forbidden", "Only the person themselves can add, remove or share their photos.");
  };
  app.post(`${base}/photos`, { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const w = await adding(req);
    onlyThem(w);
    await needAdult(w);
    const { image } = z.object({ image: z.string().max(7_200_000) }).parse(req.body);
    const mt = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(image);
    const bytes = mt ? Buffer.from(mt[1]!, "base64") : null;
    if (!bytes || !jpegSize(bytes) || bytes.length > PHOTO_MAX_BYTES) throw new HttpError(400, "invalid_input", "That photo couldn't be read. Try a JPG or PNG photo.");
    if (Number((await db.query("SELECT count(*) FROM fitness_photos WHERE client_id = $1", [w.clientId])).rows[0].count) >= PHOTOS_MAX) throw new HttpError(400, "invalid_input", `That's ${PHOTOS_MAX} photos already. Delete some first.`);
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_photos (business_id, client_id, day, size_bytes, file_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id", [w.businessId, w.clientId, await businessToday(db, w.businessId), bytes.length, crypto.sealFile(bytes)])).rows[0]!.id;
    await audit(req, w, "fitness.photo_add", { photo: id });
    return reply.status(201).send({ id });
  });
  app.get(`${base}/photos/:itemId`, async (req, reply) => {
    const w = await who(req);
    const id = itemId(req);
    const p = (await seesPhotos(w)) ? (await db.query<{ file_enc: Buffer }>("SELECT file_enc FROM fitness_photos WHERE id = $1 AND client_id = $2", [id, w.clientId])).rows[0] : null;
    if (!p) throw new HttpError(404, "not_found");
    await audit(req, w, "fitness.photo_view", { photo: id });
    return reply.type("image/jpeg").send(crypto.openFile(p.file_enc));
  });
  app.delete(`${base}/photos/:itemId`, async (req) => {
    const w = await who(req);
    onlyThem(w);
    const id = itemId(req);
    if (!(await db.query("DELETE FROM fitness_photos WHERE id = $1 AND client_id = $2", [id, w.clientId])).rowCount) throw new HttpError(404, "not_found", "That isn't there any more.");
    await audit(req, w, "fitness.photo_delete", { photo: id });
    return { ok: true };
  });
  /** Who else sees the photos: their trainers and the owner, each only if chosen. */
  app.put(`${base}/photo-viewers`, async (req) => {
    const w = await who(req);
    onlyThem(w);
    const { userIds } = z.object({ userIds: z.array(z.uuid()).max(20) }).parse(req.body);
    await inTransaction(db, async (c) => {
      await c.query("DELETE FROM fitness_photo_viewers WHERE client_id = $1 AND NOT user_id = ANY($2)", [w.clientId, userIds]);
      await c.query(
        `INSERT INTO fitness_photo_viewers (client_id, user_id, business_id)
         SELECT $1, m.user_id, $2 FROM memberships m WHERE m.business_id = $2 AND m.user_id = ANY($3) AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = $1 AND t.user_id = m.user_id))
         ON CONFLICT DO NOTHING`,
        [w.clientId, w.businessId, userIds],
      );
    });
    await audit(req, w, "fitness.photo_sharing", { people: userIds.length });
    return { ok: true };
  });

  // ---- Download --------------------------------------------------------------------------------
  app.get(`${base}/download`, async (req, reply) => {
    const w = await who(req);
    const sets = (await setsOf(db, crypto, w.clientId, { limit: 50_000 })).reverse();
    const rows: string[][] = [["Date", "Kind", "What", "Details"]];
    for (const s of sets) rows.push([s.day, "Workout", s.name, setText(s.measure, s.set)]);
    for (const b of bestsOf([...sets].reverse())) rows.push([b.day, "Personal best", b.name, bestText(b)]);
    for (const g of await goals(w)) rows.push([g.goal.by ?? "", "Goal", goalText(g.goal), g.reachedOn ? `Reached ${g.reachedOn}` : ""]);
    if ((await bodyState(w)) === "ok") for (const m of (await measures(w)).reverse()) rows.push([m.day, "Measurements", "Body", bodyText(m.body)]);
    for (const k of (await checkinsOf(db, crypto, w.clientId, 1000)).reverse()) rows.push([k.week, "Weekly check-in", checkinText(k.answers), k.answers.note]);
    await audit(req, w, "fitness.download", { count: rows.length - 1 });
    return reply.type("text/csv; charset=utf-8").header("Content-Disposition", 'attachment; filename="workouts.csv"').send(`\uFEFF${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`);
  });
}
