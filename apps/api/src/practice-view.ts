import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import { requireClient } from "./client-access.js";
import { cookieSecure, type Config } from "./config.js";
import { randomToken, sha256, type FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { workoutAccess } from "./fitness.js";
import { businessToday } from "./routes/memberships.js";

/**
 * "View as client" (owner, 2026-12-23): in the practice business only, someone on the team opens a fake client's
 * workouts or portal without the emailed code, because no email leaves it. The session is for that one client, ends
 * after VIEW_HOURS, and is refused by both pages if the business isn't a practice business (VIEW_CLIENT_SQL).
 */
export const VIEW_HOURS = 8;
export const PORTAL_COOKIE = "sas_portal";
export const WORKOUT_COOKIE = "sas_workout";
/** Workouts opened from the client portal: signed in only as long as the portal is. */
export const WORKOUT_PORTAL_COOKIE = "sas_workout_portal";
/** The workouts page's keyed hash of an email. */
export const workoutEmailHash = (crypto: FieldCrypto, businessId: string, email: string) => crypto.lookup(`workout-email:${businessId}:${email.trim().toLowerCase()}`);
/** For a phone signed in from the portal; "View as client" has no email, and nobody else's session can match it. */
export const portalPhoneHash = (crypto: FieldCrypto, businessId: string, email: string | null) => (email ? workoutEmailHash(crypto, businessId, email) : `view:${randomToken(8)}`);

/** SQL: the client `$1` of business `$2`, only in a practice business. */
export const VIEW_CLIENT_SQL = "c.id = $1 AND c.business_id = $2 AND c.archived_at IS NULL AND EXISTS (SELECT 1 FROM businesses pb WHERE pb.id = c.business_id AND pb.plan_status = 'practice')";

/** The practice business's own portal and online booking, turned on the first time (never changed once someone has set them up). */
export async function openClientPages(db: Db, businessId: string): Promise<void> {
  const r = await db.query(
    "UPDATE businesses SET booking_slug = $2, portal_enabled = true, portal_testing = false, booking_enabled = true WHERE id = $1 AND booking_slug IS NULL AND plan_status = 'practice'",
    [businessId, `practice-${randomBytes(5).toString("hex")}`],
  );
  if (!r.rowCount) return;
  // Online booking offers times only inside someone's working hours: the first owner gets Monday to Friday, 9 to 5, if nobody has any.
  await db.query(
    `INSERT INTO staff_hours (business_id, user_id, weekday, start_minute, end_minute)
     SELECT $1, o.user_id, d, 540, 1020 FROM (SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at, user_id LIMIT 1) o, generate_series(1, 5) d
      WHERE NOT EXISTS (SELECT 1 FROM staff_hours WHERE business_id = $1)`,
    [businessId],
  );
}

export function registerPracticeView(app: FastifyInstance, { db, config }: { db: Db; config: Config }): void {
  app.post<{ Params: { id: string } }>("/api/businesses/:id/practice/view-as", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const b = z.object({ clientId: z.uuid(), page: z.enum(["workouts", "portal"]) }).parse(req.body);
    const practice = await db.query("SELECT 1 FROM businesses WHERE id = $1 AND plan_status = 'practice' AND closed_at IS NULL", [m.businessId]);
    if (!practice.rowCount) throw new HttpError(403, "not_practice", "You can view as a client only in the practice business.");
    await requireClient(db, m, b.clientId);
    if (!(await db.query("SELECT 1 FROM clients WHERE id = $1 AND archived_at IS NULL", [b.clientId])).rowCount) throw new HttpError(409, "archived", "This client is archived. Bring them back first.");

    const token = randomToken(32);
    const cookie = { httpOnly: true, sameSite: "strict", secure: cookieSecure(config), maxAge: VIEW_HOURS * 3600 } as const;
    // Never the hash of an email, so nobody else's session or client can match it.
    const noEmail = `view:${b.clientId}`;
    let path: string;
    let signOut: string;
    if (b.page === "workouts") {
      const g = (await db.query<{ workouts_on: boolean; workout_code: string | null }>("SELECT workouts_on, workout_code FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
      if (!g.workouts_on || !g.workout_code) throw new HttpError(409, "workouts_off", "Workouts are off here. Turn them on first: More, Workouts.");
      if ((await workoutAccess(db, m.businessId, b.clientId, await businessToday(db, m.businessId))) === "none") {
        throw new HttpError(409, "no_workouts", "This client can't use workouts yet. Choose a trainer on their page, or give them a membership.");
      }
      await db.query("INSERT INTO fitness_phones (business_id, email_hash, token_hash, view_client_id) VALUES ($1,$2,$3,$4)", [m.businessId, noEmail, sha256(token), b.clientId]);
      await db.query("DELETE FROM fitness_phones WHERE view_client_id IS NOT NULL AND created_at < now() - $1 * interval '1 hour'", [VIEW_HOURS]);
      reply.setCookie(WORKOUT_COOKIE, token, { ...cookie, path: `/api/workouts/${g.workout_code}` });
      // Workouts opened from a portal on this browser would come first otherwise.
      reply.clearCookie(WORKOUT_PORTAL_COOKIE, { path: `/api/workouts/${g.workout_code}` });
      path = `/workout/${g.workout_code}`;
      signOut = `/api/workouts/${g.workout_code}/logout`;
    } else {
      await openClientPages(db, m.businessId);
      const p = (await db.query<{ booking_slug: string; portal_enabled: boolean }>("SELECT booking_slug, portal_enabled FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
      if (!p.portal_enabled) throw new HttpError(409, "portal_off", "The client portal is off here. Turn it on first: More, Online booking.");
      await db.query("INSERT INTO portal_sessions (business_id, email_hash, token_hash, expires_at, view_client_id) VALUES ($1,$2,$3, now() + $4 * interval '1 hour', $5)", [m.businessId, noEmail, sha256(token), VIEW_HOURS, b.clientId]);
      reply.setCookie(PORTAL_COOKIE, token, { ...cookie, path: "/api/portal" });
      path = `/portal/${p.booking_slug}`;
      signOut = `/api/portal/${p.booking_slug}/logout`;
    }
    await recordAudit(db, { action: "practice.view_as", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: b.clientId, ip: req.ip, metadata: { page: b.page } });
    return { path, signOut };
  });
}
