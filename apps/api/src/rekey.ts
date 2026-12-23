import type { PoolClient } from "pg";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { rekeyVideos, type VideoStore } from "./videos.js";

/**
 * Changing the data key (HIPAA 164.312(a)(2)(iv): a key that may have been exposed can be
 * replaced). After DATA_KEY is set to a new key and the old one moved to DATA_KEY_PREVIOUS
 * (docs/KEY_CHANGE.md), this job encrypts everything again with the new key:
 *  - every encrypted column (`*_enc`, text values and files), found from the database
 *    itself, so a new module's columns are never left out;
 *  - the lookup hashes (users' and invitations' emails, gift certificate codes), which
 *    are keyed too. Until then, finding a row tries every loaded key (`crypto.lookups`).
 * It works in batches, each in its own transaction, changing a value only if nobody changed
 * it meanwhile, so the app keeps running. Locked records (signed notes, forms) allow it to
 * rewrite only their encrypted columns (migration 056). It can stop and start again: what's
 * done stays done. It records each run (counts only) and an activity log event.
 */

const BATCH = 500;

interface Column {
  table: string;
  column: string;
  file: boolean;
}

interface Table {
  name: string;
  pk: string[];
  columns: Column[];
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Every table with encrypted columns, with its primary key. */
export async function encryptedTables(db: Pick<Db, "query">): Promise<Table[]> {
  const cols = (
    await db.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema() AND c.column_name LIKE '%\\_enc' AND c.data_type IN ('text','bytea')
        ORDER BY c.table_name, c.column_name`,
    )
  ).rows;
  const tables = new Map<string, Table>();
  for (const c of cols) {
    const t = tables.get(c.table_name) ?? { name: c.table_name, pk: [], columns: [] };
    t.columns.push({ table: c.table_name, column: c.column_name, file: c.data_type === "bytea" });
    tables.set(c.table_name, t);
  }
  for (const t of tables.values()) {
    t.pk = (
      await db.query<{ attname: string }>(
        `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = $1::regclass AND i.indisprimary ORDER BY array_position(i.indkey, a.attnum)`,
        [ident(t.name)],
      )
    ).rows.map((r) => r.attname);
    if (!t.pk.length) throw new Error(`table ${t.name} has encrypted columns but no primary key`);
  }
  return [...tables.values()];
}

/** SQL: the column holds a value not encrypted with the current key ($1: text prefix, $2: file prefix). */
function staleSql(c: Column, alias = ""): string {
  const col = `${alias}${ident(c.column)}`;
  return c.file ? `(${col} IS NOT NULL AND substring(${col} from 1 for octet_length($2::bytea)) <> $2::bytea)` : `(${col} IS NOT NULL AND left(${col}, length($1::text)) <> $1::text)`;
}

/** Both prefixes are always sent; this names their types when a table uses only one. */
const PARAMS_TYPED = "($1::text IS NOT NULL AND $2::bytea IS NOT NULL)";

export class RekeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RekeyError";
  }
}

/** How many encrypted values are still on an earlier key, by table. */
export async function rekeyStatus(db: Pick<Db, "query">, crypto: FieldCrypto): Promise<{ keyId: string; remaining: number; byTable: Record<string, number> }> {
  const byTable: Record<string, number> = {};
  let remaining = 0;
  for (const t of await encryptedTables(db)) {
    const sums = t.columns.map((c) => `count(*) FILTER (WHERE ${staleSql(c)})`).join(" + ");
    const n = Number((await db.query(`SELECT (${sums})::int AS n FROM ${ident(t.name)} WHERE ${PARAMS_TYPED}`, [crypto.currentPrefix, crypto.currentFilePrefix])).rows[0].n);
    if (n) byTable[t.name] = n;
    remaining += n;
  }
  // Workout videos are files outside the database; each row says which key its file is on.
  const videos = Number((await db.query("SELECT count(*) FROM fitness_videos WHERE state = 'ready' AND key_id <> $1", [crypto.keyId])).rows[0].count);
  if (videos) byTable.fitness_videos = videos;
  return { keyId: crypto.keyId, remaining: remaining + videos, byTable };
}

async function inTransaction<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('sas.rekeying', 'on', true)");
    const r = await fn(client);
    await client.query("COMMIT");
    return r;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Encrypts one table's stale values again, batch by batch. */
async function rekeyTable(db: Db, crypto: FieldCrypto, t: Table, counts: { values: number; files: number }): Promise<void> {
  const pkList = t.pk.map(ident).join(", ");
  const anyStale = t.columns.map((c) => staleSql(c)).join(" OR ");
  const cols = t.columns.map((c) => ident(c.column)).join(", ");
  let after: unknown[] | null = null;
  for (;;) {
    const params: unknown[] = [crypto.currentPrefix, crypto.currentFilePrefix];
    let where = `${PARAMS_TYPED} AND (${anyStale})`;
    if (after) {
      where += ` AND (${pkList}) > (${after.map((_, i) => `$${i + 3}`).join(", ")})`;
      params.push(...after);
    }
    const rows = (await db.query(`SELECT ${pkList}, ${cols} FROM ${ident(t.name)} WHERE ${where} ORDER BY ${pkList} LIMIT ${BATCH}`, params)).rows;
    if (!rows.length) return;
    await inTransaction(db, async (client) => {
      for (const row of rows) {
        const sets: string[] = [];
        const conds: string[] = [];
        const values: unknown[] = [];
        let files = 0;
        for (const c of t.columns) {
          const v = row[c.column];
          if (v === null || v === undefined) continue;
          if (c.file ? crypto.isCurrentFile(v as Buffer) : crypto.isCurrent(v as string)) continue;
          let next: string | Buffer;
          try {
            next = c.file ? crypto.sealFile(crypto.openFile(v as Buffer)) : crypto.encrypt(crypto.decrypt(v as string));
          } catch {
            // Never the value itself: only where it is.
            throw new RekeyError(`A value in ${t.name}.${c.column} can't be read with the loaded keys. Add the key it was encrypted with to DATA_KEY_PREVIOUS.`);
          }
          values.push(next, v);
          sets.push(`${ident(c.column)} = $${values.length - 1}`);
          conds.push(`${ident(c.column)} = $${values.length}`);
          if (c.file) files += 1;
        }
        if (!sets.length) continue;
        for (const k of t.pk) {
          values.push(row[k]);
          conds.push(`${ident(k)} = $${values.length}`);
        }
        // Only if the value is still the one read (otherwise the app changed it meanwhile, with the new key).
        const r = await client.query(`UPDATE ${ident(t.name)} SET ${sets.join(", ")} WHERE ${conds.join(" AND ")}`, values);
        if (r.rowCount) {
          counts.files += files;
          counts.values += sets.length - files;
        }
      }
    });
    const last = rows[rows.length - 1]!;
    after = t.pk.map((k) => last[k]);
  }
}

/** Redoes the keyed lookup hashes with the current key, from the encrypted values they stand for. */
async function rekeyLookups(db: Db, crypto: FieldCrypto): Promise<number> {
  const targets: Array<{ table: string; source: string; lookup: string; where: string; key?: string }> = [
    // Closed accounts keep "closed:<id>" (no email left to hash).
    { table: "users", source: "email_enc", lookup: "email_lookup", where: "email_lookup NOT LIKE 'closed:%'" },
    { table: "team_invitations", source: "email_enc", lookup: "email_lookup", where: "true" },
    { table: "gift_certificates", source: "code_enc", lookup: "code_lookup", where: "true" },
    { table: "membership_members", source: "code_enc", lookup: "code_lookup", where: "true" },
    { table: "member_accounts", source: "link_token_enc", lookup: "link_token_lookup", where: "link_token_enc IS NOT NULL" },
    { table: "class_bookings", source: "link_token_enc", lookup: "link_token_lookup", where: "link_token_enc IS NOT NULL" },
    { table: "class_packs", source: "link_token_enc", lookup: "link_token_lookup", where: "link_token_enc IS NOT NULL" },
    { table: "bank_connections", source: "item_enc", lookup: "item_lookup", where: "item_enc IS NOT NULL" },
    { table: "bank_connection_accounts", source: "account_enc", lookup: "account_lookup", where: "true" },
    // The Facebook person who connected a business's Page (for Meta's data deletion requests).
    { table: "social_accounts", source: "fb_user_enc", lookup: "fb_user_lookup", where: "fb_user_enc IS NOT NULL", key: "business_id" },
  ];
  let changed = 0;
  for (const t of targets) {
    const key = `${t.key ?? "id"}::text`;
    let after: string | null = null;
    for (;;) {
      const rows: Array<{ id: string; src: string; lk: string }> = (
        await db.query(
          `SELECT ${key} AS id, ${t.source} AS src, ${t.lookup} AS lk FROM ${t.table} WHERE ${t.where} ${after ? `AND ${key} > $1` : ""} ORDER BY ${key} LIMIT ${BATCH}`,
          after ? [after] : [],
        )
      ).rows;
      if (!rows.length) break;
      const updates: Array<{ id: string; next: string; old: string }> = [];
      for (const r of rows) {
        let plain: string;
        try {
          plain = crypto.decrypt(r.src);
        } catch {
          throw new RekeyError(`A value in ${t.table}.${t.source} can't be read with the loaded keys. Add the key it was encrypted with to DATA_KEY_PREVIOUS.`);
        }
        const next = crypto.lookup(plain);
        if (next !== r.lk) updates.push({ id: r.id, next, old: r.lk });
      }
      if (updates.length) {
        await inTransaction(db, async (client) => {
          for (const u of updates) {
            const r = await client.query(`UPDATE ${t.table} SET ${t.lookup} = $2 WHERE ${key} = $1 AND ${t.lookup} = $3`, [u.id, u.next, u.old]);
            changed += r.rowCount ?? 0;
          }
        });
      }
      after = rows[rows.length - 1]!.id;
    }
  }
  return changed;
}

export interface RekeyResult {
  keyId: string;
  values: number;
  files: number;
  lookups: number;
  remaining: number;
}

/**
 * Encrypts everything not yet on the current key again with it, and redoes the lookup
 * hashes. Records the run and an activity log event (counts only). Throws RekeyError
 * when a value's key isn't loaded (the run is recorded with that error).
 */
export async function runRekey(db: Db, crypto: FieldCrypto, videoStore: VideoStore | null = null): Promise<RekeyResult> {
  const run = (await db.query<{ id: string }>("INSERT INTO rekey_runs (key_id) VALUES ($1) RETURNING id", [crypto.keyId])).rows[0]!.id;
  const counts = { values: 0, files: 0 };
  let lookups = 0;
  try {
    for (const t of await encryptedTables(db)) await rekeyTable(db, crypto, t, counts);
    lookups = await rekeyLookups(db, crypto);
    if (videoStore) counts.files += await rekeyVideos(db, crypto, videoStore);
  } catch (err) {
    const message = err instanceof RekeyError ? err.message : ((err as Error)?.name ?? "Error");
    await db.query("UPDATE rekey_runs SET finished_at = now(), values_changed = $2, files_changed = $3, lookups_changed = $4, error = $5 WHERE id = $1", [
      run, counts.values, counts.files, lookups, message.slice(0, 300),
    ]);
    await recordAudit(db, { action: "data_key.rekey", outcome: "failure", resourceType: "data_key", resourceId: crypto.keyId, metadata: { values: counts.values, files: counts.files, lookups } });
    throw err;
  }
  const { remaining } = await rekeyStatus(db, crypto);
  await db.query("UPDATE rekey_runs SET finished_at = now(), values_changed = $2, files_changed = $3, lookups_changed = $4, remaining = $5 WHERE id = $1", [
    run, counts.values, counts.files, lookups, remaining,
  ]);
  await recordAudit(db, { action: "data_key.rekey", outcome: "success", resourceType: "data_key", resourceId: crypto.keyId, metadata: { values: counts.values, files: counts.files, lookups, remaining } });
  return { keyId: crypto.keyId, values: counts.values, files: counts.files, lookups, remaining };
}

/**
 * For the hourly upkeep: runs the job while a key change is under way (earlier keys are
 * loaded and no run for the current key has finished with nothing left). Afterwards it
 * does nothing, so keeping earlier keys loaded for old backups costs nothing.
 */
export async function rekeyIfNeeded(db: Db, crypto: FieldCrypto, videoStore: VideoStore | null = null): Promise<RekeyResult | null> {
  if (!crypto.hasPreviousKeys) return null;
  const done = await db.query("SELECT 1 FROM rekey_runs WHERE key_id = $1 AND remaining = 0 AND error IS NULL", [crypto.keyId]);
  if (done.rowCount) return null;
  return runRekey(db, crypto, videoStore);
}
