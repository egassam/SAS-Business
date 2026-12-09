import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let n = 0;

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const req = as(cookie);
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id as string;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
  const slug = `ads-${++n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
  const book = (payload: object) => app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { agreePolicy: true, ...payload } });
  const staff = await signUp(app);
  const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [businessId, staffId]);
  const manager = await signUp(app);
  const managerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: manager.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'manager')", [businessId, managerId]);
  return { businessId, req, staffReq: as(staff.cookie), managerReq: as(manager.cookie), svc, slug, book };
}

const ad = (o: object = {}) => ({
  name: "Holiday gift cards",
  goal: "gift-certificates",
  copy: {
    primaryText: "The easiest gift: a massage at Healing Hands.",
    headline: "Gift certificates, any amount",
    description: "Printed or emailed",
    googleHeadlines: ["Massage Gift Certificates", "Any Amount, Emailed Today", "The Easiest Gift", ""],
    googleDescriptions: ["Give a massage. Gift certificates for any amount.", "Printed or emailed in minutes."],
  },
  area: "Austin, TX",
  radiusMiles: 10,
  dailyBudgetCents: 1000,
  startDate: "2026-12-01",
  endDate: "2026-12-24",
  ...o,
});

describe("ads", () => {
  it("are for people who do marketing, with checked words and an unguessable code", async () => {
    const t = await setup();
    expect((await t.staffReq("GET", "/ads")).statusCode).toBe(403);
    expect((await t.req("POST", "/ads", ad({ name: "" }))).statusCode).toBe(400);
    const long = await t.req("POST", "/ads", ad({ copy: { googleHeadlines: ["This headline is far too long for Google"] } }));
    expect(long.json().message).toMatch(/Google allows 30/);
    expect((await t.req("POST", "/ads", ad({ endDate: "2026-11-01" }))).json().message).toMatch(/before the start/);

    const id = (await t.req("POST", "/ads", ad())).json().id as string;
    const got = (await t.req("GET", `/ads/${id}`)).json();
    expect(got.code).toMatch(/^holiday-gift-cards-[0-9a-f]{4}$/);
    expect(got.copy.googleHeadlines).toHaveLength(3); // empty lines dropped
    expect(got.warnings).toEqual([]);
    expect(got.bookingPath).toBe(`/book/${t.slug}`);
    // Words are kept encrypted.
    const row = (await db.query("SELECT copy_enc FROM ads WHERE id = $1", [id])).rows[0];
    expect(row.copy_enc).not.toContain("easiest gift");
    expect(crypto.decrypt(row.copy_enc)).toContain("easiest gift");

    // A health-condition line is flagged (not refused).
    await t.req("PUT", `/ads/${id}`, ad({ copy: { ...ad().copy, primaryText: "Is your back pain getting worse?" }, status: "running" }));
    const flagged = (await t.req("GET", `/ads/${id}`)).json();
    expect(flagged.status).toBe("running");
    expect(flagged.warnings.map((w: { where: string }) => w.where)).toEqual(["facebook"]);

    // A design from another business can't be used.
    const other = await setup();
    const design = (await other.req("POST", "/designs", { kind: "special", format: "post", theme: "brand", fields: { headline: "Hi" } })).json().id as string;
    expect((await t.req("PUT", `/ads/${id}`, ad({ designId: design }))).statusCode).toBe(400);
    const audit = (await db.query("SELECT action FROM audit_events WHERE resource_id = $1 ORDER BY seq", [id])).rows.map((r) => r.action);
    expect(audit).toEqual(["ad.create", "ad.update"]);
  });

  it("counts bookings and new clients from the ad's link, with spend in Accounting and cost per new client", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/ads", ad())).json().id as string;
    const { code } = (await t.req("GET", `/ads/${id}`)).json();
    const person = (name: string, email: string) => ({ name, email, phone: "555-010-0000".replace("0000", String(1000 + email.length)) });

    // Two new clients book through the ad, one books without it, one comes back through it.
    expect((await t.book({ serviceId: t.svc, date: plusDays(2), startMinute: 540, ...person("Jamie Rivera", "jamie@example.com"), ad: code })).statusCode).toBe(201);
    expect((await t.book({ serviceId: t.svc, date: plusDays(2), startMinute: 600, ...person("Alex Kim", "alex@example.com"), ad: code })).statusCode).toBe(201);
    expect((await t.book({ serviceId: t.svc, date: plusDays(2), startMinute: 660, ...person("Pat Lee", "pat@example.com") })).statusCode).toBe(201);
    expect((await t.book({ serviceId: t.svc, date: plusDays(3), startMinute: 540, ...person("Jamie Rivera", "jamie@example.com"), ad: code })).statusCode).toBe(201);
    // Codes that don't belong to an ad are ignored; the booking still goes through.
    expect((await t.book({ serviceId: t.svc, date: plusDays(3), startMinute: 600, ...person("Sam Fox", "sam@example.com"), ad: "no-such-ad" })).statusCode).toBe(201);
    expect((await t.book({ serviceId: t.svc, date: plusDays(3), startMinute: 660, ...person("Ray Doe", "ray@example.com"), ad: "<script>" })).statusCode).toBe(201);

    // Jamie's first visit is checked out for $100 plus a $20 tip.
    const visit = (await db.query("SELECT a.id, a.client_id, a.start_date FROM ad_bookings b JOIN appointments a ON a.id = b.appointment_id WHERE b.ad_id = $1 ORDER BY a.start_date, a.start_minute LIMIT 1", [id])).rows[0];
    const sale = await t.req("POST", "/sales", {
      clientId: visit.client_id,
      appointmentId: visit.id,
      visitDate: visit.start_date,
      lines: [{ kind: "service", name: "60-minute massage", unitCents: 10000, quantity: 1, taxable: false, serviceId: t.svc }],
      payments: [{ method: "cash", amountCents: 12000 }],
      tipCents: 2000,
    });
    expect(sale.statusCode).toBe(201);

    // $50 spent on Facebook and Instagram, typed in from Ads Manager; it goes into Accounting.
    const spend = await t.req("POST", `/ads/${id}/spend`, { date: "2026-12-02", place: "meta", spendCents: 5000, impressions: 4000, clicks: 40 });
    expect(spend.json().addedToExpenses).toBe(true);
    const expense = (await db.query("SELECT category, amount_cents FROM expenses WHERE business_id = $1 AND deleted_at IS NULL", [t.businessId])).rows;
    expect(expense).toEqual([{ category: "advertising", amount_cents: 5000 }]);

    const got = (await t.req("GET", `/ads/${id}`)).json();
    expect(got.numbers).toMatchObject({ spendCents: 5000, clicks: 40, bookings: 3, newClients: 2, salesCents: 10000, costPerClickCents: 125, costPerNewClientCents: 2500, returnPerDollar: 2 });
    expect(got.spend).toHaveLength(1);
    const list = (await t.req("GET", "/ads")).json();
    expect(list.totals).toMatchObject({ bookings: 3, newClients: 2, spendCents: 5000 });

    // A cancelled booking stops counting.
    await db.query("UPDATE appointments SET cancelled_at = now() WHERE id = (SELECT appointment_id FROM ad_bookings WHERE ad_id = $1 AND new_client = false)", [id]);
    expect((await t.req("GET", `/ads/${id}`)).json().numbers.bookings).toBe(2);

    // A manager can record spend, but it isn't added to the books (that needs finance:write).
    const m = await t.managerReq("POST", `/ads/${id}/spend`, { date: "2026-12-03", place: "google", spendCents: 2000, clicks: 10 });
    expect(m.json().addedToExpenses).toBe(false);
    // An ad with spending can't be deleted; removing the spend takes the expense back out.
    expect((await t.req("DELETE", `/ads/${id}`)).statusCode).toBe(409);
    const inBooks = got.spend[0].id as string; // the owner's spend, in Accounting
    expect((await t.managerReq("DELETE", `/ads/${id}/spend/${inBooks}`)).statusCode).toBe(403);
    expect((await t.req("DELETE", `/ads/${id}/spend/${inBooks}`)).statusCode).toBe(200);
    expect((await db.query("SELECT 1 FROM expenses WHERE business_id = $1 AND deleted_at IS NULL", [t.businessId])).rowCount).toBe(0);
    const rest = (await t.req("GET", `/ads/${id}`)).json().spend as Array<{ id: string }>;
    await t.req("DELETE", `/ads/${id}/spend/${rest[0]!.id}`);
    expect((await t.req("DELETE", `/ads/${id}`)).statusCode).toBe(200);
  });
});
