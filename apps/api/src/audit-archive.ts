import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { AUDIT_COLUMNS, GENESIS, archivedChainEnds, recordAudit, rowChecksOut, trackKey, type AuditRow } from "./audit.js";
import { sha256, type FieldCrypto } from "./crypto.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";

/**
 * Archiving old months of the activity log (HIPAA: keep 6 years; the database only
 * needs the recent ones). For the oldest month older than the chosen age:
 *   1. check every event in it still checks out (refuse to archive a broken log);
 *   2. write the events to a gzipped, encrypted file and store it (S3 or a folder);
 *   3. read the file back and compare its SHA-256 (refuse if it did not store right);
 *   4. in one transaction: record the archive and where each chain's archived part
 *      ends, then detach and drop that month's table.
 * The checker then starts each chain from those ends, so the rest keeps checking out.
 * Months are archived oldest first, one at a time, so there are never gaps.
 */

export interface ArchiveStore {
  /** Stores the file and returns where it is (kept in audit_archives.location). */
  put(name: string, data: Buffer): Promise<string>;
  get(location: string): Promise<Buffer>;
}

/** A folder (tests, or a mounted disk). */
export function folderStore(dir: string): ArchiveStore {
  return {
    async put(name, data) {
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, name);
      await writeFile(file, data, { flag: "wx", mode: 0o600 }); // never overwrite an archive
      return file;
    },
    get: (location) => readFile(location),
  };
}

/** An S3 bucket, encrypted with KMS. Set Object Lock and a 6-year retention on the bucket. */
export async function s3Store(opts: { bucket: string; prefix?: string; kmsKeyId?: string; region: string }): Promise<ArchiveStore> {
  const { S3Client, PutObjectCommand, GetObjectCommand } = await import("@aws-sdk/client-s3");
  const s3 = new S3Client({ region: opts.region });
  const prefix = opts.prefix ? opts.prefix.replace(/\/?$/, "/") : "";
  return {
    async put(name, data) {
      const key = `${prefix}${name}`;
      await s3.send(
        new PutObjectCommand({
          Bucket: opts.bucket,
          Key: key,
          Body: data,
          ContentType: "application/octet-stream",
          ServerSideEncryption: "aws:kms",
          ...(opts.kmsKeyId ? { SSEKMSKeyId: opts.kmsKeyId } : {}),
          IfNoneMatch: "*", // never overwrite an archive
        }),
      );
      return `s3://${opts.bucket}/${key}`;
    },
    async get(location) {
      const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(location);
      if (!m) throw new Error("not an S3 location");
      const res = await s3.send(new GetObjectCommand({ Bucket: m[1], Key: m[2] }));
      return Buffer.from(await res.Body!.transformToByteArray());
    },
  };
}

export class ArchiveError extends Error {}

interface Header {
  format: "sas-audit-archive";
  version: 1;
  month: string;
  eventCount: number;
  /** Where each chain stood before this month (from earlier archives), for the chains in it. */
  startHashes: Record<string, string>;
  /** Each chain's last event in this month. */
  ends: Record<string, { seq: string; hash: string }>;
}

/** Month tables currently in the database, oldest first, as "YYYY-MM". */
export async function monthTables(db: Pick<Db, "query">): Promise<string[]> {
  const { rows } = await db.query<{ t: string }>("SELECT inhrelid::regclass::text AS t FROM pg_inherits WHERE inhparent = 'audit_events'::regclass");
  return rows
    .map((r) => /^audit_events_(\d{4})_(\d{2})$/.exec(r.t))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => `${m[1]}-${m[2]}`)
    .sort();
}

/** The first month that must stay in the database: this month minus `keepMonths` (UTC). */
export function oldestKeptMonth(now: Date, keepMonths: number): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - keepMonths, 1));
  return d.toISOString().slice(0, 7);
}

/** Archives the oldest month if it is older than `keepMonths`. Returns what was archived, or null. */
export async function archiveOldestMonth(
  db: Db,
  crypto: FieldCrypto,
  store: ArchiveStore,
  keepMonths: number,
  now = new Date(),
): Promise<{ month: string; events: number; location: string } | null> {
  if (!Number.isInteger(keepMonths) || keepMonths < 3) throw new ArchiveError("Keep at least 3 months in the database.");
  const month = (await monthTables(db))[0];
  if (!month || month >= oldestKeptMonth(now, keepMonths)) return null;
  const table = `audit_events_${month.replace("-", "_")}`;

  // 1. Check the month, continuing each chain from where earlier archives ended.
  const rows = (await db.query<AuditRow>(`SELECT ${AUDIT_COLUMNS} FROM ${table} ORDER BY seq`)).rows;
  const before = await archivedChainEnds(db);
  const startHashes: Record<string, string> = {};
  const ends: Header["ends"] = {};
  const running = new Map<string, string>();
  for (const r of rows) {
    const key = trackKey(r);
    if (!running.has(key)) {
      startHashes[key] = before.get(key) ?? GENESIS;
      running.set(key, startHashes[key]!);
    }
    if (!rowChecksOut(r, running.get(key)!)) {
      throw new ArchiveError(`The activity log for ${month} does not check out at event ${r.seq}. Nothing was archived.`);
    }
    running.set(key, r.hash);
    ends[key] = { seq: String(r.seq), hash: r.hash };
  }

  // 2. Write the file: a header line, then one event per line; gzipped and encrypted.
  const header: Header = { format: "sas-audit-archive", version: 1, month, eventCount: rows.length, startHashes, ends };
  const lines = [JSON.stringify(header), ...rows.map((r) => JSON.stringify({ ...r, seq: String(r.seq), occurred_at: new Date(r.occurred_at).toISOString() }))];
  const sealed = crypto.sealFile(gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8")));
  const fileSha = sha256(sealed);
  const location = await store.put(`activity-log-${month}.sasarc`, sealed);

  // 3. Read it back: it must be exactly what was written, and must open with the key.
  const back = await store.get(location);
  if (sha256(back) !== fileSha) throw new ArchiveError(`The archive for ${month} did not store correctly. Nothing was removed.`);
  readArchive(crypto, back);

  // 4. Record it and remove the month from the database, all at once.
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO audit_archives (month, event_count, first_seq, last_seq, file_sha256, file_bytes, location) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [month, rows.length, rows[0]?.seq ?? null, rows.at(-1)?.seq ?? null, fileSha, sealed.length, location],
    );
    for (const [key, end] of Object.entries(ends)) {
      await client.query("INSERT INTO audit_archive_marks (month, chain_key, last_seq, last_hash) VALUES ($1,$2,$3,$4)", [month, key, end.seq, end.hash]);
    }
    // No event can arrive for an old month meanwhile (events are stamped with the database clock).
    const count = Number((await client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
    if (count !== rows.length) throw new ArchiveError(`The activity log for ${month} changed while archiving. Nothing was removed.`);
    await client.query(`ALTER TABLE audit_events DETACH PARTITION ${table}`);
    await client.query(`DROP TABLE ${table}`);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await recordAudit(db, { action: "audit.archive_month", outcome: "success", resourceType: "audit_archive", resourceId: month, metadata: { events: rows.length } });
  return { month, events: rows.length, location };
}

/** Archives every month older than `keepMonths`, oldest first. */
export async function archiveOldMonths(db: Db, crypto: FieldCrypto, store: ArchiveStore, keepMonths: number, now = new Date()) {
  const done: Array<{ month: string; events: number; location: string }> = [];
  for (;;) {
    const r = await archiveOldestMonth(db, crypto, store, keepMonths, now);
    if (!r) return done;
    done.push(r);
  }
}

/** Opens an archive file: its header and events. Throws if it was changed or the key is wrong. */
export function readArchive(crypto: FieldCrypto, sealed: Buffer): { header: Header; events: AuditRow[] } {
  const lines = gunzipSync(crypto.openFile(sealed)).toString("utf8").split("\n").filter(Boolean);
  const header = JSON.parse(lines[0] ?? "{}") as Header;
  if (header.format !== "sas-audit-archive" || header.version !== 1) throw new ArchiveError("Not an activity log archive.");
  const events = lines.slice(1).map((l) => JSON.parse(l) as AuditRow);
  if (events.length !== header.eventCount) throw new ArchiveError("The archive is incomplete.");
  return { header, events };
}

/**
 * Checks one archived month: the stored file matches its recorded SHA-256, opens with
 * the key, every event checks out from where the earlier months ended, and it ends
 * where the database says it does. Returns null if all is well, or what is wrong.
 */
export async function checkArchivedMonth(db: Pick<Db, "query">, crypto: FieldCrypto, store: ArchiveStore, month: string): Promise<string | null> {
  const rec = (await db.query("SELECT event_count, file_sha256, location FROM audit_archives WHERE month = $1", [month])).rows[0];
  if (!rec) return `No archive for ${month}.`;
  const sealed = await store.get(rec.location);
  if (sha256(sealed) !== rec.file_sha256) return `The file for ${month} is not the one that was archived.`;
  let opened: ReturnType<typeof readArchive>;
  try {
    opened = readArchive(crypto, sealed);
  } catch (err) {
    return `The file for ${month} cannot be opened: ${(err as Error).message}`;
  }
  if (opened.header.month !== month || opened.events.length !== rec.event_count) return `The file for ${month} has the wrong month or number of events.`;
  // Where each chain stood before this month.
  const prior = await db.query<{ chain_key: string; last_hash: string }>(
    "SELECT DISTINCT ON (chain_key) chain_key, last_hash FROM audit_archive_marks WHERE month < $1 ORDER BY chain_key, last_seq DESC",
    [month],
  );
  const running = new Map(prior.rows.map((r) => [r.chain_key, r.last_hash]));
  for (const r of opened.events) {
    const key = trackKey(r);
    if (!rowChecksOut(r, running.get(key) ?? GENESIS)) return `Event ${r.seq} in ${month} does not check out.`;
    running.set(key, r.hash);
  }
  const marks = (await db.query<{ chain_key: string; last_hash: string }>("SELECT chain_key, last_hash FROM audit_archive_marks WHERE month = $1", [month])).rows;
  for (const m of marks) if (running.get(m.chain_key) !== m.last_hash) return `The ${month} archive does not end where the database says it does.`;
  return null;
}

/** The archive store the settings ask for, or null when archiving is not set up. */
export async function archiveStoreFromConfig(config: Config): Promise<ArchiveStore | null> {
  if (config.AUDIT_ARCHIVE_S3_BUCKET) {
    return s3Store({ bucket: config.AUDIT_ARCHIVE_S3_BUCKET, prefix: config.AUDIT_ARCHIVE_S3_PREFIX, kmsKeyId: config.AUDIT_ARCHIVE_KMS_KEY_ID, region: config.AWS_REGION });
  }
  if (config.AUDIT_ARCHIVE_DIR) return folderStore(config.AUDIT_ARCHIVE_DIR);
  return null;
}
