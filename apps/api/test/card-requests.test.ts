import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { checkWaitingCardRequests } from "../src/routes/card-requests.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe's API: the card token's name says what happens.
type FakeIntent = { id: string; status: string; amount: number; client_secret: string };
const intents = new Map<string, FakeIntent>();
const byKey = new Map<string, FakeIntent>();
const charges: URLSearchParams[] = [];
const refunds: Array<{ form: URLSearchParams; key: string }> = [];
let stripeServer: Server;
let stripeBase = "";
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

beforeAll(async () => {
  stripeServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (req.headers.authorization !== "Bearer sk_test_good") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
      const url = new URL(req.url!, "http://x");
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const token = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && token) return send(200, { id: token, payment_method_preview: { type: "card", card: { funding: token.includes("debit") ? "debit" : "credit" } } });
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string;
        charges.push(form);
        if (byKey.has(key)) return send(200, byKey.get(key)!);
        const t = form.get("confirmation_token")!;
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_cr_${intents.size + 1}`;
        const pi: FakeIntent = { id, status: t.includes("3ds") ? "requires_action" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x` };
        intents.set(id, pi);
        byKey.set(key, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        const form = new URLSearchParams(body);
        refunds.push({ form, key: req.headers["idempotency-key"] as string });
        const pi = intents.get(form.get("payment_intent")!);
        if (!pi) return send(404, { error: { type: "invalid_request_error", message: "No such payment_intent" } });
        return send(200, { id: `re_${refunds.length}`, status: "succeeded", amount: Number(form.get("amount") ?? pi.amount) });
      }
      const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_cr_\d+)$/)?.[1];
      if (req.method === "GET" && id && intents.has(id)) return send(200, intents.get(id)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase, PUBLIC_URL: "https://app.example.com" }));
});
afterAll(async () => {
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await app.close();
  await db.end();
});

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
let n = 0;
async function practice(opts: { stripe?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, contact_phone = '(785) 555-0100' WHERE id = $1", [businessId]);
  const remoteAddress = `10.2.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/api/card${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  if (opts.stripe !== false) expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const qr = async (amountCents: number) => {
    const r = await req("POST", "/card-requests", { amountCents });
    expect(r.statusCode, r.body).toBe(201);
    return { id: r.json().id as string, token: (r.json().url as string).split("/card/")[1]!, body: r.json() };
  };
  const sale = (payments: object[], unitCents = 9000) =>
    req("POST", "/sales", { lines: [{ kind: "custom", name: "60-minute massage", unitCents, quantity: 1, taxable: false }], payments });
  return { businessId, req, pub, member, qr, sale };
}

describe("card payments by QR code at checkout", () => {
  it("shows a QR code, the client pays on their phone, and checkout puts it on the sale", async () => {
    const off = await practice({ stripe: false });
    expect((await off.req("POST", "/card-requests", { amountCents: 9000 })).json().message).toMatch(/Connect Stripe/);

    const t = await practice();
    const { id, token, body } = await t.qr(9000);
    expect(body).toMatchObject({ amountCents: 9000, status: "open", url: expect.stringMatching(/^https:\/\/app\.example\.com\/card\/[A-Za-z0-9_-]{30,}$/), svg: expect.stringContaining("<svg") });
    expect((await app.inject({ method: "GET", url: `/card/${token}` })).headers["content-security-policy"]).toContain("https://js.stripe.com");

    // The client's page: business and amount only.
    const page = (await t.pub("GET", `/${token}`)).json();
    expect(page).toMatchObject({ business: "BCS Wellness", amountCents: 9000, status: "open", publishableKey: "pk_test_abc123", phone: "(785) 555-0100" });
    expect((await t.pub("GET", "/not-a-real-code-but-long-enough")).statusCode).toBe(404);

    // Not paid yet: it can't go on a sale.
    expect((await t.sale([{ method: "card_online", amountCents: 9000, cardRequestId: id }])).json().message).toMatch(/hasn't finished paying/);
    // A declined card: try again.
    const declined = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_declined_1" });
    expect(declined.statusCode).toBe(402);
    expect((await t.pub("GET", `/${token}`)).json().status).toBe("open");
    const paid = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_1" });
    expect(paid.statusCode, paid.body).toBe(201);
    expect(paid.json()).toEqual({ status: "paid" });
    const charge = charges.at(-1)!;
    expect(charge.get("amount")).toBe("9000");
    expect(charge.get("metadata[order]")).toBe(id);
    expect(charge.toString()).not.toMatch(/massage|BCS/i);
    // Paying again is refused; the page says it's paid.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_2" })).statusCode).toBe(409);
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ status: "paid", publishableKey: null });

    // Checkout sees it paid.
    expect((await t.req("GET", `/card-requests/${id}`)).json()).toMatchObject({ status: "paid", amountCents: 9000 });
    expect((await t.req("GET", "/card-requests")).json().requests).toEqual([expect.objectContaining({ id, status: "paid" })]);

    // Card payments are never typed in; the amount must match; then it goes on the sale once.
    expect((await t.sale([{ method: "card_online", amountCents: 9000 }])).statusCode).toBe(400);
    expect((await t.sale([{ method: "card_online", amountCents: 8000, cardRequestId: id }], 8000)).json().message).toMatch(/amount doesn't match/);
    const s = await t.sale([{ method: "card_online", amountCents: 9000, cardRequestId: id }]);
    expect(s.statusCode, s.body).toBe(201);
    expect((await t.sale([{ method: "card_online", amountCents: 9000, cardRequestId: id }])).statusCode).toBe(409);
    expect((await t.req("GET", "/card-requests")).json().requests).toEqual([]);
    expect((await t.req("POST", `/card-requests/${id}/cancel`)).json().message).toMatch(/refund it from the receipt/);

    const receipt = (await t.req("GET", `/sales/${s.json().id}`)).json();
    expect(receipt.payments).toEqual([expect.objectContaining({ method: "card_online", amountCents: 9000 })]);
    expect(receipt.cardRefundableCents).toBe(9000);
    const money = (await t.req("GET", `/reports/money-in-out?from=${today()}&to=${today()}`)).json();
    expect(money.summary[0]).toMatchObject({ label: "Money in", cents: 9000 });

    // Refunds go back to the card through Stripe, by owners and admins.
    const staff = await t.member("staff");
    expect((await t.req("POST", `/sales/${s.json().id}/refund`, { method: "card_online", amountCents: 3000 }, staff)).statusCode).toBe(403);
    const before = refunds.length;
    const r = await t.req("POST", `/sales/${s.json().id}/refund`, { method: "card_online", amountCents: 3000, reason: "Ended early" });
    expect(r.statusCode, r.body).toBe(201);
    expect(refunds.length).toBe(before + 1);
    expect(refunds.at(-1)!.form.get("amount")).toBe("3000");
    expect(refunds.at(-1)!.form.toString()).not.toMatch(/Ended early/);
    expect((await t.req("GET", `/sales/${s.json().id}`)).json()).toMatchObject({ cardRefundableCents: 6000, refundedCents: 3000 });
    expect((await t.req("POST", `/sales/${s.json().id}/refund`, { method: "card_online", amountCents: 7000 })).json().message).toMatch(/At most \$60\.00/);
    expect(refunds.length).toBe(before + 1);

    const audit = (await db.query("SELECT action, outcome, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'card_request.%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => `${a.action}:${a.outcome}`)).toEqual(["card_request.create:success", "card_request.paid:failure", "card_request.paid:success"]);
    expect(JSON.stringify(audit)).not.toMatch(/massage|ctoken/i);
  });

  it("adds the credit card surcharge from its start date, shown before paying, and puts it on the sale as its own line", async () => {
    const t = await practice();
    // Set, but not started: customers are told ahead; nothing is added yet.
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: null })).json().message).toMatch(/date the surcharge starts/);
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2099-01-07" })).statusCode).toBe(200);
    const early = await t.qr(9000);
    expect((await t.pub("GET", `/${early.token}`)).json()).toMatchObject({
      feeBps: 0,
      surchargeNotice: "Starting January 7, 2099, a 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.",
    });
    expect((await t.pub("POST", `/${early.token}/quote`, { confirmationTokenId: "ctoken_credit_e" })).json()).toMatchObject({ feeCents: 0, totalCents: 9000 });

    // Started: credit cards pay it; debit cards don't.
    const set = await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" });
    expect(set.json()).toMatchObject({ bps: 300, chargingNow: true, notice: "A 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash." });
    const staff = await t.member("staff");
    expect((await t.req("PUT", "/surcharge", { bps: 0, startsOn: null }, staff)).statusCode).toBe(403);
    expect((await t.req("GET", "/surcharge", undefined, staff)).json()).toMatchObject({ bps: 300, chargingNow: true });
    const { id, token } = await t.qr(9000);
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ feeBps: 300 });
    expect((await t.pub("POST", `/${token}/quote`, { confirmationTokenId: "ctoken_debit_s" })).json()).toEqual({ amountCents: 9000, feeCents: 0, totalCents: 9000, feeLabel: "Credit card surcharge (3%)" });
    expect((await t.pub("POST", `/${token}/quote`, { confirmationTokenId: "ctoken_credit_s" })).json()).toEqual({ amountCents: 9000, feeCents: 270, totalCents: 9270, feeLabel: "Credit card surcharge (3%)" });
    // Paying needs the total the client saw.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_s" })).json().message).toMatch(/total with this card is \$92\.70/);
    const paid = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_s", expectedTotalCents: 9270 });
    expect(paid.statusCode, paid.body).toBe(201);
    const charge = charges.at(-1)!;
    expect(charge.get("amount")).toBe("9270");
    expect(charge.get("amount_details[surcharge][amount]")).toBe("270");
    expect((await t.req("GET", `/card-requests/${id}`)).json()).toMatchObject({ status: "paid", amountCents: 9000, feeCents: 270, feeLabel: "Credit card surcharge (3%)" });

    // Checkout: the card paid 92.70; the server adds the surcharge line (checkout can't type one in).
    expect((await t.sale([{ method: "card_online", amountCents: 9000, cardRequestId: id }])).statusCode).toBe(400);
    const typed = await t.req("POST", "/sales", { lines: [{ kind: "surcharge", name: "Credit card surcharge (3%)", unitCents: 270, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 270 }] });
    expect(typed.statusCode).toBe(400);
    const s = await t.sale([{ method: "card_online", amountCents: 9270, cardRequestId: id }]);
    expect(s.statusCode, s.body).toBe(201);
    const receipt = (await t.req("GET", `/sales/${s.json().id}`)).json();
    expect(receipt).toMatchObject({ subtotalCents: 9000, taxCents: 0, totalCents: 9270 });
    expect(receipt.lines.map((l: { kind: string; name: string; unitCents: number }) => [l.kind, l.name, l.unitCents])).toEqual([
      ["custom", "60-minute massage", 9000],
      ["surcharge", "Credit card surcharge (3%)", 270],
    ]);
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    const rows = pl.tables.flatMap((x: { rows: Array<{ cells: unknown[] }> }) => x.rows.map((r) => r.cells));
    expect(rows).toContainEqual(["Credit card surcharges", 270]);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'card_request.paid' AND outcome = 'success'", [t.businessId])).rows;
    expect(audit.at(-1)!.metadata).toEqual({ amountCents: 9000, feeCents: 270 });
  });

  it("finishes after the bank's check (or in the background), and a payment left off a sale is refunded from checkout", async () => {
    const t = await practice();
    const a = await t.qr(5000);
    const r = await t.pub("POST", `/${a.token}`, { confirmationTokenId: "ctoken_3ds_1" });
    expect(r.json()).toMatchObject({ status: "action", clientSecret: expect.stringContaining("_secret_") });
    expect((await t.req("GET", `/card-requests/${a.id}`)).json().status).toBe("paying");
    expect((await t.req("POST", `/card-requests/${a.id}/cancel`)).statusCode).toBe(409);
    expect((await t.pub("POST", `/${a.token}/finish`)).json().status).toBe("action");
    // The client passed the bank's check and closed the page: the background check records it.
    intents.get(`pi_cr_${intents.size}`)!.status = "succeeded";
    await db.query("UPDATE card_requests SET paying_since = now() - interval '5 minutes' WHERE id = $1", [a.id]);
    expect(await checkWaitingCardRequests(db, crypto, stripeApi(stripeBase))).toMatchObject({ paid: 1 });
    expect((await t.pub("POST", `/${a.token}/finish`)).json()).toEqual({ status: "paid" });

    // The sale was never finished: the money goes back from checkout.
    const before = refunds.length;
    expect((await t.req("POST", `/card-requests/${a.id}/cancel`)).json()).toEqual({ status: "refunded" });
    expect(refunds.length).toBe(before + 1);
    expect(refunds.at(-1)!.key).toBe(`card-request-refund-${a.id}`);
    expect((await t.req("POST", `/card-requests/${a.id}/cancel`)).json()).toEqual({ status: "refunded" });
    expect(refunds.length).toBe(before + 1);
    expect((await t.sale([{ method: "card_online", amountCents: 5000, cardRequestId: a.id }], 5000)).statusCode).toBe(400);

    // A code that was canceled, or is too old, can't be paid.
    const b = await t.qr(4000);
    expect((await t.req("POST", `/card-requests/${b.id}/cancel`)).json()).toEqual({ status: "canceled" });
    expect((await t.pub("GET", `/${b.token}`)).json()).toMatchObject({ status: "canceled", publishableKey: null });
    expect((await t.pub("POST", `/${b.token}`, { confirmationTokenId: "ctoken_credit_3" })).statusCode).toBe(409);
    const c = await t.qr(4000);
    await db.query("UPDATE card_requests SET expires_at = now() - interval '1 minute' WHERE id = $1", [c.id]);
    expect((await t.pub("GET", `/${c.token}`)).json().status).toBe("expired");
    expect((await t.pub("POST", `/${c.token}`, { confirmationTokenId: "ctoken_credit_4" })).statusCode).toBe(409);

    // Another business's payment can't be used.
    const other = await practice();
    const o = await other.qr(5000);
    await other.pub("POST", `/${o.token}`, { confirmationTokenId: "ctoken_credit_5" });
    expect((await t.sale([{ method: "card_online", amountCents: 5000, cardRequestId: o.id }], 5000)).json().message).toMatch(/isn't from this business/);
    expect((await t.req("GET", `/card-requests/${o.id}`)).statusCode).toBe(404);
  });
});
