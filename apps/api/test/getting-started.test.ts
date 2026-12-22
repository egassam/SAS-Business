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
    expect((await massage.req("GET", "")).json().menuOff).toEqual(["memberships", "classes", "check_in", "workouts", "insurance"]);
    expect((await (await make("wellness")).req("GET", "")).json().menuOff).toEqual(["insurance"]);
    expect((await (await make("salon")).req("GET", "")).json().menuOff).toContain("intake");

    expect((await massage.req("PUT", "/modules", { modules: ["scheduling"], menuOff: ["email"] })).statusCode).toBe(200);
    expect((await massage.req("GET", "")).json().menuOff).toEqual(["email"]);
    expect((await massage.req("PUT", "/modules", { modules: ["scheduling", "pos"] })).statusCode).toBe(200);
    expect((await massage.req("GET", "")).json()).toMatchObject({ modules: ["scheduling", "pos"], menuOff: ["email"] });
    expect((await massage.req("PUT", "/modules", { modules: [], menuOff: ["nope"] })).statusCode).toBe(400);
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
