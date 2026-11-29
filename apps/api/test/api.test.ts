import { TOTP, Secret } from "otpauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { verifyAuditChain } from "../src/audit.js";
import type { Db } from "../src/db.js";
import { H, RecordingAi, setupApp, signUp, uniqueEmail } from "./helpers.js";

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

const totpFor = (secret: string) =>
  new TOTP({ secret: Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate();

async function enableMfa(cookie: string) {
  const setup = await app.inject({ method: "POST", url: "/api/auth/mfa/setup", headers: { ...H, cookie } });
  expect(setup.statusCode).toBe(200);
  const { secret, qrSvg } = setup.json();
  expect(qrSvg).toContain("<svg");
  const res = await app.inject({ method: "POST", url: "/api/auth/mfa/enable", headers: { ...H, cookie }, payload: { code: totpFor(secret) } });
  expect(res.statusCode).toBe(200);
  return secret as string;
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

  it("ends the session on sign-out", async () => {
    const { cookie } = await signUp(app);
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: { ...H, cookie } });
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it("shows the same setup secret until two-step sign-in is turned on", async () => {
    const { cookie } = await signUp(app);
    const call = () => app.inject({ method: "POST", url: "/api/auth/mfa/setup", headers: { ...H, cookie } });
    const [a, b] = await Promise.all([call(), call()]);
    const c = await call();
    expect(a.json().secret).toBe(b.json().secret);
    expect(c.json().secret).toBe(a.json().secret);
  });

  it("requires the authenticator code once two-step sign-in is on", async () => {
    const { cookie, email, password } = await signUp(app);
    const secret = await enableMfa(cookie);
    const noCode = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });
    expect(noCode.json().error).toBe("mfa_code_required");
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code: "000000" } });
    expect(bad.statusCode).toBe(401);
    const good = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password, code: totpFor(secret) } });
    expect(good.statusCode).toBe(200);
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
});

describe("audit log", () => {
  it("is hash-chained and intact", async () => {
    expect(await verifyAuditChain(db)).toBeNull();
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
