import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { screenPattern } from "../src/routes/problems.js";
import { noteService, servicesDown } from "../src/service-health.js";
import { stripeApi } from "../src/stripe.js";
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

async function make(name: string) {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [id]);
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  return { id, cookie, req };
}

describe("report a problem", () => {
  it("goes to the No SAS Business admin encrypted, without ids or phone numbers, and the answer comes back", async () => {
    const t = await make("Fake Spa");
    const admin = await make("Fake Platform");
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [admin.id]);
    // Read-only (trial over) can still ask for help.
    await db.query("UPDATE businesses SET trial_ends_at = now() - interval '10 days' WHERE id = $1", [t.id]);
    const sent = await t.req("POST", "/api/problem-reports", { businessId: t.id, screen: `/clients/${t.id}?x=Jamie`, message: "The Save button does nothing. Call me at 785-555-0100." });
    expect(sent.statusCode, sent.body).toBe(201);
    const row = (await db.query("SELECT * FROM problem_reports WHERE id = $1", [sent.json().id])).rows[0];
    expect(row.screen).toBe("/clients/:id");
    expect(row.message_enc).not.toContain("Save");
    expect((await t.req("POST", "/api/problem-reports", { businessId: t.id, message: "no" })).statusCode).toBe(400);
    expect((await admin.req("POST", "/api/problem-reports", { businessId: t.id, message: "Someone else's business" })).statusCode).toBeGreaterThanOrEqual(403);

    expect((await t.req("GET", "/api/platform/problem-reports")).statusCode).toBe(403);
    expect((await t.req("PUT", `/api/platform/problem-reports/${row.id}`, { answer: "x", done: true })).statusCode).toBe(403);
    expect((await t.req("PUT", "/api/platform/notice", { message: "x" })).statusCode).toBe(403);
    const list = (await admin.req("GET", "/api/platform/problem-reports")).json().reports;
    const r = list.find((x: { id: string }) => x.id === row.id);
    expect(r).toMatchObject({ business: "Fake Spa", role: "owner", state: "open", screen: "/clients/:id" });
    expect(r.message).toContain("The Save button does nothing.");
    expect(r.message).not.toContain("555-0100");
    expect((await admin.req("PUT", `/api/platform/problem-reports/${row.id}`, { answer: "Fixed today.", done: true })).statusCode).toBe(200);
    expect((await t.req("GET", `/api/businesses/${t.id}/problem-reports/mine`)).json().reports).toMatchObject([{ answer: "Fixed today.", state: "done" }]);
    const audit = JSON.stringify((await db.query("SELECT action, metadata FROM audit_events WHERE action LIKE 'problem.%' OR action LIKE 'platform.problem%'")).rows);
    expect(audit).toContain("problem.answer");
    expect(audit).not.toMatch(/Save|Fixed/);
  });

  it("takes everything that could point to a client out of a screen's path", () => {
    expect(screenPattern("/")).toBe("/");
    expect(screenPattern("/accounting/books/bank")).toBe("/accounting/books/bank");
    expect(screenPattern("/schedule/2027-12-10")).toBe("/schedule/:id");
    expect(screenPattern("/x/Jamie%20Rivera#tok")).toBe("/x/:id");
    expect(screenPattern("/visit/abcdefabcdefabcdefab")).toBe("/visit/:id");
  });
});

describe("a notice when a service is down", () => {
  it("shows after three failures in a row, only where it matters, and goes away when it works", async () => {
    const t = await make("Fake Cards Spa");
    const other = await make("Fake Cash Spa");
    await db.query("UPDATE businesses SET stripe_secret_enc = 'x', smtp_host = '127.0.0.1' WHERE id = $1", [t.id]);
    for (let i = 0; i < 2; i++) await noteService(db, "cards", null, false);
    expect(await servicesDown(db, t.id)).toEqual([]);
    await noteService(db, "cards", null, false);
    for (let i = 0; i < 3; i++) await noteService(db, "email", t.id, false);
    expect((await t.req("GET", `/api/businesses/${t.id}/service-status`)).json()).toMatchObject({ down: [{ service: "cards" }, { service: "email" }], notice: null });
    expect((await other.req("GET", `/api/businesses/${other.id}/service-status`)).json().down).toEqual([]);
    expect((await other.req("GET", `/api/businesses/${t.id}/service-status`)).statusCode).toBeGreaterThanOrEqual(403);
    await noteService(db, "cards", null, true);
    await noteService(db, "email", t.id, true);
    expect(await servicesDown(db, t.id)).toEqual([]);
  });

  it("counts no answer or an error on Stripe's side, not a refused card or key", async () => {
    const seen: boolean[] = [];
    const api = (f: typeof fetch) => stripeApi("http://stripe.test", f, (ok) => seen.push(ok));
    await expect(api(async () => { throw new TypeError("fetch failed"); }).checkKey("k")).rejects.toThrow();
    await expect(api(async () => new Response("{}", { status: 503 })).checkKey("k")).rejects.toThrow();
    await expect(api(async () => new Response("{}", { status: 402 })).checkKey("k")).rejects.toThrow();
    await api(async () => new Response("{}", { status: 200 })).checkKey("k");
    expect(seen).toEqual([false, false, true, true]);
  });

  it("the admin's notice reaches every business until it's taken down", async () => {
    const t = await make("Fake Notice Spa");
    const admin = await make("Fake Platform Two");
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [admin.id]);
    const notice = async () => (await t.req("GET", `/api/businesses/${t.id}/service-status`)).json().notice;
    await admin.req("PUT", "/api/platform/notice", { message: "Texts are late today." });
    await admin.req("PUT", "/api/platform/notice", { message: "Texts are still late." });
    expect(await notice()).toBe("Texts are still late.");
    await admin.req("PUT", "/api/platform/notice", { message: null });
    expect(await notice()).toBeNull();
  });
});
