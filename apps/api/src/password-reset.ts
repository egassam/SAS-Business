import { hashPassword } from "./auth.js";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * Sets a new password for an account, by whoever runs the app's computer (there is no
 * reset by email yet). Ends the account's sessions, forgets its remembered devices, clears a lockout and the PIN, and
 * records it in the activity log (the account id only).
 */
export async function resetPassword(db: Db, crypto: FieldCrypto, email: string, password: string): Promise<{ ok: true } | { problem: string }> {
  if (password.length < 12) return { problem: "Use at least 12 characters." };
  if (password.length > 128) return { problem: "Use at most 128 characters." };
  const u = (await db.query<{ id: string }>("SELECT id FROM users WHERE email_lookup = ANY($1)", [crypto.lookups(email)])).rows[0];
  if (!u) return { problem: "No account uses that email." };
  await db.query("UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL, pin_hash = NULL WHERE id = $1", [u.id, await hashPassword(password)]);
  await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [u.id]);
  await db.query("DELETE FROM remembered_devices WHERE user_id = $1", [u.id]);
  await recordAudit(db, { action: "user.password_reset", outcome: "success", resourceType: "user", resourceId: u.id, metadata: { by: "computer" } });
  return { ok: true };
}
