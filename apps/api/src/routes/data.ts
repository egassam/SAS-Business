import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, checkTotp, clearSessionCookie, requireAuth, requireMembership, verifyPassword } from "../auth.js";
import { CLOSED_DAYS } from "../closing.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { exportBusiness } from "../export.js";

/**
 * Your data: download everything the business has in the app. Owner only
 * (business:manage), and the owner signs in again (password, and the two-step code
 * when it is on) right before, since the file holds every client's health information.
 */
export async function registerData(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; config: Config }) {
  const { db, crypto, config } = deps;

  const reauth = z.object({ password: z.string().max(128), code: z.string().max(10).optional() });

  /** The person types their password (and the two-step code when it is on) again. A wrong one is audited. */
  async function confirmItsYou(userId: string, body: z.infer<typeof reauth>, deny: (reason: string) => Promise<void>) {
    const u = (await db.query("SELECT password_hash, mfa_enabled, mfa_secret_enc FROM users WHERE id = $1", [userId])).rows[0]!;
    if (!(await verifyPassword(u.password_hash, body.password))) {
      await deny("bad_password");
      throw new HttpError(401, "invalid_password", "That password is not right.");
    }
    if (u.mfa_enabled) {
      if (!body.code) throw new HttpError(401, "mfa_code_required", "Enter the 6-digit code from your authenticator app.");
      if (!checkTotp(crypto.decrypt(u.mfa_secret_enc), body.code)) {
        await deny("bad_mfa_code");
        throw new HttpError(401, "invalid_mfa_code", "That code did not work. Check the time on your phone and try again.");
      }
    }
  }
  const limited = { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/export", limited, async (req, reply) => {
    // Also while closed: the owner can still take the data before it is deleted.
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowClosed: true });
    const body = reauth.parse(req.body);
    const audit = (outcome: "success" | "denied" | "failure", metadata: Record<string, string | number>) =>
      recordAudit(db, { action: "business.export", outcome, actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata });
    await confirmItsYou(m.userId, body, (reason) => audit("denied", { reason }));
    const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const { stream, done } = exportBusiness(db, crypto, m.businessId, b.display_name || b.name);
    done.then(
      (counts) => audit("success", { ...counts }),
      (err) => audit("failure", { error: (err as Error)?.name ?? "Error" }),
    ).catch(() => {});
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="business-data-${day}.zip"`)
      .header("cache-control", "no-store")
      .send(stream);
  });

  /** Closes the business: nobody can use it, and in 30 days it is deleted. Owner only, after the password. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/close", limited, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = reauth.extend({ confirm: z.literal(true) }).parse(req.body);
    const audit = (outcome: "success" | "denied", metadata?: Record<string, string>) =>
      recordAudit(db, { action: "business.close", outcome, actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, ...(metadata ? { metadata } : {}) });
    await confirmItsYou(m.userId, body, (reason) => audit("denied", { reason }));
    const r = (
      await db.query(
        `UPDATE businesses SET closed_at = now(), closed_by = $2, delete_after = now() + make_interval(days => $3)
          WHERE id = $1 AND closed_at IS NULL RETURNING delete_after`,
        [m.businessId, m.userId, CLOSED_DAYS],
      )
    ).rows[0];
    await audit("success");
    return { closed: true, deleteAfter: new Date(r.delete_after).toISOString() };
  });

  /** Reopens a closed business before it is deleted. Owner only. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/reopen", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowClosed: true });
    const { rowCount } = await db.query("UPDATE businesses SET closed_at = NULL, closed_by = NULL, delete_after = NULL WHERE id = $1 AND closed_at IS NOT NULL", [m.businessId]);
    if (rowCount) await recordAudit(db, { action: "business.reopen", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { closed: false };
  });

  /**
   * Closes the person's own account: their name and email are removed, they are signed out
   * everywhere and can't sign in again; the activity log keeps only their id. Only when they
   * are on no open business's team (an owner closes the business first; a team member is
   * removed by the owner).
   */
  app.post("/api/auth/close-account", limited, async (req, reply) => {
    const auth = requireAuth(req);
    const body = reauth.extend({ confirm: z.literal(true) }).parse(req.body);
    const audit = (outcome: "success" | "denied", metadata?: Record<string, string>) =>
      recordAudit(db, { action: "user.close", outcome, actorUserId: auth.userId, resourceType: "user", resourceId: auth.userId, ip: req.ip, ...(metadata ? { metadata } : {}) });
    await confirmItsYou(auth.userId, body, (reason) => audit("denied", { reason }));
    const open = (
      await db.query<{ name: string; display_name: string | null; role: string }>(
        "SELECT b.name, b.display_name, m.role FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = $1 AND b.closed_at IS NULL ORDER BY b.created_at",
        [auth.userId],
      )
    ).rows;
    if (open.length) {
      await audit("denied", { reason: "open_business" });
      const b = open[0]!;
      const name = b.display_name || b.name;
      throw new HttpError(
        409,
        "open_business",
        b.role === "owner"
          ? `You still own ${name}. Close it first (More, Your data), then close your account.`
          : `You're still on the team at ${name}. Ask its owner to remove you from the team first.`,
      );
    }
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM memberships WHERE user_id = $1", [auth.userId]);
      await client.query(
        `UPDATE users SET name_enc = $2, email_enc = $3, email_lookup = 'closed:' || id::text, password_hash = '!closed',
                mfa_enabled = false, mfa_secret_enc = NULL, pin_hash = NULL, failed_logins = 0, locked_until = NULL, closed_at = now()
          WHERE id = $1`,
        [auth.userId, crypto.encrypt("Closed account"), crypto.encrypt("")],
      );
      await client.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [auth.userId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await audit("success");
    clearSessionCookie(reply);
    return { closed: true };
  });
}
