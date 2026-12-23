import { parseBirthday, type HealthHistory } from "@sas/core";
import type { PoolClient } from "pg";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * The birthday email uses the date of birth from the intake form (owner, 2026-12-22). Only the month
 * and day are kept on the client's record; the whole date stays on the form.
 */

/** Puts the form's birthday on the client's record, replacing a different one. True when it changed. */
export async function birthdayFromForm(q: Pick<PoolClient, "query">, crypto: FieldCrypto, clientId: string, dateOfBirth: string): Promise<boolean> {
  const birthday = parseBirthday(dateOfBirth);
  if (!birthday) return false;
  const have = (await q.query<{ birthday_enc: string | null }>("SELECT birthday_enc FROM clients WHERE id = $1 FOR UPDATE", [clientId])).rows[0];
  if (!have || (have.birthday_enc && crypto.decrypt(have.birthday_enc) === birthday)) return false;
  await q.query("UPDATE clients SET birthday_enc = $2 WHERE id = $1", [clientId, crypto.encrypt(birthday)]);
  return true;
}

/** Whether this client would get the business's birthday email, so the form can say so. */
export async function getsBirthdayEmail(db: Pick<Db, "query">, clientId: string): Promise<boolean> {
  return Boolean(
    (
      await db.query(
        `SELECT 1 FROM clients c JOIN businesses b ON b.id = c.business_id JOIN auto_emails a ON a.business_id = b.id AND a.kind = 'birthday' AND a.enabled
          WHERE c.id = $1 AND c.email_enc IS NOT NULL AND c.marketing_emails AND b.marketing_address_enc IS NOT NULL AND b.smtp_host IS NOT NULL`,
        [clientId],
      )
    ).rowCount,
  );
}

/** Once for each business: empty birthdays are filled in from the newest health history on file. A birthday already there is left alone. */
export async function fillBirthdaysFromForms(db: Db, crypto: FieldCrypto, limit = 5): Promise<{ businesses: number; filled: number }> {
  const due = (await db.query<{ id: string }>("SELECT id FROM businesses WHERE form_birthdays_at IS NULL AND closed_at IS NULL ORDER BY created_at LIMIT $1", [limit])).rows;
  let total = 0;
  for (const b of due) {
    const forms = (
      await db.query<{ client_id: string; content_enc: string }>(
        `SELECT DISTINCT ON (f.client_id) f.client_id, f.content_enc FROM intake_forms f JOIN clients c ON c.id = f.client_id
          WHERE f.business_id = $1 AND f.kind IN ('health_history','training') AND c.birthday_enc IS NULL ORDER BY f.client_id, f.signed_at DESC`,
        [b.id],
      )
    ).rows;
    let filled = 0;
    for (const f of forms) {
      const birthday = parseBirthday((JSON.parse(crypto.decrypt(f.content_enc)) as HealthHistory).dateOfBirth ?? "");
      if (birthday) filled += (await db.query("UPDATE clients SET birthday_enc = $2 WHERE id = $1 AND birthday_enc IS NULL", [f.client_id, crypto.encrypt(birthday)])).rowCount ?? 0;
    }
    await db.query("UPDATE businesses SET form_birthdays_at = now() WHERE id = $1", [b.id]);
    if (forms.length) await recordAudit(db, { action: "client.birthdays_from_forms", outcome: "success", businessId: b.id, resourceType: "business", resourceId: b.id, metadata: { formsRead: forms.length, filled } });
    total += filled;
  }
  return { businesses: due.length, filled: total };
}
