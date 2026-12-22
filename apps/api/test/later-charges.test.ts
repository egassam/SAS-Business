import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { zonedToUtc } from "@sas/core";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { remindLaterCharges, sendLaterChargeLinks } from "../src/later-charges.js";
import { booksCheck } from "../src/routes/accounting.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe (the card token's name says debit or credit) and a test mailbox.
const intents = new Map<string, { id: string; status: string; amount: number; client_secret: string }>();
let stripeServer: Server;
let stripeBase = "";
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];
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
        const id = `pi_lc_${intents.size + 1}`;
        const pi = { id, status: "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x` };
        intents.set(id, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") return send(200, { id: `re_lc_${Date.now()}`, status: "succeeded" });
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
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
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase, PUBLIC_URL: "https://app.example.com" }));
});
afterAll(async () => {
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const TZ = "America/Chicago";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const at = (hour: number) => {
  const [y, m, d] = today().split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, hour, 0, 0, TZ);
};
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

let n = 0;
async function practice() {
  const { cookie, email: ownerEmail } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: TZ } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, contact_phone = '(785) 555-0100' WHERE id = $1", [businessId]);
  const remoteAddress = `10.3.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/api/card${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const client = async (name: string, contact: { email?: string; phone?: string } = {}) => (await req("POST", "/clients", { name, ...contact })).json().id as string;
  const sale = (clientId: string | null, payments: object[], unitCents = 9000) =>
    req("POST", "/sales", { clientId, lines: [{ kind: "custom", name: "60-minute massage", unitCents, quantity: 1, taxable: false }], payments });
  const mail = () =>
    req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
  const account = async (key: string) =>
    Number(
      (
        await db.query(
          `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
            WHERE e.business_id = $1 AND a.key = $2 AND e.basis IN ('both','accrual')`,
          [businessId, key],
        )
      ).rows[0].b,
    );
  return { businessId, ownerEmail, req, pub, client, sale, mail, account };
}

describe("card, charge later", () => {
  it("finishes a sale for a client with a reason, owed until it's paid another way", async () => {
    const t = await practice();
    const ana = await t.client("Ana Lopez", { email: "ana@example.com" });
    const noContact = await t.client("Bo Reyes");
    const later = { method: "later", amountCents: 9000, laterReason: "card_service" };
    expect((await t.sale(null, [later])).json().message).toMatch(/Choose the client/);
    expect((await t.sale(ana, [{ method: "later", amountCents: 9000 }])).json().message).toMatch(/Say why/);
    expect((await t.sale(noContact, [later])).json().message).toMatch(/email or phone/);
    expect((await t.sale(ana, [{ ...later, amountCents: 4500 }, { ...later, amountCents: 4500 }])).json().message).toMatch(/once/);

    const s = await t.sale(ana, [later]);
    expect(s.statusCode, s.body).toBe(201);
    const saleId = s.json().id as string;
    // In the books: money the client owes, not money in.
    expect(await t.account("receivable")).toBe(9000);
    expect(await t.account("cash")).toBe(0);
    expect((await t.req("GET", `/sales/${saleId}`)).json()).toMatchObject({ payments: [{ method: "later", amountCents: 9000 }], laterCharge: { status: "open", reason: "card_service" } });
    expect((await t.req("GET", "/later-charges/summary")).json()).toEqual({ count: 1, cents: 9000 });
    const list = (await t.req("GET", "/later-charges")).json().charges;
    expect(list).toMatchObject([{ saleId, amountCents: 9000, reason: "card_service", clientName: "Ana Lopez", hasEmail: true, paying: false }]);
    expect((await t.req("GET", `/later-charges?clientId=${ana}`)).json().charges).toHaveLength(1);
    expect((await t.req("GET", `/later-charges?clientId=${noContact}`)).json().charges).toHaveLength(0);
    expect((await t.req("GET", `/client-balances?clientId=${ana}`)).json().balances[0]).toMatchObject({ laterOwedCents: 9000, openLater: 1, owedCents: 9000 });

    // Nothing to give back until it's paid.
    expect((await t.req("POST", `/sales/${saleId}/refund`, { method: "cash", amountCents: 1000 })).statusCode).toBe(409);

    expect((await t.req("POST", `/later-charges/${list[0].id}/paid`, { method: "later" })).statusCode).toBe(400);
    const paid = await t.req("POST", `/later-charges/${list[0].id}/paid`, { method: "card_external" });
    expect(paid.statusCode, paid.body).toBe(200);
    expect((await t.req("POST", `/later-charges/${list[0].id}/paid`, { method: "cash" })).statusCode).toBe(409);
    expect(await t.account("receivable")).toBe(0);
    expect(await t.account("card_clearing")).toBe(9000);
    expect((await t.req("GET", `/sales/${saleId}`)).json().laterCharge).toMatchObject({ status: "paid", paidMethod: "card_external", paidDate: today() });
    expect((await t.req("GET", "/later-charges/summary")).json()).toEqual({ count: 0, cents: 0 });
    // Paid: it can be refunded now, but never "back by charge later".
    expect((await t.req("POST", `/sales/${saleId}/refund`, { method: "later", amountCents: 1000 })).statusCode).toBe(400);
    expect((await t.req("POST", `/sales/${saleId}/refund`, { method: "card_external", amountCents: 1000 })).statusCode).toBe(201);
    expect((await booksCheck(db, crypto, t.businessId, today(), today())).ok).toBe(true);
  });

  it("is written off when it's never paid, and put back if it's paid after all", async () => {
    const t = await practice();
    const ana = await t.client("Ana Lopez", { email: "ana@example.com" });
    const saleId = (await t.sale(ana, [{ method: "later", amountCents: 9000, laterReason: "card_service" }])).json().id as string;
    const id = (await t.req("GET", "/later-charges")).json().charges[0].id as string;
    expect((await t.req("POST", `/later-charges/${id}/write-off`, { undo: true })).statusCode).toBe(409);
    const off = await t.req("POST", `/later-charges/${id}/write-off`, {});
    expect(off.statusCode, off.body).toBe(200);
    expect((await t.req("POST", `/later-charges/${id}/write-off`, {})).statusCode).toBe(409);
    expect((await t.req("POST", `/later-charges/${id}/paid`, { method: "cash" })).statusCode).toBe(409);
    // No longer owed; a bad debt in the books, and Profit and loss agrees.
    expect(await t.account("receivable")).toBe(0);
    expect(await t.account("bad_debts")).toBe(9000);
    expect((await t.req("GET", "/later-charges/summary")).json()).toEqual({ count: 0, cents: 0 });
    expect((await booksCheck(db, crypto, t.businessId, today(), today())).ok).toBe(true);
    expect((await t.req("GET", `/sales/${saleId}`)).json().laterCharge).toMatchObject({ id, status: "written_off", writtenOffOn: today() });
    expect((await t.req("POST", `/sales/${saleId}/refund`, { method: "cash", amountCents: 1000 })).json().message).toMatch(/written off/);
    // Paid after all: back on the list, then paid.
    expect((await t.req("POST", `/later-charges/${id}/write-off`, { undo: true })).statusCode).toBe(200);
    expect(await t.account("receivable")).toBe(9000);
    expect(await t.account("bad_debts")).toBe(0);
    expect((await t.req("POST", `/later-charges/${id}/paid`, { method: "cash" })).statusCode).toBe(200);
    expect((await booksCheck(db, crypto, t.businessId, today(), today())).ok).toBe(true);
    // Another business can't touch it.
    const other = await practice();
    expect((await other.req("POST", `/later-charges/${id}/write-off`, {})).statusCode).toBe(404);
  });

  it("is paid by the pay link, surcharge and all, and goes on the sale to refund", async () => {
    const t = await practice();
    expect((await t.req("PUT", "/surcharge", { bps: 300, startsOn: "2026-01-01" })).statusCode).toBe(200);
    const cy = await t.client("Cy Moss", { phone: "(785) 555-0111" });
    const saleId = (await t.sale(cy, [{ method: "cash", amountCents: 1000 }, { method: "later", amountCents: 8000, laterReason: "reader" }])).json().id as string;
    const id = (await t.req("GET", "/later-charges")).json().charges[0].id as string;
    // No email: copy the link instead.
    expect((await t.req("POST", `/later-charges/${id}/email`)).json().message).toMatch(/no email/);
    const link = (await t.req("POST", `/later-charges/${id}/link`)).json().url as string;
    expect(link).toMatch(/^https:\/\/app\.example\.com\/card\/[A-Za-z0-9_-]{30,}$/);
    expect((await t.req("POST", `/later-charges/${id}/link`)).json().url).toBe(link);
    const token = link.split("/card/")[1]!;
    expect((await t.pub("GET", `/${token}`)).json()).toMatchObject({ business: "BCS Wellness", amountCents: 8000, status: "open" });
    const pay = await t.pub("POST", `/${token}`, { confirmationTokenId: "ctoken_credit_lc", expectedTotalCents: 8240 });
    expect(pay.statusCode, pay.body).toBe(201);

    const r = (await t.req("GET", `/sales/${saleId}`)).json();
    expect(r.laterCharge).toMatchObject({ status: "paid", paidMethod: "card_online", feeCents: 240 });
    expect(r.cardRefundableCents).toBe(8000);
    // Not waiting at checkout as an unused card payment.
    expect((await t.req("GET", "/card-requests")).json().requests).toHaveLength(0);
    expect(await t.account("receivable")).toBe(0);
    expect(await t.account("card_clearing")).toBe(8240);
    expect((await booksCheck(db, crypto, t.businessId, today(), today())).ok).toBe(true);
    // Already paid: marking it paid another way is refused.
    expect((await t.req("POST", `/later-charges/${id}/paid`, { method: "cash" })).statusCode).toBe(409);
  });

  it("emails the pay link: from staff, and by itself the next morning when cards work again", async () => {
    const t = await practice();
    const ana = await t.client("Ana Lopez", { email: `ana-${n}@example.com` });
    await t.sale(ana, [{ method: "later", amountCents: 6000, laterReason: "internet" }], 6000);
    const id = (await t.req("GET", "/later-charges")).json().charges[0].id as string;
    expect((await t.req("POST", `/later-charges/${id}/email`)).json().message).toMatch(/Set up email first/);
    await t.mail();
    const sent = await t.req("POST", `/later-charges/${id}/email`);
    expect(sent.statusCode, sent.body).toBe(200);
    const msg = body(inbox.filter((m) => m.to === `ana-${n}@example.com`).at(-1)!.raw);
    expect(msg).toContain("$60.00");
    expect(msg).toMatch(/https:\/\/app\.example\.com\/card\/[A-Za-z0-9_-]{30,}/);
    // Nothing about the visit: no service, no date, no name.
    expect(msg).not.toMatch(/massage|Ana/);
    expect((await t.req("GET", "/later-charges")).json().charges[0].emailedAt).toBeTruthy();

    // A second client, not emailed by staff: the job sends it the next morning, once, while Stripe answers.
    const bo = await t.client("Bo Reyes", { email: `bo-${n}@example.com` });
    await t.sale(bo, [{ method: "later", amountCents: 5000, laterReason: "card_service" }], 5000);
    await db.query("UPDATE later_charges SET created_at = now() - interval '2 days' WHERE business_id = $1", [t.businessId]);
    const stripe = stripeApi(stripeBase);
    const toBo = () => inbox.filter((m) => m.to === `bo-${n}@example.com`).length;
    await sendLaterChargeLinks(db, crypto, stripe, "https://app.example.com", at(6));
    expect(toBo()).toBe(0); // too early
    const secret = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [t.businessId])).rows[0].stripe_secret_enc;
    await db.query("UPDATE businesses SET stripe_secret_enc = $2 WHERE id = $1", [t.businessId, crypto.encrypt("sk_test_down")]);
    await sendLaterChargeLinks(db, crypto, stripe, "https://app.example.com", at(9));
    expect(toBo()).toBe(0); // cards still down
    await db.query("UPDATE businesses SET stripe_secret_enc = $2 WHERE id = $1", [t.businessId, secret]);
    await sendLaterChargeLinks(db, crypto, stripe, "https://app.example.com", at(9));
    await sendLaterChargeLinks(db, crypto, stripe, "https://app.example.com", at(10));
    expect(toBo()).toBe(1);
    expect(inbox.filter((m) => m.to === `ana-${n}@example.com`)).toHaveLength(1); // staff already sent Ana's
  });

  it("emails the owner each morning while cards are left to charge", async () => {
    const t = await practice();
    await t.mail();
    const ana = await t.client("Ana Lopez", { email: "ana@example.com" });
    await t.sale(ana, [{ method: "later", amountCents: 9000, laterReason: "card_service" }]);
    await t.sale(ana, [{ method: "later", amountCents: 3500, laterReason: "other" }], 3500);
    const toOwner = () => inbox.filter((m) => m.to === t.ownerEmail);
    // Today's own sales wait for tomorrow morning.
    await remindLaterCharges(db, crypto, "https://app.example.com", at(9));
    expect(toOwner()).toHaveLength(0);
    await db.query("UPDATE later_charges SET created_at = now() - interval '1 day' WHERE business_id = $1", [t.businessId]);
    await remindLaterCharges(db, crypto, "https://app.example.com", at(7));
    expect(toOwner()).toHaveLength(0);
    await remindLaterCharges(db, crypto, "https://app.example.com", at(9));
    await remindLaterCharges(db, crypto, "https://app.example.com", at(11));
    expect(toOwner()).toHaveLength(1);
    const msg = body(toOwner()[0]!.raw);
    expect(msg).toContain("2 cards are still to charge ($125.00)");
    expect(msg).toContain("https://app.example.com/sales#cards-to-charge");
    expect(msg).not.toMatch(/Ana/);
  });
});
