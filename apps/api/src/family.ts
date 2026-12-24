import type { PoolClient } from "pg";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * A parent with students (owner, 2026-12-24): the parent is the contact, so a student's emails greet the parent and say
 * whose lesson it is. The database keeps the family's phone, email and OK to text the same (migration 159).
 */
type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;

export const firstName = (name: string): string => name.split(/[\s,]+/).filter(Boolean)[0] ?? "";

/** Whom an email about a visit greets, and whose visit it is when that's someone else. */
export function greeting(crypto: FieldCrypto, c: { name_enc: string; parent_name_enc?: string | null }): { clientName: string; forName?: string } {
  const own = crypto.decrypt(c.name_enc);
  return c.parent_name_enc ? { clientName: crypto.decrypt(c.parent_name_enc), forName: firstName(own) } : { clientName: own };
}
/** SQL for `greeting`: the parent's name of the client row `alias`. */
export const parentNameSql = (alias: string): string => `(SELECT fp.name_enc FROM clients fp WHERE fp.id = ${alias}.parent_id) AS parent_name_enc`;

/** Everyone who sees one of the family's records sees the new one too. */
export async function copyAccess(q: Q, businessId: string, from: string, to: string, by: string | null): Promise<void> {
  await q.query(
    `INSERT INTO client_access (client_id, user_id, business_id, kind, source, granted_by)
     SELECT $2, user_id, business_id, kind, source, $4 FROM client_access WHERE client_id = $1 AND business_id = $3 AND revoked_at IS NULL ON CONFLICT (client_id, user_id) DO NOTHING`,
    [from, to, businessId, by],
  );
  await q.query("UPDATE clients t SET share_all = f.share_all, share_all_source = f.share_all_source, share_all_at = f.share_all_at, share_all_by = f.share_all_by FROM clients f WHERE t.id = $2 AND f.id = $1 AND f.share_all", [from, to]);
}
