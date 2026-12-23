import { randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { bestsOf, brandPalette, isBodyRegion, swapsFor, utcToZoned, weekOf, type Measure, type Program } from "@sas/core";
import { recordAudit } from "../audit.js";
import { visitsForClient } from "../training.js";
import { HttpError, maskEmail } from "../auth.js";
import { cookieSecure, type Config } from "../config.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { endPlans, hasWorkoutsSql, planOf, saveSets, setsBody, setsOf, startPlan, workoutAccess, type WorkoutAccess } from "../fitness.js";
import { checkinBody, checkinsOf, setNotesOk } from "./fitness-team.js";
import { registerProgress } from "./fitness-progress.js";
import { registerMyFormChecks, sendVideo } from "./form-checks.js";
import { CLIP_COLUMNS, type Videos } from "../videos.js";
import { VIEW_CLIENT_SQL, VIEW_HOURS, WORKOUT_COOKIE, WORKOUT_PORTAL_COOKIE, workoutEmailHash } from "../practice-view.js";
import { IDLE_MINUTES } from "../portal-session.js";
import type { PortalMailer } from "./portal.js";

/**
 * The member's side of workouts (owner, 2026-12-22): a machine's QR code opens how to use it (anyone) and, on a phone
 * signed in once with an emailed code, what they did last time and logging sets.
 *
 * HIPAA: a phone sees only the clients of that business whose email matches the one that got the code. The numbers and
 * sore spots are encrypted; the activity log holds ids and counts. A phone stays signed in until it goes unused for
 * PHONE_DAYS (the owner's choice, "once per phone"), so it shows workouts only: never visits, forms, notes or contact details.
 */
const CODE_MINUTES = 10;
const CODE_MAX_TRIES = 5;
const CODE_RESEND_SECONDS = 30;
export const PHONE_DAYS = 365;
const COOKIE = WORKOUT_COOKIE;

interface Gym { id: string; name: string; timezone: string; brand_color: string | null; workout_code: string }
interface Person { id: string; name: string; access: WorkoutAccess }

const emailBody = z.object({ email: z.email("Enter your email address, like name@example.com.").max(254) });
const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

export function registerWorkouts(app: FastifyInstance, { db, crypto, config, videos, mailer }: { db: Db; crypto: FieldCrypto; config: Config; videos: Videos; mailer: PortalMailer }): void {
  type P = { Params: { gym: string } };
  type PX = { Params: { gym: string; code: string } };
  type PP = { Params: { gym: string; personId: string } };
  const emailHash = (businessId: string, email: string) => workoutEmailHash(crypto, businessId, email);
  const codeHash = (businessId: string, hash: string, code: string) => crypto.lookup(`workout-code:${businessId}:${hash}:${code}`);

  async function gymOf(code: string): Promise<Gym> {
    const g = /^[a-z0-9]{4,20}$/.test(code)
      ? (await db.query<Gym>("SELECT id, COALESCE(display_name, name) AS name, timezone, brand_color, workout_code FROM businesses WHERE workout_code = $1 AND workouts_on AND closed_at IS NULL", [code])).rows[0]
      : undefined;
    if (!g) throw new HttpError(404, "not_found", "This workout page isn't available. Ask at the front desk.");
    return g;
  }
  const todayOf = (g: Gym) => utcToZoned(Date.now(), g.timezone).date;

  /** The gym's clients with this email who may use workouts. */
  async function peopleFor(g: Gym, hash: string): Promise<Array<Person & { email: string }>> {
    // Only people with a membership, a trainer or saved workouts: nobody else's email is opened.
    const rows = (
      await db.query(
        `SELECT c.id, c.name_enc, c.email_enc FROM clients c WHERE c.business_id = $1 AND c.email_enc IS NOT NULL AND c.archived_at IS NULL
           AND (EXISTS (SELECT 1 FROM membership_members mm WHERE mm.client_id = c.id AND mm.removed_at IS NULL) OR EXISTS (SELECT 1 FROM fitness_trainers t WHERE t.client_id = c.id)
                OR ${hasWorkoutsSql("c.id")})
         ORDER BY c.created_at`,
        [g.id],
      )
    ).rows;
    const out: Array<Person & { email: string }> = [];
    for (const r of rows) {
      const email = crypto.decrypt(r.email_enc);
      if (emailHash(g.id, email) !== hash) continue;
      const access = await workoutAccess(db, g.id, r.id, todayOf(g));
      if (access !== "none") out.push({ id: r.id, name: crypto.decrypt(r.name_enc).split(" ")[0]!, access, email });
    }
    return out;
  }

  /** "View as client" in the practice business: that one client, with or without an email. */
  async function viewedPerson(g: Gym, clientId: string): Promise<Person[]> {
    const r = (await db.query(`SELECT c.id, c.name_enc FROM clients c WHERE ${VIEW_CLIENT_SQL}`, [clientId, g.id])).rows[0];
    const access = r ? await workoutAccess(db, g.id, r.id, todayOf(g)) : "none";
    return access === "none" ? [] : [{ id: r.id, name: crypto.decrypt(r.name_enc).split(" ")[0]!, access }];
  }

  interface Phone { id: string; email_hash: string; view_client_id: string | null }
  /** Signed in once with an emailed code: stays signed in. */
  async function ownPhone(req: FastifyRequest, g: Gym): Promise<Phone | null> {
    const token = req.cookies[COOKIE];
    if (!token) return null;
    const p = (
      await db.query<Phone>(
        `UPDATE fitness_phones SET last_seen_at = now() WHERE token_hash = $1 AND business_id = $2 AND portal_session_id IS NULL AND last_seen_at > now() - $3 * interval '1 day'
           AND (view_client_id IS NULL OR created_at > now() - $4 * interval '1 hour') RETURNING id, email_hash, view_client_id`,
        [sha256(token), g.id, PHONE_DAYS, VIEW_HOURS],
      )
    ).rows[0];
    return p ?? null;
  }
  /** Opened from the client portal: only while that portal session lasts. Using workouts counts as using the portal. */
  async function portalPhone(req: FastifyRequest, g: Gym): Promise<(Phone & { slug: string }) | null> {
    const token = req.cookies[WORKOUT_PORTAL_COOKIE];
    if (!token) return null;
    const p = (
      await db.query<Phone & { slug: string }>(
        `UPDATE portal_sessions s SET last_seen_at = now() FROM fitness_phones f, businesses b
          WHERE f.token_hash = $1 AND f.business_id = $2 AND s.id = f.portal_session_id AND b.id = s.business_id AND b.portal_enabled
            AND s.expires_at > now() AND s.last_seen_at > now() - $3 * interval '1 minute'
          RETURNING f.id, f.email_hash, f.view_client_id, b.booking_slug AS slug`,
        [sha256(token), g.id, IDLE_MINUTES],
      )
    ).rows[0];
    return p ?? null;
  }

  /**
   * The people this phone is signed in for, or null. Someone who came from the portal goes first. `withPortal`: signed in
   * only as long as the portal, so nothing about them is kept on the phone.
   */
  async function phone(req: FastifyRequest, g: Gym): Promise<{ id: string; people: Person[]; portalPath: string | null; withPortal: boolean } | null> {
    const own = await ownPhone(req, g);
    const via = await portalPhone(req, g);
    const p = via && own?.email_hash !== via.email_hash ? via : own;
    if (!p) return null;
    const people = p.view_client_id ? await viewedPerson(g, p.view_client_id) : await peopleFor(g, p.email_hash);
    return people.length ? { id: p.id, people: people.map(({ id, name, access }) => ({ id, name, access })), portalPath: via ? `/portal/${via.slug}` : null, withPortal: p === via } : null;
  }

  async function person(req: FastifyRequest, g: Gym, personId: string, adding = false): Promise<Person> {
    const s = await phone(req, g);
    if (!s) throw new HttpError(401, "workout_signed_out", "Please sign in again.");
    const p = s.people.find((x) => x.id === uuid(personId));
    if (!p) throw new HttpError(404, "not_found");
    if (adding && p.access !== "full") throw new HttpError(403, "look_only", "Your membership isn't active, so you can look at your workouts but not add to them.");
    return p;
  }

  const setCookie = (reply: FastifyReply, g: Gym, token: string) =>
    reply.setCookie(COOKIE, token, { path: `/api/workouts/${g.workout_code}`, httpOnly: true, sameSite: "strict", secure: cookieSecure(config), maxAge: PHONE_DAYS * 86400 });

  /** The exercises, with approved swaps and whether staff know it's broken. Nothing about a person. */
  async function exercises(g: Gym) {
    const rows = (
      await db.query(
        `SELECT e.id, e.code, e.name, e.equipment, e.measure, e.areas, e.how_to, e.video_url, e.photo_version, e.photo IS NOT NULL AS has_photo, ${CLIP_COLUMNS},
                EXISTS (SELECT 1 FROM fitness_broken b WHERE b.exercise_id = e.id AND b.fixed_at IS NULL) AS broken,
                ARRAY(SELECT w.swap_id FROM fitness_swaps w JOIN fitness_exercises s ON s.id = w.swap_id AND s.archived_at IS NULL WHERE w.exercise_id = e.id ORDER BY w.position)::text[] AS swaps
           FROM fitness_exercises e WHERE e.business_id = $1 AND e.archived_at IS NULL ORDER BY lower(e.name)`,
        [g.id],
      )
    ).rows;
    return rows.map((e) => ({
      id: e.id as string, code: e.code as string, name: e.name as string, equipment: e.equipment as string, measure: e.measure as Measure, areas: e.areas as string[], howTo: e.how_to as string,
      videoUrl: e.video_url as string | null, photoUrl: e.has_photo ? `/api/workouts/${g.workout_code}/exercises/${e.code}/photo?v=${e.photo_version}` : null,
      clipUrl: videos.on && e.clip_id ? `/api/workouts/${g.workout_code}/exercises/${e.code}/clip?v=${e.clip_id}` : null, broken: e.broken as boolean, swaps: e.swaps as string[],
    }));
  }

  // ---- Anyone with the sign in front of them ------------------------------------------
  app.get<P>("/api/workouts/:gym", async (req) => {
    const g = await gymOf(req.params.gym);
    const s = await phone(req, g);
    return { business: g.name, palette: g.brand_color ? brandPalette(g.brand_color) : null, today: todayOf(g), people: s?.people ?? [], portalPath: s?.portalPath ?? null, withPortal: s?.withPortal ?? false, exercises: await exercises(g), videos: videos.on };
  });

  app.get<PX>("/api/workouts/:gym/exercises/:code/photo", async (req, reply) => {
    const g = await gymOf(req.params.gym);
    const e = (await db.query<{ photo: Buffer }>("SELECT photo FROM fitness_exercises WHERE business_id = $1 AND code = $2 AND archived_at IS NULL AND photo IS NOT NULL", [g.id, req.params.code])).rows[0];
    if (!e) throw new HttpError(404, "not_found");
    return reply.type("image/jpeg").send(e.photo);
  });

  // Anyone can play it and each time costs a little, so there's a limit for each internet connection.
  app.get<PX>("/api/workouts/:gym/exercises/:code/clip", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = await gymOf(req.params.gym);
    const clip = (await db.query<{ clip_id: string | null }>(`SELECT ${CLIP_COLUMNS} FROM fitness_exercises e WHERE e.business_id = $1 AND e.code = $2 AND e.archived_at IS NULL`, [g.id, req.params.code])).rows[0]?.clip_id;
    if (!clip) throw new HttpError(404, "not_found");
    return sendVideo(reply, await videos.read(clip));
  });

  app.post<PX>("/api/workouts/:gym/exercises/:code/broken", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = await gymOf(req.params.gym);
    const { note } = z.object({ note: z.string().trim().max(500, "Keep it to 500 characters.").default("") }).parse(req.body);
    const e = (await db.query<{ id: string }>("SELECT id FROM fitness_exercises WHERE business_id = $1 AND code = $2 AND archived_at IS NULL", [g.id, req.params.code])).rows[0];
    if (!e) throw new HttpError(404, "not_found");
    // Anyone can send this, so a machine keeps at most 5 open reports.
    const open = Number((await db.query("SELECT count(*) FROM fitness_broken WHERE exercise_id = $1 AND fixed_at IS NULL", [e.id])).rows[0].count);
    if (open < 5) {
      const id = (await db.query<{ id: string }>("INSERT INTO fitness_broken (business_id, exercise_id, note_enc) VALUES ($1,$2,$3) RETURNING id", [g.id, e.id, note ? crypto.encrypt(note) : null])).rows[0]!.id;
      await recordAudit(db, { action: "fitness.broken_report", outcome: "success", businessId: g.id, resourceType: "fitness_broken", resourceId: id, ip: req.ip });
    }
    return reply.status(201).send({ ok: true });
  });

  // ---- Signing a phone in ---------------------------------------------------------------
  // The limits are per internet connection, and a whole gym shares one Wi-Fi. Each email has its own: a code every 30 seconds, 5 tries.
  /** Emails a code. The answer is the same whether or not the email is on file. */
  app.post<P>("/api/workouts/:gym/code", { config: { rateLimit: { max: 40, timeWindow: "1 minute" } } }, async (req) => {
    const g = await gymOf(req.params.gym);
    const { email } = emailBody.parse(req.body);
    const hash = emailHash(g.id, email);
    const same = { sentTo: maskEmail(email.trim()) };
    const people = await peopleFor(g, hash);
    if (!people.length) {
      await recordAudit(db, { action: "fitness.code_sent", outcome: "denied", businessId: g.id, ip: req.ip, metadata: { reason: "no_match" } });
      return same;
    }
    const recent = await db.query("SELECT 1 FROM fitness_codes WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND expires_at > now() AND created_at > now() - $3 * interval '1 second'", [g.id, hash, CODE_RESEND_SECONDS]);
    if (recent.rowCount) return same;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    try {
      await mailer(people[0]!.email, { id: g.id, name: g.name }, code, "workouts");
    } catch (err) {
      await recordAudit(db, { action: "fitness.code_sent", outcome: "failure", businessId: g.id, resourceType: "client", resourceId: people[0]!.id, ip: req.ip });
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, "code_email_failed", "The code couldn't be emailed just now. Please try again in a minute.");
    }
    await db.query("UPDATE fitness_codes SET expires_at = now() WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND expires_at > now()", [g.id, hash]);
    await db.query("INSERT INTO fitness_codes (business_id, email_hash, code_hash, expires_at) VALUES ($1,$2,$3, now() + $4 * interval '1 minute')", [g.id, hash, codeHash(g.id, hash, code), CODE_MINUTES]);
    await db.query("DELETE FROM fitness_codes WHERE expires_at < now() - interval '1 day'");
    await recordAudit(db, { action: "fitness.code_sent", outcome: "success", businessId: g.id, resourceType: "client", resourceId: people[0]!.id, ip: req.ip });
    return same;
  });

  app.post<P>("/api/workouts/:gym/login", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = await gymOf(req.params.gym);
    const { email, code } = emailBody.extend({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from the email.") }).parse(req.body);
    const hash = emailHash(g.id, email);
    const wrong = new HttpError(401, "code_wrong", "That code didn't work. Check the newest email, or send a new code.");
    const row = (
      await db.query<{ id: string; code_hash: string }>(
        `UPDATE fitness_codes SET attempts = attempts + 1
          WHERE id = (SELECT id FROM fitness_codes WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1) AND attempts < $3
          RETURNING id, code_hash`,
        [g.id, hash, CODE_MAX_TRIES],
      )
    ).rows[0];
    const right = row && row.code_hash === codeHash(g.id, hash, code);
    // Claimed in one step, so a code works once even when sent twice at the same moment.
    const used = right && (await db.query("UPDATE fitness_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL", [row.id])).rowCount;
    const people = used ? await peopleFor(g, hash) : [];
    if (!people.length) {
      await recordAudit(db, { action: "fitness.phone_sign_in", outcome: "failure", businessId: g.id, ip: req.ip });
      throw wrong;
    }
    const token = randomToken(32);
    const id = (await db.query<{ id: string }>("INSERT INTO fitness_phones (business_id, email_hash, token_hash) VALUES ($1,$2,$3) RETURNING id", [g.id, hash, sha256(token)])).rows[0]!.id;
    await db.query("DELETE FROM fitness_phones WHERE last_seen_at < now() - $1 * interval '1 day'", [PHONE_DAYS]);
    await recordAudit(db, { action: "fitness.phone_sign_in", outcome: "success", businessId: g.id, resourceType: "client", resourceId: people[0]!.id, ip: req.ip, metadata: { phone: id } });
    setCookie(reply, g, token);
    reply.clearCookie(WORKOUT_PORTAL_COOKIE, { path: `/api/workouts/${g.workout_code}` });
    return { people: people.map(({ id: pid, name, access }) => ({ id: pid, name, access })) };
  });

  app.post<P>("/api/workouts/:gym/logout", async (req, reply) => {
    const g = await gymOf(req.params.gym);
    // Opened from the portal: one sign-in, so one Sign out ends both.
    const via = req.cookies[WORKOUT_PORTAL_COOKIE];
    if (via) {
      const r = await db.query<{ id: string }>("DELETE FROM portal_sessions s USING fitness_phones f WHERE f.token_hash = $1 AND f.business_id = $2 AND s.id = f.portal_session_id RETURNING f.id", [sha256(via), g.id]);
      if (r.rowCount) await recordAudit(db, { action: "fitness.phone_sign_out", outcome: "success", businessId: g.id, ip: req.ip, metadata: { phone: r.rows[0]!.id, from: "portal" } });
      reply.clearCookie(WORKOUT_PORTAL_COOKIE, { path: `/api/workouts/${g.workout_code}` });
    }
    const token = req.cookies[COOKIE];
    if (token) {
      const r = await db.query<{ id: string }>("DELETE FROM fitness_phones WHERE token_hash = $1 AND business_id = $2 RETURNING id", [sha256(token), g.id]);
      if (r.rowCount) await recordAudit(db, { action: "fitness.phone_sign_out", outcome: "success", businessId: g.id, ip: req.ip, metadata: { phone: r.rows[0]!.id } });
    }
    reply.clearCookie(COOKIE, { path: `/api/workouts/${g.workout_code}` });
    return { ok: true };
  });

  // ---- Signed in ---------------------------------------------------------------------------
  /** One exercise: today's sets, and the last day they did it before today. */
  app.get<{ Params: { gym: string; personId: string; exerciseId: string } }>("/api/workouts/:gym/people/:personId/exercises/:exerciseId", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId);
    const today = todayOf(g);
    const sets = await setsOf(db, crypto, p.id, { exerciseId: uuid(req.params.exerciseId), limit: 5000 });
    await recordAudit(db, { action: "fitness.sets_view", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true } });
    // The best of all, to say when a new set beats it.
    const best = bestsOf(sets)[0]?.set ?? null;
    const lastDay = sets.find((s) => s.day < today)?.day;
    return { today: sets.filter((s) => s.day === today).reverse(), last: lastDay ? { day: lastDay, sets: sets.filter((s) => s.day === lastDay).reverse() } : null, best };
  });

  app.get<PP>("/api/workouts/:gym/people/:personId/history", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId);
    const sets = await setsOf(db, crypto, p.id, { limit: 500 });
    await recordAudit(db, { action: "fitness.sets_view", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true, count: sets.length } });
    return { sets };
  });

  /** Sets from the phone, one or many (after no signal). */
  app.post<PP>("/api/workouts/:gym/people/:personId/sets", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId, true);
    const { sets } = setsBody.parse(req.body);
    const { saved, refused } = await saveSets(db, crypto, { businessId: g.id, timezone: g.timezone, clientId: p.id, loggedBy: null }, sets);
    if (saved) await recordAudit(db, { action: "fitness.sets_add", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true, count: saved } });
    return { saved, refused };
  });

  /** Takes back a set logged by mistake (their own, today's). */
  app.delete<{ Params: { gym: string; personId: string; setId: string } }>("/api/workouts/:gym/people/:personId/sets/:setId", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId, true);
    const r = await db.query("DELETE FROM fitness_sets WHERE id = $1 AND client_id = $2 AND day = $3", [uuid(req.params.setId), p.id, todayOf(g)]);
    if (!r.rowCount) throw new HttpError(404, "not_found", "That set isn't there any more.");
    await recordAudit(db, { action: "fitness.set_remove", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true, set: req.params.setId } });
    return { ok: true };
  });

  const asThemselves = async (req: FastifyRequest) => {
    const { gym, personId } = req.params as { gym: string; personId: string };
    const g = await gymOf(gym);
    const p = await person(req, g, personId);
    return { businessId: g.id, clientId: p.id, userId: null, canAdd: p.access === "full" };
  };
  registerProgress(app, { db, crypto }, "/api/workouts/:gym/people/:personId", asThemselves);
  registerMyFormChecks(app, { db, crypto, videos }, "/api/workouts/:gym/people/:personId", asThemselves);

  const log = (req: FastifyRequest, g: Gym, p: Person, action: string, metadata: Record<string, boolean> = {}) =>
    recordAudit(db, { action, outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true, ...metadata } });
  // ---- Their team: the weekly check-in, and the OK to share notes ---------------------------
  app.get<PP>("/api/workouts/:gym/people/:personId/team", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId);
    const trainers = (await db.query("SELECT u.name_enc FROM fitness_trainers t JOIN memberships m ON m.business_id = t.business_id AND m.user_id = t.user_id JOIN users u ON u.id = t.user_id WHERE t.client_id = $1 ORDER BY t.created_at", [p.id])).rows;
    const now = (await checkinsOf(db, crypto, p.id, 1))[0];
    const week = weekOf(todayOf(g));
    const notesOk = !!(await db.query("SELECT 1 FROM fitness_notes_ok WHERE client_id = $1", [p.id])).rowCount;
    await log(req, g, p, "fitness.team_view");
    return { trainers: trainers.map((t) => crypto.decrypt(t.name_enc).split(" ")[0]!), week, checkin: now?.week === week ? { ...now.answers, seen: now.seen } : null, notesOk, visits: await visitsForClient(db, crypto, p.id, 3) };
  });
  /** This week's check-in. It can be changed until the trainer has read it. */
  app.put<PP>("/api/workouts/:gym/people/:personId/checkin", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId, true);
    const b = checkinBody.parse(req.body);
    const r = await db.query(
      `INSERT INTO fitness_checkins (business_id, client_id, week, answers_enc) VALUES ($1,$2,$3,$4)
       ON CONFLICT (client_id, week) DO UPDATE SET answers_enc = $4 WHERE fitness_checkins.seen_at IS NULL`,
      [g.id, p.id, weekOf(todayOf(g)), crypto.encrypt(JSON.stringify(b))],
    );
    if (!r.rowCount) throw new HttpError(409, "already_read", "Your trainer already read this week's check-in, so it can't be changed.");
    await log(req, g, p, "fitness.checkin_save");
    return { ok: true };
  });
  app.put<PP>("/api/workouts/:gym/people/:personId/notes-ok", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId);
    const { ok } = z.object({ ok: z.boolean() }).parse(req.body);
    await setNotesOk(db, g.id, p.id, ok, null);
    await log(req, g, p, "fitness.notes_ok", { ok });
    return { ok: true };
  });

  // ---- Their program -------------------------------------------------------------------------
  const offered = async (g: Gym) =>
    (await db.query("SELECT id, program_enc FROM fitness_programs WHERE business_id = $1 AND for_members AND archived_at IS NULL ORDER BY created_at", [g.id])).rows.map((r) => ({ id: r.id as string, program: JSON.parse(crypto.decrypt(r.program_enc)) as Program }));

  /** The program they're on, and the ones they may choose themselves. */
  app.get<PP>("/api/workouts/:gym/people/:personId/plan", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId);
    const plan = await planOf(db, crypto, p.id);
    await recordAudit(db, { action: "fitness.plan_view", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true } });
    return { plan, choices: p.access === "full" && (!plan || plan.self) ? await offered(g) : [] };
  });

  app.put<PP>("/api/workouts/:gym/people/:personId/plan", async (req) => {
    const g = await gymOf(req.params.gym);
    const p = await person(req, g, req.params.personId, true);
    const { programId } = z.object({ programId: z.uuid().nullable() }).parse(req.body);
    const now = await planOf(db, crypto, p.id);
    if (now && !now.self) throw new HttpError(409, "conflict", "Your trainer gave you this program. Ask them to change it.");
    const choice = programId ? (await offered(g)).find((x) => x.id === programId) : null;
    if (programId && !choice) throw new HttpError(404, "not_found", "That program isn't offered any more.");
    if (choice) await startPlan(db, crypto, g.id, p.id, choice.program, null);
    else await endPlans(db, p.id);
    await recordAudit(db, { action: choice ? "fitness.plan_start" : "fitness.plan_end", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { byMember: true } });
    return { ok: true };
  });

  /** "This hurts": the team is told, and the swaps that don't load the sore spot come back. */
  app.post<PP>("/api/workouts/:gym/people/:personId/hurts", async (req) => {
    const g = await gymOf(req.params.gym);
    // Anyone signed in may say so, whatever their membership.
    const p = await person(req, g, req.params.personId);
    const b = z
      .object({ id: z.uuid(), exerciseId: z.uuid(), region: z.string().refine(isBodyRegion, "Choose where it hurts."), note: z.string().trim().max(500, "Keep it to 500 characters.").default("") })
      .parse(req.body);
    const list = await exercises(g);
    const e = list.find((x) => x.id === b.exerciseId);
    if (!e) throw new HttpError(404, "not_found", "That exercise isn't in the list any more.");
    const r = await db.query("INSERT INTO fitness_hurts (id, business_id, client_id, exercise_id, detail_enc) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING", [
      b.id, g.id, p.id, e.id, crypto.encrypt(JSON.stringify({ region: b.region, note: b.note })),
    ]);
    if (r.rowCount) await recordAudit(db, { action: "fitness.hurt_report", outcome: "success", businessId: g.id, resourceType: "client", resourceId: p.id, ip: req.ip, metadata: { report: b.id } });
    return { swaps: swapsFor(e.swaps.map((id) => list.find((x) => x.id === id)).filter((x) => !!x && !x.broken) as typeof list, b.region).map((x) => ({ id: x.id, code: x.code, name: x.name })) };
  });
}
