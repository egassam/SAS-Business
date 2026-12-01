import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { pinProblem } from "../src/auth.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function setup() {
  const { cookie, password } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon" } })).json().id as string;
  const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });
  const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, headers: { ...H, cookie }, payload });
  const put = (url: string, payload: object) => app.inject({ method: "PUT", url, headers: { ...H, cookie }, payload });
  const goIdle = (minutes = 20) => db.query("UPDATE sessions SET last_seen_at = now() - make_interval(mins => $2) WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [cookie.split("=")[1], minutes]);
  return { cookie, password, businessId, get, post, put, goIdle };
}

describe("PIN lock", () => {
  it("accepts quick PINs that are hard to guess", () => {
    expect(pinProblem("4827")).toBeNull();
    expect(pinProblem("90210")).toBeNull();
    for (const bad of ["123", "123456789", "12a4", "1111", "1234", "9876", "7890", "3210"]) expect(pinProblem(bad)).not.toBeNull();
  });

  it("setting a PIN needs the password; then idle locks instead of signing out; the PIN unlocks", async () => {
    const t = await setup();
    expect((await t.put("/api/auth/pin", { pin: "4827", password: "wrong password here" })).json().error).toBe("invalid_password");
    expect((await t.put("/api/auth/pin", { pin: "1234", password: t.password })).json().error).toBe("invalid_pin");
    expect((await t.put("/api/auth/pin", { pin: "4827", password: t.password })).statusCode).toBe(200);
    const me0 = (await t.get("/api/auth/me")).json();
    expect(me0.user.hasPin).toBe(true);
    // Only a hash is stored.
    expect((await db.query("SELECT pin_hash FROM users WHERE id = $1", [me0.user.id])).rows[0].pin_hash).not.toContain("4827");

    await t.goIdle();
    // Locked: the lock screen gets only a first name; every signed-in page is refused.
    const me = await t.get("/api/auth/me");
    expect(me.statusCode).toBe(200);
    expect(Object.keys(me.json()).sort()).toEqual(["firstName", "locked"]);
    expect((await t.get(`/api/businesses/${t.businessId}/clients`)).json().error).toBe("session_locked");
    // Public pages still work on the same device (for example a client's form at the front desk).
    expect((await t.get("/api/health")).statusCode).toBe(200);

    expect((await t.post("/api/auth/unlock", { pin: "0000" })).json().error).toBe("invalid_pin");
    expect((await t.post("/api/auth/unlock", { pin: "4827" })).statusCode).toBe(200);
    expect((await t.get(`/api/businesses/${t.businessId}/clients`)).statusCode).toBe(200);
    expect((await t.get("/api/auth/me")).json().user).toBeTruthy();
  });

  it("five wrong PINs end the session; then only the password signs in", async () => {
    const t = await setup();
    await t.put("/api/auth/pin", { pin: "4827", password: t.password });
    expect((await t.post("/api/auth/lock")).json()).toEqual({ ok: true, locked: true });
    for (let i = 1; i <= 4; i++) {
      const r = (await t.post("/api/auth/unlock", { pin: "0001" })).json();
      expect(r.error).toBe("invalid_pin");
      expect(r.message).toContain(`${5 - i} ${5 - i === 1 ? "try" : "tries"} left`);
    }
    expect((await t.post("/api/auth/unlock", { pin: "0001" })).json().error).toBe("signed_out");
    expect((await t.post("/api/auth/unlock", { pin: "4827" })).json().error).toBe("not_signed_in");
    expect((await t.get("/api/auth/me")).statusCode).toBe(401);
    const audit = (await db.query("SELECT action, outcome FROM audit_events WHERE action LIKE 'session.%' ORDER BY seq DESC LIMIT 6")).rows;
    expect(audit.filter((a) => a.action === "session.unlock" && a.outcome === "denied")).toHaveLength(5);
  });

  it("without a PIN, idle still signs out as before; removing the PIN brings that back; lock needs a PIN", async () => {
    const t = await setup();
    expect((await t.post("/api/auth/lock")).json().error).toBe("no_pin");
    await t.goIdle();
    expect((await t.get("/api/auth/me")).statusCode).toBe(401);

    const u = await setup();
    await u.put("/api/auth/pin", { pin: "4827", password: u.password });
    await u.post("/api/auth/lock");
    await u.post("/api/auth/unlock", { pin: "4827" });
    await app.inject({ method: "DELETE", url: "/api/auth/pin", headers: { ...H, cookie: u.cookie } });
    expect((await u.get("/api/auth/me")).json().user.hasPin).toBe(false);
    await u.goIdle();
    expect((await u.get("/api/auth/me")).statusCode).toBe(401);
  });

  it("a locked session still ends for good at its maximum age", async () => {
    const t = await setup();
    await t.put("/api/auth/pin", { pin: "4827", password: t.password });
    await t.post("/api/auth/lock");
    await db.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [t.cookie.split("=")[1]]);
    expect((await t.post("/api/auth/unlock", { pin: "4827" })).json().error).toBe("not_signed_in");
  });
});
