import { readFileSync } from "node:fs";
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

async function make(templateId: string) {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Studio", templateId, timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [id]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  return { id, cookie, req: as(cookie), as };
}

describe("menu parts on and off", () => {
  it("starts by business type, saves with the tools, and leaves them alone when not sent", async () => {
    const massage = await make("massage");
    expect((await massage.req("GET", "")).json().menuOff).toEqual(["memberships", "classes", "check_in", "workouts", "training", "levels", "lessons", "beauty", "job_addresses", "estimates", "insurance"]);
    expect((await (await make("wellness")).req("GET", "")).json().menuOff).toEqual(["levels", "lessons", "beauty", "job_addresses", "estimates", "insurance"]);
    expect((await (await make("salon")).req("GET", "")).json().menuOff).toContain("intake");

    expect((await massage.req("PUT", "/modules", { modules: ["scheduling"], menuOff: ["email"] })).statusCode).toBe(200);
    expect((await massage.req("GET", "")).json().menuOff).toEqual(["email"]);
    expect((await massage.req("PUT", "/modules", { modules: ["scheduling", "pos"] })).statusCode).toBe(200);
    expect((await massage.req("GET", "")).json()).toMatchObject({ modules: ["scheduling", "pos"], menuOff: ["email"] });
    expect((await massage.req("PUT", "/modules", { modules: [], menuOff: ["nope"] })).statusCode).toBe(400);
  });
});

describe("parts by kind of business (owner, 2026-12-24)", () => {
  const off = async (t: Awaited<ReturnType<typeof make>>) => (await t.req("GET", "")).json().menuOff as string[];
  const forms = async (t: Awaited<ReturnType<typeof make>>, clientId: string) => (await t.req("GET", `/clients/${clientId}/intake`)).json().needed as string[];
  const book = async (t: Awaited<ReturnType<typeof make>>, clientId: string, service: object, date: string) => {
    const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).json().user.id;
    const serviceId = (await t.req("POST", "/services", { durationMinutes: 60, priceCents: 5000, ...service })).json().id;
    const r = await t.req("POST", "/appointments", { staffUserId: ownerId, clientId, serviceId, date, startMinute: 0, durationMinutes: 60, recurrence: null, allowOutsideHours: true, allowOverlap: true });
    expect(r.statusCode, r.body).toBe(201);
  };
  const dayAt = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  const flags = async (t: Awaited<ReturnType<typeof make>>, date: string) => (await t.req("GET", `/appointments?from=${date}&to=${date}`)).json().visits.map((v: { formsNeeded: boolean }) => v.formsNeeded);

  it("asks a salon's clients for no health forms or notes; training forms still come with a training visit", async () => {
    const salon = await make("salon");
    const c = (await salon.req("POST", "/clients", { name: "Fake Person" })).json().id as string;
    await book(salon, c, { name: "Haircut" }, dayAt(2));
    expect(await forms(salon, c)).toEqual([]);
    expect(await flags(salon, dayAt(2))).toEqual([false]);
    await book(salon, c, { name: "Personal training session" }, dayAt(3));
    expect(await forms(salon, c)).toEqual(["training", "training_consent"]);
    expect(await flags(salon, dayAt(3))).toEqual([true]);
    // Turned on, the salon asks for them like a massage practice does.
    await salon.req("PUT", "/modules", { modules: ["scheduling"], menuOff: [] });
    expect(await forms(salon, c)).toEqual(["health_history", "training", "consent", "training_consent"]);
    expect(await flags(salon, dayAt(2))).toEqual([true]);
  });

  it("brings the health parts back when HIPAA is set to Yes, once", async () => {
    const salon = await make("salon");
    expect(await off(salon)).toEqual(expect.arrayContaining(["intake", "soap", "statements"]));
    expect((await salon.req("PUT", "/hipaa", { hipaa: true })).statusCode).toBe(200);
    expect(await off(salon)).toEqual(["memberships", "classes", "check_in", "workouts", "training", "levels", "lessons", "beauty", "job_addresses", "estimates", "insurance"]);
    await salon.req("PUT", "/modules", { modules: ["scheduling"], menuOff: ["soap"] });
    await salon.req("PUT", "/hipaa", { hipaa: true });
    expect(await off(salon)).toEqual(["soap"]);
  });

  it("a health provider joining turns the health parts on; saving their role again leaves the owner's choice alone", async () => {
    const salon = await make("salon");
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,'staff','hair_stylist')", [salon.id, userId]);
    const change = async (specialty: string) => {
      expect((await salon.req("PUT", `/team/members/${userId}`, { role: "staff", specialty })).statusCode).toBe(200);
      await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [salon.id]);
    };
    await change("personal_training");
    expect(await off(salon)).not.toContain("training");
    expect(await off(salon)).toContain("intake");
    await change("massage");
    for (const part of ["intake", "soap", "statements"]) expect(await off(salon)).not.toContain(part);
    await salon.req("PUT", "/modules", { modules: ["scheduling"], menuOff: ["soap"] });
    await change("massage");
    expect(await off(salon)).toEqual(["soap"]);
  });

  it("migration 157 hides only what isn't used", async () => {
    const sql = readFileSync(new URL("../migrations/157_parts_by_business_type.sql", import.meta.url), "utf8");
    const [massage, shop, salonWithForms, gymless, gym] = [await make("massage"), await make("retail"), await make("salon"), await make("salon"), await make("wellness")];
    // As they were before: only the old parts could be off.
    const before = { memberships: ["memberships", "classes", "check_in", "workouts"], none: [] as string[] };
    const set = (id: string, list: string[], health: boolean) => db.query("UPDATE businesses SET menu_off = $2, healthcare = $3, hipaa = $3 WHERE id = $1", [id, list, health]);
    await set(massage.id, [...before.memberships, "intake", "insurance"], true);
    await set(shop.id, [...before.memberships, "intake", "insurance"], false);
    await set(salonWithForms.id, [...before.memberships, "intake"], false);
    await set(gymless.id, before.memberships, false);
    await set(gym.id, ["insurance"], true);
    const c = (await salonWithForms.req("POST", "/clients", { name: "Fake Person" })).json().id as string;
    await db.query("INSERT INTO intake_forms (business_id, client_id, kind, content_enc, signature_enc, signed_date, mode) VALUES ($1,$2,'consent','x','x',$3,'in_person')", [salonWithForms.id, c, dayAt(0)]);
    await gymless.req("POST", "/services", { name: "Personal training session", durationMinutes: 60, priceCents: 5000 });
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      const get = async (id: string) => ((await client.query("SELECT menu_off FROM businesses WHERE id = $1", [id])).rows[0].menu_off as string[]).slice().sort();
      const gymParts = ["memberships", "classes", "check_in", "workouts"];
      expect(await get(massage.id)).toEqual([...gymParts, "insurance", "training"].sort());
      expect(await get(shop.id)).toEqual([...gymParts, "insurance", "intake", "soap", "statements", "training"].sort());
      // Signed forms: still asked for.
      expect(await get(salonWithForms.id)).toEqual([...gymParts, "soap", "statements", "training"].sort());
      // A training service: the box stays.
      expect(await get(gymless.id)).toEqual([...gymParts, "intake", "soap", "statements"].sort());
      expect(await get(gym.id)).toEqual(["insurance"]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("getting started", () => {
  it("ticks steps off from what's there, lets the owner skip and hide, and is the owner's only", async () => {
    const t = await make("massage");
    const done = async () => (await t.req("GET", "/getting-started")).json().steps.filter((s: { done: boolean }) => s.done).map((s: { id: string }) => s.id);
    // The built-in services have no price yet, so they don't count as set up.
    expect((await t.req("GET", "/getting-started")).json().steps.map((s: { id: string }) => s.id)).toEqual(["services", "hours", "email", "booking", "cards", "clients", "team"]);
    expect(await done()).toEqual([]);
    await db.query("UPDATE services SET price_cents = 9000 WHERE business_id = $1", [t.id]);
    await t.req("POST", "/clients", { name: "Fake Person" });
    expect(await done()).toEqual(["services", "clients"]);

    expect((await t.req("PUT", "/getting-started", { skip: { id: "team", on: true } })).json().steps.at(-1)).toEqual({ id: "team", done: false, skipped: true });
    await t.req("PUT", "/getting-started", { skip: { id: "team", on: true } });
    expect((await db.query("SELECT setup_skipped FROM businesses WHERE id = $1", [t.id])).rows[0].setup_skipped).toEqual(["team"]);
    expect((await t.req("PUT", "/getting-started", { skip: { id: "team", on: false }, hidden: true })).json()).toMatchObject({ hidden: true });
    expect((await t.req("GET", "/getting-started")).json().steps.at(-1).skipped).toBe(false);

    // Tools that are off take their steps with them.
    await t.req("PUT", "/modules", { modules: ["accounting"] });
    expect((await t.req("GET", "/getting-started")).json().steps.map((s: { id: string }) => s.id)).toEqual(["clients", "team"]);

    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'admin')", [t.id, staffId]);
    expect((await t.as(staff.cookie)("GET", "/getting-started")).statusCode).toBe(403);
    expect((await t.as(staff.cookie)("PUT", "/getting-started", { hidden: false })).statusCode).toBe(403);
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE business_id = $1 AND action = 'business.setup_update'", [t.id])).rows[0].n).toBe(3);
  });
});

describe("your to-do", () => {
  it("is the No SAS Business admin's only; hand-ticked steps save, checked ones tick themselves", async () => {
    const t = await make("massage");
    const call = (method: "GET" | "PUT", url: string, payload?: object) => app.inject({ method, url: `/api/platform${url}`, headers: { ...H, cookie: t.cookie }, ...(payload ? { payload } : {}) });
    await db.query("UPDATE businesses SET plan_status = 'none' WHERE id = $1", [t.id]);
    expect((await call("GET", "/todos")).statusCode).toBe(403);
    expect((await call("PUT", "/todos/lawyer", { done: true })).statusCode).toBe(403);
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [t.id]);
    const of = (r: { json: () => { todos: Array<{ id: string; done: boolean }> } }, id: string) => r.json().todos.find((x) => x.id === id)!.done;
    const list = await call("GET", "/todos");
    expect(of(list, "lawyer")).toBe(false);
    expect(of(list, "stripe_live")).toBe(false);
    expect(of(await call("PUT", "/todos/lawyer", { done: true }), "lawyer")).toBe(true);
    expect(of(await call("PUT", "/todos/lawyer", { done: false }), "lawyer")).toBe(false);
    expect((await call("PUT", "/todos/stripe_live", { done: true })).statusCode).toBe(400);
    expect((await call("PUT", "/todos/unknown", { done: true })).statusCode).toBe(404);
  });
});
