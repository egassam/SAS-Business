import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, hashPassword } from "../auth.js";
import { codeMailSettings } from "../code-mail.js";
import type { Config } from "../config.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { sendMail } from "../email.js";

/**
 * Forgot password (owner, 2026-12-14). The owner chose: the link works once, for 1 hour; a reset
 * signs the account out everywhere; the two-step code is still asked at the next sign-in (a reset
 * forgets remembered devices and never signs anyone in by itself); a "Your password was changed"
 * email follows.
 *
 * Security: the answer to "send me a link" is the same whether or not the email has an account.
 * Only the SHA-256 of the token is stored. Links point at PUBLIC_URL online (required there), so a
 * forged Host header can't send someone a link to another site. Audited with ids only.
 */

export const RESET_MINUTES = 60;

/** Emails a reset link, or the notice that the password was changed. */
export type AccountMailer = (userId: string, to: string, kind: "reset" | "changed", link?: string) => Promise<void>;

export function accountEmail(kind: "reset" | "changed", link?: string) {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  if (kind === "reset") {
    const subject = "Reset your No SAS Business password";
    const text =
      `Someone (we hope you) asked to reset the password for this email address.\n\nChoose a new password here:\n${link}\n\n` +
      `The link works once, for ${RESET_MINUTES} minutes. If you didn't ask, you can ignore this email: your password stays the same.`;
    const html =
      `<p>Someone (we hope you) asked to reset the password for this email address.</p>` +
      `<p><a href="${esc(link ?? "")}">Choose a new password</a></p>` +
      `<p>The link works once, for ${RESET_MINUTES} minutes. If you didn't ask, you can ignore this email: your password stays the same.</p>`;
    return { subject, text, html };
  }
  const subject = "Your No SAS Business password was changed";
  const body =
    "Your password was just changed, and you were signed out on every phone and computer. " +
    "If this was you, there's nothing more to do. If it wasn't, choose Forgot password? on the sign-in page now to set a new one, and tell the business owner.";
  return { subject, text: body, html: `<p>${esc(body)}</p>` };
}

export function defaultAccountMailer(db: Db, crypto: FieldCrypto, config: Config): AccountMailer {
  return async (userId, to, kind, link) => {
    const s = await codeMailSettings(db, crypto, config, userId);
    if (!s) throw new HttpError(503, "email_not_set_up", "Email isn't set up yet.");
    const m = accountEmail(kind, link);
    await sendMail(s, to, m.subject, m.text, m.html);
  };
}

export function registerPasswordForgot(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; config: Config; mailer: AccountMailer }): void {
  const { db, crypto, config, mailer } = deps;
  const limit = { config: { rateLimit: { max: Math.min(config.AUTH_RATE_LIMIT_PER_MINUTE, 1000), timeWindow: "1 minute" } } };

  const base = (req: FastifyRequest) => (config.PUBLIC_URL ? new URL(config.PUBLIC_URL).origin : `${req.protocol}://${req.host}`);

  /** Emails a reset link. Always the same answer, so it can't be used to find out who has an account. */
  app.post("/api/auth/forgot", limit, async (req) => {
    const { email } = z.object({ email: z.email("Enter your email address, like name@example.com.").max(254) }).parse(req.body);
    const sameAnswer = { ok: true, message: "If that email has an account, we've sent a link to reset the password. It works for 1 hour. Check your spam folder too." };
    const u = (await db.query<{ id: string; email_enc: string }>("SELECT id, email_enc FROM users WHERE email_lookup = ANY($1)", [crypto.lookups(email)])).rows[0];
    if (!u) {
      await recordAudit(db, { action: "user.password_reset_requested", outcome: "denied", ip: req.ip, metadata: { reason: "no_match" } });
      return sameAnswer;
    }
    // One email a minute per account; an earlier unused link stops working.
    const recent = await db.query("SELECT 1 FROM password_resets WHERE user_id = $1 AND created_at > now() - interval '1 minute'", [u.id]);
    if (recent.rowCount) return sameAnswer;
    const token = randomToken(32);
    await db.query("UPDATE password_resets SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()", [u.id]);
    await db.query("INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, now() + $3 * interval '1 minute')", [u.id, sha256(token), RESET_MINUTES]);
    await db.query("DELETE FROM password_resets WHERE expires_at < now() - interval '7 days'");
    try {
      await mailer(u.id, crypto.decrypt(u.email_enc), "reset", `${base(req)}/reset-password#${token}`);
    } catch {
      await recordAudit(db, { action: "user.password_reset_requested", outcome: "failure", actorUserId: u.id, ip: req.ip });
      throw new HttpError(503, "reset_email_failed", "The email couldn't be sent just now. Please try again in a few minutes.");
    }
    await recordAudit(db, { action: "user.password_reset_requested", outcome: "success", actorUserId: u.id, ip: req.ip });
    return sameAnswer;
  });

  /** Sets the new password from the link. Signs the account out everywhere; nobody is signed in by it. */
  app.post("/api/auth/reset", limit, async (req) => {
    const body = z
      .object({
        token: z.string().min(20).max(200),
        password: z.string().min(12, "Use at least 12 characters.").max(128, "Use at most 128 characters."),
      })
      .parse(req.body);
    const row = (
      await db.query<{ id: string; user_id: string }>(
        "UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING id, user_id",
        [sha256(body.token)],
      )
    ).rows[0];
    if (!row) {
      await recordAudit(db, { action: "user.password_reset", outcome: "denied", ip: req.ip, metadata: { reason: "bad_link" } });
      throw new HttpError(400, "reset_link_invalid", "This link has expired or was already used. Choose Forgot password? to get a new one.");
    }
    const userId = row.user_id;
    await db.query("UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1", [userId, await hashPassword(body.password)]);
    await db.query("UPDATE password_resets SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL", [userId]);
    await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    // Remembered devices are forgotten, so the two-step code is asked at the next sign-in.
    await db.query("DELETE FROM remembered_devices WHERE user_id = $1", [userId]);
    await recordAudit(db, { action: "user.password_reset", outcome: "success", actorUserId: userId, resourceType: "user", resourceId: userId, ip: req.ip, metadata: { by: "email" } });
    const to = crypto.decrypt((await db.query("SELECT email_enc FROM users WHERE id = $1", [userId])).rows[0]!.email_enc);
    await mailer(userId, to, "changed").catch(() => {});
    return { ok: true };
  });
}
