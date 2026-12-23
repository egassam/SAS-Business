import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { mailSettings } from "../src/email.js";
import { H, setupApp, signUp, turnOnTwoStep } from "./helpers.js";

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

const req = (cookie: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });

const count = async (table: string, businessId: string) => (await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table} WHERE business_id = $1`, [businessId])).rows[0]!.n;

describe("practice business", () => {
  it("is made by the admin with fake data, takes tester owners, never reaches outside, and resets", async () => {
    // The admin: owner of the never-billed business.
    const admin = await signUp(app);
    await turnOnTwoStep(app, admin.cookie);
    const as = req(admin.cookie);
    const own = (await as("POST", "/api/businesses", { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago", state: "KS" })).json().id as string;
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [own]);
    await db.query("UPDATE businesses SET plan_status = 'none' WHERE plan_status = 'practice'");

    // Nobody else sees or makes it.
    const stranger = await signUp(app);
    expect((await req(stranger.cookie)("GET", "/api/practice-business")).statusCode).toBe(404);
    expect((await req(stranger.cookie)("POST", "/api/practice-business")).statusCode).toBe(404);

    expect((await as("GET", "/api/practice-business")).json().practice).toBeNull();
    const made = await as("POST", "/api/practice-business");
    expect(made.statusCode).toBe(201);
    expect(made.json().missed).toEqual([]);
    const id = made.json().id as string;
    expect((await as("POST", "/api/practice-business")).json().error).toBe("practice_exists");
    expect((await as("GET", "/api/practice-business")).json().practice).toMatchObject({ id, member: true, people: 1 });

    const biz = (await as("GET", `/api/businesses/${id}`)).json();
    expect(biz).toMatchObject({ name: "Practice business", templateId: "massage", state: "KS", plan: { status: "practice", readOnly: false } });

    // Fake data, in the books; the admin's own business is untouched.
    expect(await count("clients", id)).toBe(6);
    expect(await count("sales", id)).toBe(7);
    expect(await count("expenses", id)).toBeGreaterThanOrEqual(9);
    expect(await count("bills", id)).toBe(3);
    expect(await count("payroll_people", id)).toBe(3);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM clients WHERE business_id = $1 AND NOT share_all", [id])).rows[0].n).toBe(0);
    for (const t of ["clients", "sales", "expenses", "bills", "payroll_people"]) expect(await count(t, own)).toBe(0);
    const check = (await as("GET", `/api/businesses/${id}/ledger/check?from=2026-01-01&to=2027-12-31`)).json();
    expect(check.ok, JSON.stringify(check)).toBe(true);

    // Training: four appointment types, sample appointments with the fake clients, and time to answer videos.
    const training = (await db.query("SELECT id FROM services WHERE business_id = $1 AND name LIKE '%training%'", [id])).rows.map((r) => r.id as string);
    expect(training).toHaveLength(4);
    const booked = async () => (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM appointments WHERE business_id = $1 AND service_id = ANY($2)", [id, training])).rows[0]!.n;
    expect(await booked()).toBe(6);
    expect(await count("staff_video_times", id)).toBe(2);
    expect(await count("fitness_trainers", id)).toBe(5);
    expect(await count("fitness_exercises", id)).toBeGreaterThan(10);
    // Added again, only what's missing goes in, and nothing else is touched.
    expect((await as("POST", `/api/businesses/${id}/practice/training`)).json()).toEqual({ missed: [], appointments: 0 });
    await db.query("DELETE FROM appointments WHERE business_id = $1 AND service_id = ANY($2)", [id, training]);
    expect((await as("POST", `/api/businesses/${id}/practice/training`)).json()).toEqual({ missed: [], appointments: 6 });
    expect(await booked()).toBe(6);
    expect([await count("clients", id), await count("sales", id), await count("staff_video_times", id)]).toEqual([6, 7, 2]);
    expect((await as("POST", `/api/businesses/${own}/practice/training`)).json().error).toBe("not_practice");
    expect((await db.query("SELECT 1 FROM services WHERE business_id = $1 AND name LIKE '%training%'", [own])).rowCount).toBe(0);

    // Testers are invited as owners (only here), and don't become the platform admin.
    expect((await as("POST", `/api/businesses/${own}/team/invites`, { email: "tester@example.com", role: "owner" })).statusCode).toBe(400);
    const tester = await signUp(app);
    const invite = await as("POST", `/api/businesses/${id}/team/invites`, { name: "Pat Tester", email: tester.email, role: "owner" });
    expect(invite.statusCode).toBe(201);
    const t = req(tester.cookie);
    expect((await t("POST", "/api/team/invite/accept", { token: invite.json().token })).json()).toMatchObject({ ok: true, businessId: id });
    await turnOnTwoStep(app, tester.cookie);
    expect((await t("GET", `/api/businesses/${id}`)).json().role).toBe("owner");
    expect((await t("GET", `/api/businesses/${id}/payroll`)).statusCode).toBe(200);
    expect((await t("GET", "/api/practice-business")).statusCode).toBe(404);
    expect((await t("GET", "/api/auth/me")).json().platformAdmin).toBe(false);
    expect((await t("GET", `/api/businesses/${own}`)).statusCode).toBe(404);

    // Nothing reaches outside the app.
    const blocked = [
      ["PUT", "/email/settings", { host: "smtp.example.com", port: 587, secure: false, user: "u", pass: "p", fromName: "X", fromAddress: "x@example.com" }],
      ["POST", "/email/test", { to: "x@example.com" }],
      ["PUT", "/stripe", { publishableKey: "pk_test_x", secretKey: "sk_test_x" }],
      ["POST", "/bank/link/start", { start: "2026-01-01" }],
      ["POST", "/social/connect", {}],
      ["PUT", "/door-settings", {}],
      ["POST", "/calendar-sync/links", {}],
      ["POST", "/subscription/checkout", {}],
    ] as const;
    for (const [method, path, body] of blocked) {
      const res = await t(method, `/api/businesses/${id}${path}`, body);
      expect(res.statusCode, path).toBe(403);
      expect(res.json().error, path).toBe("practice");
    }
    await db.query("UPDATE businesses SET smtp_host = 'smtp.example.com', smtp_port = 587, email_from_address = 'x@example.com' WHERE id = $1", [id]);
    expect(await mailSettings(db, crypto, id)).toBeNull();
    expect((await t("POST", `/api/businesses/${id}/team/invites`, { email: "someone@example.com", role: "owner", emailTo: { base: "https://app.example.com" } })).json().error).toBe("no_mailbox");

    // Reset: only in the practice business, by an owner; everyone stays, the old one is gone, fresh fake data.
    expect((await as("POST", `/api/businesses/${own}/practice/reset`)).json().error).toBe("not_practice");
    await t("POST", `/api/businesses/${id}/expenses`, { date: "2026-12-01", category: "other", amountCents: 999, method: "cash" });
    const reset = await t("POST", `/api/businesses/${id}/practice/reset`);
    expect(reset.statusCode, reset.body).toBe(201);
    expect(reset.json().missed).toEqual([]);
    const fresh = reset.json().id as string;
    expect(fresh).not.toBe(id);
    expect((await db.query("SELECT 1 FROM businesses WHERE id = $1", [id])).rowCount).toBe(0);
    const members = (await db.query("SELECT user_id, role FROM memberships WHERE business_id = $1", [fresh])).rows;
    expect(members).toHaveLength(2);
    expect(members.every((m) => m.role === "owner")).toBe(true);
    expect(await count("clients", fresh)).toBe(6);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM expenses WHERE business_id = $1 AND amount_cents = 999", [fresh])).rows[0].n).toBe(0);
    expect((await as("GET", "/api/practice-business")).json().practice).toMatchObject({ id: fresh, member: true, people: 2 });
    // The unused invitation moved with it.
    expect((await db.query("SELECT COUNT(*)::int AS n FROM team_invitations WHERE business_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL", [fresh])).rows[0].n).toBe(1);
    // The admin's own business is still there.
    expect((await as("GET", `/api/businesses/${own}`)).statusCode).toBe(200);

    // Activity log: ids only.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = ANY($1) AND action LIKE 'practice.%' ORDER BY occurred_at", [[id, fresh]])).rows;
    expect(audit.map((a) => a.action)).toEqual(["practice.create", "practice.training", "practice.seed", "practice.training", "practice.training", "practice.reset", "practice.training", "practice.seed"]);
    expect(JSON.stringify(audit)).not.toMatch(/Avery|Riley|example\.com/);
  });
});
