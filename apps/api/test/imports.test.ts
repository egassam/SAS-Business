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

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plus = (n: number) => new Date(Date.parse(`${today()}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, id, role]);
    return { cookie: u.cookie, id };
  };
  return { businessId, me, req, member, cookie };
}

describe("one-button import", () => {
  it("clients: new ones added, ones already here only get missing details, never overwritten", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "555-010-0000" })).json().id;
    const r = await t.req("POST", "/clients/import", {
      clients: [
        { name: "jamie rivera", phone: "555-999-9999", email: "jamie@example.com", birthday: "03-14" },
        { name: "Morgan Lee", phone: "", email: "", birthday: null },
      ],
    });
    expect(r.json()).toMatchObject({ created: [{ name: "Morgan Lee" }], skipped: ["jamie rivera"], matched: [{ id, name: "jamie rivera" }], filled: 1 });
    const c = (await t.req("GET", `/clients/${id}`)).json();
    expect(c).toMatchObject({ phone: "555-010-0000", email: "jamie@example.com" });
    const audit = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'client.import'", [t.businessId]);
    expect(audit.rows[0].metadata).toEqual({ created: 1, skipped: 1, filled: 1, forOther: false });
    expect(JSON.stringify(audit.rows)).not.toContain("Morgan");
  });

  it("is for the owner and admins; bookkeepers import expenses only; staff and front desk can't", async () => {
    const t = await setup();
    const admin = await t.member("admin");
    const staff = await t.member("staff");
    const books = await t.member("bookkeeper");
    const front = await t.member("front_desk");
    const services = { services: [{ name: "Hot Stone", durationMinutes: 90, priceCents: 12000 }] };
    const expenses = { expenses: [{ date: today(), amountCents: 500, vendor: "Coffee", category: "meals", method: "card" }] };
    expect((await t.req("POST", "/import/services", services, admin.cookie)).statusCode).toBe(200);
    for (const who of [staff, books, front]) expect((await t.req("POST", "/import/services", services, who.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", "/import/expenses", expenses, books.cookie)).statusCode).toBe(200);
    expect((await t.req("POST", "/import/expenses", expenses, staff.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", "/clients/import", { clients: [{ name: "X" }] }, staff.cookie)).statusCode).toBe(403);
  });

  it("services and products: adds new, fills a missing price, skips the rest", async () => {
    const t = await setup();
    await t.req("POST", "/services", { name: "Swedish Massage", durationMinutes: 60 });
    const r = (await t.req("POST", "/import/services", { services: [{ name: "swedish massage", durationMinutes: 60, priceCents: 8500 }, { name: "Hot Stone", durationMinutes: 90, priceCents: 12000 }] })).json();
    expect(r).toEqual({ created: 1, filled: 1, skipped: 0 });
    const list = (await t.req("GET", "/services")).json().services as Array<{ name: string; priceCents: number; durationMinutes: number }>;
    expect(list.find((s) => s.name === "Swedish Massage")!.priceCents).toBe(8500);
    expect(list.find((s) => s.name === "Hot Stone")).toMatchObject({ durationMinutes: 90, priceCents: 12000 });
    // Again: nothing new.
    expect((await t.req("POST", "/import/services", { services: [{ name: "Hot Stone", durationMinutes: 60, priceCents: 9900 }] })).json()).toEqual({ created: 0, filled: 0, skipped: 1 });
    expect((await t.req("POST", "/import/products", { products: [{ name: "Lavender Oil", priceCents: 1800 }, { name: "lavender oil", priceCents: 1 }] })).json()).toEqual({ created: 1, filled: 0, skipped: 1 });
  });

  it("packages: one each, worth what's left, not twice", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
    const body = { packages: [{ clientId: id, name: "5 Massages", sessionsLeft: 3, valueLeftCents: 24000 }] };
    expect((await t.req("POST", "/import/packages", body)).json()).toEqual({ created: 1, skipped: 0 });
    expect((await t.req("POST", "/import/packages", body)).json()).toEqual({ created: 0, skipped: 1 });
    const pk = (await t.req("GET", `/clients/${id}/packages`)).json().packages;
    expect(pk).toHaveLength(1);
    expect(pk[0]).toMatchObject({ name: "5 Massages", sessionsLeft: 3 });
  });

  it("gift certificates: their own codes work at checkout, and their money isn't counted as income again", async () => {
    const t = await setup();
    await t.req("PUT", "/accounting-basis", { basis: "cash" });
    const r = await t.req("POST", "/import/gifts", {
      gifts: [
        { code: "GC-1001", balanceCents: 6000, recipient: "Avery Stone", from: "Jamie Rivera", purchasedOn: "2026-01-05", expiresOn: null },
        { code: "x", balanceCents: 100, recipient: "Nobody" },
      ],
    });
    expect(r.json()).toEqual({ created: 1, skipped: 0, unreadable: ["x"] });
    expect((await t.req("POST", "/import/gifts", { gifts: [{ code: "gc 1001", balanceCents: 6000, recipient: "Avery Stone" }] })).json()).toMatchObject({ created: 0, skipped: 1 });
    // Another business can bring over its own GC-1001; each finds only its own.
    const other = await setup();
    expect((await other.req("POST", "/import/gifts", { gifts: [{ code: "GC-1001", balanceCents: 2500, recipient: "Sam Park" }] })).json()).toMatchObject({ created: 1, skipped: 0 });
    expect((await other.req("GET", "/gift-certificates/lookup?code=GC-1001")).json()).toMatchObject({ balanceCents: 2500, recipientName: "Sam Park" });
    const look = (await t.req("GET", "/gift-certificates/lookup?code=gc-1001")).json();
    expect(look).toMatchObject({ balanceCents: 6000, recipientName: "Avery Stone" });
    const massage = (await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
    const sale = await t.req("POST", "/sales", { lines: [{ kind: "service", name: "60-minute massage", unitCents: 5000, quantity: 1, taxable: false, serviceId: massage }], payments: [{ method: "gift", amountCents: 5000, giftCode: "GC-1001" }] });
    expect(sale.statusCode).toBe(201);
    expect((await t.req("GET", "/gift-certificates/lookup?code=GC1001")).json().balanceCents).toBe(1000);
    // Cash basis: the certificate was counted where it was sold; the visit paid with it isn't income again.
    const doc = (await t.req("GET", `/reports/profit-loss?from=2026-01-01&to=${today()}`)).json();
    const rows = doc.tables.find((x: { caption: string }) => x.caption === "Income").rows as Array<{ cells: [string, number] }>;
    const cell = (label: string) => rows.find((x) => x.cells[0] === label)?.cells[1] ?? 0;
    expect(cell("Gift certificates sold")).toBe(0);
    expect(cell("Total income")).toBe(0);
  });

  it("expenses: a bank file imported twice adds each expense once", async () => {
    const t = await setup();
    const e = (amountCents: number, vendor: string) => ({ date: today(), amountCents, vendor, category: "supplies", method: "card" });
    const body = { expenses: [e(500, "Coffee"), e(500, "Coffee"), e(8410, "Massage Warehouse")] };
    expect((await t.req("POST", "/import/expenses", body)).json()).toEqual({ created: 3, skipped: 0 });
    expect((await t.req("POST", "/import/expenses", body)).json()).toEqual({ created: 0, skipped: 3 });
    expect((await t.req("GET", `/expenses?from=${today()}&to=${today()}`)).json().totalCents).toBe(500 + 500 + 8410);
  });

  it("appointments by name: booked with the provider in the file, as that provider's client; the owner sees Busy", async () => {
    const t = await setup();
    const chiro = await t.member("staff");
    for (const who of [t.me, chiro.id]) await t.req("PUT", `/staff/${who}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
    await t.req("POST", "/services", { name: "Deep Tissue", durationMinutes: 60 });
    const res = (
      await t.req("POST", "/appointments/import-named", {
        items: [
          { clientName: "Jamie Rivera", staffUserId: t.me, serviceName: "deep tissue", date: plus(3), startMinute: 600, durationMinutes: 60 },
          { clientName: "Morgan Lee", staffUserId: chiro.id, date: plus(3), startMinute: 600, durationMinutes: 60 },
          { clientName: "Jamie Rivera", staffUserId: t.me, date: plus(3), startMinute: 630, durationMinutes: 60 },
        ],
      })
    ).json();
    expect(res.newClients).toBe(2);
    expect(res.results.map((r: { ok: boolean; error?: string }) => r.ok || r.error)).toEqual([true, true, "conflict"]);
    // Morgan is the chiropractor's client, not the owner's.
    const mine = (await t.req("GET", "/clients")).json().clients.map((c: { name: string }) => c.name);
    expect(mine).toEqual(["Jamie Rivera"]);
    const theirs = (await t.req("GET", "/clients", undefined, chiro.cookie)).json().clients.map((c: { name: string }) => c.name);
    expect(theirs).toEqual(["Morgan Lee"]);
    const day = (await t.req("GET", `/appointments?from=${plus(3)}&to=${plus(3)}`)).json();
    expect(JSON.stringify(day)).not.toContain("Morgan");
  });
});
