import type { FastifyInstance } from "fastify";
import { dayFor, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError } from "../auth.js";
import { cookieSecure, type Config } from "../config.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { planOf, workoutAccess, type WorkoutAccess } from "../fitness.js";
import type { PortalBusiness, PortalClient, PortalSessions } from "../portal-session.js";
import { visitsForClient } from "../training.js";
import { WORKOUT_PORTAL_COOKIE, portalPhoneHash } from "../practice-view.js";

/**
 * Workouts in the client portal (owner, 2026-12-23): what's next, what they did last and any new answer from their trainer,
 * and a button that opens the workouts page with no second code. Only for clients who can use workouts; everyone else gets
 * nothing. Workouts opened this way sign out with the portal.
 */
export function registerPortalWorkouts(app: FastifyInstance, { db, crypto, config, videosOn, portal }: { db: Db; crypto: FieldCrypto; config: Config; videosOn: boolean; portal: Pick<PortalSessions, "business" | "session"> }): void {
  type P = { Params: { slug: string } };
  const gymCode = async (businessId: string) =>
    (await db.query<{ workout_code: string }>("SELECT workout_code FROM businesses WHERE id = $1 AND workouts_on AND workout_code IS NOT NULL", [businessId])).rows[0]?.workout_code ?? null;

  /** The session's own clients who may use workouts. */
  async function whoTrains(b: PortalBusiness, clients: PortalClient[], today: string) {
    const out: Array<{ client: PortalClient; access: Exclude<WorkoutAccess, "none"> }> = [];
    for (const client of clients) {
      const access = await workoutAccess(db, b.id, client.id, today);
      if (access !== "none") out.push({ client, access });
    }
    return out;
  }

  /** Their finished training visits: exercises, the plan for next time and homework. Also for clients who don't use Workouts. */
  app.get<P>("/api/portal/:slug/training", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const people = [];
    for (const client of s.clients) {
      const visits = await visitsForClient(db, crypto, client.id);
      if (!visits.length) continue;
      await recordAudit(db, { action: "portal.training_view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: client.id, ip: req.ip, metadata: { count: visits.length } });
      people.push({ id: client.id, name: client.name, visits });
    }
    return { people };
  });

  app.get<P>("/api/portal/:slug/workouts", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    if (!(await gymCode(b.id))) return { people: [] };
    const today = utcToZoned(Date.now(), b.timezone).date;
    const people = [];
    for (const { client, access } of await whoTrains(b, s.clients, today)) {
      // Their last two days, newest first: enough to know what's next. The numbers stay closed.
      const sets = (
        await db.query<{ day: string; exercise_id: string; name: string }>(
          `SELECT s.day::text AS day, s.exercise_id, e.name FROM fitness_sets s JOIN fitness_exercises e ON e.id = s.exercise_id
            WHERE s.client_id = $1 AND s.day IN (SELECT DISTINCT day FROM fitness_sets WHERE client_id = $1 ORDER BY day DESC LIMIT 2) ORDER BY s.day DESC, s.done_at, s.created_at`,
          [client.id],
        )
      ).rows;
      const on = (day?: string) => (day ? sets.filter((x) => x.day === day).map((x) => x.exercise_id) : []);
      const plan = access === "full" ? await planOf(db, crypto, client.id) : null;
      const program = plan?.program;
      const next = program?.days[dayFor(program.days, on(today), on(sets.find((x) => x.day < today)?.day))];
      const lastDay = sets[0]?.day;
      const answers = videosOn ? (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM fitness_form_checks WHERE client_id = $1 AND replied_at IS NOT NULL AND read_at IS NULL", [client.id])).rows[0]!.n : 0;
      await recordAudit(db, { action: "portal.workouts_view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: client.id, ip: req.ip });
      people.push({
        id: client.id, name: client.name, access,
        next: next ? { program: program.name, day: next.name, exercises: next.items.length, startedToday: lastDay === today } : null,
        last: lastDay ? { day: lastDay, exercises: [...new Set(sets.filter((x) => x.day === lastDay).map((x) => x.name))] } : null,
        answers,
      });
    }
    return { people };
  });

  /** Opens the workouts page on this phone, signed in only as long as the portal is. */
  app.post<P>("/api/portal/:slug/workouts", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const code = await gymCode(b.id);
    const people = code ? await whoTrains(b, s.clients, utcToZoned(Date.now(), b.timezone).date) : [];
    if (!code || !people.length) throw new HttpError(404, "no_workouts", "Workouts aren't open for you here. Please ask at the front desk.");
    const token = randomToken(32);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO fitness_phones (business_id, email_hash, token_hash, portal_session_id, view_client_id) SELECT business_id, $2, $3, id, view_client_id FROM portal_sessions WHERE id = $1 RETURNING id`,
        [s.id, portalPhoneHash(crypto, b.id, s.viewing ? null : people[0]!.client.email), sha256(token)],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "fitness.phone_sign_in", outcome: "success", businessId: b.id, resourceType: "client", resourceId: people[0]!.client.id, ip: req.ip, metadata: { phone: id, from: "portal" } });
    // No end date: the server decides, and the browser forgets it when it closes.
    reply.setCookie(WORKOUT_PORTAL_COOKIE, token, { path: `/api/workouts/${code}`, httpOnly: true, sameSite: "strict", secure: cookieSecure(config) });
    return { path: `/workout/${code}` };
  });
}
