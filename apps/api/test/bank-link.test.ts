import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { planCounts } from "../src/platform-billing.js";
import { syncAllConnections } from "../src/bank-link.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Stand-ins for Plaid and for No SAS Business's Stripe account. Fake keys, fake banks and fake lines only.
const PLAID_ID = "fake-client-id";
const PLAID_SECRET = "fake-plaid-secret";
const STRIPE_KEY = "sk_test_bank_link";
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

interface PlaidTxn { transaction_id: string; account_id: string; amount: number; date: string; name: string; merchant_name: string | null; pending: boolean; iso_currency_code: string }
const plaid = {
  added: [] as PlaidTxn[],
  removed: [] as string[],
  loginNeeded: false,
  calls: [] as Array<{ path: string; body: Record<string, unknown> }>,
};
const stripe = {
  refresh: { id: "fcarefresh_1", status: "succeeded", last_attempted_at: Math.floor(Date.now() / 1000) },
  txns: [] as object[],
  calls: [] as Array<{ method: string; path: string; form: URLSearchParams }>,
};
let plaidServer: Server;
let stripeServer: Server;
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let stripeBase = "";
const clearSettings = () =>
  db.query("UPDATE platform_settings SET bank_provider = NULL, plaid_env = 'sandbox', plaid_client_id = NULL, plaid_secret_enc = NULL, stripe_secret_enc = NULL, stripe_publishable_key = NULL");

beforeAll(async () => {
  plaidServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const body = JSON.parse(raw || "{}") as Record<string, unknown>;
      plaid.calls.push({ path: req.url!, body });
      if (body.client_id !== PLAID_ID || body.secret !== PLAID_SECRET) return send(400, { error_code: "INVALID_API_KEYS", error_message: "invalid client_id or secret provided" });
      switch (req.url) {
        case "/institutions/get":
          return send(200, { institutions: [] });
        case "/link/token/create":
          return send(200, { link_token: "link-sandbox-fake" });
        case "/item/public_token/exchange":
          return send(200, { access_token: "access-sandbox-fake", item_id: "item-fake-1" });
        case "/accounts/get":
          return send(200, {
            accounts: [
              { account_id: "acc-checking", name: "Fake Checking", mask: "1111", type: "depository" },
              { account_id: "acc-card", name: "Fake Card", mask: "2222", type: "credit" },
            ],
          });
        case "/transactions/sync": {
          if (plaid.loginNeeded) return send(400, { error_code: "ITEM_LOGIN_REQUIRED", error_message: "the login details of this item have changed", display_message: "Sign in to your bank again." });
          const start = body.cursor ? Number(String(body.cursor).slice(1)) : 0;
          const added = plaid.added.slice(start);
          const removed = body.cursor ? plaid.removed.map((transaction_id) => ({ transaction_id })) : [];
          plaid.removed = [];
          return send(200, { added, modified: [], removed, next_cursor: `c${plaid.added.length}`, has_more: false });
        }
        case "/item/remove":
          return send(200, {});
      }
      send(404, { error_code: "NOT_FOUND", error_message: "not found" });
    });
  });
  stripeServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.headers.authorization !== `Bearer ${STRIPE_KEY}`) return send(401, { error: { type: "invalid_request_error", message: "bad key" } });
      const url = new URL(req.url!, "http://x");
      const form = new URLSearchParams(raw);
      stripe.calls.push({ method: req.method!, path: url.pathname, form });
      const p = url.pathname;
      if (p === "/v1/customers") return send(200, { id: "cus_fake_bank" });
      if (p === "/v1/financial_connections/sessions") return send(200, { id: "fcsess_fake", client_secret: "fcsess_fake_secret" });
      if (p === "/v1/financial_connections/sessions/fcsess_fake")
        return send(200, {
          id: "fcsess_fake",
          account_holder: { customer: "cus_fake_bank" },
          accounts: { data: [{ id: "fca_fake", display_name: "Fake Savings", last4: "3333", category: "cash", institution_name: "Fake Credit Union" }] },
        });
      if (p === "/v1/financial_connections/sessions/fcsess_other") return send(200, { id: "fcsess_other", account_holder: { customer: "cus_someone_else" }, accounts: { data: [] } });
      if (p === "/v1/financial_connections/accounts/fca_fake") return send(200, { id: "fca_fake", status: "active", transaction_refresh: stripe.refresh });
      if (p.startsWith("/v1/financial_connections/accounts/fca_fake/")) return send(200, { id: "fca_fake" });
      if (p === "/v1/financial_connections/transactions") return send(200, { data: stripe.txns, has_more: false });
      if (p === "/v1/payment_intents") return send(200, { data: [] });
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => plaidServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase, PLAID_API_BASE: `http://127.0.0.1:${(plaidServer.address() as AddressInfo).port}` }));
  // Each test file has its own data key: what an earlier file saved can't be read here.
  await clearSettings();
});
afterAll(async () => {
  // Other test files share the platform settings row.
  await clearSettings();
  await new Promise<void>((r) => plaidServer.close(() => r()));
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await app.close();
  await db.end();
});

const usePlaid = () =>
  db.query("UPDATE platform_settings SET bank_provider = 'plaid', plaid_env = 'sandbox', plaid_client_id = $1, plaid_secret_enc = $2", [PLAID_ID, crypto.encrypt(PLAID_SECRET)]);
const useStripe = () =>
  db.query("UPDATE platform_settings SET bank_provider = 'stripe', stripe_secret_enc = $1, stripe_publishable_key = 'pk_test_bank_link'", [crypto.encrypt(STRIPE_KEY)]);

async function business(name: string, hipaa = false) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, hipaa = $2 WHERE id = $1", [businessId, hipaa]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const req = as(cookie);
  const ok = async (method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => {
    const r = await req(method, url, payload);
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, $3)", [businessId, userId, role]);
    return as(u.cookie);
  };
  return { businessId, req, ok, member };
}

describe("live bank connection", () => {
  it("is off until set up, and never for a business where HIPAA applies", async () => {
    await db.query("UPDATE platform_settings SET bank_provider = NULL");
    const off = await business("Bank Link Off Massage");
    expect((await off.req("GET", "/bank/link")).json()).toMatchObject({ blocked: "not_ready", provider: null, connections: [] });
    expect((await off.req("POST", "/bank/link/start", {})).statusCode).toBe(409);

    await usePlaid();
    const health = await business("Bank Link HIPAA Massage", true);
    const view = (await health.req("GET", "/bank/link")).json();
    expect(view.blocked).toBe("hipaa");
    expect(view.priceText).toContain("Included in your No SAS Business plan for up to 5 connected accounts; $2 a month for each one after that.");
    const r = await health.req("POST", "/bank/link/start", {});
    expect(r.statusCode).toBe(409);
    expect(r.json().code ?? r.json().error).toBeTruthy();
    expect((await health.req("POST", "/bank/link/finish", { publicToken: "public-fake", start: today })).statusCode).toBe(409);
  });

  it("connects with Plaid, brings lines in daily, skips what a statement already brought, and is removed", async () => {
    await usePlaid();
    const { businessId, req, ok, member } = await business("Bank Link Plaid Massage");
    const view = (await req("GET", "/bank/link")).json();
    expect(view).toMatchObject({ blocked: null, provider: "plaid", providerName: "Plaid" });
    expect(view.months).toHaveLength(24);
    // Only the sign-in page may load Plaid's or Stripe's window.
    expect((await app.inject({ method: "GET", url: "/bank-connect?month=2026-01" })).headers["content-security-policy"]).toContain("https://cdn.plaid.com");
    expect((await app.inject({ method: "GET", url: "/accounting/books/bank" })).headers["content-security-policy"]).not.toContain("plaid");

    // A statement uploaded earlier already has the rent line.
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string; code: string; name: string }>;
    const checking = accounts.find((a) => a.key === "checking")!.id;
    await ok("POST", "/bank/import", { accountId: checking, lines: [{ date: daysAgo(2), amountCents: -120000, description: "ACH RENT FAKE LANDLORD", ref: null }] });

    const month = today.slice(0, 7);
    const start = await ok("POST", "/bank/link/start", { month });
    expect(start).toMatchObject({ provider: "plaid", token: "link-sandbox-fake", start: `${month}-01` });
    const linkCall = plaid.calls.find((c) => c.path === "/link/token/create")!;
    expect(linkCall.body).toMatchObject({ client_name: "No SAS Business", user: { client_user_id: businessId }, products: ["transactions"] });

    // Front desk and accountant can't connect; the accountant can look.
    const accountant = await member("accountant");
    expect((await accountant("GET", "/bank/link")).statusCode).toBe(200);
    expect((await accountant("POST", "/bank/link/start", {})).statusCode).toBe(403);

    const fin = await ok("POST", "/bank/link/finish", { publicToken: "public-sandbox-fake", institution: "Fake Bank", start: daysAgo(10) });
    const conn = fin.connections[0];
    expect(conn).toMatchObject({ provider: "plaid", status: "active", institution: "Fake Bank" });
    expect(conn.accounts.map((a: { name: string; mask: string; kind: string }) => [a.name, a.mask, a.kind])).toEqual([
      ["Fake Checking", "1111", "depository"],
      ["Fake Card", "2222", "credit"],
    ]);
    // Stored encrypted: no names, ids or tokens in the clear.
    const row = (await db.query("SELECT * FROM bank_connections WHERE id = $1", [fin.id])).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/Fake Bank|access-sandbox|item-fake/);
    const arows = (await db.query("SELECT * FROM bank_connection_accounts WHERE connection_id = $1", [fin.id])).rows;
    expect(JSON.stringify(arows)).not.toMatch(/Fake Checking|acc-checking|1111/);

    plaid.added = [
      { transaction_id: "t-rent", account_id: "acc-checking", amount: 1200, date: daysAgo(1), name: "ACH RENT FAKE LANDLORD", merchant_name: null, pending: false, iso_currency_code: "USD" },
      { transaction_id: "t-pay", account_id: "acc-checking", amount: -250.5, date: daysAgo(1), name: "FAKE CLIENT VENMO", merchant_name: null, pending: false, iso_currency_code: "USD" },
      { transaction_id: "t-pending", account_id: "acc-checking", amount: 10, date: today, name: "PENDING FAKE", merchant_name: null, pending: true, iso_currency_code: "USD" },
      { transaction_id: "t-old", account_id: "acc-checking", amount: 5, date: daysAgo(40), name: "TOO OLD FAKE", merchant_name: null, pending: false, iso_currency_code: "USD" },
      { transaction_id: "t-card", account_id: "acc-card", amount: 25.99, date: daysAgo(1), name: "FAKE OFFICE STORE", merchant_name: "Fake Office Store", pending: false, iso_currency_code: "USD" },
    ];
    const [chk, card] = conn.accounts as Array<{ id: string }>;
    // Another business's account can't be chosen.
    expect((await req("PUT", `/bank/link/${fin.id}/accounts`, { accounts: [{ id: chk!.id, target: accounts.find((a) => a.key === "rent")?.id ?? "00000000-0000-4000-8000-000000000000" }] })).statusCode).toBe(400);
    const mapped = await ok("PUT", `/bank/link/${fin.id}/accounts`, { accounts: [{ id: chk!.id, target: checking }, { id: card!.id, target: "new" }] });
    expect(mapped.error).toBeNull();
    expect(mapped.result).toMatchObject({ added: 2, already: 1 });
    const newCard = mapped.connections[0].accounts[1].ledgerAccountId as string;
    const ledger = (await db.query("SELECT code, name, type FROM ledger_accounts WHERE id = $1", [newCard])).rows[0];
    expect(ledger).toMatchObject({ type: "liability", name: "Fake Bank Fake Card (2222)" });

    let lines = (await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines as Array<{ description: string; amountCents: number }>;
    expect(lines.map((l) => [l.description, l.amountCents]).sort()).toEqual([
      ["ACH RENT FAKE LANDLORD", -120000],
      ["FAKE CLIENT VENMO", 25050],
    ]);
    const cardLines = (await req("GET", `/bank/lines?accountId=${newCard}&show=all`)).json().lines;
    expect(cardLines).toMatchObject([{ description: "Fake Office Store", amountCents: -2599 }]);
    // One checking account per connected account.
    const second = await business("Bank Link Other Massage");
    expect((await second.req("PUT", `/bank/link/${fin.id}/accounts`, { accounts: [] })).statusCode).toBe(404);

    // Counted toward the plan (included up to 5).
    expect((await planCounts(db, businessId)).bankAccounts).toBe(2);

    // Later: a new line, and the bank takes one back.
    plaid.added.push({ transaction_id: "t-new", account_id: "acc-checking", amount: 12.34, date: today, name: "FAKE COFFEE", merchant_name: null, pending: false, iso_currency_code: "USD" });
    plaid.removed = ["t-pay"];
    const again = await ok("POST", `/bank/link/${fin.id}/refresh`);
    expect(again.result).toMatchObject({ added: 1, removed: 1 });
    lines = (await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines;
    expect(lines.map((l) => l.description).sort()).toEqual(["ACH RENT FAKE LANDLORD", "FAKE COFFEE"]);

    // Plaid's notice asks for a read; the background run does it. No header needed, and nothing told back.
    const hook = await app.inject({ method: "POST", url: "/api/webhooks/plaid", payload: { webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "item-fake-1" } });
    expect(hook.json()).toEqual({ ok: true });
    expect((await db.query("SELECT sync_requested_at FROM bank_connections WHERE id = $1", [fin.id])).rows[0].sync_requested_at).not.toBeNull();
    const bg = await syncAllConnections(db, crypto, { stripe: stripeApi(stripeBase), plaidBase: `http://127.0.0.1:${(plaidServer.address() as AddressInfo).port}` });
    expect(bg.synced).toBeGreaterThanOrEqual(1);
    expect((await db.query("SELECT sync_requested_at FROM bank_connections WHERE id = $1", [fin.id])).rows[0].sync_requested_at).toBeNull();

    // The bank asks for a new sign-in.
    plaid.loginNeeded = true;
    const bad = await req("POST", `/bank/link/${fin.id}/refresh`);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe("Sign in to your bank again.");
    expect((await req("GET", "/bank/link")).json().connections[0].status).toBe("needs_login");
    plaid.loginNeeded = false;
    const re = await ok("POST", "/bank/link/start", { connectionId: fin.id });
    expect(plaid.calls.filter((c) => c.path === "/link/token/create").at(-1)!.body).toMatchObject({ access_token: "access-sandbox-fake" });
    expect(re.token).toBe("link-sandbox-fake");
    expect((await ok("POST", `/bank/link/${fin.id}/reconnected`)).connections[0].status).toBe("active");

    // Removed: lines stay, and it no longer counts.
    await ok("DELETE", `/bank/link/${fin.id}`);
    expect(plaid.calls.at(-1)!.path).toBe("/item/remove");
    expect((await req("GET", "/bank/link")).json().connections).toEqual([]);
    expect((await planCounts(db, businessId)).bankAccounts).toBe(0);
    expect((await req("GET", `/bank/lines?accountId=${checking}&show=all`)).json().lines).toHaveLength(2);

    // Audits carry ids and counts only.
    const audits = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'bank_link.%'", [businessId])).rows;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["bank_link.view", "bank_link.start", "bank_link.connect", "bank_link.accounts", "bank_link.refresh", "bank_link.reconnect", "bank_link.disconnect"]));
    expect(JSON.stringify(audits)).not.toMatch(/Fake|VENMO|1111/);
  });

  it("connects with Stripe Financial Connections", async () => {
    await useStripe();
    const { businessId, req, ok } = await business("Bank Link Stripe Massage");
    const start = await ok("POST", "/bank/link/start", {});
    expect(start).toMatchObject({ provider: "stripe", token: "fcsess_fake_secret", sessionId: "fcsess_fake", publishableKey: "pk_test_bank_link" });
    const sess = stripe.calls.find((c) => c.path === "/v1/financial_connections/sessions")!;
    expect(sess.form.get("account_holder[customer]")).toBe("cus_fake_bank");
    expect(sess.form.get("permissions[0]")).toBe("transactions");

    // A sign-in made for someone else is refused.
    expect((await req("POST", "/bank/link/finish", { sessionId: "fcsess_other", start: today })).statusCode).toBe(400);
    const fin = await ok("POST", "/bank/link/finish", { sessionId: "fcsess_fake", start: daysAgo(10) });
    expect(fin.connections[0]).toMatchObject({ provider: "stripe", institution: "Fake Credit Union", accounts: [{ name: "Fake Savings", mask: "3333", kind: "depository" }] });

    const ts = Math.floor(Date.parse(`${daysAgo(1)}T18:00:00Z`) / 1000);
    stripe.txns = [
      { id: "fctxn_1", account: "fca_fake", amount: 4000, description: "FAKE DEPOSIT", status: "posted", transacted_at: ts, currency: "usd" },
      { id: "fctxn_2", account: "fca_fake", amount: -1500, description: "FAKE FEE", status: "pending", transacted_at: ts, currency: "usd" },
    ];
    const accounts = (await req("GET", "/ledger/accounts")).json().accounts as Array<{ id: string; key: string }>;
    const savings = accounts.find((a) => a.key === "savings")!.id;
    const mapped = await ok("PUT", `/bank/link/${fin.id}/accounts`, { accounts: [{ id: fin.connections[0].accounts[0].id, target: savings }] });
    expect(mapped.result).toMatchObject({ added: 1 });
    expect(stripe.calls.some((c) => c.path === "/v1/financial_connections/accounts/fca_fake/subscribe")).toBe(true);
    expect((await req("GET", `/bank/lines?accountId=${savings}&show=all`)).json().lines).toMatchObject([{ description: "FAKE DEPOSIT", amountCents: 4000 }]);
    // The same refresh isn't read twice.
    expect((await ok("POST", `/bank/link/${fin.id}/refresh`)).result).toMatchObject({ added: 0 });
    expect((await planCounts(db, businessId)).bankAccounts).toBe(1);

    await ok("DELETE", `/bank/link/${fin.id}`);
    expect(stripe.calls.at(-1)!.path).toBe("/v1/financial_connections/accounts/fca_fake/disconnect");
  });
});
