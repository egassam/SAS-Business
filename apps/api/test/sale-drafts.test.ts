import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { deleteOldSaleDrafts } from "../src/routes/sale-drafts.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Sales in progress (owner, 2026-12-20: never lose a sale in progress). Fake data only.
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
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const clientId = (await app.inject({ method: "POST", url: `${base}/clients`, headers: { ...H, cookie }, payload: { name: "Jamie Rivera" } })).json().id as string;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  return { cookie, businessId, clientId, req };
}

const massage = { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false };
const data = { lines: [massage], tipText: "15", note: "Jamie prefers lavender" };

describe("sales in progress", () => {
  it("saves, lists, opens, updates and throws away a sale, encrypted and logged with ids only", async () => {
    const t = await setup();
    const created = await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: t.clientId, totalCents: 10500, data });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const list = (await t.req("GET", "/sale-drafts")).json().drafts;
    expect(list).toEqual([expect.objectContaining({ id, screen: "checkout", clientName: "Jamie Rivera", totalCents: 10500, startedBy: expect.any(String) })]);
    expect((await t.req("GET", `/sale-drafts/${id}`)).json()).toMatchObject({ clientId: t.clientId, totalCents: 10500, data });
    expect((await t.req("PUT", `/sale-drafts/${id}`, { screen: "checkout", clientId: null, totalCents: 9000, data: { lines: [massage] } })).statusCode).toBe(200);
    expect((await t.req("GET", `/sale-drafts/${id}`)).json()).toMatchObject({ clientId: null, totalCents: 9000, data: { lines: [massage] } });

    const row = (await db.query("SELECT data_enc FROM sale_drafts WHERE id = $1", [id])).rows[0];
    expect(row.data_enc).not.toContain("massage");
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'sale_draft.%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["sale_draft.create", "sale_draft.list", "sale_draft.view", "sale_draft.update"]));
    expect(JSON.stringify(audit)).not.toMatch(/Jamie|massage|lavender/);

    expect((await t.req("DELETE", `/sale-drafts/${id}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/sale-drafts/${id}`)).json().message).toContain("gone");
    expect((await t.req("GET", "/sale-drafts")).json().drafts).toEqual([]);
  });

  it("is thrown away when the sale is finished, and after 7 days untouched", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/sale-drafts", { screen: "quick_sale", clientId: null, totalCents: 9000, data: { cart: { "s:x": 1 } } })).json().id;
    const sale = await t.req("POST", "/sales", { draftId: id, lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] });
    expect(sale.statusCode).toBe(201);
    expect((await t.req("GET", `/sale-drafts/${id}`)).statusCode).toBe(404);
    // Finished once only (another phone), and a late save can't bring it back.
    const twice = await t.req("POST", "/sales", { draftId: id, lines: [massage], payments: [{ method: "cash", amountCents: 9000 }] });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().message).toContain("already finished");
    expect((await t.req("POST", "/sale-drafts", { id, screen: "checkout", clientId: null, totalCents: 9000, data: {} })).statusCode).toBe(409);
    // The screen picks the id: sending the same first save twice makes one, not two.
    const mine = crypto.randomUUID();
    for (let i = 0; i < 2; i++) expect((await t.req("POST", "/sale-drafts", { id: mine, screen: "checkout", clientId: null, totalCents: 100, data: { n: i } })).statusCode).toBe(201);
    expect((await t.req("GET", "/sale-drafts")).json().drafts.filter((d: { id: string }) => d.id === mine)).toHaveLength(1);
    await t.req("DELETE", `/sale-drafts/${mine}`);

    const old = (await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: null, totalCents: 0, data: {} })).json().id;
    const fresh = (await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: null, totalCents: 0, data: {} })).json().id;
    await db.query("UPDATE sale_drafts SET updated_at = now() - interval '8 days' WHERE id = $1", [old]);
    expect(await deleteOldSaleDrafts(db)).toBeGreaterThanOrEqual(1);
    expect((await t.req("GET", "/sale-drafts")).json().drafts.map((d: { id: string }) => d.id)).toEqual([fresh]);
  });

  it("is for people who take sales; a client from another business and oversized ones are refused", async () => {
    const t = await setup();
    const other = await setup();
    expect((await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: other.clientId, totalCents: 0, data: {} })).statusCode).toBe(400);
    expect((await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: null, totalCents: 0, data: { big: "x".repeat(210_000) } })).statusCode).toBe(400);
    expect((await t.req("POST", "/sale-drafts", { screen: "nope", clientId: null, totalCents: 0, data: {} })).statusCode).toBe(400);
    const id = (await t.req("POST", "/sale-drafts", { screen: "checkout", clientId: null, totalCents: 0, data: {} })).json().id;
    // Another business can't see it.
    expect((await other.req("GET", `/sale-drafts/${id}`)).statusCode).toBe(404);

    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'bookkeeper', now())", [t.businessId, uid]);
    expect((await t.req("GET", "/sale-drafts", undefined, u.cookie)).statusCode).toBe(403);
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'front_desk', now()) ON CONFLICT (business_id, user_id) DO UPDATE SET role = 'front_desk'", [t.businessId, uid]);
    // A coworker who takes sales picks it up.
    expect((await t.req("GET", `/sale-drafts/${id}`, undefined, u.cookie)).statusCode).toBe(200);
  });
});
