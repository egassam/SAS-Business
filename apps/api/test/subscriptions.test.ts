import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { SUBSCRIPTION_PRICES } from "@sas/core";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { SAAS_TAX_CODE, checkoutTerms, salesTaxEmail, sendTaxNotices, subscribedEmail, syncAllPlans } from "../src/platform-billing.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for No SAS Business's own Stripe account (fake keys only).
interface Price { id: string; unit_amount: number; lookup_key: string | null; recurring: { interval: string }; active: boolean; tax_behavior: string | null; product: string; metadata?: Record<string, string> }
interface Item { id: string; quantity: number; current_period_end: number; price: Price }
interface Sub { id: string; status: string; customer: string; automatic_tax: { enabled: boolean }; items: { data: Item[] }; metadata: Record<string, string>; start_date: number; trial_end: number | null; cancel_at: number | null; cancel_at_period_end: boolean }
const prices: Price[] = [];
const sessions = new Map<string, { id: string; url: string; client_reference_id: string; status: string; subscription: string | null; customer: string | null; metadata: Record<string, string>; form: URLSearchParams }>();
const subs = new Map<string, Sub>();
const calls: Array<{ method: string; path: string; form: URLSearchParams }> = [];
/** Stripe Tax: null until it's set up in the account (Stripe answers 404 then). */
let taxStatus: string | null = null;
const productTaxCodes = new Map<string, string>();
/** Customers Stripe has no address for: turning on tax for them fails. */
const noAddress = new Set<string>();
/** Customers whose card is declined. */
const declines = new Set<string>();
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
        const p: Price = { id: `price_${prices.length + 1}`, unit_amount: Number(form.get("unit_amount")), lookup_key: key, recurring: { interval: form.get("recurring[interval]")! }, active: true, tax_behavior: form.get("tax_behavior"), product: `prod_${prices.length + 1}`, metadata: { sas_kind: form.get("metadata[sas_kind]") ?? "", sas_term: form.get("metadata[sas_term]") ?? "" } };
        if (form.get("product_data[tax_code]")) productTaxCodes.set(p.product, form.get("product_data[tax_code]")!);
        prices.push(p);
        return send(200, p);
      }
      const priceId = url.pathname.match(/^\/v1\/prices\/(price_\w+)$/)?.[1];
      if (req.method === "POST" && priceId) {
        const p = prices.find((x) => x.id === priceId)!;
        if (p.tax_behavior && p.tax_behavior !== form.get("tax_behavior")) return send(400, { error: { type: "invalid_request_error", message: "tax_behavior can't be changed" } });
        p.tax_behavior = form.get("tax_behavior");
        return send(200, p);
      }
      const prodId = url.pathname.match(/^\/v1\/products\/(prod_\w+)$/)?.[1];
      if (req.method === "POST" && prodId) {
        productTaxCodes.set(prodId, form.get("tax_code")!);
        return send(200, { id: prodId });
      }
      if (req.method === "GET" && url.pathname === "/v1/tax/settings") {
        return taxStatus ? send(200, { object: "tax.settings", status: taxStatus }) : send(404, { error: { type: "invalid_request_error", message: "No such tax settings" } });
      }
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        const s = { id: `cs_test_${sessions.size + 1}`, url: `https://checkout.stripe.test/${sessions.size + 1}`, client_reference_id: form.get("client_reference_id")!, status: "open", subscription: null, customer: null, metadata: { business: form.get("metadata[business]")!, term: form.get("metadata[term]")! }, form };
        sessions.set(s.id, s);
        return send(200, s);
      }
      const cs = url.pathname.match(/^\/v1\/checkout\/sessions\/(cs_\w+)$/)?.[1];
      if (req.method === "GET" && cs && sessions.has(cs)) return send(200, sessions.get(cs)!);
      const sub = url.pathname.match(/^\/v1\/subscriptions\/(sub_\w+)$/)?.[1];
      if (sub && subs.has(sub)) {
        const s = subs.get(sub)!;
        if (req.method === "POST") {
          if (form.has("cancel_at_period_end") && form.has("cancel_at")) return send(400, { error: { type: "invalid_request_error", message: "Pass one of cancel_at and cancel_at_period_end" } });
          if (form.has("cancel_at_period_end")) s.cancel_at_period_end = form.get("cancel_at_period_end") === "true";
          if (form.has("cancel_at")) Object.assign(s, { cancel_at: Number(form.get("cancel_at")), cancel_at_period_end: false });
          if (form.get("payment_behavior") === "error_if_incomplete" && declines.has(s.customer)) return send(402, { error: { type: "card_error", code: "card_declined", message: "Your card was declined." } });
          if (form.has("trial_end")) Object.assign(s, { trial_end: Number(form.get("trial_end")), status: "trialing" });
          if (form.get("automatic_tax[enabled]") === "true") {
            if (noAddress.has(s.customer)) return send(400, { error: { type: "invalid_request_error", code: "customer_tax_location_invalid", message: "The customer's location isn't recognized." } });
            s.automatic_tax = { enabled: true };
          }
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
  const trialEnd = s.form.get("subscription_data[trial_end]");
  subs.set(subId, {
    id: subId, status: trialEnd ? "trialing" : "active", customer: `cus_${subs.size + 1}`, items: { data: items }, metadata: {}, automatic_tax: { enabled: s.form.get("automatic_tax[enabled]") === "true" },
    start_date: Math.floor(Date.now() / 1000), trial_end: trialEnd ? Number(trialEnd) : null, cancel_at: null, cancel_at_period_end: false,
  });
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
    // A monthly and a yearly price (10 months' worth) for each part of the plan, at the amounts set in one place.
    expect(prices.filter((p) => p.lookup_key).map((p) => [p.lookup_key, p.unit_amount, p.recurring.interval])).toEqual([
      ["sas_solo_monthly", SUBSCRIPTION_PRICES.soloCents, "month"],
      ["sas_solo_yearly", SUBSCRIPTION_PRICES.soloCents * 10, "year"],
      ["sas_team_monthly", SUBSCRIPTION_PRICES.teamCents, "month"],
      ["sas_team_yearly", SUBSCRIPTION_PRICES.teamCents * 10, "year"],
      ["sas_user_tier_monthly", SUBSCRIPTION_PRICES.userTierCents, "month"],
      ["sas_user_tier_yearly", SUBSCRIPTION_PRICES.userTierCents * 10, "year"],
      ["sas_extra_location_monthly", SUBSCRIPTION_PRICES.extraLocationCents, "month"],
      ["sas_extra_location_yearly", SUBSCRIPTION_PRICES.extraLocationCents * 10, "year"],
      ["sas_bank_link_extra_monthly", SUBSCRIPTION_PRICES.bankLinkExtraCents, "month"],
      ["sas_bank_link_extra_yearly", SUBSCRIPTION_PRICES.bankLinkExtraCents * 10, "year"],
      ["sas_texting_monthly", 1500, "month"],
      ["sas_texting_yearly", 15000, "year"],
    ]);
    // Connecting again makes no new prices.
    await owner.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_abc", secretKey: "sk_test_platform" });
    expect(prices).toHaveLength(12);

    const view = (await owner.req("GET", "/api/platform/admin")).json();
    expect(view.stripe).toEqual({ connected: true, publishableKey: "pk_test_abc", live: false });
    expect(view.businesses.find((b: { id: string }) => b.id === owner.id)).toMatchObject({ name: "BCS Wellness", status: "comped", users: 1 });
    expect(view.businesses.find((b: { id: string }) => b.id === other.id)).toMatchObject({ status: "none", monthlyCents: SUBSCRIPTION_PRICES.soloCents, planName: "solo", access: { readOnly: false, reason: "trial" } });
    expect(JSON.stringify(view)).not.toContain("sk_test_platform");
    // The never-billed business can't subscribe.
    expect((await owner.req("POST", "/subscription/checkout", { term: "monthly" })).json().message).toMatch(/never billed/);
  });

  it("a new business gets the free trial; subscribing keeps the days left; Solo becomes Team as the team grows; accountants are free", async () => {
    const t = await business();
    const plan = (await t.req("GET", "/subscription")).json();
    expect(plan).toMatchObject({ status: "none", users: 1, locations: 1, ready: true, subscribed: false, access: { readOnly: false, reason: "trial", daysLeft: SUBSCRIPTION_PRICES.trialDays } });
    expect(plan.price.totalCents).toBe(SUBSCRIPTION_PRICES.soloCents);
    expect(plan.price.plan).toBe("solo");
    expect((await t.req("GET", `/api/businesses/${t.id}`)).json().plan).toMatchObject({ status: "none", readOnly: false, reason: "trial" });

    expect(plan.choices.monthly.totalCents).toBe(SUBSCRIPTION_PRICES.soloCents);
    expect(plan.choices.yearly.totalCents).toBe(SUBSCRIPTION_PRICES.soloCents * 10);
    expect(plan).toMatchObject({ term: null, freeAccountants: 0 });
    expect(plan).not.toHaveProperty("introAvailable");
    const co = await t.req("POST", "/subscription/checkout", { term: "monthly" });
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
    expect((await t.req("POST", "/subscription/checkout", { term: "monthly" })).json().message).toMatch(/already has a plan/);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ term: "monthly" });
    expect(subs.get(subId)!.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_monthly"]);

    const join = async (role: string) => {
      const u = await signUp(app);
      const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
      await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [t.id, uid, role]);
    };
    // An accountant joins free: still Solo.
    await join("accountant");
    expect((await t.req("POST", "/subscription/refresh")).statusCode).toBe(200);
    expect(subs.get(subId)!.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_monthly"]);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ users: 1, freeAccountants: 1, price: { totalCents: SUBSCRIPTION_PRICES.soloCents } });
    // A second person: Team.
    await join("staff");
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => [x.price.lookup_key, x.quantity])).toEqual([["sas_team_monthly", 1]]);
    expect(calls.filter((c) => c.path === `/v1/subscriptions/${subId}` && c.method === "POST").at(-1)!.form.get("proration_behavior")).toBe("create_prorations");
    // Six people (the accountant not counted): Team and one group of 5 more.
    for (let i = 0; i < 4; i++) await join("staff");
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => [x.price.lookup_key, x.quantity])).toEqual([["sas_team_monthly", 1], ["sas_user_tier_monthly", 1]]);
    expect((await t.req("GET", "/subscription")).json().price.totalCents).toBe(SUBSCRIPTION_PRICES.teamCents + SUBSCRIPTION_PRICES.userTierCents);
    // Back to one: Solo again.
    await db.query("DELETE FROM memberships WHERE business_id = $1 AND role IN ('staff','accountant')", [t.id]);
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_monthly"]);

    // A new Solo price in Stripe (its name passed to it): the running plan keeps what it pays (30 days' notice first).
    const kept = subs.get(subId)!.items.data[0]!.price.id;
    for (const p of prices) if (p.lookup_key === "sas_solo_monthly") p.lookup_key = null;
    prices.push({ id: "price_new_solo", unit_amount: 5500, lookup_key: "sas_solo_monthly", recurring: { interval: "month" }, active: true, tax_behavior: "exclusive", product: "prod_new_solo" });
    const before = calls.length;
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => x.price.id)).toEqual([kept]);
    expect(calls.slice(before).some((c) => c.path === `/v1/subscriptions/${subId}` && c.method === "POST")).toBe(false);
    // Put the price back for the tests after this one.
    prices.pop();
    for (const p of prices) if (p.id === kept) p.lookup_key = "sas_solo_monthly";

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
    expect((await t.req("POST", "/subscription/checkout", { term: "monthly" })).statusCode).toBe(200);
    expect((await t.req("POST", "/export", { password: "wrong password" })).statusCode).not.toBe(402);
    // Other businesses are unaffected.
    const fine = await business();
    expect((await fine.req("POST", "/services", { name: "Hot stones", durationMinutes: 60, priceCents: 9000 })).statusCode).toBe(201);
  });
  it("the year paid up front: 10 months' price, changes billed right away, no commitment; an old first-year plan moves to the new prices", async () => {
    const t = await business();
    expect((await t.req("POST", "/subscription/checkout", {})).statusCode).toBe(400);
    // The old first-year choice is gone.
    expect((await t.req("POST", "/subscription/checkout", { term: "intro", agreeCommitment: true })).statusCode).toBe(400);
    const co = await t.req("POST", "/subscription/checkout", { term: "yearly" });
    expect(co.statusCode, co.body).toBe(200);
    const session = [...sessions.values()].at(-1)!;
    expect(session.form.get("metadata[term]")).toBe("yearly");
    const terms = session.form.get("custom_text[submit][message]")!;
    expect(terms).toMatch(/^\$490\.00 for the year, paid up front on .*: 12 months for the price of 10\. No commitment past the year/);
    expect(terms).toContain("No refunds for partial years. Terms: https://app.example.com/terms");
    expect(terms.length).toBeLessThanOrEqual(1200);
    const price = prices.find((p) => p.id === session.form.get("line_items[0][price]"))!;
    expect([price.lookup_key, price.unit_amount, price.recurring.interval]).toEqual(["sas_solo_yearly", 49000, "year"]);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'subscription.checkout' AND business_id = $1 ORDER BY seq DESC LIMIT 1", [t.id])).rows[0];
    expect(audit.metadata).toEqual({ term: "yearly" });

    const subId = completeCheckout(session.id);
    expect((await t.req("POST", "/subscription/finish", { sessionId: session.id })).statusCode).toBe(200);
    let plan = (await t.req("GET", "/subscription")).json();
    expect(plan).toMatchObject({ status: "active", term: "yearly", cancelAt: null, price: { totalCents: 49000, monthlyCents: 4900, plan: "solo" } });

    // A second person mid-year: Team, billed now for the rest of the year.
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.id, uid]);
    await t.req("POST", "/subscription/refresh");
    expect(subs.get(subId)!.items.data.map((x) => [x.price.lookup_key, x.price.unit_amount])).toEqual([["sas_team_yearly", 99000]]);
    expect(calls.filter((c) => c.path === `/v1/subscriptions/${subId}` && c.method === "POST").at(-1)!.form.get("proration_behavior")).toBe("always_invoice");

    // Closing is never refused for a commitment now: the plan ends at the end of the paid year.
    const closed = await t.req("POST", "/close", { password: "correct horse battery", confirm: true });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(subs.get(subId)!.cancel_at_period_end).toBe(true);
    expect((await t.req("POST", "/reopen")).statusCode).toBe(200);

    // A plan made on the old first-year price (term "intro", the old $49 base price): month to month, moved to Solo.
    const old = await business();
    await old.req("POST", "/subscription/checkout", { term: "monthly" });
    const s2 = [...sessions.values()].at(-1)!;
    const oldSub = completeCheckout(s2.id);
    await old.req("POST", "/subscription/finish", { sessionId: s2.id });
    const legacy: Price = { id: "price_legacy_intro", unit_amount: 4900, lookup_key: "sas_base_intro_monthly", recurring: { interval: "month" }, active: true, tax_behavior: "exclusive", product: "prod_legacy" };
    subs.get(oldSub)!.items.data = [{ id: "si_legacy", quantity: 1, current_period_end: PERIOD_END, price: legacy }];
    await db.query("UPDATE businesses SET plan_term = 'monthly' WHERE id = $1", [old.id]);
    await old.req("POST", "/subscription/refresh");
    expect(subs.get(oldSub)!.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_monthly"]);
    plan = (await old.req("GET", "/subscription")).json();
    expect(plan).toMatchObject({ term: "monthly", price: { totalCents: SUBSCRIPTION_PRICES.soloCents } });
  });
  it("switches a running plan: to the year right away, to month to month when the paid year ends (loose end (p))", async () => {
    const t = await business();
    expect((await t.req("POST", "/subscription/term", { term: "yearly" })).json().message).toMatch(/Subscribe first/);
    await db.query("UPDATE businesses SET trial_ends_at = now() - interval '1 day' WHERE id = $1", [t.id]);
    await t.req("POST", "/subscription/checkout", { term: "monthly" });
    const session = [...sessions.values()].at(-1)!;
    const sub = subs.get(completeCheckout(session.id))!;
    await t.req("POST", "/subscription/finish", { sessionId: session.id });
    const far = Math.floor(Date.now() / 1000) + 200 * 86400;
    sub.items.data.forEach((x) => (x.current_period_end = far));

    // A declined card changes nothing.
    declines.add(sub.customer);
    const no = await t.req("POST", "/subscription/term", { term: "yearly" });
    expect(no.json().message).toMatch(/card didn't go through, so nothing changed/);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ term: "monthly", nextTerm: null });
    declines.delete(sub.customer);

    const yes = await t.req("POST", "/subscription/term", { term: "yearly" });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json().when).toBe("now");
    const sent = calls.filter((c) => c.path === `/v1/subscriptions/${sub.id}` && c.method === "POST").at(-1)!.form;
    expect([sent.get("proration_behavior"), sent.get("payment_behavior"), sent.has("trial_end")]).toEqual(["always_invoice", "error_if_incomplete", false]);
    expect(sub.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_yearly"]);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ term: "yearly", nextTerm: null, price: { totalCents: SUBSCRIPTION_PRICES.soloCents * 10 } });

    // Back to monthly waits for the end of the paid year; choosing yearly again undoes it.
    sub.items.data.forEach((x) => (x.current_period_end = far));
    expect((await t.req("POST", "/subscription/term", { term: "monthly" })).json().when).toBe("later");
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ term: "yearly", nextTerm: "monthly" });
    await t.req("POST", "/subscription/term", { term: "yearly" });
    expect((await t.req("GET", "/subscription")).json().nextTerm).toBeNull();
    await t.req("POST", "/subscription/term", { term: "monthly" });
    await t.req("POST", "/subscription/refresh", {});
    expect(sub.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_yearly"]);
    // The last week of the year: changed, with nothing charged until the year ends.
    const soon = Math.floor(Date.now() / 1000) + 3 * 86400;
    sub.items.data.forEach((x) => (x.current_period_end = soon));
    await t.req("POST", "/subscription/refresh", {});
    expect(sub.items.data.map((x) => x.price.lookup_key)).toEqual(["sas_solo_monthly"]);
    expect(sub.trial_end).toBe(soon);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ status: "active", term: "monthly", nextTerm: null });

    // Set to end: not switched until that's undone.
    sub.cancel_at_period_end = true;
    expect((await t.req("POST", "/subscription/term", { term: "yearly" })).json().message).toMatch(/set to end/);
  });

  it("month to month: closing the business ends the plan at the end of the paid month; reopening undoes that", async () => {
    const t = await business();
    expect((await t.req("POST", "/subscription/checkout", { term: "monthly" })).statusCode).toBe(200);
    const session = [...sessions.values()].at(-1)!;
    expect(session.form.get("custom_text[submit][message]")).toBe(
      "$49.00 a month, no commitment. Cancel any time; the plan ends at the end of the month you've paid for. No refunds for partial months. Terms: https://app.example.com/terms",
    );
    const subId = completeCheckout(session.id);
    expect((await t.req("POST", "/subscription/finish", { sessionId: session.id })).json()).toMatchObject({ ok: true, emailed: false });

    const closed = await t.req("POST", "/close", { password: "correct horse battery", confirm: true });
    expect(closed.statusCode, closed.body).toBe(200);
    expect(subs.get(subId)!.cancel_at_period_end).toBe(true);
    expect((await db.query("SELECT plan_canceled_by_close FROM businesses WHERE id = $1", [t.id])).rows[0].plan_canceled_by_close).toBe(true);

    expect((await t.req("POST", "/reopen")).statusCode).toBe(200);
    expect(subs.get(subId)!.cancel_at_period_end).toBe(false);
    expect((await t.req("GET", "/subscription")).json()).toMatchObject({ status: "active", cancelAt: null });
  });

  it("the words: Stripe's payment page and the email after subscribing say what was agreed to", () => {
    const first = "2027-01-09T00:00:00.000Z";
    expect(checkoutTerms("yearly", 99000, first, "https://app.example.com/terms")).toBe(
      "$990.00 for the year, paid up front on Saturday, January 9, 2027: 12 months for the price of 10. No commitment past the year: it renews each year unless you cancel, and a cancel ends it at the end of the year you've paid for. " +
        "People added during the year are charged then, for the rest of the year. No refunds for partial years. Terms: https://app.example.com/terms",
    );
    const yearly = subscribedEmail({ business: "Lakeside Massage", term: "yearly", totalCents: 49000, firstPaymentOn: first, termsUrl: "https://app.example.com/terms", contact: "info@bcswellnessmhk.com" });
    expect(yearly.subject).toBe("Your No SAS Business plan for Lakeside Massage");
    expect(yearly.text).toContain("Your plan: $490.00 for the year, paid up front: 12 months for the price of 10.");
    expect(yearly.text).toContain("a cancel ends it at the end of the year you've paid for");
    expect(yearly.text).toContain("Questions: info@bcswellnessmhk.com");
    expect(yearly.text).not.toMatch(/commitment/);
    const monthly = subscribedEmail({ business: "Lakeside Massage", term: "monthly", totalCents: 4900, firstPaymentOn: first, termsUrl: "https://app.example.com/terms", contact: "info@bcswellnessmhk.com" });
    expect(monthly.text).toContain("Your plan: $49.00 a month, no commitment.");
    expect(monthly.text).toContain("Closing the business also ends it then.");
  });
  it("sales tax: off until Stripe Tax is set up; then added on top at checkout, and turned on for plans already running, with an email first", async () => {
    const admin = await business("BCS Wellness");
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [admin.id]);
    // A price made before sales tax is marked "added on top" and as software when the keys are saved.
    expect((await admin.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_abc", secretKey: "sk_test_platform" })).statusCode).toBe(200);
    const basePrice = prices.find((p) => p.lookup_key === "sas_solo_monthly")!;
    basePrice.tax_behavior = null;
    productTaxCodes.delete(basePrice.product);
    expect((await admin.req("PUT", "/api/platform/stripe", { publishableKey: "pk_test_abc", secretKey: "sk_test_platform" })).statusCode).toBe(200);
    expect(basePrice.tax_behavior).toBe("exclusive");
    expect(productTaxCodes.get(basePrice.product)).toBe(SAAS_TAX_CODE);
    expect(prices.filter((p) => p.lookup_key).every((p) => p.tax_behavior === "exclusive")).toBe(true);

    // Off: no tax asked of Stripe, and the screens don't mention it.
    taxStatus = null;
    expect((await admin.req("GET", "/api/platform/admin")).json().salesTax).toBe(false);
    const early = await business("Early Bird Massage");
    expect((await early.req("GET", "/subscription")).json()).toMatchObject({ salesTax: false, taxAddressNeeded: false });
    await early.req("POST", "/subscription/checkout", { term: "monthly" });
    const s1 = [...sessions.values()].at(-1)!;
    expect(s1.form.has("automatic_tax[enabled]")).toBe(false);
    const earlySub = completeCheckout(s1.id);
    await early.req("POST", "/subscription/finish", { sessionId: s1.id });
    expect(subs.get(earlySub)!.automatic_tax.enabled).toBe(false);
    // A second plan whose customer Stripe has no address for.
    const noAddr = await business("No Address Spa");
    await noAddr.req("POST", "/subscription/checkout", { term: "monthly" });
    const s2 = [...sessions.values()].at(-1)!;
    const noAddrSub = completeCheckout(s2.id);
    noAddress.add(subs.get(noAddrSub)!.customer);
    await noAddr.req("POST", "/subscription/finish", { sessionId: s2.id });

    // Stripe Tax set up: the admin page says so, and new checkouts add the tax from the billing address.
    taxStatus = "active";
    expect((await admin.req("GET", "/api/platform/admin")).json().salesTax).toBe(true);
    const late = await business("Late Bird Massage");
    expect((await late.req("GET", "/subscription")).json().salesTax).toBe(true);
    await late.req("POST", "/subscription/checkout", { term: "monthly" });
    const s3 = [...sessions.values()].at(-1)!;
    expect(s3.form.get("automatic_tax[enabled]")).toBe("true");
    expect(s3.form.get("billing_address_collection")).toBe("required");
    expect(s3.form.get("custom_text[submit][message]")).toMatch(/^\$49\.00 a month, plus sales tax where it applies, no commitment\./);
    expect(s3.form.toString()).not.toMatch(/Late%20Bird|Late\+Bird/);
    const lateSub = completeCheckout(s3.id);
    await late.req("POST", "/subscription/finish", { sessionId: s3.id });

    // Plans already running get it from the next bill; their owners are emailed once.
    await db.query("UPDATE businesses SET plan_synced_at = NULL WHERE id = ANY($1)", [[early.id, noAddr.id, late.id]]);
    await syncAllPlans(db, crypto, stripeApi(base));
    expect(subs.get(earlySub)!.automatic_tax.enabled).toBe(true);
    expect(subs.get(lateSub)!.automatic_tax.enabled).toBe(true);
    const due = async (id: string) => (await db.query("SELECT plan_tax_notice_due AS d FROM businesses WHERE id = $1", [id])).rows[0].d;
    expect(await due(early.id)).toBe(true);
    // Made with tax at checkout: nothing changes for them, so no email.
    expect(await due(late.id)).toBe(false);
    // No address: no tax yet, and their Your plan page asks for the address.
    expect(subs.get(noAddrSub)!.automatic_tax.enabled).toBe(false);
    expect(await due(noAddr.id)).toBe(false);
    expect((await noAddr.req("GET", "/subscription")).json().taxAddressNeeded).toBe(true);
    expect((await admin.req("GET", "/api/platform/admin")).json().businesses.find((b: { id: string }) => b.id === noAddr.id).taxAddressNeeded).toBe(true);
    // Once the address is added in Manage billing, the next check turns the tax on.
    noAddress.clear();
    await noAddr.req("POST", "/subscription/refresh");
    expect(subs.get(noAddrSub)!.automatic_tax.enabled).toBe(true);
    expect((await noAddr.req("GET", "/subscription")).json().taxAddressNeeded).toBe(false);

    const sent: Array<{ to: string; subject: string; text: string }> = [];
    const { SMTPServer } = await import("smtp-server");
    const smtp = new SMTPServer({
      authOptional: true,
      disabledCommands: ["STARTTLS"],
      onData(stream, sess, cb) {
        let raw = "";
        stream.on("data", (c: Buffer) => (raw += c.toString()));
        stream.on("end", () => {
          sent.push({ to: sess.envelope.rcptTo.map((r) => r.address).join(","), subject: /Subject: (.*)/.exec(raw)?.[1] ?? "", text: raw });
          cb();
        });
      },
    });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    const mail = { host: "127.0.0.1", port: (smtp.server.address() as AddressInfo).port, secure: false, user: "", pass: "", fromName: "No SAS Business", fromAddress: "billing@example.com" };
    try {
      const r = await sendTaxNotices(db, crypto, mail, "info@bcswellnessmhk.com");
      expect(r).toEqual({ sent: 2, failed: 0 });
      expect(sent.map((m) => m.subject)).toEqual(["Sales tax on your No SAS Business plan", "Sales tax on your No SAS Business plan"]);
      expect(sent.some((m) => m.text.includes("Starting with Early Bird Massage's next bill"))).toBe(true);
      // Once only.
      expect((await sendTaxNotices(db, crypto, mail, "info@bcswellnessmhk.com")).sent).toBe(0);
    } finally {
      await new Promise<void>((r) => smtp.close(r));
      taxStatus = null;
    }
    const words = salesTaxEmail({ business: "Lakeside Massage", contact: "info@bcswellnessmhk.com" });
    expect(words.text).toContain("Your plan's price doesn't change; the tax is added on top");
    expect(checkoutTerms("yearly", 49000, "2027-01-09T00:00:00.000Z", "https://app.example.com/terms", true)).toMatch(/^\$490\.00 for the year, plus sales tax where it applies, paid up front/);
  });
});
