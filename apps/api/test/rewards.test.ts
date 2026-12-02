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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const client = async (name: string) => (await req("POST", "/clients", { name })).json().id as string;
  const service = (await req("POST", "/services", { name: "Massage", durationMinutes: 60, priceCents: 8000 })).json().id as string;
  const visit = async (clientId: string) => {
    const r = await req("POST", "/sales", { clientId, lines: [{ kind: "service", name: "Massage", unitCents: 8000, quantity: 1, taxable: false, serviceId: service }], payments: [{ method: "cash", amountCents: 8000 }] });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const balance = async (clientId: string) => (await req("GET", `/clients/${clientId}/credit`)).json().balanceCents as number;
  return { businessId, cookie, req, client, visit, balance };
}

describe("loyalty and referral rewards", () => {
  it("pays account credit on every Nth visit and to whoever referred a new client, once each", async () => {
    const t = await setup();
    expect((await t.req("GET", "/reward-settings")).json()).toMatchObject({ loyaltyVisits: null, loyaltyCreditCents: null, referralCreditCents: null });
    expect((await t.req("PUT", "/reward-settings", { loyaltyVisits: 3, loyaltyCreditCents: null, referralCreditCents: null })).statusCode).toBe(400);
    expect((await t.req("PUT", "/reward-settings", { loyaltyVisits: 3, loyaltyCreditCents: 2000, referralCreditCents: 1000 })).statusCode).toBe(200);

    const sam = await t.client("Sam Lee");
    const jamie = await t.client("Jamie Rivera");
    await t.req("PUT", `/clients/${jamie}/details`, { referredById: sam });

    const first = await t.visit(jamie);
    expect(await t.balance(sam)).toBe(1000); // Sam referred Jamie
    expect((await t.req("GET", `/sales/${first}`)).json().rewards).toEqual([{ kind: "referral", cents: 1000, forThisClient: false }]);
    // A product-only sale isn't a visit.
    await t.req("POST", "/sales", { clientId: jamie, lines: [{ kind: "custom", name: "Oil", unitCents: 1500, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 1500 }] });
    await t.visit(jamie);
    expect(await t.balance(jamie)).toBe(0);
    const third = await t.visit(jamie);
    expect(await t.balance(jamie)).toBe(2000);
    expect((await t.req("GET", `/sales/${third}`)).json().rewards).toEqual([{ kind: "loyalty", cents: 2000, forThisClient: true }]);
    await t.visit(jamie);
    expect(await t.balance(sam)).toBe(1000); // the referral reward is once
    const history = (await t.req("GET", `/clients/${jamie}/credit`)).json();
    expect(JSON.stringify(history)).toContain("reward");

    const settings = (await t.req("GET", "/reward-settings")).json();
    expect(settings.given).toEqual({ loyalty: { count: 1, cents: 2000 }, referral: { count: 1, cents: 1000 } });
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'client.reward' ORDER BY occurred_at", [t.businessId])).rows;
    expect(audit).toEqual([{ resource_id: sam, metadata: { kind: "referral", cents: 1000 } }, { resource_id: jamie, metadata: { kind: "loyalty", cents: 2000 } }]);

    // In the books: rewards are a discount on the day given. 4 visits at $80 + $15 oil, less $30 of rewards.
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    expect(pl.summary[0].cents).toBe(4 * 8000 + 1500 - 3000);
    expect(JSON.stringify(pl.tables)).toContain("Rewards given (account credit)");
  });

  it("is off until turned on, and set by the owner, admins and managers", async () => {
    const t = await setup();
    const a = await t.client("Riley Park");
    for (let i = 0; i < 3; i++) await t.visit(a);
    expect(await t.balance(a)).toBe(0);
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'front_desk', now())", [t.businessId, uid]);
    expect((await t.req("PUT", "/reward-settings", { loyaltyVisits: 5, loyaltyCreditCents: 100, referralCreditCents: null }, u.cookie)).statusCode).toBe(403);
  });
});
