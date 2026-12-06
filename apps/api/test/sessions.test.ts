import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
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

const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const LAPTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

async function signIn(email: string, password: string, userAgent: string, remoteAddress = "100.64.0.7") {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, "user-agent": userAgent }, remoteAddress, payload: { email, password } });
  expect(res.statusCode).toBe(200);
  return `sas_sid=${res.cookies.find((c) => c.name === "sas_sid")!.value}`;
}
const list = (cookie: string) => app.inject({ method: "GET", url: "/api/auth/sessions", headers: { cookie } });

describe("signed-in devices", () => {
  it("lists each device by a plain name, this one first, with names and addresses encrypted", async () => {
    const { email, password } = await signUp(app);
    const laptop = await signIn(email, password, LAPTOP, "100.64.0.1");
    await signIn(email, password, PHONE, "100.64.0.2");
    const res = await list(laptop);
    expect(res.statusCode).toBe(200);
    const sessions = res.json().sessions as { device: string; ip: string | null; current: boolean; locked: boolean }[];
    // Sign-up's own session, the laptop and the phone.
    expect(sessions).toHaveLength(3);
    expect(sessions[0]).toMatchObject({ device: "Edge on Windows", ip: "100.64.0.1", current: true, locked: false });
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
    expect(sessions.some((s) => s.device === "Chrome on Android phone" && s.ip === "100.64.0.2")).toBe(true);

    const stored = (await db.query("SELECT device_enc, ip_enc FROM sessions WHERE device_enc IS NOT NULL ORDER BY created_at DESC LIMIT 2")).rows;
    for (const r of stored) {
      expect(r.device_enc).not.toMatch(/Chrome|Edge|Android|Windows/);
      expect(r.ip_enc).not.toContain("100.64");
    }
    const audit = await db.query("SELECT 1 FROM audit_events WHERE action = 'session.list'");
    expect(audit.rowCount).toBeGreaterThan(0);
  });

  it("signs out one other device, which can then do nothing", async () => {
    const { email, password } = await signUp(app);
    const laptop = await signIn(email, password, LAPTOP);
    const phone = await signIn(email, password, PHONE);
    const phoneId = (await list(phone)).json().sessions.find((s: { current: boolean }) => s.current).id as string;

    const del = await app.inject({ method: "DELETE", url: `/api/auth/sessions/${phoneId}`, headers: { ...H, cookie: laptop } });
    expect(del.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: phone } })).statusCode).toBe(401);
    expect((await list(laptop)).json().sessions.some((s: { id: string }) => s.id === phoneId)).toBe(false);
    // Twice: already signed out.
    expect((await app.inject({ method: "DELETE", url: `/api/auth/sessions/${phoneId}`, headers: { ...H, cookie: laptop } })).statusCode).toBe(404);
    const audit = await db.query("SELECT metadata FROM audit_events WHERE action = 'session.revoke' AND resource_id = $1", [phoneId]);
    expect(audit.rowCount).toBe(1);
  });

  it("will not sign out this device from the list, or anyone else's", async () => {
    const a = await signUp(app);
    const b = await signUp(app);
    const aId = (await list(a.cookie)).json().sessions[0].id as string;
    expect((await app.inject({ method: "DELETE", url: `/api/auth/sessions/${aId}`, headers: { ...H, cookie: a.cookie } })).json().error).toBe("current_session");
    // Someone else's session: the same answer as one that does not exist.
    expect((await app.inject({ method: "DELETE", url: `/api/auth/sessions/${aId}`, headers: { ...H, cookie: b.cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: a.cookie } })).statusCode).toBe(200);
    // Signed out: nothing to list.
    expect((await app.inject({ method: "GET", url: "/api/auth/sessions" })).statusCode).toBe(401);
  });

  it("signs out every other device at once, keeping this one", async () => {
    const { email, password, cookie } = await signUp(app);
    const others = [await signIn(email, password, PHONE), await signIn(email, password, LAPTOP)];
    const res = await app.inject({ method: "POST", url: "/api/auth/sessions/sign-out-others", headers: { ...H, cookie }, payload: {} });
    expect(res.json()).toEqual({ ok: true, signedOut: 2 });
    for (const c of others) expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: c } })).statusCode).toBe(401);
    expect((await list(cookie)).json().sessions).toHaveLength(1);
  });

  it("shows a device locked by PIN, and leaves out one that has timed out without a PIN", async () => {
    const { email, password, cookie } = await signUp(app);
    const phone = await signIn(email, password, PHONE);
    const idle = (c: string) => db.query("UPDATE sessions SET last_seen_at = now() - interval '30 minutes' WHERE token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [c.split("=")[1]]);
    await idle(phone);
    expect((await list(cookie)).json().sessions).toHaveLength(1);
    expect((await app.inject({ method: "PUT", url: "/api/auth/pin", headers: { ...H, cookie }, payload: { pin: "4827", password } })).statusCode).toBe(200);
    const sessions = (await list(cookie)).json().sessions;
    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toMatchObject({ device: "Chrome on Android phone", locked: true, current: false });
  });
});
