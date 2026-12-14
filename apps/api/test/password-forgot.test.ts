import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, accountMails, lastCode, setupApp, signUp, turnOnTwoStep } from "./helpers.js";

// Forgot password (owner, 2026-12-14). Fake data only.
let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const post = (url: string, payload: object, cookie?: string) => app.inject({ method: "POST", url, headers: { ...H, ...(cookie ? { cookie } : {}) }, payload });
const login = (email: string, password: string, code?: string) => post("/api/auth/login", { email, password, ...(code ? { code, remember: true } : {}) });
const resetLink = (to: string) => [...accountMails].reverse().find((m) => m.to === to && m.kind === "reset")?.link;
const tokenOf = (link: string) => link.split("#")[1]!;

describe("Forgot password", () => {
  it("emails a one-time link; the new password works, everyone is signed out, two-step is still asked, and a notice follows", async () => {
    const { email, password, cookie } = await signUp(app);
    await turnOnTwoStep(app, cookie);
    // A remembered device: normally no code is asked there.
    await login(email, password);
    const remembered = await login(email, password, lastCode(email, "login"));
    const rememberCookie = remembered.cookies.find((c) => c.name !== "sas_session");
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;

    const asked = await post("/api/auth/forgot", { email: email.toUpperCase() });
    expect(asked.statusCode).toBe(200);
    const link = resetLink(email)!;
    expect(link).toMatch(/\/reset-password#[A-Za-z0-9_-]{20,}$/);
    // Only the hash is stored.
    expect((await db.query("SELECT token_hash FROM password_resets WHERE user_id = $1", [id])).rows[0].token_hash).not.toBe(tokenOf(link));

    expect((await post("/api/auth/reset", { token: tokenOf(link), password: "short" })).statusCode).toBe(400);
    const done = await post("/api/auth/reset", { token: tokenOf(link), password: "a brand new password" });
    expect(done.statusCode, done.body).toBe(200);
    // Nobody is signed in by the reset, and the old session ended.
    expect(done.cookies.find((c) => c.name === "sas_session")).toBeUndefined();
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(401);
    // The link works once.
    expect((await post("/api/auth/reset", { token: tokenOf(link), password: "another new password" })).json().error).toBe("reset_link_invalid");
    // Old password refused; new one asks for the two-step code even on the remembered device.
    expect((await login(email, password)).statusCode).toBe(401);
    const again = await app.inject({ method: "POST", url: "/api/auth/login", headers: { ...H, cookie: `${rememberCookie!.name}=${rememberCookie!.value}` }, payload: { email, password: "a brand new password" } });
    expect(again.json().error).toBe("mfa_code_required");
    expect((await login(email, "a brand new password", lastCode(email, "login"))).statusCode).toBe(200);
    // The "changed" notice.
    expect(accountMails.filter((m) => m.to === email && m.kind === "changed")).toHaveLength(1);

    const audit = (await db.query("SELECT action, outcome, metadata::text AS m FROM audit_events WHERE actor_user_id = $1 AND action LIKE 'user.password_reset%' ORDER BY occurred_at", [id])).rows;
    expect(audit.map((a) => `${a.action}:${a.outcome}`)).toEqual(["user.password_reset_requested:success", "user.password_reset:success"]);
    expect(audit.map((a) => a.m).join(" ")).not.toContain(email);
  });

  it("answers the same for an unknown email, sends no email for it, and an expired or replaced link doesn't work", async () => {
    const before = accountMails.length;
    const unknown = await post("/api/auth/forgot", { email: "nobody-here-at-all@example.com" });
    expect(unknown.statusCode).toBe(200);
    expect(accountMails.length).toBe(before);

    const { email } = await signUp(app);
    const known = await post("/api/auth/forgot", { email });
    expect(known.json().message).toBe(unknown.json().message);
    const first = resetLink(email)!;
    // Asking again within a minute sends nothing new.
    await post("/api/auth/forgot", { email });
    expect(resetLink(email)).toBe(first);
    // After an hour it no longer works.
    await db.query("UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE token_hash IS NOT NULL AND used_at IS NULL AND created_at > now() - interval '1 minute'");
    expect((await post("/api/auth/reset", { token: tokenOf(first), password: "a brand new password" })).json().error).toBe("reset_link_invalid");
    // A newer request replaces the older link.
    await db.query("UPDATE password_resets SET created_at = now() - interval '2 minutes' WHERE created_at > now() - interval '1 minute'");
    await post("/api/auth/forgot", { email });
    const second = resetLink(email)!;
    expect(second).not.toBe(first);
    await db.query("UPDATE password_resets SET created_at = now() - interval '2 minutes' WHERE created_at > now() - interval '1 minute'");
    await post("/api/auth/forgot", { email });
    expect((await post("/api/auth/reset", { token: tokenOf(second), password: "a brand new password" })).json().error).toBe("reset_link_invalid");
    expect((await post("/api/auth/reset", { token: tokenOf(resetLink(email)!), password: "a brand new password" })).statusCode).toBe(200);
  });
});
