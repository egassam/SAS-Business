import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, clearSessionCookie, confirmItsYou as confirmItsYouAgain, requireAuth, requireMembership } from "../auth.js";
import { CLOSED_DAYS, deleteBusiness } from "../closing.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { exportBusiness } from "../export.js";
import { longDate } from "../email.js";
import { cancelForClose, commitmentEnd, undoCloseCancel } from "../platform-billing.js";
import type { StripeApi } from "../stripe.js";

/** Where No SAS Business answers questions about plans (owner, 2026-12-10). */
export const PLATFORM_CONTACT = "info@bcswellnessmhk.com";

/**
 * Your data: download everything the business has in the app. Owner only
 * (business:manage), and the owner signs in again (password, and the two-step code
 * when it is on) right before, since the file holds every client's health information.
 */
export async function registerData(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }) {
  const { db, crypto, config, stripe } = deps;

  const reauth = z.object({ password: z.string().max(128), code: z.string().max(10).optional() });

  /** The person types their password (and the two-step code when it is on) again. A wrong one is audited. */
  const confirmItsYou = (userId: string, body: z.infer<typeof reauth>, deny: (reason: string) => Promise<void>) => confirmItsYouAgain(db, crypto, userId, body, deny);
  const limited = { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/export", limited, async (req, reply) => {
    // Also while closed: the owner can still take the data before it is deleted.
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowClosed: true });
    const body = reauth.parse(req.body);
    const audit = (outcome: "success" | "denied" | "failure", metadata: Record<string, string | number>) =>
      recordAudit(db, { action: "business.export", outcome, actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata });
    await confirmItsYou(m.userId, body, (reason) => audit("denied", { reason }));
    const b = (await db.query("SELECT name, display_name, timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    // Today in the business's own time zone, not UTC (a day ahead in the evening).
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: b.timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const { stream, done } = exportBusiness(db, crypto, m.businessId, b.display_name || b.name, day);
    done.then(
      (counts) => audit("success", { ...counts }),
      (err) => audit("failure", { error: (err as Error)?.name ?? "Error" }),
    ).catch(() => {});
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
    // During the 1-year commitment the business can't be closed (owner, 2026-12-10); downloading still works.
    const committed = await commitmentEnd(db, m.businessId);
    if (committed) {
      await audit("denied", { reason: "commitment" });
      throw new HttpError(
        409,
        "commitment",
        `This business is in its 1-year commitment, so it can't be closed until ${longDate(committed.slice(0, 10))}. You can still download its data. To talk about it, email ${PLATFORM_CONTACT}.`,
      );
    }
    await confirmItsYou(m.userId, body, (reason) => audit("denied", { reason }));
    // Its plan ends at the end of the month already paid: no more bills.
    await cancelForClose(db, crypto, stripe, m.businessId);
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
    if (rowCount) await undoCloseCancel(db, crypto, stripe, m.businessId).catch(() => {});
    if (rowCount) await recordAudit(db, { action: "business.reopen", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip });
    return { closed: false };
  });

  /**
   * Deletes a closed business for good now, instead of waiting out its 30 days (owner, 2026-12-19: "Can you remove
   * test studio?"). Owner only, after the password (and code). Only a business that's already closed.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/delete-now", limited, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowClosed: true });
    const body = reauth.extend({ confirm: z.literal(true) }).parse(req.body);
    const audit = (outcome: "success" | "denied", metadata?: Record<string, string>) =>
      recordAudit(db, { action: "business.delete_now", outcome, actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, ...(metadata ? { metadata } : {}) });
    const b = (await db.query<{ closed_at: Date | null }>("SELECT closed_at FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (!b?.closed_at) {
      await audit("denied", { reason: "open" });
      throw new HttpError(409, "not_closed", "Only a closed business can be deleted. Close it first, in More, Your data.");
    }
    await confirmItsYou(m.userId, body, (reason) => audit("denied", { reason }));
    await audit("success");
    await deleteBusiness(db, m.businessId);
    return { deleted: true };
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
      await client.query("DELETE FROM remembered_devices WHERE user_id = $1", [auth.userId]);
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
