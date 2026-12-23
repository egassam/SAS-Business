import type { FastifyInstance, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { LOAD_AREAS, MEASURES, NON_PROVIDER_ROLES, STARTER_EXERCISES, VIDEO_SPACE_BYTES, can, regionLabel, videoLinkProblem } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext } from "../auth.js";
import { canSeeClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { newCode, planOf, runsTheGym, seesHurtSql, seesWorkoutsSql, setsOf } from "../fitness.js";
import { publicBase } from "../intake-links.js";
import { jpegSize } from "../social.js";
import { registerProgress, setMinor } from "./fitness-progress.js";
import { CLIP_COLUMNS, type Videos } from "../videos.js";
import { sendVideo, videoBody } from "./form-checks.js";
import { businessToday } from "./memberships.js";
import { inTransaction } from "./scheduling.js";

/**
 * The team's side of workouts (owner, 2026-12-22): the exercise list and machine signs, broken machines (everyone on the
 * team), "This hurts" reports, and people's workouts (their trainer and the owner; see ../fitness.ts).
 */
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

/** 404 unless this person sees the client's workouts, so ids can't be probed. */
export async function requireWorkouts(db: Db, m: MembershipContext, clientId: string): Promise<string> {
  const r = await db.query(`SELECT 1 FROM clients c WHERE c.id = $1 AND c.business_id = $2 AND $3::uuid IS NOT NULL AND ${seesWorkoutsSql("c.id", 3, m.role)}`, [uuid(clientId), m.businessId, m.userId]);
  if (!r.rowCount) throw new HttpError(404, "not_found");
  return clientId;
}

export function registerFitness(app: FastifyInstance, { db, crypto, videos, publicUrl }: { db: Db; crypto: FieldCrypto; videos: Videos; publicUrl?: string }): void {
  type P = { Params: { id: string } };
  type PE = { Params: { id: string; exerciseId: string } };
  type PC = { Params: { id: string; clientId: string } };
  const team = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "schedule:read");
  /** Providers, managers, admins and the owner keep the exercise list. */
  const editor = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "notes:write");
  const audit = (req: FastifyRequest, m: MembershipContext, action: string, resourceType: string, resourceId?: string, metadata?: Record<string, string | number | boolean>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType, ...(resourceId ? { resourceId } : {}), ip: req.ip, ...(metadata ? { metadata } : {}) });
  async function exerciseIn(m: MembershipContext, id: string): Promise<{ id: string; code: string; name: string }> {
    const e = (await db.query("SELECT id, code, name FROM fitness_exercises WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [uuid(id), m.businessId])).rows[0];
    if (!e) throw new HttpError(404, "not_found");
    return e;
  }
  const seen = (m: MembershipContext, clientId: string) => requireWorkouts(db, m, clientId);

  app.get<P>("/api/businesses/:id/fitness", async (req) => {
    const m = await team(req, req.params.id);
    const b = (await db.query("SELECT workouts_on, workout_code FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const exercises = (
      await db.query(
        `SELECT e.id, e.code, e.name, e.equipment, e.measure, e.areas, e.how_to, e.video_url, e.photo IS NOT NULL AS has_photo, e.photo_version, ${CLIP_COLUMNS},
                ARRAY(SELECT w.swap_id FROM fitness_swaps w JOIN fitness_exercises s ON s.id = w.swap_id AND s.archived_at IS NULL WHERE w.exercise_id = e.id ORDER BY w.position)::text[] AS swaps
           FROM fitness_exercises e WHERE e.business_id = $1 AND e.archived_at IS NULL ORDER BY lower(e.name)`,
        [m.businessId],
      )
    ).rows;
    const broken = (
      await db.query("SELECT b.id, b.exercise_id, e.name, b.note_enc, b.created_at FROM fitness_broken b JOIN fitness_exercises e ON e.id = b.exercise_id WHERE b.business_id = $1 AND b.fixed_at IS NULL ORDER BY b.created_at", [m.businessId])
    ).rows;
    const base = await publicBase(db, m.businessId, publicUrl);
    return {
      on: b.workouts_on as boolean,
      link: b.workout_code ? `${base ?? ""}/workout/${b.workout_code}` : null,
      canManage: runsTheGym(m.role),
      canEdit: can(m.role, "notes:write"),
      videos: videos.on ? { used: await videos.used(m.businessId), space: VIDEO_SPACE_BYTES } : null,
      exercises: exercises.map((e) => ({
        id: e.id, code: e.code, name: e.name, equipment: e.equipment, measure: e.measure, areas: e.areas, howTo: e.how_to, videoUrl: e.video_url, swaps: e.swaps,
        photoUrl: e.has_photo ? `/api/businesses/${m.businessId}/fitness/exercises/${e.id}/photo?v=${e.photo_version}` : null,
        clipUrl: videos.on && e.clip_id ? `/api/businesses/${m.businessId}/fitness/exercises/${e.id}/clip?v=${e.clip_id}` : null, clipState: e.clip_state,
      })),
      broken: broken.map((r) => ({ id: r.id, exerciseId: r.exercise_id, name: r.name, note: r.note_enc ? crypto.decrypt(r.note_enc) : "", at: r.created_at })),
    };
  });

  app.put<P>("/api/businesses/:id/fitness", async (req) => {
    const m = await team(req, req.params.id);
    if (!runsTheGym(m.role)) throw new HttpError(403, "forbidden");
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    await db.query("UPDATE businesses SET workouts_on = $2, workout_code = COALESCE(workout_code, $3) WHERE id = $1", [m.businessId, on, newCode(8)]);
    await audit(req, m, "fitness.settings_update", "business", m.businessId, { on });
    return { ok: true };
  });

  // ---- Exercises -----------------------------------------------------------------------------
  const body = z.object({
    name: z.string().trim().min(1, "Enter the exercise's name.").max(80),
    equipment: z.string().trim().max(80).default(""),
    measure: z.enum(MEASURES),
    areas: z.array(z.enum(LOAD_AREAS)).max(LOAD_AREAS.length).default([]),
    howTo: z.string().trim().max(2000, "Keep it to 2,000 characters.").default(""),
    videoUrl: z.string().trim().max(500).nullable().default(null),
    swaps: z.array(z.uuid()).max(10, "Choose up to 10 swaps.").default([]),
  });
  type Q = Pick<Db, "query">;
  async function saveSwaps(q: Q, businessId: string, exerciseId: string, swaps: string[]) {
    const ids = [...new Set(swaps)].filter((s) => s !== exerciseId);
    const ok = (await q.query("SELECT id FROM fitness_exercises WHERE business_id = $1 AND id = ANY($2) AND archived_at IS NULL", [businessId, ids])).rowCount;
    if (ok !== ids.length) throw new HttpError(400, "invalid_input", "One of the swaps isn't in your list any more.");
    await q.query("DELETE FROM fitness_swaps WHERE exercise_id = $1", [exerciseId]);
    for (const [i, s] of ids.entries()) await q.query("INSERT INTO fitness_swaps (exercise_id, swap_id, position) VALUES ($1,$2,$3)", [exerciseId, s, i]);
  }
  const parse = (raw: unknown) => {
    const b = body.parse(raw);
    const problem = b.videoUrl ? videoLinkProblem(b.videoUrl) : null;
    if (problem) throw new HttpError(400, "invalid_input", problem);
    return { ...b, videoUrl: b.videoUrl || null };
  };

  app.post<P>("/api/businesses/:id/fitness/exercises", async (req, reply) => {
    const m = await editor(req, req.params.id);
    const b = parse(req.body);
    const id = await inTransaction(db, async (c) => {
      const x = (
        await c.query<{ id: string }>("INSERT INTO fitness_exercises (business_id, code, name, equipment, measure, areas, how_to, video_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [
          m.businessId, newCode(6), b.name, b.equipment, b.measure, b.areas, b.howTo, b.videoUrl,
        ])
      ).rows[0]!.id;
      await saveSwaps(c, m.businessId, x, b.swaps);
      return x;
    });
    await audit(req, m, "fitness.exercise_add", "fitness_exercise", id);
    return reply.status(201).send({ id });
  });

  /** Adds the app's own list; ones already added (also ones removed since) are left alone. */
  app.post<P>("/api/businesses/:id/fitness/exercises/starter", async (req) => {
    const m = await editor(req, req.params.id);
    const added = await inTransaction(db, async (c) => {
      const fresh: string[] = [];
      for (const s of STARTER_EXERCISES) {
        const r = await c.query(
          `INSERT INTO fitness_exercises (business_id, code, starter_key, name, equipment, measure, areas, how_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (business_id, starter_key) WHERE starter_key IS NOT NULL DO NOTHING`,
          [m.businessId, newCode(6), s.key, s.name, s.equipment, s.measure, s.areas, s.howTo],
        );
        if (r.rowCount) fresh.push(s.key);
      }
      const ids = new Map((await c.query<{ id: string; starter_key: string }>("SELECT id, starter_key FROM fitness_exercises WHERE business_id = $1 AND starter_key IS NOT NULL", [m.businessId])).rows.map((r) => [r.starter_key, r.id]));
      for (const s of STARTER_EXERCISES.filter((x) => fresh.includes(x.key))) {
        for (const [i, k] of s.swaps.entries()) await c.query("INSERT INTO fitness_swaps (exercise_id, swap_id, position) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [ids.get(s.key), ids.get(k), i]);
      }
      return fresh.length;
    });
    await audit(req, m, "fitness.starter_add", "fitness_exercise", undefined, { count: added });
    return { added };
  });

  app.put<PE>("/api/businesses/:id/fitness/exercises/:exerciseId", async (req) => {
    const m = await editor(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    const b = parse(req.body);
    const old = (await db.query<{ measure: string }>("SELECT measure FROM fitness_exercises WHERE id = $1", [e.id])).rows[0]!;
    if (old.measure !== b.measure && (await db.query("SELECT 1 FROM fitness_sets WHERE exercise_id = $1 LIMIT 1", [e.id])).rowCount) {
      throw new HttpError(409, "conflict", "People have already logged this exercise, so what's written down for it can't change. Add a new exercise instead.");
    }
    await inTransaction(db, async (c) => {
      await c.query("UPDATE fitness_exercises SET name = $2, equipment = $3, measure = $4, areas = $5, how_to = $6, video_url = $7 WHERE id = $1", [e.id, b.name, b.equipment, b.measure, b.areas, b.howTo, b.videoUrl]);
      await saveSwaps(c, m.businessId, e.id, b.swaps);
    });
    await audit(req, m, "fitness.exercise_update", "fitness_exercise", e.id);
    return { ok: true };
  });

  /** Out of the list; what people logged on it stays. */
  app.delete<PE>("/api/businesses/:id/fitness/exercises/:exerciseId", async (req) => {
    const m = await editor(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    await db.query("UPDATE fitness_exercises SET archived_at = now() WHERE id = $1", [e.id]);
    await db.query("DELETE FROM fitness_videos WHERE exercise_id = $1", [e.id]);
    await db.query("UPDATE fitness_broken SET fixed_at = now(), fixed_by = $2 WHERE exercise_id = $1 AND fixed_at IS NULL", [e.id, m.userId]);
    await audit(req, m, "fitness.exercise_remove", "fitness_exercise", e.id);
    return { ok: true };
  });

  app.put<PE>("/api/businesses/:id/fitness/exercises/:exerciseId/photo", { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const m = await editor(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    const { image } = z.object({ image: z.string().max(7_200_000).nullable() }).parse(req.body);
    const mt = image ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(image) : null;
    const bytes = mt ? Buffer.from(mt[1]!, "base64") : null;
    if (image && (!bytes || !jpegSize(bytes) || bytes.length > PHOTO_MAX_BYTES)) throw new HttpError(400, "invalid_input", "That photo couldn't be read. Try a JPG or PNG photo.");
    await db.query("UPDATE fitness_exercises SET photo = $2, photo_version = photo_version + 1 WHERE id = $1", [e.id, bytes]);
    await audit(req, m, image ? "fitness.photo_set" : "fitness.photo_remove", "fitness_exercise", e.id);
    return { ok: true };
  });

  app.get<PE>("/api/businesses/:id/fitness/exercises/:exerciseId/photo", async (req, reply) => {
    const m = await team(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    const photo = (await db.query<{ photo: Buffer | null }>("SELECT photo FROM fitness_exercises WHERE id = $1", [e.id])).rows[0]!.photo;
    if (!photo) throw new HttpError(404, "not_found");
    return reply.type("image/jpeg").send(photo);
  });

  // ---- The business's own clip (owner, 2026-12-23): anyone who scans the machine's code sees it ----
  app.put<PE>("/api/businesses/:id/fitness/exercises/:exerciseId/clip", { bodyLimit: 320 * 1024 * 1024 }, async (req) => {
    const m = await editor(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    const { body, bytes } = videoBody(req);
    await videos.receive(body, bytes, { businessId: m.businessId, exerciseId: e.id });
    await audit(req, m, "fitness.clip_set", "fitness_exercise", e.id);
    return { ok: true };
  });
  app.delete<PE>("/api/businesses/:id/fitness/exercises/:exerciseId/clip", async (req) => {
    const m = await editor(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    await db.query("DELETE FROM fitness_videos WHERE exercise_id = $1", [e.id]);
    await audit(req, m, "fitness.clip_remove", "fitness_exercise", e.id);
    return { ok: true };
  });
  app.get<PE>("/api/businesses/:id/fitness/exercises/:exerciseId/clip", async (req, reply) => {
    const m = await team(req, req.params.id);
    const e = await exerciseIn(m, req.params.exerciseId);
    const clip = (await db.query<{ clip_id: string | null }>(`SELECT ${CLIP_COLUMNS} FROM fitness_exercises e WHERE e.id = $1`, [e.id])).rows[0]!.clip_id;
    if (!clip) throw new HttpError(404, "not_found");
    return sendVideo(reply, await videos.read(clip));
  });

  /** QR signs to print: the machine's name and address, never a person. */
  app.get<P>("/api/businesses/:id/fitness/signs", async (req) => {
    const m = await team(req, req.params.id);
    const code = (await db.query<{ workout_code: string | null }>("SELECT workout_code FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.workout_code;
    const base = await publicBase(db, m.businessId, publicUrl);
    if (!code) throw new HttpError(409, "conflict", "Turn on workouts first.");
    if (!base) throw new HttpError(409, "conflict", "The signs need the app's web address, which isn't set up yet.");
    const rows = (await db.query<{ id: string; code: string; name: string }>("SELECT id, code, name FROM fitness_exercises WHERE business_id = $1 AND archived_at IS NULL ORDER BY lower(name)", [m.businessId])).rows;
    const signs = await Promise.all(
      rows.map(async (e) => {
        const url = `${base}/workout/${code}/${e.code}`;
        return { id: e.id, name: e.name, url, qrSvg: await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) };
      }),
    );
    return { signs };
  });

  app.post<{ Params: { id: string; reportId: string } }>("/api/businesses/:id/fitness/broken/:reportId/fixed", async (req) => {
    const m = await team(req, req.params.id);
    // Fixed is fixed: every open report on the same machine closes.
    const r = await db.query(
      "UPDATE fitness_broken SET fixed_at = now(), fixed_by = $3 WHERE business_id = $1 AND fixed_at IS NULL AND exercise_id = (SELECT exercise_id FROM fitness_broken WHERE id = $2 AND business_id = $1)",
      [m.businessId, uuid(req.params.reportId), m.userId],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "fitness.broken_fixed", "fitness_broken", req.params.reportId);
    return { ok: true };
  });

  // ---- This hurts ------------------------------------------------------------------------------
  app.get<P>("/api/businesses/:id/fitness/hurts", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    if (NON_PROVIDER_ROLES.includes(m.role)) return { hurts: [] };
    const rows = (
      await db.query(
        `SELECT h.id, h.client_id, c.name_enc, e.name AS exercise, h.detail_enc, h.created_at, ${seesWorkoutsSql("h.client_id", 2, m.role)} AS sees
           FROM fitness_hurts h JOIN clients c ON c.id = h.client_id JOIN fitness_exercises e ON e.id = h.exercise_id
          WHERE h.business_id = $1 AND $2::uuid IS NOT NULL AND h.seen_at IS NULL AND ${seesHurtSql("h.client_id", 2, m.role)} ORDER BY h.created_at DESC`,
        [m.businessId, m.userId],
      )
    ).rows;
    if (rows.length) await audit(req, m, "fitness.hurts_view", "fitness_hurt", undefined, { count: rows.length });
    return {
      hurts: rows.map((h) => {
        const d = JSON.parse(crypto.decrypt(h.detail_enc)) as { region: string; note: string };
        return { id: h.id, clientId: h.sees ? h.client_id : null, name: crypto.decrypt(h.name_enc), exercise: h.exercise, where: regionLabel(d.region), note: d.note, at: h.created_at };
      }),
    };
  });

  app.post<{ Params: { id: string; hurtId: string } }>("/api/businesses/:id/fitness/hurts/:hurtId/seen", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    if (NON_PROVIDER_ROLES.includes(m.role)) throw new HttpError(403, "forbidden");
    const r = await db.query(`UPDATE fitness_hurts h SET seen_at = now(), seen_by = $3 WHERE h.id = $1 AND h.business_id = $2 AND h.seen_at IS NULL AND ${seesHurtSql("h.client_id", 3, m.role)}`, [
      uuid(req.params.hurtId), m.businessId, m.userId,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await audit(req, m, "fitness.hurt_seen", "fitness_hurt", req.params.hurtId);
    return { ok: true };
  });

  // ---- People -------------------------------------------------------------------------------------
  /** The people whose workouts this person sees. */
  app.get<P>("/api/businesses/:id/fitness/people", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const rows = (
      await db.query(
        `SELECT c.id, c.name_enc, (SELECT max(day)::text FROM fitness_sets s WHERE s.client_id = c.id) AS last_day, EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = c.id AND t.user_id = $2) AS yours
           FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${seesWorkoutsSql("c.id", 2, m.role)}
            AND (EXISTS (SELECT 1 FROM fitness_sets s WHERE s.client_id = c.id) OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = c.id))`,
        [m.businessId, m.userId],
      )
    ).rows;
    await audit(req, m, "fitness.people_view", "client", undefined, { count: rows.length });
    return { people: rows.map((r) => ({ id: r.id, name: crypto.decrypt(r.name_enc), lastDay: r.last_day, yours: r.yours })).sort((a, b) => a.name.localeCompare(b.name)) };
  });

  app.get<PC>("/api/businesses/:id/fitness/people/:clientId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const clientId = await seen(m, req.params.clientId);
    const c = (await db.query("SELECT name_enc FROM clients WHERE id = $1", [clientId])).rows[0];
    const sets = await setsOf(db, crypto, clientId, { limit: 500 });
    await audit(req, m, "fitness.sets_view", "client", clientId, { count: sets.length });
    return { name: crypto.decrypt(c.name_enc), today: await businessToday(db, m.businessId), sets, plan: await planOf(db, crypto, clientId) };
  });

  registerProgress(app, { db, crypto }, "/api/businesses/:id/fitness/people/:clientId", async (req) => {
    const { id, clientId } = req.params as { id: string; clientId: string };
    const m = await requireMembership(db, req, id, "notes:write");
    return { businessId: m.businessId, clientId: await seen(m, clientId), userId: m.userId, canAdd: true };
  });

  /** Under 18 or not. Marking someone under 18 deletes any measurements and photos. */
  app.put<PC>("/api/businesses/:id/fitness/clients/:clientId/minor", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const clientId = uuid(req.params.clientId);
    if (!(await canSeeClient(db, m.businessId, m.userId, clientId))) await seen(m, clientId);
    const { minor } = z.object({ minor: z.boolean() }).parse(req.body);
    await setMinor(db, m.businessId, clientId, minor);
    await audit(req, m, "fitness.minor_set", "client", clientId, { minor });
    return { ok: true };
  });

  /** A client's trainers, on their client page: who they are, and who could be. */
  app.get<PC>("/api/businesses/:id/fitness/clients/:clientId/trainers", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const clientId = uuid(req.params.clientId);
    if (!(await canSeeClient(db, m.businessId, m.userId, clientId))) await seen(m, clientId);
    const on = (await db.query("SELECT workouts_on FROM businesses WHERE id = $1", [m.businessId])).rows[0].workouts_on as boolean;
    const rows = (
      await db.query(
        `SELECT u.id, u.name_enc, t.client_id IS NOT NULL AS trainer FROM memberships mb JOIN users u ON u.id = mb.user_id LEFT JOIN fitness_trainers t ON t.user_id = u.id AND t.client_id = $2
          WHERE mb.business_id = $1 AND NOT mb.role = ANY($3) ORDER BY mb.created_at`,
        [m.businessId, clientId, NON_PROVIDER_ROLES],
      )
    ).rows;
    const minor = !!(await db.query("SELECT 1 FROM fitness_people WHERE client_id = $1 AND minor", [clientId])).rowCount;
    return { on, minor, people: rows.map((r) => ({ userId: r.id, name: crypto.decrypt(r.name_enc), trainer: r.trainer, isYou: r.id === m.userId })), canSeeWorkouts: m.role === "owner" || rows.some((r) => r.trainer && r.id === m.userId), canChooseAnyone: runsTheGym(m.role) };
  });

  /** Sets a client's trainers. The owner, admins and managers choose anyone; a provider only adds or removes themselves. */
  app.put<PC>("/api/businesses/:id/fitness/clients/:clientId/trainers", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const clientId = uuid(req.params.clientId);
    if (!(await canSeeClient(db, m.businessId, m.userId, clientId))) await seen(m, clientId);
    const { trainers } = z.object({ trainers: z.array(z.uuid()).max(20) }).parse(req.body);
    const next = new Set(trainers);
    const now = new Set((await db.query<{ user_id: string }>("SELECT user_id FROM fitness_trainers WHERE client_id = $1", [clientId])).rows.map((r) => r.user_id));
    const changed = [...next].filter((u) => !now.has(u)).concat([...now].filter((u) => !next.has(u)));
    if (!runsTheGym(m.role) && changed.some((u) => u !== m.userId)) throw new HttpError(403, "forbidden", "You can only add or remove yourself. The owner or a manager can choose other trainers.");
    const team = new Set((await db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND NOT role = ANY($2)", [m.businessId, NON_PROVIDER_ROLES])).rows.map((r) => r.user_id));
    if ([...next].some((u) => !now.has(u) && !team.has(u))) throw new HttpError(400, "invalid_input", "Choose people on your team.");
    await inTransaction(db, async (c) => {
      await c.query("DELETE FROM fitness_trainers WHERE client_id = $1 AND NOT user_id = ANY($2)", [clientId, [...next]]);
      for (const u of next) await c.query("INSERT INTO fitness_trainers (client_id, user_id, business_id, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [clientId, u, m.businessId, m.userId]);
    });
    await audit(req, m, "fitness.trainers_update", "client", clientId, { trainers: next.size });
    return { ok: true };
  });
}
