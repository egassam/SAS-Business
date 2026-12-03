import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { resetPassword } from "../src/password-reset.js";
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

const login = (email: string, password: string) => app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email, password } });

describe("Password reset on the app's computer", () => {
  it("sets the new password, signs the account out and clears a lockout", async () => {
    const { email, password, cookie } = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
    await db.query("UPDATE users SET failed_logins = 5, locked_until = now() + interval '15 minutes' WHERE id = $1", [id]);

    expect(await resetPassword(db, crypto, "  " + email.toUpperCase(), "a brand new password")).toEqual({ ok: true });
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(401);
    expect((await login(email, password)).statusCode).toBe(401);
    expect((await login(email, "a brand new password")).statusCode).toBe(200);

    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE action = 'user.password_reset' AND resource_id = $1", [id])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].metadata)).not.toContain(email);
  });

  it("refuses a short password or an unknown email", async () => {
    const { email } = await signUp(app);
    expect(await resetPassword(db, crypto, email, "short")).toEqual({ problem: "Use at least 12 characters." });
    expect(await resetPassword(db, crypto, "nobody-here@example.com", "a brand new password")).toEqual({ problem: "No account uses that email." });
  });
});
