import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { checkWaitingDeposits } from "../src/deposits.js";
import type { FieldCrypto } from "../src/crypto.js";
import { stripeApi } from "../src/stripe.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe's API: the card token's name says what happens.
type FakeIntent = { id: string; status: string; amount: number; client_secret: string; metadata?: Record<string, string> };
const intents = new Map<string, FakeIntent>();
const byKey = new Map<string, FakeIntent>();
const charges: Array<{ amount: number; surcharge: number | null }> = [];
const refunds: Array<{ pi: string; amount: number | null }> = [];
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
      const url = new URL(req.url!, "http://x");
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const token = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && token) return send(200, { id: token, payment_method_preview: { type: "card", card: { funding: token.includes("debit") ? "debit" : "credit" } } });
      if (req.method === "POST" && url.pathname === "/v1/payment_intents") {
        const form = new URLSearchParams(body);
        const key = req.headers["idempotency-key"] as string | undefined;
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const t = form.get("confirmation_token")!;
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const id = `pi_dep_${intents.size + 1}`;
        const s = form.get("amount_details[surcharge][amount]");
        charges.push({ amount: Number(form.get("amount")), surcharge: s ? Number(s) : null });
        const pi: FakeIntent = { id, status: t.includes("3ds") ? "requires_action" : "succeeded", amount: Number(form.get("amount")), client_secret: `${id}_secret_x` };
        intents.set(id, pi);
        if (key) byKey.set(key, pi);
        return send(200, pi);
      }
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        const form = new URLSearchParams(body);
        const pi = form.get("payment_intent")!;
        refunds.push({ pi, amount: form.get("amount") ? Number(form.get("amount")) : null });
        return send(200, { id: `re_${pi}`, status: "succeeded" });
      }
      const id = url.pathname.match(/^\/v1\/payment_intents\/(pi_dep_\d+)$/)?.[1];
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

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const plain = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailTo = (to: string) => inbox.filter((m) => m.to === to).map((m) => plain(m.raw));
const tokenIn = (raw: string) => /\/visit#([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? null;
let n = 0;

/** A business (UTC) taking cards with a 3% surcharge, email set up, a $80 massage with a $20 deposit, every day 9 to 5. */
async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const remoteAddress = `10.9.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "Deep tissue", durationMinutes: 60 })).json().id as string;
  const setDeposit = (deposit: object) => req("PUT", `/services/${svc}`, { name: "Deep tissue", durationMinutes: 60, priceCents: 8000, taxable: false, deposit });
  expect((await setDeposit({ kind: "amount", cents: 2000 })).statusCode).toBe(200);
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  const slug = `dep-${n}-${Date.now() % 100000}`;
  expect((await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] })).statusCode).toBe(200);
  await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  expect((await req("PUT", "/surcharge", { bps: 300, startsOn: utcToday() })).statusCode).toBe(200);
  const pub = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/book/${slug}${url}`, remoteAddress, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  let k = 0;
  /** Books the massage online, `days` ahead at 9:00 + k hours, paying with the card named. */
  const book = (card: string | null, days = 7) => {
    const email = `client.${n}.${++k}.${Date.now()}@example.com`;
    return pub("POST", "", {
      serviceId: svc, date: plusDays(utcToday(), days), startMinute: 540 + 60 * (k % 8), agreePolicy: true, name: "Jamie Rivera", email, phone: `(785) 555-${String(1000 + k).slice(-4)}`,
      ...(card ? { confirmationTokenId: card } : {}),
    }).then((res) => ({ res, email, date: plusDays(utcToday(), days), minute: 540 + 60 * (k % 8) }));
  };
  const visitOf = async (date: string, minute: number) => {
    const v = (await req("GET", `/appointments?from=${date}&to=${date}`)).json().visits.find((x: { startMinute: number }) => x.startMinute === minute);
    return v ? ({ ...v, id: v.appointmentId } as { id: string; clientId: string; date: string }) : undefined;
  };
  const depositOf = async (appointmentId: string, date: string) => (await req("GET", `/appointments/${appointmentId}/deposit?date=${date}`)).json().deposit;
  return { cookie, businessId, ownerId, req, pub, svc, setDeposit, slug, book, visitOf, depositOf };
}

describe("deposits for online booking", () => {
  it("is set per service (amount or percent), shown on the booking page and in the policy", async () => {
    const t = await setup();
    let page = (await t.pub("GET", "")).json();
    expect(page.services[0]).toMatchObject({ priceCents: 8000, depositCents: 2000 });
    expect(page.publishableKey).toBe("pk_test_abc123");
    expect(page.cancelPolicy.join(" ")).toContain("Some services need a deposit when you book online.");
    expect((await t.setDeposit({ kind: "percent", pct: 25 })).statusCode).toBe(200);
    expect((await t.req("GET", "/services")).json().services[0]).toMatchObject({ depositCents: null, depositPct: 25 });
    page = (await t.pub("GET", "")).json();
    expect(page.services[0].depositCents).toBe(2000);
    expect((await t.setDeposit({ kind: "amount", cents: 9000 })).statusCode).toBe(400); // more than the price
    expect((await t.setDeposit({ kind: "none" })).statusCode).toBe(200);
    page = (await t.pub("GET", "")).json();
    expect(page.services[0].depositCents).toBe(0);
    expect(page.publishableKey).toBeNull();
    expect(page.cancelPolicy.join(" ")).not.toContain("deposit");
    // Without a deposit, booking works as before (no card).
    expect((await t.book(null)).res.statusCode).toBe(201);
  });

  it("charges the deposit with the surcharge, records it, and takes it off the price at checkout", async () => {
    const t = await setup();
    expect((await t.book(null)).res.json().error).toBe("deposit_card");
    const quote = (await t.pub("POST", "/deposit-quote", { serviceId: t.svc, confirmationTokenId: "ctoken_credit_q" })).json();
    expect(quote).toMatchObject({ amountCents: 2000, feeCents: 60, totalCents: 2060 });
    const b = await t.book("ctoken_credit_ok");
    expect(b.res.statusCode, b.res.body).toBe(201);
    expect(b.res.json()).toMatchObject({ status: "booked", date: b.date, startMinute: b.minute, depositCents: 2000, emailed: true });
    expect(charges.at(-1)).toEqual({ amount: 2060, surcharge: 60 });
    const confirm = mailTo(b.email).at(-1)!;
    expect(confirm).toContain("Your deposit of $20.00 was paid. It comes off the price at your visit.");
    const v = (await t.visitOf(b.date, b.minute))!;
    const dep = await t.depositOf(v.id, b.date);
    expect(dep).toMatchObject({ cents: 2000, feeCents: 60, status: "held" });
    const sale = (await t.req("GET", `/sales/${dep.saleId}`)).json();
    expect(sale.totalCents).toBe(2060);
    // A debit card pays no surcharge.
    const d = await t.book("ctoken_debit_ok");
    expect(charges.at(-1)).toEqual({ amount: 2000, surcharge: null });
    expect(d.res.json().status).toBe("booked");

    // Checkout: $80 massage, $20 from the deposit, $60 cash.
    const line = { kind: "service", name: "Deep tissue", unitCents: 8000, quantity: 1, taxable: false, serviceId: t.svc };
    const checkout = (depositId: string, amount = 2000) =>
      t.req("POST", "/sales", { clientId: v.clientId, appointmentId: v.id, visitDate: b.date, lines: [line], payments: [{ method: "deposit", amountCents: amount, depositId }, { method: "cash", amountCents: 8000 - amount }] });
    expect((await checkout(dep.id, 1500)).statusCode).toBe(400);
    const sold = await checkout(dep.id);
    expect(sold.statusCode, sold.body).toBe(201);
    expect((await t.depositOf(v.id, b.date)).status).toBe("used");
    expect((await t.req("POST", "/sales", { clientId: v.clientId, appointmentId: v.id, visitDate: b.date, allowAnother: true, lines: [line], payments: [{ method: "deposit", amountCents: 2000, depositId: dep.id }, { method: "cash", amountCents: 6000 }] })).statusCode).toBe(409);
    // The deposit's own sale can't be refunded by hand, and "deposit" is never a way to give money back.
    expect((await t.req("POST", `/sales/${dep.saleId}/refund`, { method: "cash", amountCents: 2060 })).json().message).toMatch(/Refund it from the visit/);
    expect((await t.req("POST", `/sales/${sold.json().id}/refund`, { method: "deposit", amountCents: 100 })).statusCode).toBe(400);
  });

  it("a refused card books nothing; the bank's check finishes on return", async () => {
    const t = await setup();
    const before = (await t.pub("GET", `/slots?serviceId=${t.svc}&date=${plusDays(utcToday(), 7)}`)).json().times.length;
    const no = await t.book("ctoken_credit_declined");
    expect(no.res.json()).toMatchObject({ status: "failed" });
    expect(no.res.json().message).toMatch(/declined.*Nothing was charged and nothing was booked/);
    expect(await t.visitOf(no.date, no.minute)).toBeUndefined();
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${no.date}`)).json().times.length).toBe(before);
    expect(mailTo(no.email)).toHaveLength(0);

    const bank = await t.book("ctoken_credit_3ds");
    const action = bank.res.json();
    expect(action).toMatchObject({ status: "action", clientSecret: expect.stringContaining("_secret_") });
    expect(mailTo(bank.email)).toHaveLength(0);
    intents.get(action.clientSecret.split("_secret_")[0])!.status = "succeeded";
    const done = (await t.pub("POST", "/finish", { depositId: action.depositId })).json();
    expect(done).toMatchObject({ status: "booked", depositCents: 2000 });
    expect(mailTo(bank.email).at(-1)).toContain("Your deposit of $20.00 was paid");
    // Finishing twice records it once.
    expect((await t.pub("POST", "/finish", { depositId: action.depositId })).json().status).toBe("booked");
    expect(mailTo(bank.email)).toHaveLength(1);

    // A bank check never finished: after 30 minutes the time is let go.
    const left = await t.book("ctoken_credit_3ds_left");
    const id = left.res.json().depositId as string;
    await db.query("UPDATE booking_deposits SET created_at = now() - interval '31 minutes' WHERE id = $1", [id]);
    await checkWaitingDeposits({ db, crypto, stripe: stripeApi(stripeBase) });
    expect((await db.query("SELECT status FROM booking_deposits WHERE id = $1", [id])).rows[0].status).toBe("failed");
    expect(await t.visitOf(left.date, left.minute)).toBeUndefined();
  });

  it("refunds when cancelled in time, keeps it when late or a no-show, and follows a moved visit", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", lateCancelFeeCents: 2500, noShowFeeCents: 0, lateCancelHours: 24 })).statusCode).toBe(200);
    // Staff cancel in time: back to the card in full, surcharge included; the client is told.
    const a = await t.book("ctoken_credit_a");
    const va = (await t.visitOf(a.date, a.minute))!;
    const r = (await t.req("POST", `/appointments/${va.id}/cancel`, { date: a.date })).json();
    expect(r).toMatchObject({ depositRefundedCents: 2000, depositKeptCents: 0 });
    expect(refunds.at(-1)!.amount).toBe(2060);
    expect((await t.depositOf(va.id, a.date)).status).toBe("refunded");
    expect(mailTo(a.email).at(-1)).toContain("refunded your deposit of $20.60");

    // Late: kept, and it counts toward the $25 late fee ($5 still owed).
    const b = await t.book("ctoken_credit_b");
    const vb = (await t.visitOf(b.date, b.minute))!;
    const late = (await t.req("POST", `/appointments/${vb.id}/cancel`, { date: b.date, late: true })).json();
    expect(late).toMatchObject({ depositKeptCents: 2000, feeCents: 500 });
    expect((await t.depositOf(vb.id, b.date)).status).toBe("kept");

    // A no-show today: kept; taking the mark off holds it again.
    const c = await t.book("ctoken_credit_c", 0);
    expect(c.res.statusCode, c.res.body).toBe(201);
    const vc = (await t.visitOf(c.date, c.minute))!;
    expect((await t.req("POST", `/appointments/${vc.id}/no-show`, { date: c.date, noShow: true })).json()).toMatchObject({ depositKeptCents: 2000, feeCents: 0 });
    const pl = (await t.req("GET", `/reports/profit-loss?from=${plusDays(utcToday(), -1)}&to=${plusDays(utcToday(), 1)}`)).json();
    const rows = pl.tables[0].rows.map((x: { cells: unknown[] }) => x.cells);
    expect(rows).toContainEqual(["Deposits kept (late cancellations and no-shows)", 4000]);
    expect((await t.req("POST", `/appointments/${vc.id}/no-show`, { date: c.date, noShow: false })).statusCode).toBe(200);
    expect((await t.depositOf(vc.id, c.date)).status).toBe("held");

    // Moved by staff: the deposit goes with it.
    const d = await t.book("ctoken_credit_d");
    const vd = (await t.visitOf(d.date, d.minute))!;
    const moved = await t.req("POST", `/appointments/${vd.id}/move`, { date: d.date, newDate: plusDays(d.date, 1), newStartMinute: 600 });
    expect(moved.statusCode, moved.body).toBe(201);
    expect((await t.depositOf(moved.json().id, plusDays(d.date, 1))).status).toBe("held");

    // The client cancels from the email link in time: refunded, and the cancellation email says so.
    const e = await t.book("ctoken_credit_e");
    const token = tokenIn(mailTo(e.email).at(-1)!)!;
    const cancel = await app.inject({ method: "POST", url: "/api/visit/cancel", headers: H, payload: { token } });
    expect(cancel.json()).toMatchObject({ depositRefundedCents: 2000, depositKeptCents: 0 });
    expect(mailTo(e.email).at(-1)).toContain("Your deposit of $20.00 was refunded to your card");

    // Owners refund by hand; the activity log has ids and amounts only.
    const f = await t.book("ctoken_credit_f");
    const vf = (await t.visitOf(f.date, f.minute))!;
    const depF = await t.depositOf(vf.id, f.date);
    expect((await t.req("POST", `/deposits/${depF.id}/refund`, {})).json()).toEqual({ refundedCents: 2060 });
    expect((await t.req("POST", `/deposits/${depF.id}/refund`, {})).json()).toEqual({ refundedCents: 0 });
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action IN ('deposit.paid','deposit.refund')", [t.businessId])).rows;
    expect(audit.length).toBeGreaterThan(4);
    expect(JSON.stringify(audit)).not.toMatch(/Jamie|example\.com/);
  });

  it("outsiders can't see or refund a deposit", async () => {
    const t = await setup();
    const o = await setup();
    const a = await t.book("ctoken_credit_x");
    const v = (await t.visitOf(a.date, a.minute))!;
    const dep = await t.depositOf(v.id, a.date);
    expect((await o.req("GET", `/appointments/${v.id}/deposit?date=${a.date}`)).statusCode).toBe(404);
    expect((await o.req("POST", `/deposits/${dep.id}/refund`, {})).statusCode).toBe(404);
  });
});
