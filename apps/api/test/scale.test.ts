import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { recordAudit, verifyAuditChain } from "../src/audit.js";
import type { Db } from "../src/db.js";
import { auditUpkeep, takeLease } from "../src/jobs.js";
import { setupApp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("background jobs run in one place at a time", () => {
  it("only one holder gets the lease; it renews it; another takes over when it runs out", async () => {
    const name = `test-${Date.now()}`;
    expect(await takeLease(db, "copy-a", 600, name)).toBe(true);
    expect(await takeLease(db, "copy-b", 600, name)).toBe(false);
    expect(await takeLease(db, "copy-a", 600, name)).toBe(true); // renew
    // Copy A stops; its lease runs out.
    await db.query("UPDATE job_leases SET expires_at = now() - interval '1 second' WHERE name = $1", [name]);
    expect(await takeLease(db, "copy-b", 600, name)).toBe(true);
    expect(await takeLease(db, "copy-a", 600, name)).toBe(false);
  });

  it("many copies asking at once: exactly one wins", async () => {
    const name = `race-${Date.now()}`;
    const wins = await Promise.all(Array.from({ length: 8 }, (_, i) => takeLease(db, `copy-${i}`, 600, name)));
    expect(wins.filter(Boolean)).toHaveLength(1);
  });
});

describe("activity log split by month", () => {
  it("is split by month, with tables ready three months ahead", async () => {
    await auditUpkeep(db);
    const parts = (await db.query("SELECT inhrelid::regclass::text AS t FROM pg_inherits WHERE inhparent = 'audit_events'::regclass")).rows.map((r) => r.t as string);
    const month = (offset: number) => {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + offset);
      return `audit_events_${d.toISOString().slice(0, 7).replace("-", "_")}`;
    };
    for (const m of [0, 1, 2, 3]) expect(parts).toContain(month(m));
  });

  it("refuses edits, deletes and emptying, for the whole log and for one month", async () => {
    await recordAudit(db, { action: "test.month", outcome: "success" });
    const part = (await db.query("SELECT inhrelid::regclass::text AS t FROM pg_inherits WHERE inhparent = 'audit_events'::regclass LIMIT 1")).rows[0].t;
    for (const sql of ["UPDATE audit_events SET action = 'x'", "DELETE FROM audit_events", "TRUNCATE audit_events", `TRUNCATE ${part}`, `DELETE FROM ${part}`]) {
      await expect(db.query(sql)).rejects.toThrow(/append-only/);
    }
  });

  it("creates a month's table if an event ever arrives without one", async () => {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("SAVEPOINT s");
      await expect(c.query("INSERT INTO audit_events (occurred_at, action, outcome, prev_hash, hash) VALUES ('2035-06-15', 'x', 'success', 'a', 'b')")).rejects.toMatchObject({ code: "23514" });
      await c.query("ROLLBACK TO SAVEPOINT s");
      await c.query("SELECT audit_ensure_month('2035-06-15')");
      await c.query("INSERT INTO audit_events (occurred_at, action, outcome, prev_hash, hash) VALUES ('2035-06-15', 'x', 'success', 'a', 'b')");
      await expect(c.query("TRUNCATE audit_events_2035_06")).rejects.toThrow(/append-only/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("notices when a chain's newest events go missing", async () => {
    await recordAudit(db, { action: "test.head", outcome: "success" });
    expect(await verifyAuditChain(db)).toBeNull();
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      // Pretend the account chain had a later event that is no longer there.
      await c.query("UPDATE audit_chain_heads SET last_hash = 'gone', last_seq = last_seq + 1000 WHERE chain_key = 'account'");
      expect(await verifyAuditChain(c as never)).not.toBeNull();
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
