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
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id;
  // A massage practice handles health information; two-step sign-in is turned off here as the owner can do.
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  return { businessId, req, member };
}

const special = {
  kind: "special",
  format: "post",
  theme: "brand",
  fields: { headline: "Massage special", body: "Treat yourself this month.", badge: "20% off", cta: "Book online", contact: "(555) 010-0000", person: "", title: "", qr: false, qrUrl: "" },
};

describe("design studio", () => {
  it("saves, lists, changes and deletes designs, with the wording encrypted", async () => {
    const t = await setup();
    const res = await t.req("POST", "/designs", special);
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect(JSON.stringify((await db.query("SELECT * FROM marketing_designs WHERE id = $1", [id])).rows)).not.toContain("Massage special");
    expect((await t.req("GET", "/designs")).json().designs[0]).toMatchObject({ id, kind: "special", format: "post", fields: { headline: "Massage special", badge: "20% off" } });
    expect((await t.req("PUT", `/designs/${id}`, { ...special, theme: "warm", format: "story" })).statusCode).toBe(200);
    expect((await t.req("GET", `/designs/${id}`)).json()).toMatchObject({ theme: "warm", format: "story" });
    expect((await t.req("DELETE", `/designs/${id}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/designs/${id}`)).statusCode).toBe(404);
    const audit = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'design.%' ORDER BY seq", [t.businessId])).rows.map((r) => r.action);
    expect(audit).toEqual(["design.create", "design.update", "design.delete"]);
  });

  it("checks the wording, makes QR codes, and gives the business details designs start from", async () => {
    const t = await setup();
    const bad = await t.req("POST", "/designs", { ...special, fields: { ...special.fields, qr: true, qrUrl: "my booking page" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/starting with https/);
    expect((await t.req("POST", "/designs", { ...special, format: "billboard" })).statusCode).toBe(400);
    const qr = await t.req("GET", `/marketing/qr?url=${encodeURIComponent("https://nosasbusiness.com/book/healing-hands")}`);
    expect(qr.json().svg).toMatch(/^<svg/);
    expect((await t.req("GET", "/marketing/qr?url=javascript:alert(1)")).statusCode).toBe(400);
    expect((await t.req("GET", "/marketing/profile")).json()).toMatchObject({ name: "Healing Hands", templateId: "massage", bookingPath: null });
  });

  it("is for the owner, admins and managers; others can't see another business's designs", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/designs", special)).json().id;
    for (const role of ["staff", "bookkeeper", "front_desk"]) expect((await t.req("GET", "/designs", undefined, await t.member(role))).statusCode).toBe(403);
    expect((await t.req("GET", "/designs", undefined, await t.member("manager"))).statusCode).toBe(200);
    const other = await setup();
    expect((await other.req("GET", `/designs/${id}`)).statusCode).toBe(404);
  });
});
