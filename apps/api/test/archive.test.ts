import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonical, chainKeyFor, recordAudit, verifyAuditChain } from "../src/audit.js";
import { ArchiveError, archiveOldMonths, archiveOldestMonth, checkArchivedMonth, folderStore, monthTables, readArchive, type ArchiveStore } from "../src/audit-archive.js";
import { FieldCrypto, sha256 } from "../src/crypto.js";
import { createDb, migrate, type Db } from "../src/db.js";

// A database of its own: archiving removes whole months, which other tests write to.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
const name = `sas_archive_test_${randomBytes(4).toString("hex")}`;
let db: Db;
let dir: string;
const crypto = new FieldCrypto(randomBytes(32).toString("base64"));
const G = "0".repeat(64);

async function admin(sql: string) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  await admin(`CREATE DATABASE ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  db = createDb(url.toString(), 4);
  await migrate(db);
  dir = await mkdtemp(path.join(tmpdir(), "sas-archive-"));
});
afterAll(async () => {
  await db.end();
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});

/** Writes an event at a chosen past time, the way recordAudit does (or the original single chain). */
async function appendAt(at: string, businessId: string | null, legacy = false) {
  const day = at.slice(0, 10);
  await db.query("SELECT audit_ensure_month($1)", [day]);
  const body = { occurredAt: new Date(at).toISOString(), actorUserId: null, businessId, action: "test.past", resourceType: null, resourceId: null, outcome: "success", ip: null, metadata: { n: 1 } };
  if (legacy) {
    const last = (await db.query("SELECT hash FROM audit_events WHERE chain_key IS NULL ORDER BY seq DESC LIMIT 1")).rows[0]?.hash ?? G;
    await db.query("INSERT INTO audit_events (occurred_at, business_id, action, outcome, metadata, prev_hash, hash) VALUES ($1,$2,'test.past','success',$3,$4,$5)", [
      body.occurredAt, businessId, body.metadata, last, sha256(last + canonical(body)),
    ]);
    return;
  }
  const key = chainKeyFor(businessId);
  const prev = (await db.query("SELECT last_hash FROM audit_chain_heads WHERE chain_key = $1", [key])).rows[0]?.last_hash ?? G;
  const hash = sha256(prev + canonical({ ...body, chainKey: key }));
  const seq = (await db.query("INSERT INTO audit_events (occurred_at, business_id, action, outcome, metadata, prev_hash, hash, chain_key) VALUES ($1,$2,'test.past','success',$3,$4,$5,$6) RETURNING seq", [
    body.occurredAt, businessId, body.metadata, prev, hash, key,
  ])).rows[0].seq;
  await db.query("INSERT INTO audit_chain_heads VALUES ($1,$2,$3) ON CONFLICT (chain_key) DO UPDATE SET last_seq = EXCLUDED.last_seq, last_hash = EXCLUDED.last_hash", [key, seq, hash]);
}

const A = randomUUID();
const B = randomUUID();
// Dates relative to the real current month (the archiver logs its own work at the real time).
const NOW = new Date();
/** "YYYY-MM" for this month plus `offset` months (UTC). */
const ym = (offset: number) => new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
/** A time inside the month `offset` months from now. */
const at = (offset: number, rest: string) => `${ym(offset)}-${rest}`;
// Keep 12 months: months 16 to 13 ago are archived; 12 ago stays.

describe("archiving old months of the activity log", () => {
  it("refuses to keep fewer than 3 months", async () => {
    await expect(archiveOldestMonth(db, crypto, folderStore(dir), 2, NOW)).rejects.toThrow(ArchiveError);
  });

  it("archives old months oldest first; everything left still checks out, and new events continue", async () => {
    // Original single chain in the oldest month, then per-business and account chains across months.
    await appendAt(at(-16, "10T10:00:00Z"), null, true);
    await appendAt(at(-16, "11T10:00:00Z"), A, true);
    for (const [when, biz] of [
      [at(-15, "01T00:00:00Z"), A], [at(-15, "20T10:00:00Z"), null], [at(-14, "05T10:00:00Z"), B],
      [at(-14, "28T23:59:59Z"), A], [at(-13, "02T10:00:00Z"), B], [at(-12, "03T10:00:00Z"), A],
    ] as const) await appendAt(when, biz);
    expect(await verifyAuditChain(db)).toBeNull();

    const store = folderStore(dir);
    const done = await archiveOldMonths(db, crypto, store, 12, NOW);
    expect(done.map((d) => d.month)).toEqual([ym(-16), ym(-15), ym(-14), ym(-13)]);
    expect(done.map((d) => d.events)).toEqual([2, 2, 2, 1]);
    const left = await monthTables(db);
    expect(left[0]).toBe(ym(-12));
    expect(left).not.toContain(ym(-13));

    // The rest checks out, starting each chain where its archived part ended.
    expect(await verifyAuditChain(db)).toBeNull();
    for (const d of done) expect(await checkArchivedMonth(db, crypto, store, d.month)).toBeNull();

    // Files are encrypted (no event text readable) and open with the key.
    const files = (await readdir(dir)).sort();
    expect(files).toEqual([-16, -15, -14, -13].map((o) => `activity-log-${ym(o)}.sasarc`));
    const raw = await readFile(path.join(dir, files[1]!));
    expect(raw.toString("latin1")).not.toContain("test.past");
    const opened = readArchive(crypto, raw);
    expect(opened.header.month).toBe(ym(-15));
    expect(opened.events.map((e) => e.business_id)).toEqual([A, null]);
    // The wrong key cannot open it.
    expect(() => readArchive(new FieldCrypto(randomBytes(32).toString("base64")), raw)).toThrow();

    // New events continue the chains, and the archiving itself is logged.
    await recordAudit(db, { action: "after.archive", outcome: "success", businessId: A });
    await recordAudit(db, { action: "after.archive", outcome: "success", businessId: B });
    expect(await verifyAuditChain(db)).toBeNull();
    expect((await db.query("SELECT count(*) AS n FROM audit_events WHERE action = 'audit.archive_month'")).rows[0].n).toBe("4");

    // Nothing more is old enough.
    expect(await archiveOldestMonth(db, crypto, store, 12, NOW)).toBeNull();
  });

  it("archive records cannot be changed or removed", async () => {
    await expect(db.query("UPDATE audit_archives SET location = 'x'")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM audit_archive_marks")).rejects.toThrow(/append-only/);
  });

  it("notices a changed archive file", async () => {
    const rec = (await db.query("SELECT location FROM audit_archives WHERE month = $1", [ym(-14)])).rows[0];
    const original = await readFile(rec.location);
    const changed = Buffer.from(original);
    changed.writeUInt8(changed.readUInt8(changed.length - 1) ^ 1, changed.length - 1);
    await writeFile(rec.location, changed);
    expect(await checkArchivedMonth(db, crypto, folderStore(dir), ym(-14))).toMatch(/not the one that was archived/);
    await writeFile(rec.location, original);
    expect(await checkArchivedMonth(db, crypto, folderStore(dir), ym(-14))).toBeNull();
  });

  it("removes nothing if the stored file does not read back the same", async () => {
    // The oldest month left (12 months ago) checks out, so only the store can stop it.
    const lossy: ArchiveStore = { put: async () => "nowhere", get: async () => Buffer.from("something else") };
    const before = await monthTables(db);
    await expect(archiveOldestMonth(db, crypto, lossy, 3, NOW)).rejects.toThrow(/did not store correctly/);
    expect(await monthTables(db)).toEqual(before);
    expect(await verifyAuditChain(db)).toBeNull();
  });

  it("refuses to archive a month that does not check out, and removes nothing", async () => {
    // A forged event in the oldest remaining month (12 months ago).
    await db.query("INSERT INTO audit_events (occurred_at, business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1, $2, 'forged', 'success', $3, $4, $5)", [at(-12, "20T10:00:00Z"), A, G, "f".repeat(64), chainKeyFor(A)]);
    await expect(archiveOldestMonth(db, crypto, folderStore(dir), 3, NOW)).rejects.toThrow(/does not check out/);
    expect(await monthTables(db)).toContain(ym(-12));
    expect((await db.query("SELECT count(*) AS n FROM audit_archives WHERE month = $1", [ym(-12)])).rows[0].n).toBe("0");
  });

});
