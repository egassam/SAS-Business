import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { checkDepositHolds } from "../src/deposits.js";
import type { FieldCrypto } from "../src/crypto.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe: the card token's name says what happens ("declined", "3ds").
type Obj = { id: string; status: string; amount: number; client_secret: string };
const objects = new Map<string, Obj>();
const byKey = new Map<string, unknown>();
const refunds: Array<{ amount: string | null; intent: string | null }> = [];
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
      const key = (req.headers["idempotency-key"] as string | undefined) ?? "";
      const form = new URLSearchParams(body);
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        if (!byKey.has(key)) {
          refunds.push({ amount: form.get("amount"), intent: form.get("payment_intent") });
          byKey.set(key, { id: `re_${refunds.length}`, status: "succeeded" });
        }
        return send(200, byKey.get(key) as object);
      }
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        if (byKey.has(key)) return send(200, byKey.get(key) as object);
        const t = form.get("confirmation_token") ?? "";
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_dep${objects.size + 1}`;
        const o: Obj = { id, status: t.includes("3ds") ? "requires_action" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x` };
        objects.set(id, o);
        byKey.set(key, o);
        return send(200, o);
      }
      const got = url.pathname.match(/^\/v1\/payment_intents\/(\w+)$/)?.[1];
      if (req.method === "GET" && got && objects.has(got)) return send(200, objects.get(got)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  stripeBase = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: stripeBase }));
});
afterAll(async () => {
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await app.close();
  await db.end();
});

const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
let n = 0;

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const remoteAddress = `10.9.${n % 250}.${(++n % 250) + 1}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 8000 })).json().id as string;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  const slug = `deposit-${n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
  const pub = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/book/${slug}${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  const book = (date: string, startMinute: number, token?: string, who = "Jamie Rivera") =>
    pub("POST", "", { serviceId: svc, date, startMinute, agreePolicy: true, name: who, email: `${who.split(" ")[0]!.toLowerCase()}@example.com`, phone: `(555) 01${who.length}-${String(who.charCodeAt(0) * 7).padStart(4, "0").slice(-4)}`, ...(token ? { confirmationTokenId: token } : {}) });
  const deposit = async (date: string) =>
    (await db.query("SELECT d.*, a.cancelled_at FROM booking_deposits d JOIN appointments a ON a.id = d.appointment_id WHERE d.business_id = $1 AND d.visit_date = $2 ORDER BY d.created_at DESC LIMIT 1", [businessId, date])).rows[0];
  const credit = async (clientId: string) => (await req("GET", `/clients/${clientId}/credit`)).json().balanceCents as number;
  return { businessId, ownerId, req, pub, svc, book, deposit, credit };
}

describe("deposits for online booking", () => {
  it("is set per service, asked for on the booking page only when Stripe is connected, and taken by card", async () => {
    const t = await setup();
    expect((await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "percent", value: 150 } })).statusCode).toBe(400);
    expect((await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "percent", value: 25 } })).statusCode).toBe(200);
    expect((await t.req("GET", "/services")).json().services[0].deposit).toEqual({ kind: "percent", value: 25 });
    // No Stripe yet: no deposit is asked for.
    let page = (await t.pub("GET", "")).json();
    expect(page.services[0].depositCents).toBe(0);
    expect(page.publishableKey).toBeNull();
    expect((await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
    page = (await t.pub("GET", "")).json();
    expect(page.services[0].depositCents).toBe(2000);
    expect(page.publishableKey).toBe("pk_test_abc123");
    // A dollar amount, never more than the price.
    await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "amount", value: 9900 } });
    expect((await t.pub("GET", "")).json().services[0].depositCents).toBe(8000);
    await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "amount", value: 3000 } });

    const d1 = plusDays(5);
    expect((await t.book(d1, 540)).json().message).toMatch(/card to pay the deposit/);
    const res = await t.book(d1, 540, "ctoken_good");
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: "booked", depositCents: 3000 });
    const dep = await t.deposit(d1);
    expect(dep).toMatchObject({ status: "paid", amount_cents: 3000 });
    expect(await t.credit(dep.client_id)).toBe(3000);
    const visit = (await t.req("GET", `/appointments?from=${d1}&to=${d1}`)).json().visits[0];
    expect(visit.deposit).toEqual({ cents: 3000, status: "paid" });

    // A declined card: nothing booked, the time is offered again.
    const d2 = plusDays(6);
    const declined = (await t.book(d2, 540, "ctoken_declined", "Riley Park")).json();
    expect(declined).toMatchObject({ status: "failed", message: "Your card was declined." });
    expect((await t.deposit(d2)).cancelled_at).not.toBeNull();
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${d2}`)).json().times).toContain(540);

    // The bank's check (3-D Secure), then finished.
    const action = (await t.book(d2, 600, "ctoken_3ds", "Riley Park")).json();
    expect(action.status).toBe("action");
    const held = await t.deposit(d2);
    expect(held.status).toBe("paying");
    objects.get(held.payment_intent_id)!.status = "succeeded";
    const done = (await t.pub("POST", "/deposit/finish", { depositId: action.depositId })).json();
    expect(done).toMatchObject({ status: "booked", depositCents: 3000 });
    expect((await t.pub("POST", "/deposit/finish", { depositId: action.depositId })).json().status).toBe("booked"); // a second time changes nothing
    expect(await t.credit(held.client_id)).toBe(3000);
  });

  it("refunds a cancellation in time, keeps a late one or a no-show toward the fee, and is used at checkout", async () => {
    const t = await setup();
    await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" });
    await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "percent", value: 50 } });
    await db.query("UPDATE businesses SET no_show_fee_cents = 5000, late_cancel_fee_cents = 2500 WHERE id = $1", [t.businessId]);

    // Cancelled in time: back to the card, off the account.
    const d1 = plusDays(5);
    await t.book(d1, 540, "ctoken_good");
    const a = await t.deposit(d1);
    const before = refunds.length;
    const cancel = (await t.req("POST", `/appointments/${a.appointment_id}/cancel`, { date: d1 })).json();
    expect(cancel).toMatchObject({ depositRefundedCents: 4000, depositKeptCents: 0 });
    expect(refunds.slice(before)).toEqual([{ amount: "4000", intent: a.payment_intent_id }]);
    expect((await t.deposit(d1)).status).toBe("refunded");
    expect(await t.credit(a.client_id)).toBe(0);

    // A late cancellation that's charged: the deposit is kept and pays toward the fee.
    await t.book(d1, 660, "ctoken_good");
    const b = await t.deposit(d1);
    const late = (await t.req("POST", `/appointments/${b.appointment_id}/cancel`, { date: d1, late: true })).json();
    expect(late).toMatchObject({ depositKeptCents: 4000, feeCents: 0 });
    expect((await t.deposit(d1)).status).toBe("kept");
    expect(await t.credit(b.client_id)).toBe(0);
    const fee = (await db.query("SELECT fee_cents, fee_status FROM visit_outcomes WHERE appointment_id = $1", [b.appointment_id])).rows[0];
    expect(fee).toEqual({ fee_cents: 0, fee_status: "none" });

    // A no-show: kept, and the rest of the $50 fee is still owed.
    const today = plusDays(0);
    await db.query("UPDATE businesses SET booking_notice_hours = 0 WHERE id = $1", [t.businessId]);
    await t.book(d1, 780, "ctoken_good", "Sam Lee");
    const c = await t.deposit(d1);
    await db.query("UPDATE appointments SET start_date = $2 WHERE id = $1", [c.appointment_id, today]);
    await db.query("UPDATE booking_deposits SET visit_date = $2 WHERE id = $1", [c.id, today]);
    const ns = (await t.req("POST", `/appointments/${c.appointment_id}/no-show`, { date: today, noShow: true })).json();
    expect(ns).toMatchObject({ feeCents: 1000, depositKeptCents: 4000 });
    const kept = (await db.query("SELECT s.total_cents, p.method FROM booking_deposits d JOIN sales s ON s.id = d.sale_id JOIN sale_payments p ON p.sale_id = s.id WHERE d.id = $1", [c.id])).rows[0];
    expect(kept).toEqual({ total_cents: 4000, method: "credit" });
    const undo = await t.req("POST", `/appointments/${c.appointment_id}/no-show`, { date: today, noShow: false });
    expect(undo.statusCode).toBe(409);
    expect(undo.json().error).toBe("deposit_kept");

    // The visit happens: checkout takes it off with the account credit.
    const d3 = plusDays(8);
    await t.book(d3, 540, "ctoken_good", "Ana Cruz");
    const e = await t.deposit(d3);
    const sale = await t.req("POST", "/sales", {
      clientId: e.client_id, appointmentId: e.appointment_id, visitDate: d3,
      lines: [{ kind: "service", name: "60-minute massage", unitCents: 8000, quantity: 1, taxable: false, serviceId: t.svc }],
      payments: [{ method: "credit", amountCents: 4000 }, { method: "cash", amountCents: 4000 }],
    });
    expect(sale.statusCode).toBe(201);
    expect((await t.deposit(d3)).status).toBe("applied");
    expect(await t.credit(e.client_id)).toBe(0);

    // Moved by staff: the deposit goes with it; then the whole appointment is removed: refunded.
    const d4 = plusDays(9);
    await t.book(d4, 540, "ctoken_good", "Lee Wong");
    const f = await t.deposit(d4);
    const moved = (await t.req("POST", `/appointments/${f.appointment_id}/move`, { date: d4, newDate: d4, newStartMinute: 600 })).json().id as string;
    const after = (await db.query("SELECT appointment_id, status FROM booking_deposits WHERE id = $1", [f.id])).rows[0];
    expect(after).toEqual({ appointment_id: moved, status: "paid" });
    expect((await t.req("DELETE", `/appointments/${moved}`)).statusCode).toBe(200);
    expect((await db.query("SELECT status, settled_cents FROM booking_deposits WHERE id = $1", [f.id])).rows[0]).toEqual({ status: "refunded", settled_cents: 4000 });
  });

  it("lets go of a time held for a deposit that was never paid", async () => {
    const t = await setup();
    await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" });
    await t.req("PUT", `/services/${t.svc}/deposit`, { deposit: { kind: "amount", value: 2000 } });
    const d1 = plusDays(4);
    expect((await t.book(d1, 540, "ctoken_3ds")).json().status).toBe("action");
    const held = await t.deposit(d1);
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${d1}`)).json().times).not.toContain(540);
    await db.query("UPDATE booking_deposits SET created_at = now() - interval '31 minutes' WHERE id = $1", [held.id]);
    const r = await checkDepositHolds(db, crypto, stripeApi(stripeBase));
    expect(r.released).toBeGreaterThanOrEqual(1);
    expect((await t.deposit(d1)).status).toBe("failed");
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${d1}`)).json().times).toContain(540);
  });
});
