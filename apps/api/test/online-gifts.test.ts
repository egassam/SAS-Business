import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, lastPortalCode, setupApp, signUp } from "./helpers.js";
import { checkWaitingGiftOrders } from "../src/routes/online-gifts.js";
import { stripeApi } from "../src/stripe.js";
import type { FieldCrypto } from "../src/crypto.js";

// A stand-in for Stripe's API (fake keys and cards only).
interface FakeIntent { id: string; status: string; amount: number; client_secret: string; metadata: Record<string, string>; mode?: string }
const intents = new Map<string, FakeIntent>();
const byKey = new Map<string, FakeIntent>();
const charges: Array<{ form: URLSearchParams; key: string | undefined; version?: string }> = [];
const refunds: Array<{ form: URLSearchParams; key: string }> = [];
const refundsByKey = new Map<string, { id: string; status: string; amount: number }>();
/** Payments refunded in Stripe's own dashboard, so Stripe refuses a second refund. */
const refundedInDashboard = new Set<string>();
let stripeServer: Server;
let stripeBase = "";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  stripeServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const mode = req.headers.authorization === "Bearer sk_live_good" ? "live" : "test";
      if (req.headers.authorization !== "Bearer sk_test_good" && mode !== "live") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
      const url = new URL(req.url!, "http://x");
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const token = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && token) {
        const funding = token.includes("debit") ? "debit" : token.includes("prepaid") ? "prepaid" : "credit";
        return send(200, { id: token, payment_method_preview: { type: "card", card: { funding } } });
      }
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string | undefined;
        charges.push({ form, key, version: req.headers["stripe-version"] as string });
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const t = form.get("confirmation_token")!;
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        // Stripe's surcharge check refusing the fee on this card (it looks at the card's country and type).
        if (t.includes("nosurcharge") && form.get("amount_details[surcharge][amount]")) {
          return send(400, { error: { type: "invalid_request_error", message: "Surcharging is not available for this payment method." } });
        }
        const pi: FakeIntent = {
          id: `pi_${intents.size + 1}`,
          status: t.includes("3ds") ? "requires_action" : "succeeded",
          amount: Number(form.get("amount")),
          client_secret: `pi_${intents.size + 1}_secret_x`,
          metadata: { order: form.get("metadata[order]")! },
          mode,
        };
        intents.set(pi.id, pi);
        if (key) byKey.set(key, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string;
        refunds.push({ form, key });
        if (refundsByKey.has(key)) return send(200, refundsByKey.get(key)!);
        const pi = intents.get(form.get("payment_intent")!);
        if (pi && refundedInDashboard.has(pi.id)) return send(400, { error: { type: "invalid_request_error", code: "charge_already_refunded", message: "Charge ch_1 has already been refunded." } });
        if (!pi) return send(404, { error: { type: "invalid_request_error", message: `No such payment_intent: '${form.get("payment_intent")}'` } });
        const re = { id: `re_${refundsByKey.size + 1}`, status: "succeeded", amount: pi.amount };
        refundsByKey.set(key, re);
        return send(200, re);
      }
      const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_\d+)$/)?.[1];
      // Test-mode and live payments are separate: each set of keys sees only its own.
      if (req.method === "GET" && id && intents.has(id) && (intents.get(id)!.mode ?? "test") === mode) return send(200, intents.get(id)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "test" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  smtpPort = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await app.close();
  await db.end();
});

let n = 0;
async function practice(opts: { connect?: boolean; enable?: boolean; feeBps?: number } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const slug = `gifts-${Date.now().toString(36)}-${++n}`;
  // Each test business comes from its own address, so the per-minute limits apply per test.
  const remoteAddress = `10.0.0.${n}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 9000 })).json().id as string;
  await db.query("UPDATE businesses SET booking_slug = $2 WHERE id = $1", [businessId, slug]);
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
  if (opts.connect !== false) expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  if (opts.enable !== false && opts.connect !== false) {
    const r = await req("PUT", "/online-gifts", { enabled: true, amountsCents: [10000, 5000, 7500], minCents: 2500, maxCents: 50000, services: true });
    expect(r.statusCode, r.body).toBe(200);
  }
  // The business's credit card surcharge (started already, so it's charged today).
  if (opts.connect !== false) expect((await req("PUT", "/surcharge", { bps: opts.feeBps ?? 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
  const pub = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/gift/${slug}${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  return { businessId, slug, req, pub, svc };
}

const buyer = (extra: object) => ({
  recipientName: "Pat Morgan",
  recipientEmail: "pat@example.com",
  fromName: "Jamie Rivera",
  buyerEmail: "jamie@example.com",
  message: "Happy birthday!",
  design: "classic",
  deliver: "recipient",
  ...extra,
});

describe("selling gift certificates online", () => {
  it("connects Stripe, checks the key, and never sends the secret key back", async () => {
    const t = await practice({ connect: false });
    expect((await t.req("PUT", "/online-gifts", { enabled: true, amountsCents: [5000], minCents: null, maxCents: null, services: false })).json().message).toMatch(/Connect your Stripe/);
    const bad = await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_wrong" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/didn't accept that secret key/);
    expect((await t.req("PUT", "/stripe", { publishableKey: "pk_live_abc123", secretKey: "sk_test_good" })).json().message).toMatch(/both live keys, or both test/);
    expect((await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
    const s = await t.req("GET", "/online-gifts");
    expect(s.json()).toMatchObject({ stripeConnected: true, publishableKey: "pk_test_abc123", enabled: false, pagePath: `/gift/${t.slug}` });
    expect(s.body).not.toContain("sk_test");
    const stored = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [t.businessId])).rows[0].stripe_secret_enc;
    expect(stored).not.toContain("sk_test_good");
    // The fee is capped at 3%.
    expect((await t.req("PUT", "/surcharge", { bps: 350, startsOn: "2026-01-01" })).statusCode).toBe(400);
    // Not on sale yet: the page isn't there.
    expect((await t.pub("GET", "")).statusCode).toBe(404);
  });

  it("shows the amounts and services, adds the card fee for credit cards only, and charges once", async () => {
    const t = await practice();
    const page = (await t.pub("GET", "")).json();
    expect(page).toMatchObject({ name: "BCS Wellness", amountsCents: [5000, 7500, 10000], minCents: 2500, maxCents: 50000, feeBps: 300, publishableKey: "pk_test_abc123" });
    expect(page.services).toEqual([{ id: t.svc, name: "60-minute massage", priceCents: 9000 }]);
    expect(JSON.stringify(page)).not.toContain("sk_test");

    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_credit1", choice: { amountCents: 10000 } })).json()).toMatchObject({ amountCents: 10000, feeCents: 300, totalCents: 10300 });
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_debit1", choice: { amountCents: 10000 } })).json()).toMatchObject({ feeCents: 0, totalCents: 10000 });
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_credit1", choice: { serviceId: t.svc } })).json()).toMatchObject({ amountCents: 9000, feeCents: 270, totalCents: 9270 });
    // Any amount within the range; not outside it.
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_debit1", choice: { amountCents: 4000 } })).statusCode).toBe(200);
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_debit1", choice: { amountCents: 60000 } })).json().message).toMatch(/from \$25\.00 to \$500\.00/);

    // The total the buyer saw must still be right, or nothing is charged.
    const stale = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_credit2", choice: { amountCents: 10000 }, expectedTotalCents: 10000, ...buyer({}) });
    expect(stale.statusCode).toBe(409);
    expect(charges.filter((c) => c.form.get("confirmation_token") === "ctoken_credit2")).toHaveLength(0);

    const before = charges.length;
    const bought = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_credit3", choice: { serviceId: t.svc }, expectedTotalCents: 9270, ...buyer({}) });
    expect(bought.statusCode, bought.body).toBe(201);
    expect(bought.json()).toMatchObject({ status: "paid", deliveredTo: "Pat Morgan" });
    const charge = charges[before]!;
    expect(charge.form.get("amount")).toBe("9270");
    expect(charge.form.get("currency")).toBe("usd");
    // Stripe gets amounts and our order id only: no names, emails or messages.
    expect(charge.form.toString()).not.toMatch(/Pat|Jamie|example|birthday/i);
    expect(charge.key).toMatch(/^gift-/);
    // The card fee is flagged to Stripe as a surcharge, with Stripe checking it's allowed (its surcharge API version).
    expect(charge.form.get("amount_details[surcharge][amount]")).toBe("270");
    expect(charge.form.get("amount_details[surcharge][enforce_validation]")).toBe("enabled");
    expect(charge.version).toBe("2026-03-25.preview");

    // The sale: the certificate (owed, not earned yet) and the card fee, paid by card online.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const sales = await t.req("GET", `/sales?from=${today}&to=${today}`);
    expect(sales.statusCode, sales.body).toBe(200);
    expect(sales.json().sales).toEqual([expect.objectContaining({ totalCents: 9270, methods: ["card_online"], clientName: null })]);
    // Counted as money taken in: end of day and the Money in and out report (owner's first test, 2026-12-08).
    expect(sales.json().summary).toMatchObject({ netCents: 9270, byMethod: expect.objectContaining({ card_online: 9270 }) });
    const money = (await t.req("GET", `/reports/money-in-out?from=${today}&to=${today}`)).json();
    expect(money.summary[0]).toMatchObject({ label: "Money in", cents: 9270 });
    expect(money.tables[0].rows[0].cells.slice(0, 2)).toEqual(["Card online (Stripe)", 9270]);
    expect(money.tables[1].rows[0].cells[2]).toBe(9270);
    const sale = (await db.query("SELECT id, total_cents, tax_cents FROM sales WHERE business_id = $1", [t.businessId])).rows[0];
    expect(sale).toMatchObject({ total_cents: 9270, tax_cents: 0 });
    const lines = (await db.query("SELECT kind, name_enc, unit_cents FROM sale_lines WHERE sale_id = $1 ORDER BY position", [sale.id])).rows;
    expect(lines.map((l) => [l.kind, l.unit_cents])).toEqual([["gift", 9000], ["surcharge", 270]]);
    // Item names are stored encrypted (owner, 2026-12-10).
    expect(lines.every((l) => typeof l.name_enc === "string" && !l.name_enc.includes("surcharge") && !l.name_enc.includes("Gift"))).toBe(true);
    const saleView = (await t.req("GET", `/sales/${sale.id}`)).json();
    expect(saleView.lines.map((l: { name: string }) => l.name)).toEqual(["Gift certificate (online)", "Credit card surcharge (3%)"]);
    expect((await db.query("SELECT method, amount_cents FROM sale_payments WHERE sale_id = $1", [sale.id])).rows).toEqual([{ method: "card_online", amount_cents: 9270 }]);
    const gifts = (await t.req("GET", "/gift-certificates")).json();
    expect(gifts.outstandingCents).toBe(9000);
    expect(gifts.giftCertificates[0]).toMatchObject({ recipientName: "Pat Morgan", fromName: "Jamie Rivera", initialCents: 9000, deliverMethod: "email" });

    // Emailed to the recipient, and a receipt to the buyer.
    await expect.poll(() => inbox.filter((m) => m.to === "pat@example.com").length).toBe(1);
    await expect.poll(() => inbox.filter((m) => m.to === "jamie@example.com").length).toBe(1);
    const receipt = inbox.find((m) => m.to === "jamie@example.com")!.raw;
    expect(receipt).toContain("Credit card surcharge (3%): $2.70");
    expect(receipt).toContain("Total paid: $92.70");

    // A double click with the same card token charges nothing more and makes no second certificate.
    const again = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_credit3", choice: { serviceId: t.svc }, expectedTotalCents: 9270, ...buyer({}) });
    expect(again.json().status).toBe("paid");
    expect((await db.query("SELECT count(*)::int AS n FROM gift_certificates WHERE business_id = $1", [t.businessId])).rows[0].n).toBe(1);

    // The activity log: ids and amounts only.
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'online_gift.pay'", [t.businessId])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/Pat|Jamie|example/);
  });

  it("finishes after the bank's check, and a declined card makes nothing", async () => {
    const t = await practice({ feeBps: 0 });
    const declined = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_declined", choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({ deliver: "me", recipientEmail: "" }) });
    expect(declined.statusCode).toBe(402);
    expect(declined.json().message).toBe("Your card was declined.");

    const started = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_3ds", choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({ deliver: "me", recipientEmail: "" }) });
    expect(started.json()).toMatchObject({ status: "action" });
    const { orderId, clientSecret } = started.json();
    expect(clientSecret).toMatch(/_secret_/);
    expect((await db.query("SELECT count(*)::int AS n FROM gift_certificates WHERE business_id = $1", [t.businessId])).rows[0].n).toBe(0);
    // The buyer passes the bank's check; Stripe now says it's paid.
    const pi = [...intents.values()].find((i) => i.metadata.order === orderId)!;
    pi.status = "succeeded";
    const done = await t.pub("POST", `/orders/${orderId}/finish`);
    expect(done.json()).toMatchObject({ status: "paid", deliveredTo: "you" });
    expect((await t.pub("POST", `/orders/${orderId}/finish`)).json().status).toBe("paid");
    expect((await db.query("SELECT count(*)::int AS n FROM gift_certificates WHERE business_id = $1", [t.businessId])).rows[0].n).toBe(1);
    // Emailed to the buyer, to print or forward.
    await expect.poll(() => inbox.filter((m) => m.to === "jamie@example.com" && /sent you a \$50\.00 gift certificate/.test(m.raw)).length).toBeGreaterThan(0);
  });

  it("a buyer who leaves during the bank's check still gets the certificate (the background check finishes it)", async () => {
    const t = await practice({ feeBps: 0 });
    const started = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_3dsleft", choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({}) });
    const { orderId } = started.json();
    // Too new to check (the page may still finish it).
    expect(await checkWaitingGiftOrders(db, crypto, stripeApi(stripeBase))).toEqual({ paid: 0, failed: 0 });
    await db.query("UPDATE online_gift_orders SET created_at = now() - interval '5 minutes' WHERE id = $1", [orderId]);
    expect((await checkWaitingGiftOrders(db, crypto, stripeApi(stripeBase))).paid).toBe(0); // the bank's check isn't done
    [...intents.values()].find((i) => i.metadata.order === orderId)!.status = "succeeded";
    expect((await checkWaitingGiftOrders(db, crypto, stripeApi(stripeBase))).paid).toBe(1);
    expect((await db.query("SELECT status FROM online_gift_orders WHERE id = $1", [orderId])).rows[0].status).toBe("paid");
    expect((await db.query("SELECT count(*)::int AS n FROM gift_certificates WHERE business_id = $1", [t.businessId])).rows[0].n).toBe(1);
    // Checked again: nothing more.
    expect((await checkWaitingGiftOrders(db, crypto, stripeApi(stripeBase))).paid).toBe(0);
    // An abandoned order is closed after a day.
    const other = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_3dsgone", choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({}) });
    await db.query("UPDATE online_gift_orders SET created_at = now() - interval '2 days' WHERE id = $1", [other.json().orderId]);
    await checkWaitingGiftOrders(db, crypto, stripeApi(stripeBase));
    expect((await db.query("SELECT status FROM online_gift_orders WHERE id = $1", [other.json().orderId])).rows[0].status).toBe("failed");
  });

  it("emails on a chosen day, and checks what is offered", async () => {
    const t = await practice({ feeBps: 0 });
    const day = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const r = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_later", choice: { amountCents: 7500 }, expectedTotalCents: 7500, ...buyer({ deliverOn: day }) });
    expect(r.json()).toMatchObject({ status: "paid", deliverOn: day });
    const g = (await db.query("SELECT deliver_at, delivered_at FROM gift_certificates WHERE business_id = $1", [t.businessId])).rows[0];
    expect(g.delivered_at).toBeNull();
    expect(new Date(g.deliver_at).toISOString().slice(0, 10)).toBe(day);

    expect((await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_x", choice: { amountCents: 7500 }, expectedTotalCents: 7500, ...buyer({ recipientEmail: "" }) })).json().message).toMatch(/recipient's email/);
    expect((await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_x", choice: { amountCents: 7500 }, expectedTotalCents: 7500, ...buyer({ website: "spam" }) })).statusCode).toBe(400);
    // Services off: a service can't be bought.
    await t.req("PUT", "/online-gifts", { enabled: true, amountsCents: [7500], minCents: null, maxCents: null, services: false });
    expect((await t.pub("GET", "")).json().services).toEqual([]);
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_x", choice: { serviceId: t.svc } })).statusCode).toBe(400);
    expect((await t.pub("POST", "/quote", { confirmationTokenId: "ctoken_x", choice: { amountCents: 4000 } })).json().message).toBe("Choose one of the amounts.");
    // Disconnecting Stripe takes the page down.
    await t.req("DELETE", "/stripe");
    expect((await t.pub("GET", "")).statusCode).toBe(404);
  });

  it("can't be entered by hand as an online card payment at checkout", async () => {
    const t = await practice({ connect: false });
    const r = await t.req("POST", "/sales", { lines: [{ kind: "custom", name: "Thing", unitCents: 1000, quantity: 1, taxable: false }], payments: [{ method: "card_online", amountCents: 1000 }] });
    expect(r.statusCode).toBe(400);
  });

  it("refunds an online order in one step: the card through Stripe, the sale, and the certificate voided; the books net to zero", async () => {
    const t = await practice();
    const bought = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditR1", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    expect(bought.json().status).toBe("paid");
    const o = (await db.query("SELECT id, sale_id, gift_id, payment_intent_id FROM online_gift_orders WHERE business_id = $1", [t.businessId])).rows[0];
    const receipt = () => t.req("GET", `/sales/${o.sale_id}`).then((r) => r.json());
    expect((await receipt()).onlineOrder).toEqual({ refunded: false, canRefund: true, problem: null });

    // A Stripe payment can't be "refunded" by just recording it.
    expect((await t.req("POST", `/sales/${o.sale_id}/refund`, { method: "card_online", amountCents: 5150 })).json().message).toMatch(/Refund this order/);
    // Staff can't refund money through Stripe.
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    const url = `/api/businesses/${t.businessId}/sales/${o.sale_id}/refund-online-order`;
    expect((await app.inject({ method: "POST", url, headers: { ...H, cookie: staff.cookie }, payload: {} })).statusCode).toBe(403);
    expect(refunds).toHaveLength(0);

    const r = await t.req("POST", `/sales/${o.sale_id}/refund-online-order`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().refundedCents).toBe(5150);
    // Stripe: the whole payment, our order id only, refunded once per order.
    expect(refunds).toHaveLength(1);
    expect(refunds[0]!.form.get("payment_intent")).toBe(o.payment_intent_id);
    expect(refunds[0]!.key).toBe(`refund-${o.id}`);
    expect(refunds[0]!.form.toString()).not.toMatch(/Pat|Jamie|example/i);
    // A second press refunds nothing more.
    expect((await t.req("POST", `/sales/${o.sale_id}/refund-online-order`, {})).statusCode).toBe(409);
    expect(refunds).toHaveLength(1);

    const after = await receipt();
    expect(after.onlineOrder).toMatchObject({ refunded: true, canRefund: false });
    expect(after.refunds).toEqual([expect.objectContaining({ method: "card_online", amountCents: 5150 })]);
    expect((await db.query("SELECT voided_at IS NOT NULL AS void, void_refund_cents, voided_by_order_refund FROM gift_certificates WHERE id = $1", [o.gift_id])).rows[0]).toEqual({ void: true, void_refund_cents: 0, voided_by_order_refund: true });
    expect((await t.req("GET", "/gift-certificates")).json().outstandingCents).toBe(0);

    // The books: in and back out the same day, nothing earned.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const report = async (id: string) => (await t.req("GET", `/reports/${id}?from=${today}&to=${today}`)).json();
    expect((await t.req("GET", `/sales?from=${today}&to=${today}`)).json().summary.netCents).toBe(0);
    const pl = await report("profit-loss");
    expect(pl.summary.find((x: { label: string }) => x.label === "Income").cents).toBe(0);
    const money = await report("money-in-out");
    expect(money.summary).toEqual([expect.objectContaining({ cents: 5150 }), expect.objectContaining({ cents: 5150 }), expect.objectContaining({ cents: 0 })]);

    // The activity log: ids and amounts only.
    const audit = (await db.query("SELECT outcome, metadata FROM audit_events WHERE business_id = $1 AND action = 'online_gift.refund' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.outcome)).toEqual(["success", "failure"]);
    expect(JSON.stringify(audit)).not.toMatch(/Pat|Jamie|example/);
  });

  it("untangles a refund recorded twice: undo the hand refund and the void's money, then Refund this order", async () => {
    const t = await practice();
    await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditU1", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    const o = (await db.query("SELECT id, sale_id, gift_id, payment_intent_id FROM online_gift_orders WHERE business_id = $1", [t.businessId])).rows[0];
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const net = async () => (await t.req("GET", `/sales?from=${today}&to=${today}`)).json().summary;

    // Now refused: a hand refund of an online order, and money back on voiding its certificate.
    expect((await t.req("POST", `/sales/${o.sale_id}/refund`, { method: "other", amountCents: 5150 })).json().message).toMatch(/Refund this order/);
    const voidMoney = await t.req("POST", `/gift-certificates/${o.gift_id}/void`, { method: "cash", amountCents: 5000 });
    expect(voidMoney.statusCode).toBe(400);
    expect(voidMoney.json().message).toMatch(/bought online/);
    const gift = (await t.req("GET", `/gift-certificates/${o.gift_id}`)).json();
    expect(gift).toMatchObject({ boughtOnline: true, saleRefunded: false, voided: false, saleId: o.sale_id });

    // What the app allowed before: the receipt refunded by hand as Other, then the certificate voided with $50 cash back.
    const owner = (await db.query("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner'", [t.businessId])).rows[0].user_id;
    await db.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, refund_date, created_by) VALUES ($1,'other',5150,$2,$3)", [o.sale_id, today, owner]);
    await db.query("UPDATE gift_certificates SET voided_at = now(), voided_date = $2, void_refund_cents = 5000, void_method = 'cash' WHERE id = $1", [o.gift_id, today]);
    expect(await net()).toMatchObject({ netCents: -5000 });
    let receipt = (await t.req("GET", `/sales/${o.sale_id}`)).json();
    expect(receipt.onlineOrder.canRefund).toBe(false);
    const handRefund = receipt.refunds[0];
    expect(handRefund).toMatchObject({ method: "other", amountCents: 5150, canUndo: true });

    // Only owners and admins can undo.
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    const asStaff = (url: string) => app.inject({ method: "POST", url: `/api/businesses/${t.businessId}${url}`, headers: { ...H, cookie: staff.cookie }, payload: {} });
    expect((await asStaff(`/sales/${o.sale_id}/refunds/${handRefund.id}/undo`)).statusCode).toBe(403);
    expect((await asStaff(`/gift-certificates/${o.gift_id}/undo-void-refund`)).statusCode).toBe(403);

    expect((await t.req("POST", `/gift-certificates/${o.gift_id}/undo-void-refund`, {})).statusCode).toBe(200);
    expect((await t.req("POST", `/gift-certificates/${o.gift_id}/undo-void-refund`, {})).statusCode).toBe(400);
    expect((await t.req("POST", `/sales/${o.sale_id}/refunds/${handRefund.id}/undo`, {})).statusCode).toBe(200);
    expect((await t.req("POST", `/sales/${o.sale_id}/refunds/${handRefund.id}/undo`, {})).statusCode).toBe(404);
    expect(await net()).toMatchObject({ netCents: 5150 });
    // The undone refund is kept on record.
    expect((await db.query("SELECT method, amount_cents, undone_by FROM sale_refunds_undone WHERE id = $1", [handRefund.id])).rows[0]).toEqual({ method: "other", amount_cents: 5150, undone_by: owner });
    expect((await db.query("SELECT void_refund_cents, void_refund_undone_cents FROM gift_certificates WHERE id = $1", [o.gift_id])).rows[0]).toEqual({ void_refund_cents: 0, void_refund_undone_cents: 5000 });

    // Now the money really goes back through Stripe, once.
    receipt = (await t.req("GET", `/sales/${o.sale_id}`)).json();
    expect(receipt.onlineOrder).toEqual({ refunded: false, canRefund: true, problem: null });
    const r = await t.req("POST", `/sales/${o.sale_id}/refund-online-order`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(await net()).toMatchObject({ netCents: 0, refundedCents: 5150 });
    expect((await t.req("GET", `/sales/${o.sale_id}`)).json().refunds).toEqual([expect.objectContaining({ method: "card_online", amountCents: 5150, canUndo: false })]);
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today}&to=${today}`)).json();
    expect(pl.summary.find((x: { label: string }) => x.label === "Income").cents).toBe(0);

    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action IN ('sale.refund_undo','gift.void_refund_undo') ORDER BY seq", [t.businessId])).rows;
    expect(audit).toEqual([
      { action: "gift.void_refund_undo", metadata: { refundCents: 5000 } },
      { action: "sale.refund_undo", metadata: { amountCents: 5150, method: "other" } },
    ]);
  });

  it("records an order Stripe already refunded in its dashboard, and keeps a certificate voided with nothing back void", async () => {
    const t = await practice();
    await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditD1", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    const o = (await db.query("SELECT sale_id, gift_id, payment_intent_id FROM online_gift_orders WHERE business_id = $1", [t.businessId])).rows[0];
    expect((await t.req("POST", `/gift-certificates/${o.gift_id}/void`, { method: "cash", amountCents: 0 })).statusCode).toBe(200);
    const voidedDate = (await db.query("SELECT voided_date FROM gift_certificates WHERE id = $1", [o.gift_id])).rows[0].voided_date;
    refundedInDashboard.add(o.payment_intent_id);
    const r = await t.req("POST", `/sales/${o.sale_id}/refund-online-order`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ refundedCents: 5150, alreadyInStripe: true });
    expect((await db.query("SELECT voided_date, void_refund_cents, voided_by_order_refund FROM gift_certificates WHERE id = $1", [o.gift_id])).rows[0]).toEqual({ voided_date: voidedDate, void_refund_cents: 0, voided_by_order_refund: true });
  });

  it("refunding a receipt in full voids the certificates it sold, and voiding one then gives no money back again", async () => {
    const t = await practice({ connect: false });
    const line = (name: string) => ({ kind: "gift", name: "Gift certificate", unitCents: 2500, quantity: 1, taxable: false, gift: { recipientName: name, fromName: "Jamie", design: "classic", deliver: "print" } });
    const sell = async (name: string) => {
      const r = await t.req("POST", "/sales", { lines: [line(name)], payments: [{ method: "cash", amountCents: 2500 }] });
      expect(r.statusCode, r.body).toBe(201);
      const saleId = r.json().id as string;
      const giftId = (await db.query("SELECT id FROM gift_certificates WHERE sale_id = $1", [saleId])).rows[0].id as string;
      return { saleId, giftId };
    };
    const voided = async (id: string) => (await db.query("SELECT voided_at IS NOT NULL AS v, void_refund_cents, voided_by_order_refund FROM gift_certificates WHERE id = $1", [id])).rows[0];

    // Part refunded: the certificate stays; voiding it can't give money back a second time.
    const a = await sell("Avery Stone");
    expect((await t.req("POST", `/sales/${a.saleId}/refund`, { method: "cash", amountCents: 1000 })).statusCode).toBe(201);
    expect(await voided(a.giftId)).toEqual({ v: false, void_refund_cents: 0, voided_by_order_refund: false });
    expect((await t.req("GET", `/gift-certificates/${a.giftId}`)).json().saleRefunded).toBe(true);
    const twice = await t.req("POST", `/gift-certificates/${a.giftId}/void`, { method: "cash", amountCents: 1500 });
    expect(twice.statusCode).toBe(400);
    expect(twice.json().message).toMatch(/already refunded/);
    // The rest refunded on the receipt: the certificate is voided with it, nothing given back twice.
    expect((await t.req("POST", `/sales/${a.saleId}/refund`, { method: "cash", amountCents: 1500 })).statusCode).toBe(201);
    expect(await voided(a.giftId)).toEqual({ v: true, void_refund_cents: 0, voided_by_order_refund: true });

    // Undoing a refund written down by mistake brings the certificate back.
    const b = await sell("Riley Park");
    expect((await t.req("POST", `/sales/${b.saleId}/refund`, { method: "other", amountCents: 2500 })).statusCode).toBe(201);
    expect((await voided(b.giftId)).v).toBe(true);
    const refundId = (await t.req("GET", `/sales/${b.saleId}`)).json().refunds[0].id;
    expect((await t.req("POST", `/sales/${b.saleId}/refunds/${refundId}/undo`, {})).statusCode).toBe(200);
    expect(await voided(b.giftId)).toEqual({ v: false, void_refund_cents: 0, voided_by_order_refund: false });

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const sum = (await t.req("GET", `/sales?from=${today}&to=${today}`)).json().summary;
    expect(sum.netCents).toBe(2500);
    expect((await t.req("GET", "/gift-certificates")).json().outstandingCents).toBe(2500);
  });

  it("an unexpected error shows a short code the owner can read off the screen, with no data in it", async () => {
    const t = await practice({ connect: false });
    const r = await t.req("POST", "/sales", { lines: [{ kind: "gift", name: "Gift certificate", unitCents: 2500, quantity: 1, taxable: false, gift: { recipientName: "Avery Stone", fromName: "Jamie", design: "classic", deliver: "print" } }], payments: [{ method: "cash", amountCents: 2500 }] });
    const giftId = (await db.query("SELECT id FROM gift_certificates WHERE sale_id = $1", [r.json().id])).rows[0].id;
    await db.query("UPDATE gift_certificates SET from_name_enc = 'v2.nokey.a.b.c' WHERE id = $1", [giftId]);
    const res = await t.req("GET", `/gift-certificates/${giftId}`);
    expect(res.statusCode).toBe(500);
    expect(res.json().message).toBe("Something went wrong (error code Error-decrypt-GET-gift-certificates/:giftId).");
  });

  it("removes a test purchase as if it never happened, only once Stripe's live keys show it wasn't real", async () => {
    const t = await practice();
    const bought = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditT1", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    expect(bought.json().status).toBe("paid");
    const o = (await db.query("SELECT sale_id, gift_id FROM online_gift_orders WHERE business_id = $1", [t.businessId])).rows[0];
    const remove = () => t.req("POST", `/sales/${o.sale_id}/remove-test-order`, {});
    // With test keys the app can't tell, and staff can't remove anything.
    expect((await remove()).json().message).toMatch(/test keys right now/);
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    expect((await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/sales/${o.sale_id}/remove-test-order`, headers: { ...H, cookie: staff.cookie }, payload: {} })).statusCode).toBe(403);

    // A real (live) payment is never removed.
    expect((await t.req("PUT", "/stripe", { publishableKey: "pk_live_abc123", secretKey: "sk_live_good" })).statusCode).toBe(200);
    const real = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditT2", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    expect(real.json().status).toBe("paid");
    const realSale = (await db.query("SELECT sale_id FROM online_gift_orders WHERE business_id = $1 AND sale_id <> $2", [t.businessId, o.sale_id])).rows[0].sale_id;
    const refused = await t.req("POST", `/sales/${realSale}/remove-test-order`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/real money/);

    // The test one goes: sale, certificate and order, and the day's totals no longer count it.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
    const r = await remove();
    expect(r.statusCode, r.body).toBe(200);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM sales WHERE id = $1", [o.sale_id])).rows[0].n).toBe(0);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM gift_certificates WHERE id = $1", [o.gift_id])).rows[0].n).toBe(0);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM online_gift_orders WHERE sale_id = $1", [o.sale_id])).rows[0].n).toBe(0);
    const sum = (await t.req("GET", `/sales?from=${today}&to=${today}`)).json().summary;
    expect(sum.netCents).toBe(5150); // only the real one
    expect((await t.req("GET", "/gift-certificates")).json().outstandingCents).toBe(5000);
    expect((await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'online_gift.remove_test'", [t.businessId])).rows).toEqual([{ resource_id: o.sale_id, metadata: {} }]);
  });

  it("sends no surcharge for a debit card, and tells the buyer when Stripe won't take the fee on a card", async () => {
    const t = await practice();
    const before = charges.length;
    const debit = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_debitS1", choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({ deliver: "me" }) });
    expect(debit.json().status).toBe("paid");
    expect(charges[before]!.form.has("amount_details[surcharge][amount]")).toBe(false);
    expect(charges[before]!.version).toBe("2025-03-31.basil");

    const refused = await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditnosurcharge", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({ deliver: "me" }) });
    expect(refused.statusCode, refused.body).toBe(402);
    expect(refused.json().message).toMatch(/credit card surcharge can't be added for this card, so it wasn't charged/);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM online_gift_orders WHERE business_id = $1 AND status = 'failed'", [t.businessId])).rows[0].n).toBe(1);
  });

  it("won't refund an order in one step once part of the certificate was used", async () => {
    const t = await practice();
    await t.pub("POST", "/buy", { confirmationTokenId: "ctoken_creditR2", choice: { amountCents: 5000 }, expectedTotalCents: 5150, ...buyer({}) });
    const o = (await db.query("SELECT o.sale_id, g.code_enc FROM online_gift_orders o JOIN gift_certificates g ON g.id = o.gift_id WHERE o.business_id = $1", [t.businessId])).rows[0];
    const used = await t.req("POST", "/sales", { lines: [{ kind: "custom", name: "Hot stones", unitCents: 2000, quantity: 1, taxable: false }], payments: [{ method: "gift", amountCents: 2000, giftCode: crypto.decrypt(o.code_enc) }] });
    expect(used.statusCode, used.body).toBe(201);
    const receipt = (await t.req("GET", `/sales/${o.sale_id}`)).json();
    expect(receipt.onlineOrder).toMatchObject({ refunded: false, canRefund: false, problem: expect.stringMatching(/already used/) });
    const before = refunds.length;
    expect((await t.req("POST", `/sales/${o.sale_id}/refund-online-order`, {})).statusCode).toBe(409);
    expect(refunds).toHaveLength(before);
  });

  it("lets only owners and admins change it, and the page allows Stripe's card form", async () => {
    const t = await practice();
    const staff = await signUp(app);
    const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.businessId, staffId]);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/online-gifts`, headers: { cookie: staff.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: `/api/businesses/${t.businessId}/stripe`, headers: { ...H, cookie: staff.cookie }, payload: { publishableKey: "pk_test_abc", secretKey: "sk_test_good" } })).statusCode).toBe(403);
    const page = await app.inject({ method: "GET", url: `/gift/${t.slug}` });
    expect(page.headers["content-security-policy"]).toContain("https://js.stripe.com");
    const other = await app.inject({ method: "GET", url: "/clients" });
    expect(other.headers["content-security-policy"]).not.toContain("stripe");
  });
});

describe("gift certificates in the client portal", () => {
  it("puts the sale on the buyer's own record, lists what they bought without the code or balance, and emails it again", async () => {
    const t = await practice();
    await db.query("UPDATE businesses SET portal_enabled = true WHERE id = $1", [t.businessId]);
    const email = `buyer${n}@example.com`;
    const add = async (name: string, e: string) => (await t.req("POST", "/clients", { name, email: e })).json().id as string;
    const [jamie, sam] = [await add("Jamie Rivera", email), await add("Sam Lee", `sam${n}@example.com`)];
    const call = (method: "GET" | "POST", url: string, payload?: object, cookie = "") => app.inject({ method, url: `/api/portal/${t.slug}${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
    const signIn = async (e: string) => {
      await call("POST", "/code", { email: e });
      return `sas_portal=${(await call("POST", "/login", { email: e, code: lastPortalCode(e) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    };
    const [mine, theirs] = [await signIn(email), await signIn(`sam${n}@example.com`)];
    expect((await call("GET", "")).json().giftsPath).toBe(`/gift/${t.slug}`);

    const to = `pat${n}@example.com`;
    const buy = (over: object, cookie = mine) =>
      call("POST", "/gift-buy", { confirmationTokenId: `ctoken_debitp${n}a`, choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({ recipientEmail: to, fromName: "Mom and Dad", buyerEmail: `other${n}@example.com` }), clientId: jamie, ...over }, cookie);
    expect((await buy({}, "sas_portal=nope")).statusCode).toBe(401);
    expect((await buy({ clientId: sam })).statusCode).toBe(404);
    expect((await buy({})).statusCode).toBe(201);

    // On Jamie's record and in their receipts; the From name and receipt email were for this gift only.
    const sale = (await db.query("SELECT client_id FROM sales WHERE business_id = $1", [t.businessId])).rows;
    expect(sale).toEqual([{ client_id: jamie }]);
    expect((await call("GET", "/me", undefined, mine)).json().receipts).toMatchObject([{ totalCents: 5000, items: ["Gift certificate (online)"] }]);
    expect((await t.req("GET", "/clients")).json().clients.find((c: { id: string }) => c.id === jamie)).toMatchObject({ name: "Jamie Rivera", email });
    expect(inbox.filter((m) => m.to === `other${n}@example.com`)).toHaveLength(1);
    // Buying a gift online isn't coming in.
    expect((await t.req("GET", "/campaigns/audience?audience=recent&days=30")).json().count).toBe(0);
    // Bought by someone not signed in, even with an id: on nobody's record.
    expect((await t.pub("POST", "/buy", { confirmationTokenId: `ctoken_debitp${n}b`, choice: { amountCents: 5000 }, expectedTotalCents: 5000, ...buyer({ recipientEmail: to }), clientId: jamie })).statusCode).toBe(201);

    const list = await call("GET", "/gifts", undefined, mine);
    expect(list.json().gifts).toMatchObject([{ clientId: jamie, recipient: "Pat Morgan", amountCents: 5000, state: "sent", email: to, toBuyer: false, canSend: true }]);
    const gift = (await db.query("SELECT id, code_enc FROM gift_certificates WHERE id = $1", [list.json().gifts[0].id])).rows[0];
    expect(list.body).not.toContain(crypto.decrypt(gift.code_enc));
    expect((await call("GET", "/gifts", undefined, theirs)).json().gifts).toEqual([]);

    // Again to the same address, three times a day at most; never by anyone else.
    const again = (cookie = mine) => call("POST", `/gifts/${gift.id}/send`, {}, cookie);
    expect((await again(theirs)).statusCode).toBe(404);
    const before = inbox.filter((m) => m.to === to).length;
    expect((await again()).statusCode).toBe(200);
    expect((await again()).statusCode).toBe(200);
    expect(inbox.filter((m) => m.to === to)).toHaveLength(before + 2);
    expect((await again()).statusCode).toBe(429);
    // An address the team changed isn't shown to the buyer.
    await db.query("UPDATE gift_certificates SET recipient_email_enc = $2 WHERE id = $1", [gift.id, crypto.encrypt("private@example.com")]);
    expect((await call("GET", "/gifts", undefined, mine)).json().gifts[0].email).toBeNull();
    await db.query("UPDATE online_gift_orders SET refunded_at = now() WHERE gift_id = $1", [gift.id]);
    expect((await call("GET", "/gifts", undefined, mine)).json().gifts[0]).toMatchObject({ state: "refunded", canSend: false });
    expect((await again()).statusCode).toBe(409);
    const log = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action IN ('portal.gifts_view','gift.send')", [t.businessId])).rows;
    expect(log.length).toBeGreaterThan(3);
    expect(JSON.stringify(log)).not.toMatch(/Pat|example\.com/);
  });
});
