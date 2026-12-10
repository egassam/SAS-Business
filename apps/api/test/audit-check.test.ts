import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { ALERT_MESSAGE, auditAlertEmail, checkAuditChains, runAuditCheck, type ChainCheck } from "../src/audit-check.js";
import { recordAudit } from "../src/audit.js";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth(_a, _s, cb) {
      cb(null, { user: "test" });
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

function recordingLog() {
  const lines: Array<{ level: "info" | "error"; msg: string; obj: object }> = [];
  return {
    lines,
    info: (obj: object, msg: string) => lines.push({ level: "info", msg, obj }),
    error: (obj: object, msg: string) => lines.push({ level: "error", msg, obj }),
  };
}

async function practice() {
  const { cookie, email } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const url = `/api/businesses/${businessId}/audit/check`;
  return { cookie, email, businessId, url };
}

describe("activity log check", () => {
  it("checks every chain, and names each broken one with its first bad event", async () => {
    const a = randomUUID();
    await recordAudit(db, { action: "test.event", outcome: "success", businessId: a });
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const before = await checkAuditChains(c as never);
      expect(before.broken.size).toBe(0);
      expect(before.chains.has(`b:${a}`)).toBe(true);
      expect(before.events).toBeGreaterThan(0);

      // A forged event in another business's chain: only that chain is broken.
      const forgedIn = randomUUID();
      await c.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'forged','success',$2,$3,$4)", [forgedIn, "0".repeat(64), "f".repeat(64), `b:${forgedIn}`]);
      const seq = Number((await c.query("SELECT max(seq) AS s FROM audit_events")).rows[0].s);
      const after = await checkAuditChains(c as never);
      expect([...after.broken.entries()]).toEqual([[`b:${forgedIn}`, seq]]);
      expect(after.first).toBe(seq);

      // Checking one chain looks at that chain only.
      expect((await checkAuditChains(c as never, `b:${a}`)).broken.size).toBe(0);
      expect((await checkAuditChains(c as never, `b:${forgedIn}`)).broken.get(`b:${forgedIn}`)).toBe(seq);

      // A chain whose newest event went missing (its remembered head moved on) is broken too.
      await c.query("UPDATE audit_chain_heads SET last_hash = $2 WHERE chain_key = $1", [`b:${a}`, "e".repeat(64)]);
      expect((await checkAuditChains(c as never)).broken.has(`b:${a}`)).toBe(true);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("runs once a day, records the result and says all is well", async () => {
    const { cookie, url } = await practice();
    const log = recordingLog();
    const first = await runAuditCheck(db, crypto, log, { force: true });
    expect(first).toMatchObject({ ran: true, broken: 0 });
    expect(log.lines.at(-1)).toMatchObject({ level: "info", msg: "activity log check: all entries check out" });
    // Within the day it doesn't run again.
    expect((await runAuditCheck(db, crypto, log)).ran).toBe(false);
    const run = (await db.query("SELECT events_checked, chains_checked, broken_chains, error FROM audit_check_runs ORDER BY id DESC LIMIT 1")).rows[0];
    expect(Number(run.events_checked)).toBeGreaterThan(0);
    expect(run.broken_chains).toBe(0);
    expect(run.error).toBeNull();

    const res = await app.inject({ method: "GET", url, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, brokenSince: null });
    expect(res.json().checkedAt).toBeTruthy();
  });

  it("alerts once when a business's chain breaks: a log line, an email to owners and admins, and the screen", async () => {
    const { cookie, email, businessId, url } = await practice();
    await app.inject({ method: "PUT", url: `/api/businesses/${businessId}/email/settings`, headers: { ...H, cookie }, payload: { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 } });
    // A real broken chain would stay broken for every other test, so the check's result is given here.
    const key = `b:${businessId}`;
    const broken = (): Promise<ChainCheck> => Promise.resolve({ events: 10, chains: new Set([key, "account"]), broken: new Map([[key, 42]]), first: 42 });
    const log = recordingLog();
    const before = inbox.length;
    const r = await runAuditCheck(db, crypto, log, { force: true, check: broken });
    expect(r).toEqual({ ran: true, broken: 1, alerted: 1 });
    const alert = log.lines.find((l) => l.msg === ALERT_MESSAGE)!;
    expect(alert.level).toBe("error");
    expect(alert.obj).toMatchObject({ brokenChains: 1, newlyBroken: 1, firstBrokenSeq: 42 });
    const mail = inbox.slice(before);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.to).toBe(email);
    expect(mail[0]!.raw).toContain("Activity log check: action needed");

    // The next day: still broken, but no second email.
    const again = await runAuditCheck(db, crypto, recordingLog(), { force: true, check: broken });
    expect(again.alerted).toBe(0);
    expect(inbox.length).toBe(before + 1);

    const status = (await app.inject({ method: "GET", url, headers: { cookie } })).json();
    expect(status.ok).toBe(false);
    expect(status.brokenSince).toBeTruthy();
    // Nothing about which event: the screen only says that something changed.
    // (Times are left out of this check: a clock reading :42 isn't an event number.)
    expect(Object.keys(status).sort()).toEqual(["brokenSince", "checkedAt", "ok"]);
    expect(JSON.stringify({ ...status, checkedAt: "", brokenSince: "" })).not.toContain("42");
  });

  it("checks now on request, once a minute, audited, never for someone outside the business", async () => {
    const { cookie, businessId, url } = await practice();
    const res = await app.inject({ method: "POST", url, headers: { ...H, cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    const checkedAt = res.json().checkedAt;
    // Again within the minute: the same result, not a second read of the log.
    const again = await app.inject({ method: "POST", url, headers: { ...H, cookie } });
    expect(again.json().checkedAt).toBe(checkedAt);
    const audit = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'audit.check'", [businessId]);
    expect(audit.rowCount).toBe(2);
    expect(audit.rows[0].metadata).toEqual({ ok: true });

    // Someone outside the business gets nothing (not even whether it exists).
    const stranger = await signUp(app);
    expect((await app.inject({ method: "POST", url, headers: { ...H, cookie: stranger.cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url, headers: { cookie: stranger.cookie } })).statusCode).toBe(404);
  });

  it("the alert email has no client information and says what to do", () => {
    const e = auditAlertEmail("Healing Hands");
    expect(e.subject).not.toContain("Healing");
    expect(e.text).toContain("incident response plan");
    expect(e.text).toContain("no client information");
  });
});
