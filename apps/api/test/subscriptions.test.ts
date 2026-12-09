import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { SUBSCRIPTION_PRICES } from "@sas/core";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { syncAllPlans } from "../src/platform-billing.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for No SAS Business's own Stripe account (fake keys only).
interface Price { id: string; unit_amount: number; lookup_key: string | null; recurring: { interval: string }; active: boolean }
interface Item { id: string; quantity: number; current_period_end: number; price: Price }
interface Sub { id: string; status: string; customer: string; items: { data: Item[] }; metadata: Record<string, string> }
const prices: Price[] = [];
const sessions = new Map<string, { id: string; url: string; client_reference_id: string; status: string; subscription: string | null; customer: string | null; form: URLSearchParams }>();
const subs = new Map<string, Sub>();
const calls: Array<{ method: string; path: string; form: URLSearchParams }> = [];
let server: Server;
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let base = "";
const PERIOD_END = Math.floor(Date.parse("2027-01-09T00:00:00Z") / 1000);

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.headers.authorization !== "Bearer sk_test_platform") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
      const url = new URL(req.url!, "http://x");
      const form = new URLSearchParams(body);
      calls.push({ method: req.method!, path: url.pathname, form });
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      if (req.method === "GET" && url.pathname === "/v1/prices") {
        const keys = url.searchParams.getAll("lookup_keys[]");
        return send(200, { data: prices.filter((p) => p.active && p.lookup_key && keys.includes(p.lookup_key)) });
      }
      if (req.method === "POST" && url.pathname === "/v1/prices") {
        const key = form.get("lookup_key");
        if (form.get("transfer_lookup_key") === "true") for (const p of prices) if (p.lookup_key === key) p.lookup_key = null;
        const p: Price = { id: `price_${prices.length + 1}`, unit_amount: Number(form.get("unit_amount")), lookup_key: key, recurring: { interval: form.get("recurring[interval]")! }, active: true };
        prices.push(p);
        return send(200, p);
      }
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        const s = { id: `cs_test_${sessions.size + 1}`, url: `https://checkout.stripe.test/${sessions.size + 1}`, client_reference_id: form.get("client_reference_id")!, status: "open", subscription: null, customer: null, form };
        sessions.set(s.id, s);
        return send(200, s);
      }
      const cs = url.pathname.match(/^\/v1\/checkout\/sessions\/(cs_\w+)$/)?.[1];
      if (req.method === "GET" && cs && sessions.has(cs)) return send(200, sessions.get(cs)!);
      const sub = url.pathname.match(/^\/v1\/subscriptions\/(sub_\w+)$/)?.[1];
      if (sub && subs.has(sub)) {
        const s = subs.get(sub)!;
        if (req.method === "POST") {
          for (let i = 0; form.has(`items[${i}][id]`) || form.has(`items[${i}][price]`); i++) {
            const id = form.get(`items[${i}][id]`);
            if (id && form.get(`items[${i}][deleted]`) === "true") s.items.data = s.items.data.filter((x) => x.id !== id);
            else if (id) s.items.data.find((x) => x.id === id)!.quantity = Number(form.get(`items[${i}][quantity]`));
            else s.items.data.push({ id: `si_${Math.random().toString(36).slice(2, 8)}`, quantity: Number(form.get(`items[${i}][quantity]`)), current_period_end: PERIOD_END, price: prices.find((p) => p.id === form.get(`items[${i}][price]`))! });
          }
        }
        return send(200, s);
      }
      if (req.method === "POST" && url.pathname === "/v1/billing_portal/sessions") return send(200, { url: `https://billing.stripe.test/${form.get("customer")}` });
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: base, PUBLIC_URL: "https://app.example.com" }));
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await app.close();
  await db.end();
});

async function business(name = "Lakeside Massage") {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, plan_status = 'none' WHERE id = $1", [id]);
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: url.startsWith("/api/") ? url : `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  return { id, cookie, req };
}

/** Stripe finishing Checkout: it makes the customer and the subscription from the session's lines. */
function completeCheckout(sessionId: string) {
  const s = sessions.get(sessionId)!;
  const subId = `sub_${subs.size + 1}`;
  const items: Item[] = [];
  for (let i = 0; s.form.has(`line_items[${i}][price]`); i++) {
    items.push({ id: `si_${subId}_${i}`, quantity: Number(s.form.get(`line_items[${i}][quantity]`)), current_period_end: PERIOD_END, price: prices.find((p) => p.id === s.form.get(`line_items[${i}][price]`))! });
  }
  subs.set(subId, { id: subId, status: s.form.has("subscription_data[trial_end]") ? "trialing" : "active", customer: `cus_${subs.size + 1}`, items: { data: items }, metadata: {} });
  Object.assign(s, { status: "complete", subscription: subId, customer: `cus_${subs.size}` });
  return subId;
}

describe("No SAS Business subscriptions", () => {
  it("only the owner of the never-billed business is the admin; they connect No SAS Business's own Stripe, and the prices are made there", async () => {
    const other = await business();
    expect((await other.req("GET", "/api/platform/admin")).statusCode).toBe(403);
    expect((await other.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_x", secretKey: "sk_test_platform" })).statusCode).toBe(403);
    expect((await other.req("GET", "/api/auth/me")).json().platformAdmin).toBe(false);

    const owner = await business("BCS Wellness");
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [owner.id]);
    expect((await owner.req("GET", "/api/auth/me")).json().platformAdmin).toBe(true);
    expect((await owner.req("PUT", "/api/platform/stripe", { publishableKey: "pk_live_x", secretKey: "sk_test_platform" })).json().message).toMatch(/two test keys or two live keys/);
    expect((await owner.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_x", secretKey: "sk_test_wrong" })).json().message).toMatch(/didn't accept/);
    const r = await owner.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_abc", secretKey: "sk_test_platform" });
    expect(r.statusCode, r.body).toBe(200);
    // One monthly price for each part of the plan, at the amounts set in one place.
    expect(prices.filter((p) => p.lookup_key).map((p) => [p.lookup_key, p.unit_amount, p.recurring.interval])).toEqual([
      ["sas_base_monthly", SUBSCRIPTION_PRICES.baseCents, "month"],
      ["sas_user_tier_monthly", SUBSCRIPTION_PRICES.userTierCents, "month"],
      ["sas_extra_location_monthly", SUBSCRIPTION_PRICES.extraLocationCents, "month"],
    ]);
    // Connecting again makes no new prices.
    await owner.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_abc", secretKey: "sk_test_platform" });
    expect(prices).toHaveLength(3);

    const view = (await owner.req("GET", "/api/platform/admin")).json();
    expect(view.stripe).toEqual({ connected: true, publishableKey: "pk_test_abc", live: false });
    expect(view.businesses.find((b: { id: string }) => b.id === owner.id)).toMatchObject({ name: "BCS Wellness", status: "comped", users: 1 });
    expect(view.businesses.find((b: { id: string }) => b.id === other.id)).toMatchObject({ status: "none", monthlyCents: SUBSCRIPTION_PRICES.baseCents, access: { readOnly: false, reason: "trial" } });
    expect(JSON.stringify(view)).not.toContain("sk_test_platform");
    // The never-billed business can't subscribe.
    expect((await owner.req("POST", "/subscription/checkout")).json().message).toMatch(/never billed/);
  });

  it("a new business gets the free trial; subscribing keeps the days left; the user count follows the team", async () => {
    const t = await business();
    const plan = (await t.req("GET", "/subscription")).json();
    expect(plan).toMatchObject({ status: "none", users: 1, locations: 1, ready: true, subscribed: false, access: { readOnly: false, reason: "trial", daysLeft: SUBSCRIPTION_PRICES.trialDays } });
    expect(plan.price.totalCents).toBe(SUBSCRIPTION_PRICES.baseCents);
    expect((await t.req("GET", `/api/businesses/${t.id}`)).json().plan).toMatchObject({ status: "none", readOnly: false, reason: "trial" });

    const co = await t.req("POST", "/subscription/checkout");
    expect(co.statusCode, co.body).toBe(200);
    expect(co.json().url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const session = [...sessions.values()].at(-1)!;
    // Stripe gets the business's id and counts only.
    expect(session.form.get("mode")).toBe("subscription");
    expect(session.form.get("client_reference_id")).toBe(t.id);
    expect(session.form.get("line_items[0][quantity]")).toBe("1");
    expect(session.form.has("line_items[1][price]")).toBe(false);
    expect(session.form.get("success_url")).toBe("https://app.example.com/plan?session={CHECKOUT_SESSION_ID}");
    expect(Number(session.form.get("subscription_data[trial_end]"))).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
    expect(session.form.toString()).not.toMatch(/Lakeside|example\.com%40|@/);

    // Not paid yet: nothing recorded.
    expect((await t.req("POST", "/subscription/finish", { sessionId: session.id })).statusCode).toBe(400);
    const subId = completeCheckout(session.id);
    // Another business's session is refused.
    const other = await business();
    expect((await other.req("POST", "/subscription/finish", { sessionId: session.id })).statusCode).toBe(400);
    const done = await t.req("POST", "/subscription/finish", { sessionId: session.id });
    expect(done.statusCode, done.body).toBe(200);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ status: "active", subscribed: true, periodEnd: "2027-01-09T00:00:00.000Z", access: { readOnly: false, reason: null } });
    expect((await t.req("POST", "/subscription/checkout")).json().message).toMatch(/already has a plan/);

    // Two more people join: Stripe's user count follows (an extra-users line of 2).
    const owner = (await db.query("SELECT user_id FROM memberships WHERE business_id = $1", [t.id])).rows[0].user_id;
    // Five people: one user tier above the base plan's four.
    for (let i = 0; i < 4; i++) {
      const u = await signUp(app);
      const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
      await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.id, uid]);
    }
    expect(owner).toBeTruthy();
    expect((await t.req("POST", "/subscription/refresh")).statusCode).toBe(200);
    const items = subs.get(subId)!.items.data.map((x) => [x.price.lookup_key, x.quantity]);
    expect(items).toEqual([["sas_base_monthly", 1], ["sas_user_tier_monthly", 1]]);
    expect(calls.filter((c) => c.path === `/v1/subscriptions/${subId}` && c.method === "POST").at(-1)!.form.get("proration_behavior")).toBe("create_prorations");
    expect((await t.req("GET", "/subscription")).json().price.totalCents).toBe(SUBSCRIPTION_PRICES.baseCents + SUBSCRIPTION_PRICES.userTierCents);
    // Back to one: the extra-users line goes away.
    await db.query("DELETE FROM memberships WHERE business_id = $1 AND role = 'staff'", [t.id]);
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_base_monthly"]);

    // Stripe's own billing page for the card and invoices.
    const portal = await t.req("POST", "/subscription/portal");
    expect(portal.json().url).toMatch(/^https:\/\/billing\.stripe\.test\/cus_/);
    expect((await other.req("POST", "/subscription/portal")).json().message).toMatch(/Subscribe first/);

    // A failed card: 7 days of grace, then read-only, until it's paid.
    subs.get(subId)!.status = "past_due";
    await db.query("UPDATE businesses SET plan_synced_at = NULL WHERE id = $1", [t.id]);
    await syncAllPlans(db, crypto, stripeApi(base));
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ status: "past_due", access: { readOnly: false, reason: "payment_failed", daysLeft: 7 } });
    await db.query("UPDATE businesses SET plan_past_due_since = now() - interval '8 days' WHERE id = $1", [t.id]);
    expect((await t.req("POST", "/services", { name: "Hot stones", durationMinutes: 60, priceCents: 9000 })).statusCode).toBe(402);
    subs.get(subId)!.status = "active";
    await t.req("POST", "/subscription/refresh");
    expect((await t.req("POST", "/services", { name: "Hot stones", durationMinutes: 60, priceCents: 9000 })).statusCode).toBe(201);
  });

  it("after the trial a business is read-only: it can still see, download, close and subscribe, but not add or change", async () => {
    const t = await business();
    const svc = await t.req("POST", "/services", { name: "Deep tissue", durationMinutes: 60, priceCents: 9000 });
    expect(svc.statusCode).toBe(201);
    await db.query("UPDATE businesses SET trial_ends_at = now() - interval '1 minute' WHERE id = $1", [t.id]);
    expect((await t.req("GET", `/api/businesses/${t.id}`)).json().plan).toMatchObject({ readOnly: true, reason: "trial_over" });

    const refused = await t.req("POST", "/services", { name: "Hot stones", durationMinutes: 60, priceCents: 9000 });
    expect(refused.statusCode).toBe(402);
    expect(refused.json()).toMatchObject({ error: "read_only", message: expect.stringMatching(/read-only.*Your plan/) });
    expect((await t.req("PUT", `/services/${svc.json().id}`, { name: "Deep tissue", durationMinutes: 90, priceCents: 9000 })).statusCode).toBe(402);
    // Still allowed: looking, the plan itself, and downloading.
    expect((await t.req("GET", "/services")).statusCode).toBe(200);
    expect((await t.req("POST", "/subscription/checkout")).statusCode).toBe(200);
    expect((await t.req("POST", "/export", { password: "wrong password" })).statusCode).not.toBe(402);
    // Other businesses are unaffected.
    const fine = await business();
    expect((await fine.req("POST", "/services", { name: "Hot stones", durationMinutes: 60, priceCents: 9000 })).statusCode).toBe(201);
  });
});
