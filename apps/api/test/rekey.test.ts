import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { FieldCrypto } from "../src/crypto.js";
import { createDb, migrate, type Db } from "../src/db.js";
import { RekeyError, encryptedTables, rekeyIfNeeded, rekeyStatus, runRekey } from "../src/rekey.js";
import { H, RecordingAi, uniqueEmail } from "./helpers.js";

// A database of its own: the key change rewrites every table, which other tests write to with their own keys.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
const name = `sas_rekey_test_${randomBytes(4).toString("hex")}`;
let url = "";
let db: Db;
const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");
const PASSWORD = "correct horse battery";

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
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  url = u.toString();
  db = createDb(url, 6);
  await migrate(db);
});
afterAll(async () => {
  await db.end();
  await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});

/** The app with this data key (and earlier keys). */
async function appWith(key: string, previous: string[] = []): Promise<FastifyInstance> {
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: url, DATA_KEY: key, DATA_KEY_PREVIOUS: previous.join(","), AUTH_RATE_LIMIT_PER_MINUTE: "1000", REMINDER_INTERVAL_SECONDS: "0",
  } as NodeJS.ProcessEnv);
  return buildApp({ config, db, ai: new RecordingAi() });
}

async function login(app: FastifyInstance, email: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password: PASSWORD } });
  const c = res.cookies.find((x) => x.name === "sas_sid");
  return { status: res.statusCode, cookie: c ? `sas_sid=${c.value}` : "" };
}

/** A practice with something in every kind of encrypted place, made with key A. */
async function practice(app: FastifyInstance) {
  const email = uniqueEmail();
  const reg = await app.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "Test Owner", email, password: PASSWORD } });
  const cookie = `sas_sid=${reg.cookies.find((c) => c.name === "sas_sid")!.value}`;
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const req = (method: "GET" | "POST" | "PUT", path: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${path}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const client = (await req("POST", "/clients", { name: "Jamie Rivera", phone: "555-010-0001", email: "jamie@example.com" })).json().id as string;
  const note = (await req("POST", "/notes", { clientId: client })).json().id as string;
  await req("PUT", `/notes/${note}`, { content: { subjective: "Tight shoulders", objective: "", assessment: "", plan: "" } });
  expect((await req("POST", `/notes/${note}/sign`)).statusCode).toBe(200);
  expect((await req("POST", `/clients/${client}/credit`, { kind: "received", amountCents: 5000, method: "zelle", note: "Paid ahead" })).statusCode).toBe(201);
  const expense = (await req("POST", "/expenses", { date: new Date().toISOString().slice(0, 10), category: "supplies", amountCents: 1200, method: "card", vendor: "Oil Shop", note: "" })).json().id as string;
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("ZZRECEIPTBYTES".repeat(20))]);
  expect((await req("POST", `/expenses/${expense}/receipts`, { dataBase64: jpeg.toString("base64") })).statusCode).toBe(201);
  const gift = await req("POST", "/sales", {
    lines: [{ kind: "gift", name: "Gift certificate", unitCents: 5000, quantity: 1, taxable: false, gift: { recipientName: "Avery Stone", fromName: "Jamie", design: "floral", deliver: "print" } }],
    payments: [{ method: "cash", amountCents: 5000 }],
  });
  const giftId = gift.json().giftIds[0] as string;
  const code = (await req("GET", `/gift-certificates/${giftId}`)).json().code as string;
  const inviteEmail = uniqueEmail();
  expect((await req("POST", "/team/invites", { name: "Robin Cover", email: inviteEmail, role: "staff", specialty: "massage" })).statusCode).toBe(201);
  return { email, businessId, client, note, expense, giftId, code, jpeg, inviteEmail, req };
}

/** Everything the practice holds still reads back the same through the app. */
async function readsBack(app: FastifyInstance, p: Awaited<ReturnType<typeof practice>>) {
  const { status, cookie } = await login(app, p.email);
  expect(status).toBe(200);
  const req = (path: string) => app.inject({ method: "GET", url: `/api/businesses/${p.businessId}${path}`, headers: { cookie } });
  expect((await req(`/clients/${p.client}`)).json()).toMatchObject({ name: "Jamie Rivera", phone: "555-010-0001", email: "jamie@example.com" });
  expect((await req(`/notes/${p.note}`)).json().content.subjective).toBe("Tight shoulders");
  expect((await req(`/clients/${p.client}/credit`)).json().balanceCents).toBe(5000);
  const today = new Date().toISOString().slice(0, 10);
  const exp = (await req(`/expenses?from=${today}&to=${today}`)).json().expenses.find((e: { id: string }) => e.id === p.expense);
  expect(exp.vendor).toBe("Oil Shop");
  const file = await req(`/expenses/${p.expense}/receipts/${exp.receipts[0].id}`);
  expect(file.rawPayload.equals(p.jpeg)).toBe(true);
  expect((await req(`/gift-certificates/lookup?code=${encodeURIComponent(p.code)}`)).statusCode).toBe(200);
  const team = (await req("/team")).json();
  expect(JSON.stringify(team)).toContain(p.inviteEmail);
}

describe("FieldCrypto with several keys", () => {
  const a = new FieldCrypto(KEY_A);
  const b = new FieldCrypto(KEY_B, [KEY_A]);
  const bOnly = new FieldCrypto(KEY_B);

  it("names its key in what it encrypts, and earlier keys still read", () => {
    const v = a.encrypt("Jamie");
    expect(v.startsWith(`v2.${a.keyId}.`)).toBe(true);
    expect(a.keyId).toHaveLength(8);
    expect(b.decrypt(v)).toBe("Jamie");
    expect(b.isCurrent(v)).toBe(false);
    expect(b.isCurrent(b.encrypt("x"))).toBe(true);
    expect(() => bOnly.decrypt(v)).toThrow("isn't loaded");
    // Files too.
    const f = a.sealFile(Buffer.from("receipt"));
    expect(b.openFile(f).toString()).toBe("receipt");
    expect(b.isCurrentFile(f)).toBe(false);
    expect(() => bOnly.openFile(f)).toThrow();
    // Lookups: stored with the current key; found with every key.
    expect(b.lookup("A@x.com")).toBe(bOnly.lookup("a@x.com"));
    expect(b.lookups("a@x.com")).toEqual([bOnly.lookup("a@x.com"), a.lookup("a@x.com")]);
  });

  it("still reads values and files from before key ids (v1)", () => {
    const root = Buffer.from(KEY_A, "base64");
    const enc = Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), "sas-business field-encryption v1", 32));
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", enc, iv);
    const ct = Buffer.concat([c.update("Old value", "utf8"), c.final()]);
    const v1 = ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
    expect(a.decrypt(v1)).toBe("Old value");
    expect(b.decrypt(v1)).toBe("Old value");
    expect(() => bOnly.decrypt(v1)).toThrow();
    const ak = Buffer.from(hkdfSync("sha256", root, Buffer.alloc(0), "sas-business archive-file v1", 32));
    const fiv = randomBytes(12);
    const fc = createCipheriv("aes-256-gcm", ak, fiv);
    const fct = Buffer.concat([fc.update(Buffer.from("old file")), fc.final()]);
    const sealed = Buffer.concat([Buffer.from("SASARC1\0", "latin1"), fiv, fc.getAuthTag(), fct]);
    expect(b.openFile(sealed).toString()).toBe("old file");
  });
});

describe("changing the data key", () => {
  it("encrypts everything again with the new key; afterwards the old key isn't needed", async () => {
    const appA = await appWith(KEY_A);
    const p = await practice(appA);
    await appA.close();

    // The new key, with the old one as an earlier key: everything still works before the job runs.
    const appB = await appWith(KEY_B, [KEY_A]);
    const b = new FieldCrypto(KEY_B, [KEY_A]);
    const before = await rekeyStatus(db, b);
    expect(before.remaining).toBeGreaterThan(10);
    expect(Object.keys(before.byTable)).toEqual(expect.arrayContaining(["clients", "soap_notes", "users", "expense_receipts", "client_credit_entries", "gift_certificates", "team_invitations"]));
    await readsBack(appB, p);

    const r = await runRekey(db, b);
    expect(r).toMatchObject({ keyId: b.keyId, remaining: 0 });
    expect(r.values).toBeGreaterThan(10);
    expect(r.files).toBe(1);
    expect(r.lookups).toBeGreaterThanOrEqual(3); // the owner's email, the invitation's, the gift code
    expect((await rekeyStatus(db, b)).remaining).toBe(0);
    // Every encrypted column, in every table, is on the new key.
    for (const t of await encryptedTables(db)) {
      for (const c of t.columns) {
        const vals = (await db.query(`SELECT "${c.column}" AS v FROM "${t.name}" WHERE "${c.column}" IS NOT NULL`)).rows.map((x) => x.v);
        for (const v of vals) expect(c.file ? b.isCurrentFile(v) : b.isCurrent(v), `${t.name}.${c.column}`).toBe(true);
      }
    }
    // Recorded: the run (counts only) and the activity log.
    const run = (await db.query("SELECT key_id, remaining, error FROM rekey_runs ORDER BY started_at DESC LIMIT 1")).rows[0];
    expect(run).toEqual({ key_id: b.keyId, remaining: 0, error: null });
    const ev = (await db.query("SELECT outcome, resource_id, metadata FROM audit_events WHERE action = 'data_key.rekey' ORDER BY seq DESC LIMIT 1")).rows[0];
    expect(ev).toMatchObject({ outcome: "success", resource_id: b.keyId, metadata: { remaining: 0 } });
    // The upkeep sees it's done.
    expect(await rekeyIfNeeded(db, b)).toBeNull();
    expect(await rekeyIfNeeded(db, new FieldCrypto(KEY_B))).toBeNull();
    await appB.close();

    // The old key is no longer needed: sign-in, lookups, notes, files all work with the new key alone.
    const onlyB = await appWith(KEY_B);
    await readsBack(onlyB, p);
    // The invited person can still join (the invitation's email matches their account's).
    const reg = await onlyB.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "Robin Cover", email: p.inviteEmail, password: PASSWORD } });
    expect(reg.statusCode).toBe(201);
    await onlyB.close();
  });

  it("a signed note's other columns can't change, even while rekeying; outside it, nothing can", async () => {
    const appB = await appWith(KEY_B);
    const p = await practice(appB);
    await appB.close();
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('sas.rekeying', 'on', true)");
      await expect(c.query("UPDATE soap_notes SET visit_date = '2001-01-01' WHERE id = $1", [p.note])).rejects.toThrow("signed notes cannot be changed");
      await c.query("ROLLBACK");
      await expect(c.query("UPDATE soap_notes SET content_enc = content_enc || '' WHERE id = $1", [p.note])).rejects.toThrow("signed notes cannot be changed");
      await expect(c.query("UPDATE client_credit_entries SET note_enc = note_enc WHERE business_id = $1", [p.businessId])).rejects.toThrow("never changed");
    } finally {
      c.release();
    }
  });

  it("stops and says where when a value's key isn't loaded", async () => {
    const other = new FieldCrypto(randomBytes(32).toString("base64"));
    const row = (await db.query("SELECT id FROM clients LIMIT 1")).rows[0];
    await db.query("UPDATE clients SET phone_enc = $2 WHERE id = $1", [row.id, other.encrypt("555-010-0002")]);
    const b = new FieldCrypto(KEY_B, [KEY_A]);
    await expect(runRekey(db, b)).rejects.toThrow(RekeyError);
    await expect(runRekey(db, b)).rejects.toThrow("clients.phone_enc");
    const run = (await db.query("SELECT error FROM rekey_runs ORDER BY started_at DESC LIMIT 1")).rows[0];
    expect(run.error).toContain("clients.phone_enc");
    expect(run.error).not.toContain("555");
    await db.query("UPDATE clients SET phone_enc = NULL WHERE id = $1", [row.id]);
  });
});
