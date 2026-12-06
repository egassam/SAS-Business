import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, checkTotp, requireMembership, verifyPassword } from "../auth.js";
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

  app.post<{ Params: { id: string } }>(
    "/api/businesses/:id/export",
    { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const m = await requireMembership(db, req, req.params.id, "business:manage");
      const body = z.object({ password: z.string().max(128), code: z.string().max(10).optional() }).parse(req.body);
      const u = (await db.query("SELECT password_hash, mfa_enabled, mfa_secret_enc FROM users WHERE id = $1", [m.userId])).rows[0]!;
      const deny = async (reason: string) =>
        recordAudit(db, { action: "business.export", outcome: "denied", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { reason } });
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
      const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
      const { stream, done } = exportBusiness(db, crypto, m.businessId, b.display_name || b.name);
      done.then(
        (counts) => recordAudit(db, { action: "business.export", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { ...counts } }),
        (err) => recordAudit(db, { action: "business.export", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { error: (err as Error)?.name ?? "Error" } }),
      ).catch(() => {});
      const day = new Date().toISOString().slice(0, 10);
      return reply
        .header("content-type", "application/zip")
        .header("content-disposition", `attachment; filename="business-data-${day}.zip"`)
        .header("cache-control", "no-store")
        .send(stream);
    },
  );
}
