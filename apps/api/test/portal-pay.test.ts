import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { checkWaitingPortalFeePayments } from "../src/routes/portal-pay.js";
import { stripeApi } from "../src/stripe.js";
import { appointmentEmail } from "../src/email.js";
import { H, lastPortalCode, portalCodes, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe's API: the card token's name says what happens.
type FakeIntent = { id: string; status: string; amount: number; client_secret: string };
const intents = new Map<string, FakeIntent>();
const byKey = new Map<string, FakeIntent>();
const refunds: string[] = [];
const refundAmounts: Array<{ pi: string; amount: number | null }> = [];
let stripeServer: Server;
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
      const url = new URL(req.url!, "http://x");
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const token = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && token && token.includes("bank")) return send(200, { id: token, payment_method_preview: { type: "us_bank_account" } });
      if (req.method === "GET" && token) return send(200, { id: token, payment_method_preview: { type: "card", card: { funding: token.includes("debit") ? "debit" : "credit" } } });
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string | undefined;
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const t = form.get("confirmation_token")!;
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_portal_${intents.size + 1}`;
        const pi: FakeIntent = { id, status: t.includes("3ds") ? "requires_action" : t.includes("bank") ? "processing" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x` };
        intents.set(id, pi);
        if (key) byKey.set(key, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        const form = new URLSearchParams(body);
        const pi = form.get("payment_intent")!;
        refunds.push(pi);
        refundAmounts.push({ pi, amount: form.get("amount") ? Number(form.get("amount")) : null });
        return send(200, { id: `re_${pi}`, status: "succeeded" });
      }
      const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_portal_\d+)$/)?.[1];
      if (req.method === "GET" && id && intents.has(id)) return send(200, intents.get(id)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`, PUBLIC_URL: PUBLIC }));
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
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const plain = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailTo = (to: string) => inbox.filter((m) => m.to === to).map((m) => plain(m.raw));
const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
};

let n = 0;
/** A business with the portal on, email and Stripe set up, and a family (two clients on one email). */
async function setup(opts: { stripe?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const remoteAddress = `10.7.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const slug = `pp-${n}-${Date.now() % 100000}`;
  expect((await req("PUT", "/booking/settings", { enabled: false, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true })).statusCode).toBe(200);
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  if (opts.stripe !== false) expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const email = `rivera.${n}.${Date.now()}@example.com`;
  const jamie = (await req("POST", "/clients", { name: "Jamie Rivera", email })).json().id as string;
  const riley = (await req("POST", "/clients", { name: "Riley Rivera", email })).json().id as string;
  const other = (await req("POST", "/clients", { name: "Sam Lee", email: `sam.${n}.${Date.now()}@example.com` })).json().id as string;
  const pub = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c?: string) =>
    app.inject({ method, url: `/api/portal/${slug}${url}`, remoteAddress, headers: { ...(method === "GET" ? {} : H), ...(c ? { cookie: c } : {}) }, ...(payload ? { payload } : {}) });
  const signIn = async (address = email) => {
    await pub("POST", "/code", { email: address });
    const res = await pub("POST", "/login", { email: address, code: lastPortalCode(address) });
    expect(res.statusCode, res.body).toBe(200);
    return `sas_portal=${res.cookies.find((x) => x.name === "sas_portal")!.value}`;
  };
  /** No-shows with a fee, some days ago (all booked first: a client who owes a fee can't be booked). */
  const noShow = async (clientId: string, ...daysAgo: number[]) => {
    const ids: string[] = [];
    for (const d of daysAgo) {
      const made = await req("POST", "/appointments", { staffUserId: ownerId, clientId, date: plusDays(today(), -d), startMinute: 600 + d, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
      expect(made.statusCode, made.body).toBe(201);
      ids.push(made.json().id);
    }
    for (const [i, d] of daysAgo.entries()) {
      const mark = await req("POST", `/appointments/${ids[i]}/no-show`, { date: plusDays(today(), -d), noShow: true });
      expect(mark.statusCode, mark.body).toBe(200);
    }
  };
  const invoice = async (clientId: string, unitCents: number) => {
    const id = (await req("POST", "/invoices", { clientId, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents }] })).json().id as string;
    expect((await req("POST", `/invoices/${id}/send`, { how: "mark" })).statusCode).toBe(200);
    return id;
  };
  await req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", noShowFeeCents: 4000 });
  return { businessId, req, slug, email, jamie, riley, other, pub, signIn, noShow, invoice };
}

describe("client portal, part 2", () => {
  it("shows what each family member owes and opens an invoice's own pay page; never someone else's", async () => {
    const t = await setup();
    const inv = await t.invoice(t.jamie, 12000);
    const otherInv = await t.invoice(t.other, 5000);
    await t.noShow(t.riley, 3);
    await t.noShow(t.other, 4);
    // A balance brought over from QuickBooks is an invoice too.
    expect((await t.req("POST", "/balances/import-owed", { asOf: today(), entries: [{ clientId: t.riley, amountCents: 2500 }] })).statusCode).toBe(200);
    const c = await t.signIn();
    const me = (await t.pub("GET", "/me", undefined, c)).json();
    expect(me.owed.invoices.map((i: { clientName: string; balanceCents: number; carriedOver: boolean }) => [i.clientName, i.balanceCents, i.carriedOver]).sort()).toEqual([
      ["Jamie Rivera", 12000, false],
      ["Riley Rivera", 2500, true],
    ]);
    expect(me.owed.fees).toEqual([expect.objectContaining({ clientId: t.riley, clientName: "Riley Rivera", kind: "no_show", cents: 4000 })]);
    expect(me.owed).toMatchObject({ invoicesByCard: true, feesByCard: true, publishableKey: "pk_test_abc123" });

    const link = await t.pub("POST", "/invoice-pay", { invoiceId: inv }, c);
    expect(link.statusCode).toBe(200);
    expect(link.json().path).toMatch(/^\/pay\/[A-Za-z0-9_-]{20,}$/);
    // The pay page is the invoice's own (same link as in the email).
    expect((await app.inject({ method: "GET", url: `/api${link.json().path}` })).json()).toMatchObject({ balanceCents: 12000 });
    expect((await t.pub("POST", "/invoice-pay", { invoiceId: otherInv }, c)).statusCode).toBe(404);
    expect((await t.pub("POST", "/invoice-pay", { invoiceId: inv })).statusCode).toBe(401);
    const audit = (await db.query("SELECT metadata::text FROM audit_events WHERE business_id = $1 AND action LIKE 'portal.%'", [t.businessId])).rows.map((r) => r.metadata).join(" ");
    expect(audit).not.toContain(t.email);
  });

  it("pays no-show fees from a bank account (ACH) when the business turns it on: no surcharge, pending until it clears", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
    await t.noShow(t.jamie, 2);
    const c = await t.signIn();
    expect((await t.pub("GET", "/me", undefined, c)).json().owed.methodTypes).toEqual(["card"]);
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_bank_off", expectedCents: 4000 }, c)).json().error).toBe("method_off");
    await db.query("UPDATE businesses SET ach_payments = true WHERE id = $1", [t.businessId]);
    expect((await t.pub("GET", "/me", undefined, c)).json().owed.methodTypes).toEqual(["card", "us_bank_account"]);
    expect((await t.pub("POST", "/fees/quote", { clientId: t.jamie, confirmationTokenId: "ctoken_bank_q" }, c)).json()).toMatchObject({ feeCents: 0, totalCents: 4000 });
    const sent = await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_bank_1", expectedCents: 4000 }, c);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().status).toBe("pending");
    const me = (await t.pub("GET", "/me", undefined, c)).json();
    expect(me.owed).toMatchObject({ feesPendingCents: 4000 });
    expect(me.owed.fees).toHaveLength(1);
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_debit_2", expectedCents: 4000 }, c)).json().error).toBe("bank_pending");
    // It clears: a sale, labeled as a bank payment on the receipt.
    [...intents.values()].find((x) => x.status === "processing" && x.amount === 4000)!.status = "succeeded";
    await db.query("UPDATE portal_fee_payments SET created_at = now() - interval '3 days' WHERE client_id = $1", [t.jamie]);
    const stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
    expect((await checkWaitingPortalFeePayments(db, crypto, stripeApi(stripeBase), PUBLIC)).paid).toBe(1);
    const after = (await t.pub("GET", "/me", undefined, c)).json();
    expect(after.owed).toMatchObject({ fees: [], feesPendingCents: 0 });
    const receipt = (await t.pub("GET", `/receipts/${after.receipts[0].id}`, undefined, c)).json();
    expect(receipt.payments).toEqual([{ method: "card_online", amountCents: 4000, onlineType: "us_bank_account" }]);
  });

  it("pays no-show fees by card with the surcharge: a sale with each fee, a receipt emailed, paid once", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
    await t.noShow(t.jamie, 2, 5);
    const c = await t.signIn();
    const me = (await t.pub("GET", "/me", undefined, c)).json();
    expect(me.owed.fees).toHaveLength(2);
    expect(me.owed.surchargeNotice).toMatch(/^A 3% surcharge/);
    expect((await t.pub("POST", "/fees/quote", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_q" }, c)).json()).toEqual({ amountCents: 8000, feeCents: 240, totalCents: 8240, feeLabel: "Credit card surcharge (3%)" });
    // Someone else's client, a stale amount or a total without the surcharge: refused.
    expect((await t.pub("POST", "/fees/quote", { clientId: t.other, confirmationTokenId: "ctoken_credit_q" }, c)).statusCode).toBe(404);
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_a", expectedCents: 4000 }, c)).json().error).toBe("total_changed");
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_a", expectedCents: 4000, expectedTotalCents: 4120 }, c)).json().error).toBe("amount_changed");
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_declined", expectedCents: 8000, expectedTotalCents: 8240 }, c)).statusCode).toBe(402);

    const paid = await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_b", expectedCents: 8000, expectedTotalCents: 8240 }, c);
    expect(paid.statusCode, paid.body).toBe(201);
    const receiptId = paid.json().receiptId as string;
    expect(paid.json()).toEqual({ status: "paid", receiptId });
    const after = (await t.pub("GET", "/me", undefined, c)).json();
    expect(after.owed.fees).toEqual([]);
    expect(after.receipts[0]).toMatchObject({ id: receiptId, totalCents: 8240 });
    // Staff see it as a sale with the fees and the surcharge, paid by card online.
    const sale = (await t.req("GET", `/sales/${receiptId}`)).json();
    expect(sale.lines.map((l: { kind: string; unitCents: number }) => [l.kind, l.unitCents])).toEqual([["fee", 4000], ["fee", 4000], ["surcharge", 240]]);
    expect(sale.payments).toEqual([expect.objectContaining({ method: "card_online", amountCents: 8240 })]);
    expect((await t.req("GET", `/clients/${t.jamie}/fees`)).json().fees).toEqual([]);
    // The same card token again never charges twice; nothing more is owed.
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_b", expectedCents: 8000, expectedTotalCents: 8240 }, c)).json().error).toBe("paid");
    // The receipt is emailed to the client with the PDF and the portal link.
    await waitFor(() => mailTo(t.email).some((m) => m.includes("Your receipt from BCS Wellness")));
    const mail = mailTo(t.email).find((m) => m.includes("Your receipt from BCS Wellness"))!;
    expect(mail).toContain("application/pdf");
    expect(mail).toContain(`${PUBLIC}/portal/${t.slug}`);
    const audit = (await db.query("SELECT outcome FROM audit_events WHERE business_id = $1 AND action = 'portal.fee_payment'", [t.businessId])).rows.map((r) => r.outcome);
    expect(audit).toContain("success");
  });

  it("staff refund a portal fee payment: part with its share of the surcharge, then the rest; the fees are waived; the client is emailed", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
    await t.noShow(t.jamie, 3, 4);
    const c = await t.signIn();
    const paid = await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_refund", expectedCents: 8000, expectedTotalCents: 8240 }, c);
    expect(paid.statusCode, paid.body).toBe(201);
    const saleId = paid.json().receiptId as string;
    expect((await t.req("GET", `/sales/${saleId}`)).json().portalPayment).toEqual({ leftFeeCents: 8000, leftTotalCents: 8240, feeCents: 8000, surchargeCents: 240 });

    // Part: $40 of the fee plus $1.20 of the surcharge.
    const part = await t.req("POST", `/sales/${saleId}/refund-portal-payment`, { feeCents: 4000 });
    expect(part.statusCode, part.body).toBe(200);
    expect(part.json()).toMatchObject({ refundedCents: 4120, waived: false });
    expect(refundAmounts.at(-1)!.amount).toBe(4120);
    expect((await t.req("GET", `/sales/${saleId}`)).json()).toMatchObject({ refundedCents: 4120, portalPayment: { leftFeeCents: 4000, leftTotalCents: 4120 } });
    // More than what's left is refused; the rest goes back exactly.
    expect((await t.req("POST", `/sales/${saleId}/refund-portal-payment`, { feeCents: 4001 })).statusCode).toBe(400);
    const rest = await t.req("POST", `/sales/${saleId}/refund-portal-payment`, { feeCents: 4000 });
    expect(rest.json()).toMatchObject({ refundedCents: 4120, waived: true });
    expect((await t.req("POST", `/sales/${saleId}/refund-portal-payment`, { feeCents: 100 })).json().error).toBe("already_refunded");
    // Waived: not owed again.
    const fees = (await db.query("SELECT fee_status FROM visit_outcomes WHERE client_id = $1 AND fee_cents > 0", [t.jamie])).rows.map((r) => r.fee_status);
    expect(fees).toEqual(["waived", "waived"]);
    expect((await t.pub("GET", "/me", undefined, c)).json().owed.fees).toEqual([]);
    // The client got the refund email with the updated receipt.
    await waitFor(() => mailTo(t.email).filter((m) => m.includes("Your refund from BCS Wellness")).length === 2);
    expect(mailTo(t.email).find((m) => m.includes("Your refund from BCS Wellness"))).toContain("$41.20 from receipt");
    const audit = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action = 'portal.fee_refund' AND outcome = 'success'", [t.businessId])).rows;
    expect(audit).toHaveLength(2);
    expect(audit.map((a) => a.m).join(" ")).not.toContain("Jamie");
  });

  it("only owners and admins refund portal payments", async () => {
    const t = await setup();
    const { cookie: stranger } = await signUp(app);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/sales/00000000-0000-0000-0000-000000000000/refund-portal-payment`, headers: { ...H, cookie: stranger }, payload: { feeCents: 100 } });
    expect(res.statusCode).toBe(404);
  });

  it("after the bank's check, finishes once; refunds if the fee was waived meanwhile", async () => {
    const t = await setup();
    await t.noShow(t.jamie, 2);
    const c = await t.signIn();
    const first = (await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_debit_3ds", expectedCents: 4000 }, c)).json();
    expect(first).toMatchObject({ status: "action", clientSecret: expect.stringContaining("secret") });
    // Another payment can't start while this one waits.
    expect((await t.pub("POST", "/fees/pay", { clientId: t.jamie, confirmationTokenId: "ctoken_debit_x", expectedCents: 4000 }, c)).json().error).toBe("in_progress");
    // Staff waive the fee while the bank checks; then the bank says yes: the card is refunded.
    const [fee] = (await t.req("GET", `/clients/${t.jamie}/fees`)).json().fees;
    await db.query("UPDATE visit_outcomes SET fee_status = 'waived' WHERE id = $1", [fee.id]);
    const pi = [...intents.values()].find((x) => x.client_secret === first.clientSecret)!;
    pi.status = "succeeded";
    const done = (await t.pub("POST", `/fees/${first.attemptId}/finish`, {}, c)).json();
    expect(done).toMatchObject({ status: "failed", message: expect.stringContaining("refunded") });
    expect(refunds).toContain(pi.id);

    // A normal 3-D Secure payment is recorded once, however often the page asks.
    await t.noShow(t.riley, 4);
    const second = (await t.pub("POST", "/fees/pay", { clientId: t.riley, confirmationTokenId: "ctoken_debit_3ds2", expectedCents: 4000 }, c)).json();
    [...intents.values()].find((x) => x.client_secret === second.clientSecret)!.status = "succeeded";
    const a = (await t.pub("POST", `/fees/${second.attemptId}/finish`, {}, c)).json();
    const b = (await t.pub("POST", `/fees/${second.attemptId}/finish`, {}, c)).json();
    expect(a).toMatchObject({ status: "paid" });
    expect(b).toEqual(a);
    expect((await db.query("SELECT count(*)::int AS n FROM sales WHERE client_id = $1", [t.riley])).rows[0].n).toBe(1);
    // Someone else's session can't finish it.
    const other = await t.signIn((await t.req("GET", `/clients/${t.other}`)).json().email);
    expect((await t.pub("POST", `/fees/${second.attemptId}/finish`, {}, other)).statusCode).toBe(404);
  });

  it("without Stripe, fees can't be paid by card here", async () => {
    const t = await setup({ stripe: false });
    await t.noShow(t.jamie, 2);
    const c = await t.signIn();
    expect((await t.pub("GET", "/me", undefined, c)).json().owed).toMatchObject({ feesByCard: false, invoicesByCard: false, publishableKey: null });
    expect((await t.pub("POST", "/fees/quote", { clientId: t.jamie, confirmationTokenId: "ctoken_credit_q" }, c)).json().error).toBe("cards_off");
  });

  it("receipts: view, PDF and email, only the session's own", async () => {
    const t = await setup();
    const sale = async (clientId: string) =>
      (await t.req("POST", "/sales", { clientId, lines: [{ kind: "custom", name: "Hot stones add-on", unitCents: 2000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 2000 }] })).json().id as string;
    const mine = await sale(t.riley);
    const theirs = await sale(t.other);
    const c = await t.signIn();
    const view = await t.pub("GET", `/receipts/${mine}`, undefined, c);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toMatchObject({ clientName: "Riley Rivera", totalCents: 2000, lines: [{ name: "Hot stones add-on", amountCents: 2000 }], payments: [{ method: "cash", amountCents: 2000 }] });
    const pdf = await t.pub("GET", `/receipts/${mine}/pdf`, undefined, c);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["content-disposition"]).toMatch(/attachment; filename="receipt-\d+\.pdf"/);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await t.pub("GET", `/receipts/${theirs}`, undefined, c)).statusCode).toBe(404);
    expect((await t.pub("GET", `/receipts/${theirs}/pdf`, undefined, c)).statusCode).toBe(404);
    expect((await t.pub("GET", `/receipts/${mine}`)).statusCode).toBe(401);
    const sent = await t.pub("POST", `/receipts/${mine}/email`, {}, c);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().sentTo).not.toBe(t.email);
    await waitFor(() => mailTo(t.email).some((m) => m.includes("Your receipt from BCS Wellness")));
    expect((await t.pub("POST", `/receipts/${theirs}/email`, {}, c)).statusCode).toBe(404);
    const actions = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND resource_id = $2", [t.businessId, mine])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["portal.receipt_view", "portal.receipt_download", "portal.receipt_email"]));
  });

  it("changes the email address with a code to the new one; the old one is told; the family moves together", async () => {
    const t = await setup();
    const c = await t.signIn();
    const sam = (await t.req("GET", `/clients/${t.other}`)).json().email as string;
    expect((await t.pub("POST", "/email/code", { email: t.email }, c)).json().error).toBe("same_email");
    expect((await t.pub("POST", "/email/code", { email: sam }, c)).json().error).toBe("email_taken");
    const next = `new.${t.email}`;
    const sent = portalCodes.length;
    expect((await t.pub("POST", "/email/code", { email: next }, c)).statusCode).toBe(200);
    expect(portalCodes.length).toBe(sent + 1);
    const code = lastPortalCode(next);
    expect((await t.pub("POST", "/email/confirm", { code: code === "000000" ? "111111" : "000000" }, c)).json().error).toBe("code_wrong");
    const ok = await t.pub("POST", "/email/confirm", { code }, c);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ email: next });
    // Both family members now have the new address; this session keeps working.
    expect((await t.req("GET", `/clients/${t.jamie}`)).json().email).toBe(next);
    expect((await t.req("GET", `/clients/${t.riley}`)).json().email).toBe(next);
    expect((await t.pub("GET", "/me", undefined, c)).json().clients.map((x: { email: string }) => x.email)).toEqual([next, next]);
    // The code works once; the old address is told and no longer signs in.
    expect((await t.pub("POST", "/email/confirm", { code }, c)).statusCode).toBe(400);
    await waitFor(() => mailTo(t.email).some((m) => m.includes("was changed")));
    expect(mailTo(t.email).find((m) => m.includes("was changed"))).toContain("If you didn't make this change");
    const before = portalCodes.length;
    await t.pub("POST", "/code", { email: t.email });
    expect(portalCodes.length).toBe(before);
    await t.signIn(next);
    const audit = (await db.query("SELECT metadata::text FROM audit_events WHERE business_id = $1 AND action LIKE 'portal.email%'", [t.businessId])).rows.map((r) => r.metadata).join(" ");
    expect(audit).not.toContain("example.com");
  });

  it("links the portal in confirmations, reminders and invoice emails when it is on", async () => {
    const t = await setup();
    const inv = (await t.req("POST", "/invoices", { clientId: t.jamie, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents: 5000 }] })).json().id;
    expect((await t.req("POST", `/invoices/${inv}/send`, { how: "email", to: t.email })).statusCode).toBe(200);
    await waitFor(() => mailTo(t.email).some((m) => m.includes("Invoice")));
    expect(mailTo(t.email).find((m) => m.includes("Invoice"))).toContain(`${PUBLIC}/portal/${t.slug}`);
    // Turned off: no link.
    await t.req("PUT", "/booking/settings", { enabled: false, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: false });
    const inv2 = (await t.req("POST", "/invoices", { clientId: t.riley, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents: 6000 }] })).json().id;
    const before = inbox.length;
    expect((await t.req("POST", `/invoices/${inv2}/send`, { how: "email", to: t.email })).statusCode).toBe(200);
    await waitFor(() => inbox.length > before);
    expect(plain(inbox[inbox.length - 1]!.raw)).not.toContain("/portal/");
    // Confirmations and reminders carry the same line.
    for (const kind of ["confirmation", "reminder", "moved"] as const) {
      const m = appointmentEmail(kind, { clientName: "Jamie", business: "BCS Wellness", date: "2027-01-05", minute: 600, portalLink: `${PUBLIC}/portal/x` });
      expect(m.text).toContain(`client portal:\n${PUBLIC}/portal/x`);
      expect(m.html).toContain(`href="${PUBLIC}/portal/x"`);
    }
    expect(appointmentEmail("reminder", { clientName: "Jamie", business: "BCS Wellness", date: "2027-01-05", minute: 600 }).text).not.toContain("portal");
  });
});
