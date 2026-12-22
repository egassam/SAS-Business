import { hash as argonHash, verify as argonVerify } from "@node-rs/argon2";
import { randomInt } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { can, deviceLabel, isRole, type Permission, type Role } from "@sas/core";
import type { Config } from "./config.js";
import { randomToken, sha256, type FieldCrypto } from "./crypto.js";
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

/** What an emailed two-step code is for: signing in, turning two-step sign-in on, or "confirm it's you". */
export type CodePurpose = "login" | "enable" | "confirm";
export const CODE_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
/** A new code is not sent while the last one is younger than this (a resend after it is fine). */
export const CODE_RESEND_SECONDS = 30;

/** Sends a sign-in code by email. The message holds the code only: no health information. */
export type CodeMailer = (userId: string, to: string, code: string, purpose: CodePurpose) => Promise<void>;

const codeHash = (crypto: FieldCrypto, userId: string, purpose: CodePurpose, code: string) => crypto.lookup(`sign-in-code:${userId}:${purpose}:${code}`);

/**
 * Makes a new 6-digit code (earlier unused ones for the same purpose stop working) and emails it.
 * Returns false when a code was sent moments ago, so nothing new is sent.
 */
export async function issueCode(db: Db, crypto: FieldCrypto, mailer: CodeMailer, userId: string, purpose: CodePurpose): Promise<boolean> {
  const recent = await db.query(
    "SELECT 1 FROM sign_in_codes WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND created_at > now() - make_interval(secs => $3)",
    [userId, purpose, CODE_RESEND_SECONDS],
  );
  if (recent.rowCount) return false;
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const to = crypto.decrypt((await db.query("SELECT email_enc FROM users WHERE id = $1", [userId])).rows[0]!.email_enc);
  await mailer(userId, to, code, purpose);
  await db.query("UPDATE sign_in_codes SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);
  await db.query(
    "INSERT INTO sign_in_codes (user_id, purpose, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))",
    [userId, purpose, codeHash(crypto, userId, purpose, code), CODE_MINUTES],
  );
  // Keep the table small: codes are useless once expired.
  await db.query("DELETE FROM sign_in_codes WHERE expires_at < now() - interval '1 day'");
  return true;
}

/** Checks the newest code for this purpose: right, not expired, not used, under 5 tries. A right code is used up. */
export async function checkCode(db: Db, crypto: FieldCrypto, userId: string, purpose: CodePurpose, code: string): Promise<boolean> {
  const row = (
    await db.query<{ id: string; code_hash: string }>(
      `UPDATE sign_in_codes SET attempts = attempts + 1
        WHERE id = (SELECT id FROM sign_in_codes WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1)
          AND expires_at > now() AND attempts < $3
        RETURNING id, code_hash`,
      [userId, purpose, CODE_MAX_TRIES],
    )
  ).rows[0];
  const clean = code.replace(/\s/g, "");
  if (!row || !/^\d{6}$/.test(clean) || row.code_hash !== codeHash(crypto, userId, purpose, clean)) return false;
  const used = await db.query("UPDATE sign_in_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL", [row.id]);
  return used.rowCount === 1;
}

/** A browser that may skip the emailed code (after a right one), for this many days. */
export const REMEMBER_COOKIE = "sas_rd";
export const REMEMBER_DAYS = 30;

/** Remembers this browser for the person; returns the token for its cookie. */
export async function rememberDevice(db: Db, userId: string, device?: SessionDevice): Promise<string> {
  const token = randomToken();
  await db.query(
    "INSERT INTO remembered_devices (user_id, token_hash, device_enc, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))",
    [userId, sha256(token), device ? device.crypto.encrypt(deviceLabel(device.userAgent)) : null, REMEMBER_DAYS],
  );
  return token;
}

/** Whether this browser's token is a remembered device of this person, still in date. */
export async function isRememberedDevice(db: Db, userId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const { rowCount } = await db.query(
    "UPDATE remembered_devices SET last_used_at = now() WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()",
    [sha256(token), userId],
  );
  return rowCount === 1;
}

/** Forgets the person's remembered devices (all, or all but the browser with this token). Returns how many. */
export async function forgetDevices(db: Db, userId: string, keepToken?: string): Promise<number> {
  const { rowCount } = await db.query(
    "DELETE FROM remembered_devices WHERE user_id = $1 AND ($2::text IS NULL OR token_hash <> $2)",
    [userId, keepToken ? sha256(keepToken) : null],
  );
  return rowCount ?? 0;
}

/** "c•••@gmail.com": enough to recognise the mailbox without showing the whole address. */
export function maskEmail(address: string): string {
  const [name = "", domain = ""] = address.split("@");
  return `${name.slice(0, 1)}•••@${domain}`;
}

/** Where a session was started: kept encrypted so the person can see their signed-in devices. */
export interface SessionDevice {
  crypto: FieldCrypto;
  userAgent: string | undefined;
  ip: string;
}

export async function createSession(db: Db, config: Config, userId: string, device?: SessionDevice): Promise<string> {
  const token = randomToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, device_enc, ip_enc)
     VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5)`,
    [
      sha256(token),
      userId,
      config.SESSION_MAX_HOURS,
      device ? device.crypto.encrypt(deviceLabel(device.userAgent)) : null,
      device ? device.crypto.encrypt(device.ip) : null,
    ],
  );
  return token;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  mfaEnabled: boolean;
}

export const MAX_PIN_FAILURES = 5;

/**
 * Resolves the session cookie (HIPAA automatic logoff, 164.312(a)(2)(iii)).
 * After SESSION_IDLE_MINUTES without activity a session ends, or, if the person
 * has set a PIN, it locks: then it gives access to nothing but the lock screen
 * until the PIN is entered. Every session ends for good after SESSION_MAX_HOURS.
 */
export async function resolveSession(
  db: Db,
  config: Config,
  token: string | undefined,
  /** A screen checking by itself: answered, but it isn't someone using the app, so the idle time keeps running. */
  background = false,
): Promise<{ auth: AuthContext | null; locked: { sessionId: string; userId: string } | null }> {
  const none = { auth: null, locked: null };
  if (!token) return none;
  const row = (
    await db.query<{ id: string; user_id: string; mfa_enabled: boolean; has_pin: boolean; fresh: boolean; locked: boolean }>(
      `SELECT s.id, s.user_id, u.mfa_enabled, u.pin_hash IS NOT NULL AS has_pin,
              s.last_seen_at > now() - make_interval(mins => $2) AS fresh, s.locked_at IS NOT NULL AS locked
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [sha256(token), config.SESSION_IDLE_MINUTES],
    )
  ).rows[0];
  if (!row) return none;
  if (!row.locked && row.fresh) {
    if (!background) await db.query("UPDATE sessions SET last_seen_at = now() WHERE id = $1", [row.id]);
    return { auth: { userId: row.user_id, sessionId: row.id, mfaEnabled: row.mfa_enabled }, locked: null };
  }
  if (row.has_pin) {
    if (!row.locked) await db.query("UPDATE sessions SET locked_at = now() WHERE id = $1 AND locked_at IS NULL", [row.id]);
    return { auth: null, locked: { sessionId: row.id, userId: row.user_id } };
  }
  return none;
}

/** A PIN people can type quickly but nobody guesses: 4 to 8 digits, not all the same, not a straight run. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4,8}$/.test(pin)) return "Use 4 to 8 digits.";
  if (/^(\d)\1+$/.test(pin)) return "Pick a PIN that is not one digit repeated.";
  const digits = [...pin].map(Number);
  const up = digits.every((d, i) => i === 0 || d === (digits[i - 1]! + 1) % 10);
  const down = digits.every((d, i) => i === 0 || d === (digits[i - 1]! + 9) % 10);
  if (up || down) return "Pick a PIN that is not a straight run like 1234.";
  return null;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export function requireAuth(req: FastifyRequest): AuthContext {
  if (!req.auth) {
    if (req.lockedSession) throw new HttpError(401, "session_locked", "Locked. Enter your PIN to continue.");
    throw new HttpError(401, "not_signed_in");
  }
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
  opts: { allowWithoutMfa?: boolean; allowClosed?: boolean } = {},
): Promise<MembershipContext> {
  const auth = requireAuth(req);
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) throw new HttpError(404, "not_found");
  const { rows } = await db.query<{ role: string; healthcare: boolean; require_mfa: boolean; closed: boolean }>(
    `SELECT m.role, b.healthcare, b.require_mfa, b.closed_at IS NOT NULL AS closed FROM memberships m JOIN businesses b ON b.id = m.business_id
      WHERE m.business_id = $1 AND m.user_id = $2`,
    [businessId, auth.userId],
  );
  const row = rows[0];
  // Same answer for "no such business" and "not yours", so ids cannot be probed.
  if (!row || !isRole(row.role)) throw new HttpError(404, "not_found");
  if (permission && !can(row.role, permission)) throw new HttpError(403, "forbidden");
  // A closed business is waiting to be deleted: nothing in it can be seen or changed, except by
  // the owner's few screens that allow it (reopen, download the data).
  if (row.closed && !opts.allowClosed) throw new HttpError(403, "business_closed", "This business was closed. Its owner can reopen it from More, Your data until it is deleted.");
  if (row.healthcare && row.require_mfa && !auth.mfaEnabled && !opts.allowWithoutMfa) {
    throw new HttpError(403, "mfa_required", "This business handles health information. Turn on two-step sign-in first.");
  }
  return { ...auth, businessId, role: row.role, healthcare: row.healthcare };
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
    /** Set when the session is locked (waiting for the PIN); auth is null then. */
    lockedSession: { sessionId: string; userId: string } | null;
  }
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

/** "Confirm it's you": the password, and the two-step code when it is on. */
export interface Reauth {
  password: string;
  code?: string | undefined;
}

/**
 * The person types their password (and the two-step code when it is on) again, right
 * before something sensitive. `deny` records a wrong one in the activity log.
 */
export async function confirmItsYou(db: Db, crypto: FieldCrypto, userId: string, body: Reauth, deny: (reason: string) => Promise<void>): Promise<void> {
  const u = (await db.query("SELECT password_hash, mfa_enabled FROM users WHERE id = $1", [userId])).rows[0]!;
  if (!(await verifyPassword(u.password_hash, body.password))) {
    await deny("bad_password");
    throw new HttpError(401, "invalid_password", "That password is not right.");
  }
  if (u.mfa_enabled) {
    if (!body.code) throw new HttpError(401, "mfa_code_required", "Choose Email me a code, then enter the 6-digit code from the email.");
    if (!(await checkCode(db, crypto, userId, "confirm", body.code))) {
      await deny("bad_mfa_code");
      throw new HttpError(401, "invalid_mfa_code", "That code did not work. Codes work once, for 10 minutes. Email yourself a new one.");
    }
  }
}
