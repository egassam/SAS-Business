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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, uid, role]);
    return u.cookie;
  };
  const service = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 7000 })).json().id;
  const tenPack = (await req("POST", "/package-types", { name: "10-pack", sessions: 10, priceCents: 60000, serviceIds: [service] })).json().id;
  const client = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
  return { businessId, req, member, service, tenPack, client };
}

describe("a client's own prices", () => {
  it("are saved for services and packages, listed with the usual price, and replaced as a whole", async () => {
    const t = await setup();
    let r = (await t.req("GET", `/clients/${t.client}/prices`)).json();
    expect(r.canChange).toBe(true);
    expect(r.items.map((i: { name: string; priceCents: number | null }) => [i.name, i.priceCents])).toEqual([["60-minute massage", null], ["10-pack", null]]);
    expect((await t.req("PUT", `/clients/${t.client}/prices`, { prices: [{ kind: "service", itemId: t.service, priceCents: 5500 }, { kind: "package", itemId: t.tenPack, priceCents: 50000 }] })).statusCode).toBe(200);
    r = (await t.req("GET", `/clients/${t.client}/prices`)).json();
    expect(r.items).toEqual([
      { kind: "service", itemId: t.service, name: "60-minute massage", standardCents: 7000, priceCents: 5500 },
      { kind: "package", itemId: t.tenPack, name: "10-pack", standardCents: 60000, priceCents: 50000 },
    ]);
    // Saving the list again replaces it.
    await t.req("PUT", `/clients/${t.client}/prices`, { prices: [{ kind: "package", itemId: t.tenPack, priceCents: 52000 }] });
    r = (await t.req("GET", `/clients/${t.client}/prices`)).json();
    expect(r.items.map((i: { priceCents: number | null }) => i.priceCents)).toEqual([null, 52000]);
    const audit = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'client.prices%'", [t.businessId])).rows.map((a) => a.action);
    expect(audit).toContain("client.prices_update");
  });

  it("refuses other businesses' items and clients, and only lets the owner, admins and managers set them", async () => {
    const t = await setup();
    const other = await setup();
    expect((await t.req("PUT", `/clients/${t.client}/prices`, { prices: [{ kind: "service", itemId: other.service, priceCents: 100 }] })).statusCode).toBe(400);
    expect((await t.req("GET", `/clients/${other.client}/prices`)).statusCode).toBe(404);
    expect((await t.req("PUT", `/clients/${t.client}/prices`, { prices: [{ kind: "service", itemId: t.service, priceCents: -5 }] })).statusCode).toBe(400);
    const desk = await t.member("front_desk");
    const read = await t.req("GET", `/clients/${t.client}/prices`, undefined, desk);
    expect(read.statusCode).toBe(200);
    expect(read.json().canChange).toBe(false);
    expect((await t.req("PUT", `/clients/${t.client}/prices`, { prices: [] }, desk)).statusCode).toBe(403);
    expect((await t.req("GET", `/clients/${t.client}/prices`, undefined, await t.member("bookkeeper"))).statusCode).toBe(403);
  });
});
