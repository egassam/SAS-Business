import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { checkWaitingInvoicePayments } from "../src/routes/invoice-pay.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe's API: the card token's name says what happens.
type FakeIntent = { id: string; status: string; amount: number; client_secret: string; metadata: Record<string, string> };
const intents = new Map<string, FakeIntent>();
const byKey = new Map<string, FakeIntent>();
const charges: Array<{ form: URLSearchParams; key: string | undefined }> = [];
const refunds: Array<{ form: URLSearchParams; key: string }> = [];
let stripeServer: Server;
let stripeBase = "";
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];
const PUBLIC = "https://app.example.com";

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
      if (req.method === "GET" && token) {
        // A bank account (ACH) or Cash App Pay, by the token's name (owner, 2026-12-22).
        if (token.includes("bank")) return send(200, { id: token, payment_method_preview: { type: "us_bank_account" } });
        if (token.includes("cashapp")) return send(200, { id: token, payment_method_preview: { type: "cashapp" } });
        return send(200, { id: token, payment_method_preview: { type: "card", card: { funding: token.includes("debit") ? "debit" : "credit" } } });
      }
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string | undefined;
        charges.push({ form, key });
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const t = form.get("confirmation_token")!;
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_inv_${intents.size + 1}`;
        const pi: FakeIntent = { id, status: t.includes("3ds") || t.includes("cashapp") ? "requires_action" : t.includes("bank") ? "processing" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x`, metadata: { order: form.get("metadata[order]")! } };
        intents.set(id, pi);
        if (key) byKey.set(key, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        const form = new URLSearchParams(body);
        refunds.push({ form, key: req.headers["idempotency-key"] as string });
        const pi = intents.get(form.get("payment_intent")!);
        if (!pi) return send(404, { error: { type: "invalid_request_error", message: "No such payment_intent" } });
        return send(200, { id: `re_${pi.id}`, status: "succeeded", amount: pi.amount });
      }
      const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_inv_\d+)$/)?.[1];
      if (req.method === "GET" && id && intents.has(id)) return send(200, intents.get(id)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase, PUBLIC_URL: PUBLIC }));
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

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
/** Quoted-printable email text, joined back up. */
const plain = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const linkIn = (raw: string) => plain(raw).match(/https:\/\/app\.example\.com\/pay\/([A-Za-z0-9_-]+)/)?.[1] ?? null;

let n = 0;
async function practice(opts: { stripe?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const remoteAddress = `10.1.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/api/pay${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  if (opts.stripe !== false) expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const client = (await req("POST", "/clients", { name: "Lakeside Senior Center", email: `billing${n}@lakeside.example` })).json().id as string;
  const invoice = async (unitCents = 30000) => {
    const id = (await req("POST", "/invoices", { clientId: client, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage, 4 hours", quantityHundredths: 100, unitCents }] })).json().id as string;
    const sent = await req("POST", `/invoices/${id}/send`, { how: "email", to: `billing${n}@lakeside.example` });
    expect(sent.statusCode, sent.body).toBe(200);
    return id;
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  return { businessId, req, pub, client, invoice, member, email: `billing${n}@lakeside.example` };
}

describe("paying invoices by card", () => {
  it("emails a pay link; the page shows only what's owed; a card payment is recorded once, with a receipt", async () => {
    const t = await practice();
    const id = await t.invoice(30000);
    const mail = inbox.filter((m) => m.to === t.email).at(-1)!;
    const token = linkIn(mail.raw);
    expect(token, "pay link in the invoice email").toBeTruthy();
    expect(plain(mail.raw)).toContain("Pay $300.00 by card");

    // The page: business, invoice number, due date and amount; no client name or services.
    const page = await t.pub("GET", `/${token}`);
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ business: "BCS Wellness", invoiceNumber: expect.stringMatching(/^INV-/), balanceCents: 30000, cardsOn: true, publishableKey: "pk_test_abc123" });
    expect(page.body).not.toMatch(/Lakeside|Chair massage|sk_test/);
    expect((await app.inject({ method: "GET", url: `/pay/${token}` })).headers["content-security-policy"]).toContain("https://js.stripe.com");
    expect((await t.pub("GET", "/not-a-real-link-but-long-enough")).statusCode).toBe(404);

    // The amount must be what's owed right now.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_a", expectedCents: 1000 })).statusCode).toBe(409);
    // A declined card records nothing.
    const declined = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_declined_a", expectedCents: 30000 });
    expect(declined.statusCode).toBe(402);
    expect(declined.json().message).toBe("Your card was declined.");

    const paid = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_b", expectedCents: 30000 });
    expect(paid.statusCode, paid.body).toBe(201);
    expect(paid.json()).toEqual({ status: "paid", balanceCents: 0 });
    // Stripe gets the amount and our id only.
    const charge = charges.find((c) => c.form.get("confirmation_token") === "ctoken_credit_b")!;
    expect(charge.form.get("amount")).toBe("30000");
    expect(charge.form.toString()).not.toMatch(/Lakeside|massage|billing/i);
    // A double click with the same card token charges nothing more.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_b", expectedCents: 30000 })).statusCode).toBe(409);

    const v = (await t.req("GET", `/invoices/${id}`)).json();
    expect(v.status).toBe("paid");
    expect(v.payments).toEqual([expect.objectContaining({ method: "card_online", amountCents: 30000, removed: false })]);
    expect((await db.query("SELECT count(*)::int AS n FROM invoice_payments WHERE invoice_id = $1", [id])).rows[0].n).toBe(1);
    await expect.poll(() => inbox.filter((m) => m.to === t.email && m.raw.includes("Payment received")).length).toBe(1);
    expect(plain(inbox.find((m) => m.to === t.email && m.raw.includes("Payment received"))!.raw)).toContain("This invoice is paid in full.");
    expect((await t.pub("GET", `/${token}`)).json().balanceCents).toBe(0);

    // Counted as money taken in.
    const money = (await t.req("GET", `/reports/money-in-out?from=${today()}&to=${today()}`)).json();
    expect(money.summary[0]).toMatchObject({ label: "Money in", cents: 30000 });

    // The activity log: ids and amounts only.
    const audit = (await db.query("SELECT outcome, metadata FROM audit_events WHERE business_id = $1 AND action = 'invoice.card_payment' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.outcome)).toEqual(["failure", "success"]);
    expect(JSON.stringify(audit)).not.toMatch(/Lakeside|massage|example/i);
  });

  it("adds the credit card surcharge on top: told in the email, shown before paying, income of its own", async () => {
    const t = await practice();
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
    const id = await t.invoice(30000);
    const mail = plain(inbox.filter((m) => m.to === t.email).at(-1)!.raw);
    expect(mail).toContain("A 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.");
    const token = linkIn(mail)!;
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ balanceCents: 30000, feeBps: 300, surchargeNotice: expect.stringMatching(/^A 3% surcharge/) });
    expect((await t.pub("POST", `/${token}/quote`, { confirmationTokenId: "ctoken_debit_q" })).json()).toMatchObject({ amountCents: 30000, feeCents: 0, totalCents: 30000 });
    expect((await t.pub("POST", `/${token}/quote`, { confirmationTokenId: "ctoken_credit_q" })).json()).toEqual({ amountCents: 30000, feeCents: 900, totalCents: 30900, feeLabel: "Credit card surcharge (3%)" });
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_q", expectedCents: 30000 })).json().message).toMatch(/total with this card is \$309\.00/);
    const paid = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_q", expectedCents: 30000, expectedTotalCents: 30900 });
    expect(paid.statusCode, paid.body).toBe(201);
    expect(paid.json()).toEqual({ status: "paid", balanceCents: 0 });
    const charge = charges.find((c) => c.form.get("confirmation_token") === "ctoken_credit_q")!;
    expect(charge.form.get("amount")).toBe("30900");
    expect(charge.form.get("amount_details[surcharge][amount]")).toBe("900");
    // The invoice gets 300.00; the 9.00 is surcharge income, and money in is the whole 309.00.
    const v = (await t.req("GET", `/invoices/${id}`)).json();
    expect(v.payments).toEqual([expect.objectContaining({ amountCents: 30000, feeCents: 900 })]);
    await expect.poll(() => inbox.filter((m) => m.to === t.email && m.raw.includes("Payment received")).length).toBe(1);
    expect(plain(inbox.find((m) => m.to === t.email && m.raw.includes("Payment received"))!.raw)).toContain("$309.00 for invoice");
    const money = (await t.req("GET", `/reports/money-in-out?from=${today()}&to=${today()}`)).json();
    expect(money.summary[0]).toMatchObject({ label: "Money in", cents: 30900 });
    const pl = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    const rows = pl.tables.flatMap((x: { rows: Array<{ cells: unknown[] }> }) => x.rows.map((r) => r.cells));
    expect(rows).toContainEqual(["Credit card surcharges", 900]);
    // A refund gives back the whole card payment, surcharge included.
    const r = await t.req("POST", `/invoices/${id}/payments/${v.payments[0].id}/refund`);
    expect(r.json()).toEqual({ ok: true, refundedCents: 30900 });
    const after = (await t.req("GET", `/reports/profit-loss?from=${today()}&to=${today()}`)).json();
    expect(after.tables.flatMap((x: { rows: Array<{ cells: unknown[] }> }) => x.rows.map((r) => r.cells[0]))).not.toContain("Credit card surcharges");
  });

  it("finishes after the bank's check, only one payment at a time, and the background check finishes one the client left", async () => {
    const t = await practice();
    await t.invoice(12000);
    const token = linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)!;
    const r = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_3ds_a", expectedCents: 12000 });
    expect(r.json()).toMatchObject({ status: "action", clientSecret: expect.stringContaining("_secret_") });
    // While that one waits for the bank, another card can't pay the same invoice.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_c", expectedCents: 12000 })).json().message).toMatch(/being finished/);
    // Not done yet: nothing recorded.
    expect((await t.pub("POST", `/${token}/attempts/${r.json().attemptId}/finish`)).json().status).toBe("action");
    // The client passed the bank's check but closed the page: the background check records it.
    intents.get(`pi_inv_${intents.size}`)!.status = "succeeded";
    await db.query("UPDATE invoice_card_attempts SET created_at = now() - interval '5 minutes' WHERE id = $1", [r.json().attemptId]);
    expect(await checkWaitingInvoicePayments(db, crypto, stripeApi(stripeBase))).toMatchObject({ paid: 1 });
    expect((await t.pub("GET", `/${token}`)).json().balanceCents).toBe(0);
    // Finishing again records nothing more.
    expect((await t.pub("POST", `/${token}/attempts/${r.json().attemptId}/finish`)).json()).toEqual({ status: "paid", balanceCents: 0 });
    expect((await db.query("SELECT count(*)::int AS n FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.business_id = $1", [t.businessId])).rows[0].n).toBe(1);
  });

  it("refunds a card payment through Stripe (owners and admins); it can't be removed by hand", async () => {
    const t = await practice();
    const id = await t.invoice(5000);
    const token = linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)!;
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_d", expectedCents: 5000 })).statusCode).toBe(201);
    const p = (await t.req("GET", `/invoices/${id}`)).json().payments[0];
    expect((await t.req("DELETE", `/invoices/${id}/payments/${p.id}`)).json().message).toMatch(/Refund through Stripe/);
    // A bookkeeper can record payments but not send money back through Stripe.
    const bookkeeper = await t.member("bookkeeper");
    expect((await t.req("POST", `/invoices/${id}/payments/${p.id}/refund`, {}, bookkeeper)).statusCode).toBe(403);
    const before = refunds.length;
    const r = await t.req("POST", `/invoices/${id}/payments/${p.id}/refund`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(refunds.length).toBe(before + 1);
    expect(refunds.at(-1)!.key).toBe(`invoice-refund-${p.id}`);
    const v = (await t.req("GET", `/invoices/${id}`)).json();
    expect(v.payments[0]).toMatchObject({ method: "card_online", removed: true });
    expect(v.balanceCents).toBe(5000);
    expect((await t.req("POST", `/invoices/${id}/payments/${p.id}/refund`, {})).statusCode).toBe(409);
    expect(refunds.length).toBe(before + 1);
  });

  it("says text instead of call when the business takes texts only", async () => {
    const t = await practice();
    const s = (await t.req("GET", "/email/settings")).json();
    expect(s.phoneVia).toBe("call");
    expect((await t.req("PUT", "/email/settings", { ...s, password: undefined, hasPassword: undefined, phoneVia: "text" })).statusCode).toBe(200);
    expect((await t.req("GET", "/email/settings")).json().phoneVia).toBe("text");
    expect((await t.req("PUT", "/email/settings", { ...s, password: undefined, hasPassword: undefined, phoneVia: "fax" })).statusCode).toBe(400);
    await t.invoice(2000);
    const mail = plain(inbox.filter((m) => m.to === t.email).at(-1)!.raw);
    expect(mail).toContain("Questions? Text (785) 555-0100.");
    expect(mail).not.toMatch(/Call \(785\)/);
    const token = linkIn(mail)!;
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ phone: "(785) 555-0100", phoneVia: "text" });
  });

  it("leaves the link out when card payments are off or Stripe isn't connected, and the page says to call", async () => {
    const t = await practice();
    const s = (await t.req("GET", "/invoice-settings")).json();
    expect(s).toMatchObject({ cardPayments: true, stripeConnected: true });
    expect((await t.req("PUT", "/invoice-settings", { nextNumber: s.nextNumber, termsDays: 15, from: "", howToPay: "", footer: "", cardPayments: false })).statusCode).toBe(200);
    const id = await t.invoice(4000);
    expect(linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)).toBeNull();
    expect((await t.req("GET", `/invoices/${id}/pay-link`)).json().url).toBeNull();

    const u = await practice({ stripe: false });
    const id2 = await u.invoice(4000);
    expect(linkIn(inbox.filter((m) => m.to === u.email).at(-1)!.raw)).toBeNull();
    expect((await u.req("GET", `/invoices/${id2}/pay-link`)).json().url).toBeNull();

    // A link made while cards were on, then cards turned off: the page says to call, and paying is refused.
    const w = await practice();
    const id3 = await w.invoice(4000);
    const url = (await w.req("GET", `/invoices/${id3}/pay-link`)).json().url as string;
    expect(url).toMatch(/^https:\/\/app\.example\.com\/pay\//);
    const token = url.split("/pay/")[1]!;
    const ws = (await w.req("GET", "/invoice-settings")).json();
    await w.req("PUT", "/invoice-settings", { nextNumber: ws.nextNumber, termsDays: 15, from: "", howToPay: "", footer: "", cardPayments: false });
    expect((await w.pub("GET", `/${token}`)).json()).toMatchObject({ cardsOn: false, publishableKey: null, phone: "(785) 555-0100" });
    expect((await w.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_e", expectedCents: 4000 })).statusCode).toBe(400);
  });

  it("takes a bank account (ACH) and Cash App Pay when the business turns them on: a bank payment counts once it clears, and a failed one emails both", async () => {
    const t = await practice();
    const id = await t.invoice(20000);
    const token = linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)!;
    // Off until the business checks them (More, Payments): cards only.
    expect((await t.pub("GET", `/${token}`)).json().methodTypes).toEqual(["card"]);
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_bank_off", expectedCents: 20000 })).json().error).toBe("method_off");
    const set = await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", achPayments: true, cashAppPayments: true });
    expect(set.statusCode, set.body).toBe(200);
    expect((await t.req("GET", "/pos/settings")).json()).toMatchObject({ achPayments: true, cashAppPayments: true });
    expect((await t.pub("GET", `/${token}`)).json().methodTypes).toEqual(["card", "us_bank_account", "cashapp"]);

    // A bank payment: sent, pending until it clears; no surcharge even with one on; the invoice stays open.
    await db.query("UPDATE businesses SET card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, today()]);
    expect((await t.pub("POST", `/${token}/quote`, { confirmationTokenId: "ctoken_bank_q" })).json()).toMatchObject({ feeCents: 0, totalCents: 20000 });
    const sent = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_bank_1", expectedCents: 20000 });
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json()).toMatchObject({ status: "pending", message: expect.stringContaining("3 to 5 business days") });
    const form = charges.find((c) => c.form.get("confirmation_token") === "ctoken_bank_1")!.form;
    expect(form.get("payment_method_types[0]")).toBe("us_bank_account");
    expect(form.get("amount")).toBe("20000");
    expect(form.get("amount_details[surcharge][amount]")).toBeNull();
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ balanceCents: 20000, bankPendingCents: 20000 });
    let v = (await t.req("GET", `/invoices/${id}`)).json();
    expect(v).toMatchObject({ balanceCents: 20000, bankPendingCents: 20000, payments: [] });
    // No second payment while it clears; the background check leaves it alone while Stripe says it's clearing.
    expect((await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_debit_dup", expectedCents: 20000 })).json().error).toBe("bank_pending");
    await db.query("UPDATE invoice_card_attempts SET created_at = now() - interval '3 days' WHERE invoice_id = $1", [id]);
    await checkWaitingInvoicePayments(db, crypto, stripeApi(stripeBase), PUBLIC);
    expect((await t.req("GET", `/invoices/${id}`)).json().bankPendingCents).toBe(20000);

    // It clears: recorded once, as a bank payment, with a thank-you.
    const pi = [...intents.values()].find((x) => x.amount === 20000 && x.status === "processing")!;
    pi.status = "succeeded";
    expect((await checkWaitingInvoicePayments(db, crypto, stripeApi(stripeBase), PUBLIC)).paid).toBe(1);
    v = (await t.req("GET", `/invoices/${id}`)).json();
    expect(v).toMatchObject({ status: "paid", bankPendingCents: 0 });
    expect(v.payments).toEqual([expect.objectContaining({ method: "card_online", amountCents: 20000, feeCents: 0, onlineType: "us_bank_account" })]);
    await expect.poll(() => inbox.filter((m) => m.to === t.email && /received your bank payment of \$200\.00/.test(plain(m.raw))).length).toBe(1);

    // A second invoice: the bank sends the payment back. Nothing is recorded; the client and the business are emailed.
    const id2 = await t.invoice(5000);
    const token2 = linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)!;
    expect((await t.pub("POST", `/${token2}`, { confirmationTokenId: "ctoken_bank_2", expectedCents: 5000 })).json().status).toBe("pending");
    const pi2 = [...intents.values()].find((x) => x.amount === 5000 && x.status === "processing")!;
    pi2.status = "requires_payment_method";
    const before = inbox.length;
    await db.query("UPDATE invoice_card_attempts SET created_at = now() - interval '5 minutes' WHERE invoice_id = $1", [id2]);
    expect((await checkWaitingInvoicePayments(db, crypto, stripeApi(stripeBase), PUBLIC)).failed).toBe(1);
    expect((await t.req("GET", `/invoices/${id2}`)).json()).toMatchObject({ status: "unpaid", balanceCents: 5000, bankPendingCents: 0, payments: [] });
    await expect.poll(() => inbox.slice(before).filter((m) => /didn't go through/i.test(plain(m.raw))).length).toBe(2);
    const toClient = inbox.slice(before).find((m) => m.to === t.email)!;
    expect(plain(toClient.raw)).toContain("Your bank payment of $50.00");
    expect(plain(toClient.raw)).toContain(`/pay/${token2}`);
    expect(plain(toClient.raw)).not.toMatch(/massage/i);
    expect(inbox.slice(before).some((m) => m.to === "info@example.com" && /Bank payment didn't go through/.test(m.raw))).toBe(true);
    // The client can pay again.
    expect((await t.pub("GET", `/${token2}`)).json().bankPendingCents).toBe(0);

    // Cash App Pay: the client approves in Cash App, then the page finishes it; no surcharge.
    const cash = await t.pub("POST", `/${token2}`, { confirmationTokenId: "ctoken_cashapp_1", expectedCents: 5000 });
    expect(cash.json()).toMatchObject({ status: "action", clientSecret: expect.any(String) });
    expect(charges.find((c) => c.form.get("confirmation_token") === "ctoken_cashapp_1")!.form.get("payment_method_types[0]")).toBe("cashapp");
    const cpi = [...intents.values()].find((x) => x.amount === 5000 && x.status === "requires_action")!;
    cpi.status = "succeeded";
    const done = await t.pub("POST", `/${token2}/attempts/${cash.json().attemptId}/finish`, {});
    expect(done.json()).toEqual({ status: "paid", balanceCents: 0 });
    expect((await t.req("GET", `/invoices/${id2}`)).json().payments).toEqual([expect.objectContaining({ amountCents: 5000, onlineType: "cashapp" })]);

    // Turned off again: refused.
    await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", achPayments: false, cashAppPayments: false });
    const id3 = await t.invoice(1000);
    const token3 = linkIn(inbox.filter((m) => m.to === t.email).at(-1)!.raw)!;
    expect((await t.pub("POST", `/${token3}`, { confirmationTokenId: "ctoken_cashapp_2", expectedCents: 1000 })).json().error).toBe("method_off");
    expect(id3).toBeTruthy();
  });
});

