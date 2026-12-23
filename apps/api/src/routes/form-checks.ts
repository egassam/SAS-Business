import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { FORM_CHECKS_WAITING_MAX, can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership, type MembershipContext } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { formCheckReplyEmail, mailSettings, sendClientMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import { FORM_VIDEO_OPEN, type Videos } from "../videos.js";
import type { ProgressWho } from "./fitness-progress.js";

/**
 * Form checks (owner, 2026-12-23): a member films a set for one trainer they pick (or the owner), who writes back.
 *
 * Only the person and the one they picked see the video, the note and the reply; it stops when that trainer stops being
 * theirs. 18 or older only, like progress photos. The video goes after 90 days or when the member deletes it; the reply stays.
 */
const idOf = (req: FastifyRequest) => {
  const r = z.uuid().safeParse((req.params as { checkId: string }).checkId);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
/** SQL: this member of the team may be picked: the owner, or one of the person's trainers. */
const MAY_PICK = "(m.role = 'owner' OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = $2 AND t.user_id = m.user_id))";
const VIDEO = `LEFT JOIN fitness_videos v ON v.check_id = k.id AND ${FORM_VIDEO_OPEN}`;

export const sendVideo = (reply: FastifyReply, bytes: Buffer) => reply.type("video/mp4").send(bytes);
/** The request's body as it comes in (see the "video/" reader in app.ts). */
export function videoBody(req: FastifyRequest): { body: NodeJS.ReadableStream & import("node:stream").Readable; bytes: number | null } {
  if (!/^video\//.test(req.headers["content-type"] ?? "") || !req.body) throw new HttpError(400, "invalid_input", "Choose a video.");
  const n = Number(req.headers["content-length"]);
  return { body: req.body as import("node:stream").Readable, bytes: Number.isFinite(n) && n > 0 ? n : null };
}

type Deps = { db: Db; crypto: FieldCrypto; videos: Videos };

/** The member's side, on their signed-in phone. */
export function registerMyFormChecks(app: FastifyInstance, { db, crypto, videos }: Deps, base: string, who: (req: FastifyRequest) => Promise<ProgressWho>): void {
  const audit = (req: FastifyRequest, w: ProgressWho, action: string, check?: string) =>
    recordAudit(db, { action, outcome: "success", businessId: w.businessId, resourceType: "client", resourceId: w.clientId, ip: req.ip, metadata: { byMember: true, ...(check ? { check } : {}) } });
  async function adding(req: FastifyRequest): Promise<ProgressWho> {
    const w = await who(req);
    if (!w.canAdd) throw new HttpError(403, "look_only", "Your membership isn't active, so you can look at your workouts but not add to them.");
    if ((await ageOf(w)) !== "ok") throw new HttpError(403, "adults_only", "Form-check videos are only for people 18 or older.");
    return w;
  }
  async function ageOf(w: ProgressWho): Promise<"ok" | "ask" | "minor"> {
    const p = (await db.query<{ minor: boolean; adult_at: Date | null }>("SELECT minor, adult_at FROM fitness_people WHERE client_id = $1", [w.clientId])).rows[0];
    return p?.minor ? "minor" : p?.adult_at ? "ok" : "ask";
  }
  const pickable = async (w: ProgressWho) =>
    (await db.query(`SELECT u.id, u.name_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND ${MAY_PICK} ORDER BY (m.role = 'owner'), m.created_at`, [w.businessId, w.clientId])).rows.map((r) => ({
      userId: r.id as string, name: crypto.decrypt(r.name_enc),
    }));

  app.get(`${base}/form-checks`, async (req) => {
    const w = await who(req);
    const rows = (
      await db.query(
        `SELECT k.id, k.trainer_id, u.name_enc, e.name AS exercise, k.note_enc, k.reply_enc, k.sent_at, k.replied_at, v.state FROM fitness_form_checks k
           LEFT JOIN users u ON u.id = k.trainer_id LEFT JOIN fitness_exercises e ON e.id = k.exercise_id ${VIDEO}
          WHERE k.client_id = $1 AND k.sent_at IS NOT NULL ORDER BY k.sent_at DESC`,
        [w.clientId],
      )
    ).rows;
    const people = await pickable(w);
    await db.query("UPDATE fitness_form_checks SET read_at = now() WHERE client_id = $1 AND replied_at IS NOT NULL AND read_at IS NULL", [w.clientId]);
    await audit(req, w, "fitness.form_checks_view");
    return {
      on: videos.on, age: await ageOf(w), canAdd: w.canAdd, people,
      checks: rows.map((r) => ({
        id: r.id, trainer: r.name_enc ? crypto.decrypt(r.name_enc) : "Someone who left", exercise: r.exercise, note: r.note_enc ? crypto.decrypt(r.note_enc) : "", reply: r.reply_enc ? crypto.decrypt(r.reply_enc) : null,
        sentAt: r.sent_at, repliedAt: r.replied_at, video: (r.state ?? "gone") as string,
        // They're no longer this person's trainer, so they can't see it or answer.
        closed: !r.replied_at && !people.some((p) => p.userId === r.trainer_id),
      })),
    };
  });

  /** First who it's for; then the video itself (a big file on its own). */
  app.post(`${base}/form-checks`, async (req, reply) => {
    const w = await adding(req);
    const b = z.object({ trainerId: z.uuid("Choose who it's for."), exerciseId: z.uuid().nullable().default(null), note: z.string().trim().max(500, "Keep it to 500 characters.").default("") }).parse(req.body);
    if (!(await pickable(w)).some((p) => p.userId === b.trainerId)) throw new HttpError(400, "invalid_input", "Choose who it's for.");
    if (b.exerciseId && !(await db.query("SELECT 1 FROM fitness_exercises WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [b.exerciseId, w.businessId])).rowCount) throw new HttpError(400, "invalid_input", "Choose an exercise from the list.");
    const open = Number((await db.query(`SELECT count(*) FROM fitness_form_checks k JOIN fitness_videos v ON v.check_id = k.id WHERE k.client_id = $1 AND k.replied_at IS NULL AND v.state <> 'failed' AND ${FORM_VIDEO_OPEN}`, [w.clientId])).rows[0].count);
    if (open >= FORM_CHECKS_WAITING_MAX) throw new HttpError(409, "too_many", `You have ${FORM_CHECKS_WAITING_MAX} videos waiting for an answer. Wait for one, or delete one first.`);
    await videos.ready(w.businessId);
    // One that was started and never sent makes way.
    await db.query("DELETE FROM fitness_form_checks WHERE client_id = $1 AND sent_at IS NULL AND created_at < now() - interval '1 hour'", [w.clientId]);
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_form_checks (business_id, client_id, trainer_id, exercise_id, note_enc) VALUES ($1,$2,$3,$4,$5) RETURNING id", [w.businessId, w.clientId, b.trainerId, b.exerciseId, b.note ? crypto.encrypt(b.note) : null])).rows[0]!.id;
    return reply.status(201).send({ id });
  });

  app.put(`${base}/form-checks/:checkId/video`, { bodyLimit: 320 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const w = await adding(req);
    const id = idOf(req);
    if (!(await db.query("SELECT 1 FROM fitness_form_checks WHERE id = $1 AND client_id = $2 AND sent_at IS NULL", [id, w.clientId])).rowCount) throw new HttpError(404, "not_found");
    const { body, bytes } = videoBody(req);
    await videos.receive(body, bytes, { businessId: w.businessId, checkId: id });
    await db.query("UPDATE fitness_form_checks SET sent_at = now() WHERE id = $1", [id]);
    await audit(req, w, "fitness.form_check_add", id);
    return { ok: true };
  });

  app.get(`${base}/form-checks/:checkId/video`, async (req, reply) => {
    const w = await who(req);
    const id = idOf(req);
    const v = (await db.query<{ id: string }>(`SELECT v.id FROM fitness_videos v JOIN fitness_form_checks k ON k.id = v.check_id WHERE k.id = $1 AND k.client_id = $2 AND v.state = 'ready' AND ${FORM_VIDEO_OPEN}`, [id, w.clientId])).rows[0];
    if (!v) throw new HttpError(404, "not_found", "That video isn't there any more.");
    const bytes = await videos.read(v.id);
    await audit(req, w, "fitness.form_check_video_view", id);
    return sendVideo(reply, bytes);
  });

  /** The video goes for good. With an answer, the words stay; without one, all of it goes. */
  app.delete(`${base}/form-checks/:checkId`, async (req) => {
    const w = await who(req);
    const id = idOf(req);
    const k = (await db.query<{ replied: boolean }>("SELECT replied_at IS NOT NULL AS replied FROM fitness_form_checks WHERE id = $1 AND client_id = $2", [id, w.clientId])).rows[0];
    if (!k) throw new HttpError(404, "not_found", "That video isn't there any more.");
    await db.query(k.replied ? "DELETE FROM fitness_videos WHERE check_id = $1" : "DELETE FROM fitness_form_checks WHERE id = $1", [id]);
    await audit(req, w, "fitness.form_check_delete", id);
    return { ok: true };
  });
}

/** The side of whoever was picked. */
export function registerFormChecks(app: FastifyInstance, { db, crypto, videos, publicUrl }: Deps & { publicUrl?: string }): void {
  type P = { Params: { id: string } };
  type PK = { Params: { id: string; checkId: string } };
  /** SQL: sent to this person, who is still the owner or this client's trainer. $1 business, $2 user. */
  const mine = (m: MembershipContext) => `k.business_id = $1 AND k.trainer_id = $2 AND k.sent_at IS NOT NULL ${m.role === "owner" ? "" : "AND EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = k.client_id AND t.user_id = $2)"}`;
  const audit = (req: FastifyRequest, m: MembershipContext, action: string, clientId: string | null, metadata: Record<string, string | number | boolean>) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ...(clientId ? { resourceId: clientId } : {}), ip: req.ip, metadata });
  async function one(m: MembershipContext, id: string) {
    const k = (await db.query(`SELECT k.id, k.client_id, k.replied_at, v.id AS video_id, v.state FROM fitness_form_checks k ${VIDEO} JOIN clients c ON c.id = k.client_id AND c.archived_at IS NULL WHERE k.id = $3 AND ${mine(m)}`, [m.businessId, m.userId, id])).rows[0];
    if (!k) throw new HttpError(404, "not_found", "That video isn't there any more.");
    return k as { id: string; client_id: string; replied_at: Date | null; video_id: string | null; state: string | null };
  }

  /** Sent to the person asking: the ones to answer, or with ?client=, everything from one person. */
  app.get<P & { Querystring: { client?: string } }>("/api/businesses/:id/fitness/form-checks", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const client = req.query.client === undefined ? null : z.uuid().parse(req.query.client);
    const rows = (
      await db.query(
        `SELECT k.id, k.client_id, c.name_enc, e.name AS exercise, k.note_enc, k.reply_enc, k.sent_at, k.replied_at, v.state FROM fitness_form_checks k
           JOIN clients c ON c.id = k.client_id AND c.archived_at IS NULL LEFT JOIN fitness_exercises e ON e.id = k.exercise_id ${VIDEO}
          WHERE ${mine(m)} AND CASE WHEN $3::uuid IS NULL THEN k.replied_at IS NULL AND v.state = 'ready' ELSE k.client_id = $3 AND (k.replied_at IS NOT NULL OR v.state = 'ready') END
          ORDER BY k.sent_at ${client ? "DESC" : ""} LIMIT 200`,
        [m.businessId, m.userId, client],
      )
    ).rows;
    if (rows.length) await audit(req, m, "fitness.form_checks_view", client, { count: rows.length });
    return {
      checks: rows.map((r) => ({
        id: r.id, clientId: r.client_id, name: crypto.decrypt(r.name_enc), exercise: r.exercise, note: r.note_enc ? crypto.decrypt(r.note_enc) : "", reply: r.reply_enc ? crypto.decrypt(r.reply_enc) : null,
        sentAt: r.sent_at, repliedAt: r.replied_at, video: r.state ?? "gone",
      })),
    };
  });

  /** For the Schedule: whether workouts and videos are on, and how many videos wait for this person. A number only. */
  app.get<P>("/api/businesses/:id/fitness/waiting", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const on = (await db.query("SELECT workouts_on FROM businesses WHERE id = $1", [m.businessId])).rows[0].workouts_on as boolean;
    const trains = on && videos.on && can(m.role, "notes:write");
    const n = trains
      ? (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM fitness_form_checks k JOIN clients c ON c.id = k.client_id AND c.archived_at IS NULL ${VIDEO} WHERE ${mine(m)} AND k.replied_at IS NULL AND v.state = 'ready'`, [m.businessId, m.userId])).rows[0]!.n
      : 0;
    return { on, videosOn: trains, toAnswer: n };
  });

  app.get<PK>("/api/businesses/:id/fitness/form-checks/:checkId/video", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const k = await one(m, idOf(req));
    if (!k.video_id || k.state !== "ready") throw new HttpError(404, "not_found", "That video isn't there any more.");
    const bytes = await videos.read(k.video_id);
    await audit(req, m, "fitness.form_check_video_view", k.client_id, { check: k.id });
    return sendVideo(reply, bytes);
  });

  /** The answer, once. The person gets an email that one is waiting, without a word of it. */
  app.post<PK>("/api/businesses/:id/fitness/form-checks/:checkId/reply", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "notes:write");
    const k = await one(m, idOf(req));
    const { text } = z.object({ text: z.string().trim().min(1, "Write your answer first.").max(2000, "Keep it to 2,000 characters.") }).parse(req.body);
    const r = await db.query("UPDATE fitness_form_checks SET reply_enc = $2, replied_at = now() WHERE id = $1 AND replied_at IS NULL", [k.id, crypto.encrypt(text)]);
    if (!r.rowCount) throw new HttpError(409, "already_replied", "You already answered this one.");
    const problem = await tell(m.businessId, k.client_id);
    await audit(req, m, "fitness.form_check_reply", k.client_id, { check: k.id, emailed: !problem });
    return { emailed: !problem, problem };
  });

  /** Null when the email went, or why it didn't, in words for the trainer. */
  async function tell(businessId: string, clientId: string): Promise<string | null> {
    const c = (await db.query("SELECT name_enc, email_enc FROM clients WHERE id = $1", [clientId])).rows[0];
    if (!c?.email_enc) return "they have no email address on file";
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) return "email isn't set up (More, then Email and reminders)";
    const b = (await db.query("SELECT COALESCE(display_name, name) AS name, workout_code FROM businesses WHERE id = $1", [businessId])).rows[0];
    const base = await publicBase(db, businessId, publicUrl);
    const msg = formCheckReplyEmail({ name: crypto.decrypt(c.name_enc), business: b.name, link: base && b.workout_code ? `${base}/workout/${b.workout_code}/videos` : null });
    try {
      await sendClientMail(mail, crypto.decrypt(c.email_enc).trim(), msg.subject, msg.text, msg.html);
      return null;
    } catch {
      return "the email couldn't be sent just now";
    }
  }
}
