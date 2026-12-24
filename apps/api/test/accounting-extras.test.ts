import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { postDueRepeats } from "../src/routes/accounting-extras.js";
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
const monthsAgo = (n: number, day: number) => {
  const [y, m] = today().split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return `${d.toISOString().slice(0, 8)}${String(day).padStart(2, "0")}`;
};

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const expenses = async (from = monthsAgo(12, 1), to = today()) => (await req("GET", `/expenses?from=${from}&to=${to}`)).json();
  return { businessId, req, member, expenses };
}

const rent = { frequency: "monthly", category: "rent", amountCents: 120000, method: "bank", vendor: "Main St Properties", note: "" };

describe("repeating expenses", () => {
  it("adds each month's rent up to today, once, and keeps removed ones removed", async () => {
    const t = await setup();
    const res = await t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(2, 1) });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ added: 3, summary: "Every month on the 1st" });
    let list = await t.expenses();
    expect(list.expenses.map((e: { date: string }) => e.date).sort()).toEqual([monthsAgo(2, 1), monthsAgo(1, 1), monthsAgo(0, 1)]);
    expect(list.expenses.every((e: { repeating: boolean; vendor: string; amountCents: number }) => e.repeating && e.vendor === "Main St Properties" && e.amountCents === 120000)).toBe(true);
    // Looking again adds nothing; removing one does not bring it back.
    await t.req("DELETE", `/expenses/${list.expenses[0].id}`);
    list = await t.expenses();
    expect(list.expenses).toHaveLength(2);
    expect(list.totalCents).toBe(240000);
    // The vendor is encrypted.
    expect(JSON.stringify((await db.query("SELECT * FROM expense_repeats WHERE business_id = $1", [t.businessId])).rows)).not.toContain("Main St");
    const repeats = (await t.req("GET", "/expense-repeats")).json().repeats;
    expect(repeats[0]).toMatchObject({ summary: "Every month on the 1st", stopped: false, nextDate: monthsAgo(-1, 1) });
  });

  it("says how many of its own were added, whoever added them", async () => {
    const t = await setup();
    const { id } = (await t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(1, 1) })).json();
    // Another repeating expense is due again when the next one is added: it isn't counted.
    await db.query("DELETE FROM expenses WHERE repeat_id = $1", [id]);
    await db.query("UPDATE expense_repeats SET posted_through = NULL WHERE id = $1", [id]);
    expect((await t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(2, 1) })).json().added).toBe(3);
    // The Expenses page loading at the same moment may add some first: still 3.
    const [made] = await Promise.all([t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(2, 1) }), ...Array.from({ length: 8 }, () => t.expenses())]);
    expect(made.json().added).toBe(3);
  });

  it("a change applies from now on; stopping means nothing more is added", async () => {
    const t = await setup();
    const { id } = (await t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(1, 1) })).json();
    expect((await t.req("PUT", `/expense-repeats/${id}`, { category: "rent", amountCents: 130000, method: "bank", vendor: "Main St Properties", note: "New lease" })).statusCode).toBe(200);
    // Next month (simulated): the new amount; earlier months keep the old one.
    await postDueRepeats(db, t.businessId, monthsAgo(-1, 1));
    const all = (await db.query("SELECT expense_date, amount_cents FROM expenses WHERE repeat_id = $1 ORDER BY expense_date", [id])).rows;
    expect(all.map((r) => r.amount_cents)).toEqual([120000, 120000, 130000]);
    expect((await t.req("POST", `/expense-repeats/${id}/stop`, {})).statusCode).toBe(200);
    expect(await postDueRepeats(db, t.businessId, monthsAgo(-3, 1))).toBe(0);
    expect((await t.req("GET", "/expense-repeats")).json().repeats[0]).toMatchObject({ stopped: true, nextDate: null });
  });

  it("refuses starts more than two years back, and is for people who handle money only", async () => {
    const t = await setup();
    expect((await t.req("POST", "/expense-repeats", { ...rent, startDate: monthsAgo(30, 1) })).statusCode).toBe(400);
    const staff = await t.member("staff");
    expect((await t.req("POST", "/expense-repeats", { ...rent, startDate: today() }, staff)).statusCode).toBe(403);
    expect((await t.req("GET", "/expense-repeats", undefined, staff)).statusCode).toBe(403);
  });
});

describe("receipt photos", () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("ZZRECEIPTBYTES".repeat(20))]);
  const pdf = Buffer.from("%PDF-1.7\nZZPDF receipt\n%%EOF");

  it("adds photos and PDFs to an expense, encrypted; shows them back; removes them", async () => {
    const t = await setup();
    const { id: expenseId } = (await t.req("POST", "/expenses", { date: today(), category: "supplies", amountCents: 4599, method: "card", vendor: "", note: "" })).json();
    const add = (b: Buffer) => t.req("POST", `/expenses/${expenseId}/receipts`, { dataBase64: b.toString("base64") });
    const a = await add(jpeg);
    expect(a.statusCode).toBe(201);
    expect(a.json().mime).toBe("image/jpeg");
    expect((await add(pdf)).json().mime).toBe("application/pdf");
    // Not a photo or PDF: refused, whatever it is called.
    expect((await add(Buffer.from("just some text pretending to be a picture"))).json().error).toBe("invalid_file");
    // Stored encrypted.
    const stored = (await db.query("SELECT file_enc FROM expense_receipts WHERE expense_id = $1", [expenseId])).rows;
    expect(stored.some((r) => Buffer.from(r.file_enc).includes("ZZRECEIPTBYTES"))).toBe(false);
    // Listed with the expense, and shown back exactly.
    const listed = (await t.expenses(today(), today())).expenses[0].receipts;
    expect(listed.map((r: { mime: string }) => r.mime)).toEqual(["image/jpeg", "application/pdf"]);
    const got = await t.req("GET", `/expenses/${expenseId}/receipts/${listed[0].id}`);
    expect(got.headers["content-type"]).toBe("image/jpeg");
    expect(got.rawPayload.equals(jpeg)).toBe(true);
    expect((await t.req("DELETE", `/expenses/${expenseId}/receipts/${listed[0].id}`)).statusCode).toBe(200);
    expect((await t.expenses(today(), today())).expenses[0].receipts).toHaveLength(1);
    // Other people and businesses cannot see them.
    const staff = await t.member("staff");
    expect((await t.req("GET", `/expenses/${expenseId}/receipts/${listed[1].id}`, undefined, staff)).statusCode).toBe(403);
    const other = await setup();
    expect((await other.req("GET", `/expenses/${expenseId}/receipts/${listed[1].id}`)).statusCode).toBe(404);
  });
});

describe("mileage log", () => {
  it("logs trips at the rate of the day, totals them, and reports the deduction separately from money spent", async () => {
    const t = await setup();
    expect((await t.req("GET", "/mileage/settings")).json()).toEqual({ rateTenthCents: 700 });
    await t.req("PUT", "/mileage/settings", { rateTenthCents: 725 });
    const trip = await t.req("POST", "/mileage", { date: today(), milesTenths: 123, purpose: "Home visit ZZPURPOSE" });
    expect(trip.statusCode).toBe(201);
    // A later rate change does not change trips already logged.
    await t.req("PUT", "/mileage/settings", { rateTenthCents: 800 });
    await t.req("POST", "/mileage", { date: today(), milesTenths: 50, purpose: "Supply run" });
    const list = (await t.req("GET", `/mileage?from=${today()}&to=${today()}`)).json();
    expect(list.milesTenths).toBe(173);
    expect(list.deductionCents).toBe(892 + 400); // 12.3 mi at 72.5 cents + 5.0 mi at 80 cents
    expect(JSON.stringify((await db.query("SELECT purpose_enc FROM mileage_trips WHERE business_id = $1", [t.businessId])).rows)).not.toContain("ZZPURPOSE");

    const report = (await t.req("GET", `/reports/mileage?from=${today()}&to=${today()}`)).json();
    expect(report.summary).toEqual([{ label: "Trips", cents: 2, count: true }, { label: "Mileage deduction", cents: 1292 }]);
    expect(report.tables[0].rows.at(-1).cells).toEqual(["Total", "17.3", "", "", 1292]);
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    expect(pl.tables.find((x: { caption: string }) => x.caption === "For your taxes").rows[0].cells).toEqual(["Mileage deduction (17.3 miles at the standard rate)", 1292]);
    expect(pl.summary.find((s: { label: string }) => s.label === "Expenses").cents).toBe(0); // not money spent

    // Change and remove.
    const id = trip.json().id;
    expect((await t.req("PUT", `/mileage/${id}`, { date: today(), milesTenths: 100, purpose: "Home visit" })).statusCode).toBe(200);
    expect((await t.req("DELETE", `/mileage/${id}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/mileage?from=${today()}&to=${today()}`)).json().milesTenths).toBe(50);
    expect((await t.req("POST", "/mileage", { date: today(), milesTenths: 0, purpose: "x" })).statusCode).toBe(400);
  });
});
