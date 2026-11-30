import { hash as argonHash, verify as argonVerify } from "@node-rs/argon2";
import { Secret, TOTP } from "otpauth";
import type { FastifyReply, FastifyRequest } from "fastify";
import { can, isRole, type Permission, type Role } from "@sas/core";
import type { Config } from "./config.js";
import { randomToken, sha256 } from "./crypto.js";
import type { Db } from "./db.js";

export const SESSION_COOKIE = "sas_sid";
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;

export function hashPassword(password: string): Promise<string> {
  // Argon2id with OWASP-recommended parameters.
  return argonHash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argonVerify(hash, password).catch(() => false);
}

export function newTotp(label: string, secret?: string): TOTP {
  return new TOTP({
    issuer: "SAS Business",
    label,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: secret ? Secret.fromBase32(secret) : new Secret({ size: 20 }),
  });
}

export function checkTotp(secret: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  return newTotp("check", secret).validate({ token: code, window: 1 }) !== null;
}

export async function createSession(db: Db, config: Config, userId: string): Promise<string> {
  const token = randomToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
    [sha256(token), userId, config.SESSION_MAX_HOURS],
  );
  return token;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  mfaEnabled: boolean;
}

/**
 * Resolves the session cookie. Sessions end after SESSION_IDLE_MINUTES without
 * activity (HIPAA automatic logoff, 164.312(a)(2)(iii)) or SESSION_MAX_HOURS total.
 */
export async function resolveSession(db: Db, config: Config, token: string | undefined): Promise<AuthContext | null> {
  if (!token) return null;
  const { rows } = await db.query<{ id: string; user_id: string; mfa_enabled: boolean }>(
    `UPDATE sessions s SET last_seen_at = now()
       FROM users u
      WHERE s.token_hash = $1 AND u.id = s.user_id
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND s.last_seen_at > now() - make_interval(mins => $2)
      RETURNING s.id, s.user_id, u.mfa_enabled`,
    [sha256(token), config.SESSION_IDLE_MINUTES],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, sessionId: row.id, mfaEnabled: row.mfa_enabled } : null;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export function requireAuth(req: FastifyRequest): AuthContext {
  if (!req.auth) throw new HttpError(401, "not_signed_in");
  return req.auth;
}

export interface MembershipContext extends AuthContext {
  businessId: string;
  role: Role;
  healthcare: boolean;
}

/**
 * Checks the signed-in user belongs to the business and their role has the
 * permission (null: membership alone). Healthcare businesses also require
 * two-step sign-in, except for the few screens needed to turn it on.
 */
export async function requireMembership(
  db: Db,
  req: FastifyRequest,
  businessId: string,
  permission: Permission | null,
  opts: { allowWithoutMfa?: boolean } = {},
): Promise<MembershipContext> {
  const auth = requireAuth(req);
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) throw new HttpError(404, "not_found");
  const { rows } = await db.query<{ role: string; healthcare: boolean; require_mfa: boolean }>(
    `SELECT m.role, b.healthcare, b.require_mfa FROM memberships m JOIN businesses b ON b.id = m.business_id
      WHERE m.business_id = $1 AND m.user_id = $2`,
    [businessId, auth.userId],
  );
  const row = rows[0];
  // Same answer for "no such business" and "not yours", so ids cannot be probed.
  if (!row || !isRole(row.role)) throw new HttpError(404, "not_found");
  if (permission && !can(row.role, permission)) throw new HttpError(403, "forbidden");
  if (row.healthcare && row.require_mfa && !auth.mfaEnabled && !opts.allowWithoutMfa) {
    throw new HttpError(403, "mfa_required", "This business handles health information. Turn on two-step sign-in first.");
  }
  return { ...auth, businessId, role: row.role, healthcare: row.healthcare };
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}
