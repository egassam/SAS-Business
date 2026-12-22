import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { canonical, recordAudit, verifyAuditChain } from "../src/audit.js";
import { sha256 } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { coachScreen } from "../src/app.js";
import { H, RecordingAi, lastCode, sentCodes, setupApp, signUp, turnOnTwoStep, uniqueEmail } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let ai: RecordingAi;

beforeAll(async () => {
  ({ app, db, ai } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function enableMfa(cookie: string) {
  await turnOnTwoStep(app, cookie);
}

async function createBusiness(cookie: string, templateId: string, name = "Test Biz") {
  const res = await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId } });
  expect(res.statusCode).toBe(201);
  return res.json().id as string;
}

describe("accounts", () => {
  it("registers, signs in and returns the profile", async () => {
    const { cookie, email } = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe(email);
    expect(me.json().user.mfaEnabled).toBe(false);
  });

  it("stores identifying fields encrypted, never in plain text", async () => {
    const { email } = await signUp(app);
    const { rows } = await db.query("SELECT * FROM users");
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(email);
    expect(dump).not.toContain("Test Owner");
  });

  it("sets a strict, http-only session cookie", async () => {
    const { setCookie } = await signUp(app);
    expect(setCookie.httpOnly).toBe(true);
    expect(String(setCookie.sameSite).toLowerCase()).toBe("strict");
  });

  it("rejects short passwords", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "X", email: uniqueEmail(), password: "short" } });
    expect(res.statusCode).toBe(400);
  });

  it("refuses state-changing requests without the request header", async () => {
    const res = await app.inject({ method: "POST", url: "/api/auth/register", payload: { name: "X", email: uniqueEmail(), password: "long enough password" } });
    expect(res.statusCode).toBe(403);
  });

  it("gives the same answer for an unknown email and a wrong password", async () => {
    const { email } = await signUp(app);
    const wrong = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password: "wrong password!!" } });
    const unknown = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email: uniqueEmail(), password: "wrong password!!" } });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().message).toBe(unknown.json().message);
  });

  it("locks the account after 5 failed sign-ins", async () => {
    const { email, password } = await signUp(app);
    for (let i = 0; i < 5; i++) {
      await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password: "wrong password!!" } });
    }
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBe("locked");
  });

  it("signs out automatically after 15 idle minutes", async () => {
    const { cookie } = await signUp(app);
    await db.query("UPDATE sessions SET last_seen_at = now() - interval '16 minutes'");
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("a screen checking by itself doesn't keep an unattended session signed in", async () => {
    const { cookie } = await signUp(app);
    const hash = "token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')";
    const token = cookie.split("=")[1];
    const idle = async () => Number((await db.query(`SELECT extract(epoch FROM now() - last_seen_at) AS s FROM sessions WHERE ${hash}`, [token])).rows[0].s);
    await db.query(`UPDATE sessions SET last_seen_at = now() - interval '14 minutes' WHERE ${hash}`, [token]);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie, "x-sas-background": "1" } })).statusCode).toBe(200);
    expect(await idle()).toBeGreaterThan(800);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);
    expect(await idle()).toBeLessThan(60);
  });

  it("ends the session on sign-out", async () => {
    const { cookie } = await signUp(app);
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: { ...H, cookie } });
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("emails a code to turn it on; only the newest code works, once", async () => {
    const { cookie, email } = await signUp(app);
    const send = () => app.inject({ method: "POST", url: "/api/auth/mfa/setup", headers: { ...H, cookie } });
    const first = await send();
    expect(first.json()).toMatchObject({ sentTo: `${email.slice(0, 1)}•••@example.com`, fresh: true });
    const again = await send(); // moments later: no second email
    expect(again.json().fresh).toBe(false);
    expect(sentCodes.filter((c) => c.to === email)).toHaveLength(1);
    const wrong = await app.inject({ method: "POST", url: "/api/auth/mfa/enable", headers: { ...H, cookie }, payload: { code: lastCode(email) === "123456" ? "654321" : "123456" } });
    expect(wrong.statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: "/api/auth/mfa/enable", headers: { ...H, cookie }, payload: { code: lastCode(email) } });
    expect(ok.statusCode).toBe(200);
    const rows = (await db.query("SELECT code_hash, used_at FROM sign_in_codes WHERE code_hash = ANY($1)", [[lastCode(email)]])).rows;
    expect(rows).toHaveLength(0); // only a keyed hash is stored, never the code
  });

  it("emails a code at sign-in once two-step sign-in is on", async () => {
    const { cookie, email, password } = await signUp(app);
    await enableMfa(cookie);
    const noCode = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    expect(noCode.json().error).toBe("mfa_code_required");
    expect(noCode.json().message).toMatch(/We emailed a 6-digit code/);
    const code = lastCode(email, "login");
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code: code === "000000" ? "111111" : "000000" } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code } });
    expect(good.statusCode).toBe(200);
    const reused = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code } });
    expect(reused.statusCode).toBe(401); // a code works once
  });

  it("sends no code for a wrong password, and stops a code after 5 wrong tries", async () => {
    const { cookie, email, password } = await signUp(app);
    await enableMfa(cookie);
    const before = sentCodes.length;
    const wrongPassword = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password: "not the password" } });
    expect(wrongPassword.statusCode).toBe(401);
    expect(sentCodes.length).toBe(before);
    await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    const code = lastCode(email, "login");
    const other = code === "999999" ? "888888" : "999999";
    for (let i = 0; i < 5; i++) await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code: other } });
    const late = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code } });
    expect(late.statusCode).toBe(401);
  });
});

describe("remember this device", () => {
  async function signInWithCode(email: string, password: string, remember: boolean, cookie?: string) {
    await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, ...(cookie ? { cookie } : {}) }, payload: { email, password } });
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code: lastCode(email, "login"), remember } });
    expect(res.statusCode).toBe(200);
    const rd = res.cookies.find((c) => c.name === "sas_rd");
    const sid = res.cookies.find((c) => c.name === "sas_sid")!;
    return { device: rd ? `sas_rd=${rd.value}` : null, rd, session: `sas_sid=${sid.value}` };
  }

  it("skips the code for 30 days on a remembered browser only", async () => {
    const { cookie, email, password } = await signUp(app);
    await enableMfa(cookie);
    const notRemembered = await signInWithCode(email, password, false);
    expect(notRemembered.device).toBeNull();
    const { device, rd } = await signInWithCode(email, password, true);
    expect(rd).toMatchObject({ httpOnly: true, path: "/api/auth", sameSite: "Strict", maxAge: 30 * 86400 });
    const sent = sentCodes.length;
    const again = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, cookie: device! }, payload: { email, password } });
    expect(again.statusCode).toBe(200); // password alone on this browser
    expect(sentCodes.length).toBe(sent);
    const elsewhere = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    expect(elsewhere.json().error).toBe("mfa_code_required");
    const wrongPassword = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, cookie: device! }, payload: { email, password: "not the password" } });
    expect(wrongPassword.statusCode).toBe(401); // the password is always needed
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user.rememberedDevices).toBe(1);
    // Confirm-it's-you still needs a code on a remembered browser.
    const reauth = await app.inject({ method: "POST", url: "/api/auth/mfa/code", headers: { ...H, cookie: `${cookie}; ${device}` } });
    expect(reauth.json().fresh).toBe(true);
  });

  it("another person's remembered browser does not skip my code", async () => {
    const a = await signUp(app);
    await enableMfa(a.cookie);
    const { device } = await signInWithCode(a.email, a.password, true);
    const b = await signUp(app);
    await enableMfa(b.cookie);
    const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, cookie: device! }, payload: { email: b.email, password: b.password } });
    expect(res.json().error).toBe("mfa_code_required");
  });

  it("forgets remembered browsers: all at once, other devices on sign-out-others, and when two-step goes off", async () => {
    const { cookie, email, password } = await signUp(app);
    await enableMfa(cookie);
    const one = await signInWithCode(email, password, true);
    const two = await signInWithCode(email, password, true);
    const signOutOthers = await app.inject({ method: "POST", url: "/api/auth/sessions/sign-out-others", headers: { ...H, cookie: `${one.session}; ${one.device}` } });
    expect(signOutOthers.statusCode).toBe(200);
    const tryLogin = (device: string) => app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, cookie: device }, payload: { email, password } });
    expect((await tryLogin(two.device!)).json().error).toBe("mfa_code_required");
    expect((await tryLogin(one.device!)).statusCode).toBe(200); // the device that asked stays remembered
    const forget = await app.inject({ method: "POST", url: "/api/auth/remembered-devices/forget", headers: { ...H, cookie: one.session } });
    expect(forget.json().forgotten).toBe(1);
    expect((await tryLogin(one.device!)).json().error).toBe("mfa_code_required");
    const three = await signInWithCode(email, password, true);
    const off = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie: three.session }, payload: { password } });
    expect(off.statusCode).toBe(200);
    expect((await db.query("SELECT count(*)::int AS n FROM remembered_devices r JOIN users u ON u.id = r.user_id WHERE u.email_lookup IS NOT NULL AND r.token_hash = $1", [sha256(three.rd!.value)])).rows[0].n).toBe(0);
  });
});

describe("businesses and access control", () => {
  it("creates a business from a template with the owner role", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon", "Shear Joy");
    const res = await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } });
    expect(res.json()).toMatchObject({ name: "Shear Joy", role: "owner", healthcare: false, mfaRequired: false });
    expect(res.json().modules).toContain("scheduling");
  });

  it("hides other people's businesses", async () => {
    const owner = await signUp(app);
    const id = await createBusiness(owner.cookie, "retail");
    const stranger = await signUp(app);
    const res = await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie: stranger.cookie } });
    expect(res.statusCode).toBe(404);
  });

  it("requires two-step sign-in before a healthcare business can be used", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "medical");
    const info = await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } });
    expect(info.json().mfaRequired).toBe(true);
    const blocked = await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe("mfa_required");
    await enableMfa(cookie);
    const allowed = await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().events.map((e: { action: string }) => e.action)).toContain("business.create");
  });

  it("rejects unknown modules", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "retail");
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/modules`, headers: { ...H, cookie }, payload: { modules: ["pos", "nope"] } });
    expect(res.statusCode).toBe(400);
  });

  it("lets the owner change modules", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "retail");
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/modules`, headers: { ...H, cookie }, payload: { modules: ["pos", "accounting"] } });
    expect(res.json().modules).toEqual(["pos", "accounting"]);
  });

  it("enforces role permissions", async () => {
    const owner = await signUp(app);
    const id = await createBusiness(owner.cookie, "retail");
    const keeper = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: keeper.cookie } });
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'bookkeeper')", [id, me.json().user.id]);
    const audit = await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie: keeper.cookie } });
    expect(audit.statusCode).toBe(403);
    const modules = await app.inject({ method: "PUT", url: `/api/businesses/${id}/modules`, headers: { ...H, cookie: keeper.cookie }, payload: { modules: [] } });
    expect(modules.statusCode).toBe(403);
  });
});

describe("AI coach", () => {
  it("strips identifiers before the message reaches the AI provider", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${id}/ai/coach`,
      headers: { ...H, cookie },
      payload: { message: "Remind jane@example.com at 555-123-4567 about her appointment" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().redactions).toBe(2);
    expect(ai.last?.message).not.toContain("jane@example.com");
    expect(ai.last?.message).not.toContain("555-123-4567");
  });
  it("keeps the conversation, strips identifiers from it, and knows the screen and role", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${id}/ai/coach`,
      headers: { ...H, cookie },
      payload: {
        message: "And where is that?",
        screen: `/clients/${randomUUID()}?tab=notes`,
        history: [
          { from: "you", text: "How do I send a reminder to amy@example.com?" },
          { from: "coach", text: "Turn on reminders." },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(ai.last?.history).toHaveLength(2);
    expect(JSON.stringify(ai.last?.history)).not.toContain("amy@example.com");
    expect(ai.last?.screen).toBe("/clients/:id");
    expect(ai.last?.role).toBe("owner");
  });
  it("refuses a history that is too long", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    const history = Array.from({ length: 21 }, () => ({ from: "you", text: "hi" }));
    const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/coach`, headers: { ...H, cookie }, payload: { message: "hi", history } });
    expect(res.statusCode).toBe(400);
  });
  it("lets front desk ask the coach", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    const desk = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: desk.cookie } });
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'front_desk')", [id, me.json().user.id]);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/coach`, headers: { ...H, cookie: desk.cookie }, payload: { message: "How do I check someone out?" } });
    expect(res.statusCode).toBe(200);
    expect(ai.last?.role).toBe("front_desk");
  });
  it("turns a screen address into a pattern with no ids", () => {
    expect(coachScreen("/clients/3f2c1a9e-1111-4222-8333-444455556666")).toBe("/clients/:id");
    expect(coachScreen("/invoices/12345#pay")).toBe("/invoices/:id");
    expect(coachScreen("")).toBe("/");
    expect(coachScreen("/a?email=x@y.com")).toBe("/a");
  });
});

describe("gift certificate helper", () => {
  it("strips identifiers, suggests designs and records only counts", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${id}/ai/gift-ideas`,
      headers: { ...H, cookie },
      payload: { prompt: "birthday for sam@example.com, loves yoga", today: "2027-03-01" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ideas[0].design).toBe("lotus");
    expect(res.json().redactions).toBe(1);
    expect(ai.lastGift?.prompt).not.toContain("sam@example.com");
    expect(ai.lastGift?.today).toBe("2027-03-01");
    const ev = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'ai.gift_ideas'", [id])).rows;
    expect(ev).toHaveLength(1);
    expect(JSON.stringify(ev[0].metadata)).not.toContain("yoga");
  });
  it("refuses empty or long requests", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    for (const prompt of ["", "x".repeat(201)]) {
      const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/gift-ideas`, headers: { ...H, cookie }, payload: { prompt, today: "2027-03-01" } });
      expect(res.statusCode).toBe(400);
    }
  });
});

describe("AI help with posts", () => {
  it("writes captions and picture words from a few words, strips identifiers and records only counts", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    await db.query("UPDATE businesses SET state = 'KS' WHERE id = $1", [id]);
    const res = await app.inject({
      method: "POST",
      url: `/api/businesses/${id}/ai/post-ideas`,
      headers: { ...H, cookie },
      payload: { kind: "caption", prompt: "holiday special for sam@example.com, 20% off", today: "2027-12-01" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().captions).toHaveLength(1);
    expect(res.json().redactions).toBe(1);
    expect(ai.lastPost?.prompt).not.toContain("sam@example.com");
    expect(ai.lastPost?.context).toMatchObject({ stateName: "Kansas", today: "2027-12-01" });
    expect(typeof ai.lastPost?.context.sellsGifts).toBe("boolean");

    const words = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/post-ideas`, headers: { ...H, cookie }, payload: { kind: "design", prompt: "spring", today: "2027-03-01", designLabel: "Flyer" } });
    expect(words.json().words[0].headline).toBe("Fresh start");
    expect(ai.lastPost?.designLabel).toBe("Flyer");

    const ev = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'ai.post_ideas' ORDER BY occurred_at", [id])).rows;
    expect(ev.map((e) => e.metadata.kind)).toEqual(["caption", "design"]);
    expect(JSON.stringify(ev)).not.toContain("holiday");
  });
  it("is for people who can make posts, and refuses empty or long requests", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "salon");
    for (const prompt of ["", "x".repeat(201)]) {
      const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/post-ideas`, headers: { ...H, cookie }, payload: { kind: "caption", prompt, today: "2027-03-01" } });
      expect(res.statusCode).toBe(400);
    }
    const desk = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: desk.cookie } });
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'front_desk')", [id, me.json().user.id]);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${id}/ai/post-ideas`, headers: { ...H, cookie: desk.cookie }, payload: { kind: "caption", prompt: "spring", today: "2027-03-01" } });
    expect(res.statusCode).toBe(403);
  });
});

describe("audit log", () => {
  it("is hash-chained and intact", async () => {
    expect(await verifyAuditChain(db)).toBeNull();
  });
  it("keeps one chain per business, so businesses do not wait for each other", async () => {
    const a = randomUUID();
    const b = randomUUID();
    // Many writes at once, in two businesses: each chain stays in order and intact.
    await Promise.all(Array.from({ length: 20 }, (_, i) => recordAudit(db, { action: "test.event", outcome: "success", businessId: i % 2 ? a : b, metadata: { i } })));
    const rows = (await db.query("SELECT business_id, chain_key, prev_hash, hash FROM audit_events WHERE business_id = ANY($1) ORDER BY seq", [[a, b]])).rows;
    expect(rows).toHaveLength(20);
    for (const id of [a, b]) {
      const chain = rows.filter((r) => r.business_id === id);
      expect(chain.every((r) => r.chain_key === `b:${id}`)).toBe(true);
      expect(chain[0].prev_hash).toBe("0".repeat(64));
      for (let i = 1; i < chain.length; i++) expect(chain[i].prev_hash).toBe(chain[i - 1].hash);
    }
    expect(await verifyAuditChain(db)).toBeNull();
  });
  it("still checks events written before per-business chains, and catches tampering", async () => {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      // Two events in the original single chain (chain_key NULL), linked as the old code did.
      const legacyLast = (await c.query("SELECT hash FROM audit_events WHERE chain_key IS NULL ORDER BY seq DESC LIMIT 1")).rows[0]?.hash ?? "0".repeat(64);
      let prev = legacyLast;
      for (const action of ["old.one", "old.two"]) {
        const occurredAt = new Date().toISOString();
        const body = { occurredAt, actorUserId: null, businessId: null, action, resourceType: null, resourceId: null, outcome: "success", ip: null, metadata: {} };
        const hash = sha256(prev + canonical(body));
        await c.query("INSERT INTO audit_events (occurred_at, action, outcome, prev_hash, hash) VALUES ($1,$2,'success',$3,$4)", [occurredAt, action, prev, hash]);
        prev = hash;
      }
      expect(await verifyAuditChain(c as never)).toBeNull();
      // A forged event (right link, wrong hash) in a business chain is caught.
      const id = randomUUID();
      await c.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'forged','success',$2,$3,$4)", [id, "0".repeat(64), "f".repeat(64), `b:${id}`]);
      const seq = Number((await c.query("SELECT max(seq) AS s FROM audit_events")).rows[0].s);
      expect(await verifyAuditChain(c as never)).toBe(seq);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    // An event filed under another business's chain is caught too.
    const c2 = await db.connect();
    try {
      await c2.query("BEGIN");
      const id = randomUUID();
      await c2.query("INSERT INTO audit_events (business_id, action, outcome, prev_hash, hash, chain_key) VALUES ($1,'moved','success',$2,$3,'account')", [id, "0".repeat(64), "0".repeat(64)]);
      expect(await verifyAuditChain(c2 as never)).not.toBeNull();
    } finally {
      await c2.query("ROLLBACK");
      c2.release();
    }
  });
  it("cannot be edited or deleted", async () => {
    await expect(db.query("UPDATE audit_events SET action = 'x'")).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM audit_events")).rejects.toThrow(/append-only/);
  });
  it("never sends cacheable responses", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("branding", () => {
  // 1x1 transparent PNG
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

  it("lets the owner set a display name and color, made readable automatically", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "wellness", "Calm Hands LLC");
    await enableMfa(cookie);
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/branding`, headers: { ...H, cookie }, payload: { displayName: "Calm Hands Massage", brandColor: "#FFEB3B" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().palette.adjusted).toBe(true);
    const b = (await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } })).json();
    expect(b.branding.displayName).toBe("Calm Hands Massage");
    expect(b.branding.brandColor).toBe("#ffeb3b");
  });

  it("rejects invalid colors", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "retail");
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/branding`, headers: { ...H, cookie }, payload: { displayName: "X", brandColor: "red" } });
    expect(res.statusCode).toBe(400);
  });

  it("stores a logo and serves it only to members", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "retail");
    const up = await app.inject({ method: "PUT", url: `/api/businesses/${id}/logo`, headers: { ...H, cookie }, payload: { dataUrl: PNG } });
    expect(up.statusCode).toBe(200);
    const url = up.json().logoUrl as string;
    const got = await app.inject({ method: "GET", url, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toBe("image/png");
    const stranger = await signUp(app);
    expect((await app.inject({ method: "GET", url, headers: { cookie: stranger.cookie } })).statusCode).toBe(404);
  });

  it("refuses SVG and files pretending to be images", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "retail");
    const svg = "data:image/svg+xml;base64," + Buffer.from("<svg onload='alert(1)'/>").toString("base64");
    const fake = "data:image/png;base64," + Buffer.from("not really a png").toString("base64");
    for (const dataUrl of [svg, fake]) {
      const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/logo`, headers: { ...H, cookie }, payload: { dataUrl } });
      expect(res.statusCode).toBe(400);
    }
  });

  it("only the owner can change branding", async () => {
    const owner = await signUp(app);
    const id = await createBusiness(owner.cookie, "retail");
    const staff = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } });
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'staff')", [id, me.json().user.id]);
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/branding`, headers: { ...H, cookie: staff.cookie }, payload: { displayName: "Hacked", brandColor: null } });
    expect(res.statusCode).toBe(403);
  });
});

describe("choosing whether two-step sign-in is required", () => {
  it("the owner can stop requiring it, then turn it off for their own account with their password", async () => {
    const { cookie, email, password } = await signUp(app);
    const id = await createBusiness(cookie, "massage");
    await enableMfa(cookie);
    // Still required by the business: cannot be turned off yet.
    const blocked = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie }, payload: { password } });
    expect(blocked.json().error).toBe("mfa_required_by_business");
    // Stop requiring it.
    const setting = await app.inject({ method: "PUT", url: `/api/businesses/${id}/security`, headers: { ...H, cookie }, payload: { requireMfa: false } });
    expect(setting.statusCode).toBe(200);
    const wrong = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie }, payload: { password: "not my password" } });
    expect(wrong.statusCode).toBe(400);
    const off = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie }, payload: { password } });
    expect(off.statusCode).toBe(200);
    // Sign in with just the password, and use the business.
    const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    expect(login.statusCode).toBe(200);
    const fresh = `sas_sid=${login.cookies.find((c) => c.name === "sas_sid")!.value}`;
    const info = await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie: fresh } });
    expect(info.json()).toMatchObject({ mfaRequired: false, requireMfa: false });
    expect((await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie: fresh } })).json().events.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(["business.mfa_required_off"]),
    );
  });

  it("turning the requirement back on blocks accounts without it", async () => {
    const { cookie } = await signUp(app);
    const id = await createBusiness(cookie, "massage");
    await app.inject({ method: "PUT", url: `/api/businesses/${id}/security`, headers: { ...H, cookie }, payload: { requireMfa: false } });
    expect((await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie } })).statusCode).toBe(200);
    await app.inject({ method: "PUT", url: `/api/businesses/${id}/security`, headers: { ...H, cookie }, payload: { requireMfa: true } });
    expect((await app.inject({ method: "GET", url: `/api/businesses/${id}/audit`, headers: { cookie } })).json().error).toBe("mfa_required");
  });

  it("only the owner can change the requirement", async () => {
    const owner = await signUp(app);
    const id = await createBusiness(owner.cookie, "salon");
    const staff = await signUp(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } });
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'staff')", [id, me.json().user.id]);
    const res = await app.inject({ method: "PUT", url: `/api/businesses/${id}/security`, headers: { ...H, cookie: staff.cookie }, payload: { requireMfa: false } });
    expect(res.statusCode).toBe(403);
  });
});

describe("turning off two-step sign-in in one step as the owner", () => {
  it("a wrong password changes nothing; the right one turns off both", async () => {
    const { cookie, password } = await signUp(app);
    const id = await createBusiness(cookie, "massage");
    await enableMfa(cookie);
    const wrong = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie }, payload: { password: "wrong password!", stopRequiringFor: id } });
    expect(wrong.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } })).json().requireMfa).toBe(true);
    const ok = await app.inject({ method: "POST", url: "/api/auth/mfa/disable", headers: { ...H, cookie }, payload: { password, stopRequiringFor: id } });
    expect(ok.statusCode).toBe(200);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user.mfaEnabled).toBe(false);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${id}`, headers: { cookie } })).json()).toMatchObject({ requireMfa: false, mfaRequired: false });
  });
});
