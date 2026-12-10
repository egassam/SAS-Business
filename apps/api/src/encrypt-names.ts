import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * Following HIPAA as a practice (owner, 2026-12-10): item names on sales and package names can name a treatment,
 * so they are kept encrypted (`name_enc`, migration 080). At start, names stored before then are encrypted and the
 * old plain `name` column is removed. Safe to run again: once the column is gone it does nothing.
 */
export async function encryptPlainNames(db: Pick<Db, "connect">, crypto: FieldCrypto): Promise<number> {
  const c = await db.connect();
  let done = 0;
  try {
    await c.query("SELECT pg_advisory_lock(424243)");
    for (const table of ["sale_lines", "client_packages"] as const) {
      const has = await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'name'", [table]);
      if (!has.rowCount) continue;
      await c.query("BEGIN");
      try {
        const rows = (await c.query<{ id: string; name: string }>(`SELECT id, name FROM ${table} WHERE name IS NOT NULL AND name_enc IS NULL FOR UPDATE`)).rows;
        for (const r of rows) await c.query(`UPDATE ${table} SET name_enc = $2 WHERE id = $1`, [r.id, crypto.encrypt(r.name)]);
        await c.query(`ALTER TABLE ${table} DROP COLUMN name`);
        await c.query("COMMIT");
        done += rows.length;
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      }
    }
  } finally {
    await c.query("SELECT pg_advisory_unlock(424243)").catch(() => {});
    c.release();
  }
  return done;
}

/** A stored item or package name. */
export function storedName(crypto: FieldCrypto, row: { name_enc?: string | null }): string {
  return row.name_enc ? crypto.decrypt(row.name_enc) : "";
}
