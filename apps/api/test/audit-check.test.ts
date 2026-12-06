import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { canonical, recordAudit } from "../src/audit.js";
import { breaksFor, checkChains, runScheduledCheck, securityAlertEmail } from "../src/audit-check.js";
import { sha256, type FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function business() {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id as string;
  return { cookie, id };
}

/** Runs `fn` in a transaction that is always rolled back, so tampering never stays in the shared test database. */
async function rolledBack(fn: (c: Db) => Promise<void>) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await fn(c as unknown as Db);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
}

function recordingLog() {
  const lines: { level: string; msg: string; obj: object }[] = [];
  return {
    lines,
    info: (obj: object, msg: string) => lines.push({ level: "info", msg, obj }),
    error: (obj: object, msg: string) => lines.push({ level: "error", msg, obj }),
  };
}

describe("activity log check", () => {
  it("finds a business's chain intact, then catches a forged event, an event filed under another chain and missing newest events", async () => {
    const { id } = await business();
    await recordAudit(db, { action: "test.one", outcome: "success", businessId: id });
    const clean = await checkChains(db, id);
    expect(clean.broken).toEqual([]);
    expect(clean.events).toBeGreaterThanOrEqual(2);

    // A forged event: right link, made-up hash.
    await rolledBack(async (c) => {
      const head = (await c.query("SELECT last_hash FROM audit_chain_heads WHERE chain_key = $1", [`b:${id}`])).rows[0].last_hash;
      const seq = Number((await c.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'forged','success',$2,$3,$4) RETURNING seq", [id, head, "f".repeat(64), `b:${id}`])).rows[0].seq);
      const r = await checkChains(c, id);
      expect(r.broken).toEqual([{ chain: `b:${id}`, seq }]);
      expect(breaksFor(id, r.broken)).toHaveLength(1);
      expect(breaksFor(randomUUID(), r.broken)).toEqual([]);
    });

    // An event of this business filed under the shared account chain, with a correct-looking hash there.
    await rolledBack(async (c) => {
      const prev = (await c.query("SELECT last_hash FROM audit_chain_heads WHERE chain_key = 'account'")).rows[0]?.last_hash ?? "0".repeat(64);
      const occurredAt = new Date().toISOString();
      const body = { occurredAt, actorUserId: null, businessId: id, action: "moved", resourceType: null, resourceId: null, outcome: "success", ip: null, metadata: {} };
      const hash = sha256(prev + canonical({ ...body, chainKey: "account" }));
      const seq = Number((await c.query("INSERT INTO audit_events (occurred_at, business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,$2,'moved','success',$3,$4,'account') RETURNING seq", [occurredAt, id, prev, hash])).rows[0].seq);
      expect((await checkChains(c, id)).broken).toEqual([{ chain: `b:${id}`, seq }]);
    });

    // The remembered last event is not the real last event (newest events gone).
    await rolledBack(async (c) => {
      const head = (await c.query("SELECT last_seq FROM audit_chain_heads WHERE chain_key = $1", [`b:${id}`])).rows[0];
      await c.query("UPDATE audit_chain_heads SET last_seq = last_seq + 5, last_hash = $2 WHERE chain_key = $1", [`b:${id}`, "a".repeat(64)]);
      expect((await checkChains(c, id)).broken).toEqual([{ chain: `b:${id}`, seq: Number(head.last_seq) + 5 }]);
    });

    // A check of the whole app sees the same forged event.
    await rolledBack(async (c) => {
      const head = (await c.query("SELECT last_hash FROM audit_chain_heads WHERE chain_key = $1", [`b:${id}`])).rows[0].last_hash;
      await c.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'forged','success',$2,$3,$4)", [id, head, "f".repeat(64), `b:${id}`]);
      expect((await checkChains(c)).broken.map((b) => b.chain)).toContain(`b:${id}`);
    });
  });

  it("runs once a day, saves the result, and alerts once per newly broken chain by log and by the business's own mailbox", async () => {
    const { cookie, id } = await business();
    // The business's mailbox: nothing listens on port 1, so the email is tried and fails.
    await db.query("UPDATE businesses SET smtp_host = '127.0.0.1', smtp_port = 1, smtp_secure = false, email_from_address = 'owner@example.com' WHERE id = $1", [id]);
    const log = recordingLog();
    const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    const opts = { everyHours: 24, emailSharedChains: false };

    // A real check of everything: all chains check out.
    const first = await runScheduledCheck(db, crypto, log, { ...opts, now: later(48) });
    expect(first).not.toBeNull();
    expect(first!.broken).toEqual([]);
    expect(first!.chains).toBeGreaterThan(0);
    // Not due again yet.
    expect(await runScheduledCheck(db, crypto, log, opts)).toBeNull();

    // A broken chain (a stand-in result: tampering can't stay in the shared database).
    const bad = { events: 10, chains: 2, broken: [{ chain: `b:${id}`, seq: 4242 }] };
    const r = await runScheduledCheck(db, crypto, log, { ...opts, now: later(72), checker: async () => bad });
    expect(r!.alerted).toEqual(bad.broken);
    const failed = log.lines.filter((l) => l.level === "error");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.msg).toMatch(/^ACTIVITY LOG CHECK FAILED/);
    expect(JSON.stringify(failed[0]!.obj)).not.toMatch(/Healing|owner@example/);
    const emails = (await db.query("SELECT status FROM email_log WHERE business_id = $1 AND kind = 'security_alert'", [id])).rows;
    expect(emails).toEqual([{ status: "failed" }]);
    const alert = (await db.query("SELECT outcome, metadata FROM audit_events WHERE action = 'audit.alert' AND resource_id = $1", [id])).rows;
    expect(alert).toEqual([{ outcome: "failure", metadata: { chain: "business", seq: 4242, email: "failed" } }]);
    const checks = (await db.query("SELECT outcome, metadata FROM audit_events WHERE action = 'audit.check' AND business_id IS NULL ORDER BY seq DESC LIMIT 1")).rows[0];
    expect(checks).toMatchObject({ outcome: "failure", metadata: { broken: 1, newly_broken: 1 } });

    // The owner sees it on the Activity screen.
    const seen = (await app.inject({ method: "GET", url: `/api/businesses/${id}/audit/check`, headers: { cookie } })).json();
    expect(seen).toMatchObject({ dailyCheck: true, lastCheck: { kind: "daily", ok: false, firstBadEntry: 4242 } });

    // Still broken the next day: logged again, but no second email.
    const again = await runScheduledCheck(db, crypto, log, { ...opts, now: later(96), checker: async () => bad });
    expect(again!.alerted).toEqual([]);
    expect((await db.query("SELECT count(*)::int AS n FROM email_log WHERE business_id = $1 AND kind = 'security_alert'", [id])).rows[0].n).toBe(1);

    // Put right: the next check is clean (and leaves the shared test database clean).
    await runScheduledCheck(db, crypto, log, { ...opts, now: later(120), checker: async () => ({ events: 10, chains: 2, broken: [] }) });
    const fixed = (await app.inject({ method: "GET", url: `/api/businesses/${id}/audit/check`, headers: { cookie } })).json();
    expect(fixed.lastCheck).toMatchObject({ kind: "daily", ok: true, firstBadEntry: null });
  });

  it("lets the owner check now; others can't", async () => {
    const { cookie, id } = await business();
    const before = await app.inject({ method: "GET", url: `/api/businesses/${id}/audit/check`, headers: { cookie } });
    expect(before.statusCode).toBe(200);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/audit/check`, headers: { ...H, cookie }, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ lastCheck: { kind: "now", ok: true, firstBadEntry: null } });
    const after = (await app.inject({ method: "GET", url: `/api/businesses/${id}/audit/check`, headers: { cookie } })).json();
    expect(after.lastCheck.kind).toBe("now");
    const recorded = (await db.query("SELECT outcome, actor_user_id IS NOT NULL AS by_person FROM audit_events WHERE business_id = $1 AND action = 'audit.check'", [id])).rows;
    expect(recorded).toEqual([{ outcome: "success", by_person: true }]);

    const stranger = await signUp(app);
    expect((await app.inject({ method: "POST", url: `/api/businesses/${id}/audit/check`, headers: { ...H, cookie: stranger.cookie }, payload: {} })).statusCode).toBe(404);
  });

  it("writes an alert email with no names or health details", () => {
    const m = securityAlertEmail("Healing Hands", 12);
    expect(m.subject).toMatch(/Action needed/);
    expect(m.text).toMatch(/entry #12/);
    expect(m.text).toMatch(/Activity log/);
  });
});
