import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { TextingApplication } from "@sas/core";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { sendDueReminders } from "../src/email.js";
import { syncPlan } from "../src/platform-billing.js";
import { MockSmsSender } from "../src/sms.js";
import { stripeApi } from "../src/stripe.js";
import { billExtraTexts, sendTextLimitNotices, textMonth } from "../src/texting.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for No SAS Business's own Stripe account (fake keys only).
const calls: Array<{ method: string; path: string; form: Record<string, string>; key?: string }> = [];
const sessions = new Map<string, Record<string, unknown>>();
interface Item { id: string; quantity: number; current_period_end: number; price: { id: string; metadata: Record<string, string>; recurring: { interval: string } } }
const subs = new Map<string, { id: string; status: string; customer: string; items: { data: Item[] }; metadata: Record<string, string>; automatic_tax: { enabled: boolean }; start_date: number; trial_end: null; cancel_at: null; cancel_at_period_end: boolean }>();
const prices: Array<{ id: string; lookup_key: string; unit_amount: number; active: boolean; tax_behavior: string; product: string; recurring: { interval: string }; metadata: Record<string, string> }> = [];
let refuse: string | null = null;
let server: Server;
const mailbox = { messages: [] as Array<{ to: string[]; raw: string }>, port: 0 };
let smtp: SMTPServer;
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let base = "";
let admin: { req: Req; id: string };
type Req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => Promise<LightMyRequestResponse>;

// A database of its own: No SAS Business's Stripe account is one setting for the whole server, which other tests change.
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
const dbName = `sas_texting_test_${randomBytes(4).toString("hex")}`;
async function adminSql(sql: string) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  await adminSql(`CREATE DATABASE ${dbName}`);
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const url = new URL(req.url!, "http://x");
      const form = Object.fromEntries(new URLSearchParams(body));
      const path = url.pathname;
      calls.push({ method: req.method!, path, form, key: req.headers["idempotency-key"] as string | undefined });
      if (refuse && path.startsWith(refuse)) return send(500, { error: { type: "api_error", message: "Down" } });
      if (path === "/v1/payment_intents") return send(200, { data: [] });
      if (path === "/v1/tax/settings") return send(404, { error: { type: "invalid_request_error", message: "none" } });
      if (path === "/v1/prices" && req.method === "GET") return send(200, { data: prices.filter((p) => url.searchParams.getAll("lookup_keys[]").includes(p.lookup_key)) });
      if (path === "/v1/prices") {
        const p = { id: `price_${prices.length + 1}`, lookup_key: form.lookup_key!, unit_amount: Number(form.unit_amount), active: true, tax_behavior: "exclusive", product: `prod_${prices.length + 1}`, recurring: { interval: form["recurring[interval]"]! }, metadata: { sas_kind: form["metadata[sas_kind]"]!, sas_term: form["metadata[sas_term]"]! } };
        prices.push(p);
        return send(200, p);
      }
      if (path === "/v1/checkout/sessions") {
        const s = { id: `cs_test_${sessions.size + 1}`, url: `https://checkout.stripe.test/${sessions.size + 1}`, status: "open", payment_status: "unpaid", client_reference_id: form.client_reference_id, payment_intent: null, metadata: { kind: form["metadata[kind]"], business: form["metadata[business]"] } };
        sessions.set(s.id, s);
        return send(200, s);
      }
      const cs = path.match(/^\/v1\/checkout\/sessions\/(cs_test_\d+)(\/expire)?$/);
      if (cs && sessions.has(cs[1]!)) {
        if (cs[2]) sessions.get(cs[1]!)!.status = "expired";
        return send(200, sessions.get(cs[1]!)!);
      }
      const sub = subs.get(path.split("/").pop()!);
      if (path.startsWith("/v1/subscriptions/") && sub) {
        for (let i = 0; req.method === "POST" && (form[`items[${i}][id]`] || form[`items[${i}][price]`]); i++) {
          const id = form[`items[${i}][id]`];
          if (id && form[`items[${i}][deleted]`] === "true") sub.items.data = sub.items.data.filter((x) => x.id !== id);
          else if (!id) sub.items.data.push(item(form[`items[${i}][price]`]!));
        }
        return send(200, sub);
      }
      if (path === "/v1/refunds") return send(200, { id: "re_1", status: "succeeded" });
      if (path === "/v1/invoiceitems") return send(200, { id: "ii_1" });
      if (path.startsWith("/v1/invoices")) return send(200, { id: "in_1" });
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    onAuth: (_a, _s, cb) => cb(null, { user: "u" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c) => (raw += c));
      stream.on("end", () => {
        mailbox.messages.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: raw.replace(/=\r?\n/g, "") });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  mailbox.port = (smtp.server.address() as AddressInfo).port;
  ({ app, db, crypto } = await setupApp({ DATABASE_URL: Object.assign(new URL(adminUrl), { pathname: `/${dbName}` }).toString(), STRIPE_API_BASE: base, PUBLIC_URL: "https://app.example.com", SMS_PROVIDER: "mock", SYSTEM_SMTP_URL: `smtp://u:p@127.0.0.1:${mailbox.port}`, SYSTEM_MAIL_FROM: "app@example.com", DATA_KEY: randomBytes(32).toString("base64") }));
  admin = await business("BCS Wellness");
  await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [admin.id]);
  await db.query("INSERT INTO platform_settings (id, stripe_publishable_key, stripe_secret_enc) VALUES (true, 'pk_test_x', $1) ON CONFLICT (id) DO UPDATE SET stripe_secret_enc = $1", [crypto.encrypt("sk_test_platform")]);
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
  await adminSql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});

const item = (price: string): Item => ({ id: `si_${randomBytes(4).toString("hex")}`, quantity: 1, current_period_end: Math.floor(Date.now() / 1000) + 86400, price: prices.find((p) => p.id === price)! });
let n = 0;
async function business(name = "Lakeside Lessons") {
  const { cookie, email } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "salon", timezone: "America/Chicago" } })).json().id as string;
  const req: Req = (method, url, payload) => app.inject({ method, url: url.startsWith("/api/") ? url : `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  await db.query("UPDATE businesses SET plan_status = 'none', booking_enabled = true, booking_slug = $2 WHERE id = $1", [id, `tx-${++n}-${id.slice(0, 6)}`]);
  return { id, req, email };
}
/** Running, on the plan, as Stripe would have it. */
async function subscribed(term: "monthly" | "yearly" = "monthly") {
  const b = await business();
  const sub = `sub_${++n}`;
  subs.set(sub, { id: sub, status: "active", customer: `cus_${n}`, items: { data: [] }, metadata: {}, automatic_tax: { enabled: false }, start_date: 1, trial_end: null, cancel_at: null, cancel_at_period_end: false });
  await db.query("UPDATE businesses SET plan_status = 'active', plan_customer_id = $2, plan_subscription_id = $3, plan_term = $4 WHERE id = $1", [b.id, `cus_${n}`, sub, term]);
  await syncPlan(db, crypto, stripeApi(base), b.id);
  return { ...b, sub: subs.get(sub)!, customer: `cus_${n}` };
}
const details: TextingApplication = { legalName: "Riley Fakeowner", businessType: "sole", ein: "", website: "https://lessons.example.com", address1: "1 Main St", address2: "", city: "Manhattan", state: "KS", zip: "66502", firstName: "Riley", lastName: "Fakeowner", email: "riley@example.com", phone: "(785) 555-0100" };
const ask = { details, overLimit: "stop", agree: true };
const pay = (id: string) => Object.assign(sessions.get(id)!, { status: "complete", payment_status: "paid", payment_intent: `pi_${id}` });
const row = async (id: string) => (await db.query("SELECT * FROM texting_addons WHERE business_id = $1", [id])).rows[0];
const phone = () => `phone-${randomBytes(16).toString("hex")}`;
const step = (id: string, payload: object) => admin.req("POST", `/api/platform/texting/${id}`, payload);
/** Asked and paid. */
async function requested(term?: "monthly" | "yearly", overLimit = "stop") {
  const b = await subscribed(term);
  await b.req("POST", "/texting", { ...ask, overLimit });
  pay((await row(b.id)).setup_session_id);
  expect((await b.req("GET", "/texting")).json()).toMatchObject({ status: "requested", setupPaid: true });
  return b;
}
async function on(term?: "monthly" | "yearly", overLimit?: string) {
  const b = await requested(term, overLimit);
  expect((await step(b.id, { step: "submitted", numberId: phone() })).statusCode).toBe(200);
  expect((await step(b.id, { step: "approved" })).statusCode).toBe(200);
  return b;
}
const kinds = (b: { sub: { items: { data: Item[] } } }) => b.sub.items.data.map((i) => i.price.metadata.sas_kind);
const sent = (id: string, parts: number, at: Date) => db.query("INSERT INTO text_log (business_id, kind, status, attempts, sent_at, parts) VALUES ($1, 'reminder', 'sent', 1, $2, $3)", [id, at, parts]);

describe("texting as a paid add-on", () => {
  it("needs a plan, online booking, a good application and a yes to the price", async () => {
    const none = await business();
    expect((await none.req("GET", "/texting")).json()).toMatchObject({ status: null, needsPlan: true });
    expect((await none.req("POST", "/texting", ask)).json().error ?? "").toBe("needs_plan");
    const b = await subscribed();
    expect((await b.req("POST", "/texting", { ...ask, agree: false })).statusCode).toBe(400);
    expect((await b.req("POST", "/texting", { ...ask, details: { ...details, ein: "123-45-6789" } })).json().message).toMatch(/Never enter a Social Security number/);
    await db.query("UPDATE businesses SET booking_enabled = false WHERE id = $1", [b.id]);
    expect((await b.req("POST", "/texting", ask)).json().message).toMatch(/online booking first/);
    expect(await row(b.id)).toBeUndefined();
    // Another business's owner can't see it, and only the admin sees the list.
    expect((await none.req("GET", `/api/businesses/${b.id}/texting`)).statusCode).toBe(404);
    expect((await none.req("GET", "/api/platform/texting")).statusCode).toBe(403);
    expect((await none.req("POST", `/api/platform/texting/${b.id}`, { step: "approved" })).statusCode).toBe(403);
  });

  it("$25 once, then on the plan from approval; turning it off takes it off, and back on is free while the number is kept", async () => {
    const b = await subscribed();
    const first = (await b.req("POST", "/texting", ask)).json();
    expect(first).toMatchObject({ status: "unpaid", url: expect.stringContaining("checkout.stripe.test") });
    const checkout = calls.filter((c) => c.path === "/v1/checkout/sessions").at(-1)!.form;
    expect(checkout).toMatchObject({ mode: "payment", customer: b.customer, "line_items[0][price_data][unit_amount]": "2500" });
    // Nothing about the applicant goes to Stripe.
    expect(JSON.stringify(checkout)).not.toMatch(/Fakeowner|555-0100|Main St/);
    // Asking again uses the same open page.
    expect((await b.req("POST", "/texting", ask)).json().url).toBe(first.url);
    const a = await row(b.id);
    expect(a.details_enc).not.toContain("Fakeowner");
    // An unpaid page isn't a request the admin sees.
    expect((await admin.req("GET", "/api/platform/texting")).json().businesses.some((x: { id: string }) => x.id === b.id)).toBe(false);
    pay(a.setup_session_id);
    expect((await b.req("GET", "/texting")).json()).toMatchObject({ status: "requested", setupPaid: true });

    const listed = (await admin.req("GET", "/api/platform/texting")).json().businesses.find((x: { id: string }) => x.id === b.id);
    expect(listed).toMatchObject({ status: "requested", details: { legalName: "Riley Fakeowner" } });
    expect((await step(b.id, { step: "approved" })).statusCode).toBe(409);
    expect((await step(b.id, { step: "submitted", numberId: "+18005550100" })).statusCode).toBe(400);
    const number = phone();
    expect((await step(b.id, { step: "submitted", numberId: number })).json().emailed).toBe(true);
    expect((await db.query("SELECT text_number_id, text_reminders FROM businesses WHERE id = $1", [b.id])).rows[0]).toEqual({ text_number_id: number, text_reminders: true });
    expect(kinds(b)).toEqual(["solo"]);
    // The same number can't go to a second business.
    const other = await requested();
    expect((await step(other.id, { step: "submitted", numberId: number })).statusCode).toBe(409);

    expect((await step(b.id, { step: "approved" })).statusCode).toBe(200);
    expect(kinds(b)).toEqual(["solo", "texting"]);
    expect((await b.req("GET", "/subscription")).json().price.totalCents).toBe(6400);
    expect(mailbox.messages.filter((m) => m.to.includes(b.email)).length).toBe(2);

    expect((await b.req("POST", "/texting/cancel", {})).json()).toMatchObject({ status: "canceled", canResume: true, setupRefunded: false });
    expect(kinds(b)).toEqual(["solo"]);
    expect((await b.req("POST", "/texting/resume", {})).json().status).toBe("on");
    expect(kinds(b)).toEqual(["solo", "texting"]);
    // Still used: its number can't be marked as given back.
    expect((await step(b.id, { step: "number_gone" })).statusCode).toBe(409);
    await b.req("POST", "/texting/cancel", {});
    expect((await step(b.id, { step: "number_gone" })).statusCode).toBe(200);
    expect((await b.req("POST", "/texting/resume", {})).statusCode).toBe(409);
    // Starting again is a new setup charge.
    expect((await b.req("POST", "/texting", ask)).json()).toMatchObject({ status: "unpaid", setupPaid: false, url: expect.any(String) });
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE '%texting%'", [b.id])).rows;
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(["texting.request", "texting.setup_paid", "platform.texting_step", "texting.cancel", "texting.resume"]));
    expect(JSON.stringify(audit)).not.toMatch(/Fakeowner|555-0100/);
  });

  it("asks for more without charging again; turned down gives the $25 back once", async () => {
    const b = await requested();
    await step(b.id, { step: "ask", note: "What is your website's new address?" });
    expect((await b.req("GET", "/texting")).json()).toMatchObject({ status: "needs_info", note: "What is your website's new address?" });
    const answered = (await b.req("POST", "/texting", { ...ask, details: { ...details, website: "https://new.example.com" } })).json();
    expect(answered).toMatchObject({ status: "requested", url: null, setupPaid: true });
    await step(b.id, { step: "submitted", numberId: phone() });
    // Stripe is away: nothing is said to be done.
    refuse = "/v1/refunds";
    expect((await step(b.id, { step: "turned_down", note: "The carriers said no." })).statusCode).toBe(502);
    refuse = null;
    expect((await row(b.id)).status).toBe("submitted");
    expect((await step(b.id, { step: "turned_down", note: "The carriers said no." })).statusCode).toBe(200);
    expect((await b.req("GET", "/texting")).json()).toMatchObject({ status: "turned_down", setupRefunded: true, note: "The carriers said no." });
    expect((await step(b.id, { step: "turned_down", note: "Again by mistake." })).statusCode).toBe(409);
    expect((await db.query("SELECT text_number_id FROM businesses WHERE id = $1", [b.id])).rows[0].text_number_id).toBeNull();
    expect(mailbox.messages.filter((m) => m.to.includes(b.email)).at(-1)!.raw).toContain("refunded your $25.00");
  });

  it("canceling: refunded before the application is sent, not after, and an unpaid page is closed", async () => {
    const refunds = () => calls.filter((c) => c.path === "/v1/refunds").length;
    const early = await requested();
    let before = refunds();
    expect((await early.req("POST", "/texting/cancel", {})).json()).toMatchObject({ status: "canceled", setupRefunded: true, canResume: false });
    expect(refunds()).toBe(before + 1);
    const late = await requested();
    await step(late.id, { step: "submitted", numberId: phone() });
    before = refunds();
    expect((await late.req("POST", "/texting/cancel", {})).json()).toMatchObject({ status: "canceled", setupRefunded: false });
    expect(refunds()).toBe(before);
    const unpaid = await subscribed();
    await unpaid.req("POST", "/texting", ask);
    const page = (await row(unpaid.id)).setup_session_id;
    expect((await unpaid.req("POST", "/texting/cancel", {})).json().status).toBeNull();
    expect(sessions.get(page)!.status).toBe("expired");
    // Paid a moment before canceling: the money goes back.
    const both = await subscribed();
    await both.req("POST", "/texting", ask);
    pay((await row(both.id)).setup_session_id);
    expect((await both.req("POST", "/texting/cancel", {})).json()).toMatchObject({ status: "canceled", setupRefunded: true });
  });

  it("a never-billed business asks without paying, and isn't limited", async () => {
    expect((await admin.req("POST", "/texting", ask)).json()).toMatchObject({ status: "requested", free: true, url: null });
    const m = await sendTextLimitNotices(db, crypto, null, Date.now(), admin.id);
    expect(m).toBe(0);
  });

  it("stops at 500 when the business chose that (the choice can change), counting long texts as more", async () => {
    const b = await on();
    const now = Date.UTC(2027, 2, 9, 18, 0); // Tuesday noon in Chicago
    await sent(b.id, 499, new Date(now - 3_600_000));
    const c = async (name: string, digits: string, minute: number) => {
      const id = (await b.req("POST", "/clients", { name, phone: digits })).json().id;
      await b.req("PUT", `/clients/${id}/texts`, { ok: true });
      const staff = (await db.query("SELECT user_id FROM memberships WHERE business_id = $1", [b.id])).rows[0].user_id;
      await b.req("POST", "/appointments", { staffUserId: staff, clientId: id, date: "2027-03-10", startMinute: minute, durationMinutes: 30, allowOutsideHours: true });
    };
    await c("Jamie Rivera", "785-555-0142", 540);
    await c("Morgan Lee", "785-555-0143", 600);
    const sms = new MockSmsSender();
    await sendDueReminders(db, crypto, now, { businessId: b.id, sms });
    expect(sms.sent.map((s) => s.to)).toEqual(["+17855550142"]);
    const log = (await b.req("GET", "/texts/log")).json().texts as Array<{ status: string; clientName: string | null }>;
    expect(log.filter((l) => l.clientName).map((l) => [l.clientName, l.status]).sort()).toEqual([["Jamie Rivera", "sent"], ["Morgan Lee", "over_limit"]]);

    // Chosen to pay instead: the next one goes.
    expect((await b.req("PUT", "/texting/over-limit", { overLimit: "pay" })).json().overLimit).toBe("pay");
    await c("Avery Stone", "785-555-0144", 660);
    await sendDueReminders(db, crypto, now, { businessId: b.id, sms });
    expect(sms.sent.map((s) => s.to)).toEqual(["+17855550142", "+17855550144"]);
    // The plan ended: no texts.
    await db.query("UPDATE businesses SET plan_status = 'canceled', trial_ends_at = now() - interval '9 days' WHERE id = $1", [b.id]);
    await c("Casey Reed", "785-555-0145", 720);
    await sendDueReminders(db, crypto, now, { businessId: b.id, sms });
    expect(sms.sent).toHaveLength(2);
  });

  it("extra texts are billed once after the month ends: on the next bill, or on one of their own for a yearly plan", async () => {
    const stripe = stripeApi(base);
    const now = Date.UTC(2027, 3, 2, 12, 0);
    const feb = new Date(Date.UTC(2027, 1, 10));
    const mar = new Date(Date.UTC(2027, 2, 10));
    const b = await on("monthly", "pay");
    await sent(b.id, 540, mar);
    await sent(b.id, 500, feb); // exactly the month's texts: nothing extra
    // Just before midnight on the 1st in Chicago is still March, though it's April in UTC.
    await sent(b.id, 10, new Date(Date.UTC(2027, 3, 1, 4, 30)));
    refuse = "/v1/invoiceitems";
    expect(await billExtraTexts(db, crypto, stripe, now, b.id)).toEqual({ billed: 0, failed: 1 });
    refuse = null;
    expect(await billExtraTexts(db, crypto, stripe, now, b.id)).toEqual({ billed: 1, failed: 0 });
    expect(await billExtraTexts(db, crypto, stripe, now, b.id)).toEqual({ billed: 0, failed: 0 });
    const items = calls.filter((c) => c.path === "/v1/invoiceitems" && c.form.customer === b.customer);
    expect(items).toHaveLength(2);
    expect(items[0]!.key).toBe(items[1]!.key);
    expect(items[1]!.form).toMatchObject({ amount: "150", subscription: b.sub.id, description: "Texts past 500 in March 2027: 50 at 3 cents" });
    expect(calls.some((c) => c.path === "/v1/invoices" && c.form.customer === b.customer)).toBe(false);

    const y = await on("yearly", "pay");
    expect(prices.find((p) => p.lookup_key === "sas_texting_yearly")!.unit_amount).toBe(15000);
    await sent(y.id, 600, mar);
    expect(await billExtraTexts(db, crypto, stripe, now, y.id)).toEqual({ billed: 1, failed: 0 });
    expect(calls.filter((c) => c.path === "/v1/invoiceitems").at(-1)!.form).toMatchObject({ amount: "300", invoice: "in_1" });
    expect(calls.at(-1)).toMatchObject({ path: "/v1/invoices/in_1", form: { auto_advance: "true" } });
  });

  it("emails the owner once near the limit and once at it", async () => {
    const b = await on();
    const now = Date.now();
    const system = { host: "127.0.0.1", port: mailbox.port, secure: false, user: "u", pass: "p", fromName: "No SAS Business", fromAddress: "app@example.com" };
    const at = new Date(Math.max(textMonth("America/Chicago", now).start.getTime(), now - 60_000));
    await sent(b.id, 399, at);
    expect(await sendTextLimitNotices(db, crypto, system, now, b.id)).toBe(0);
    await sent(b.id, 1, at);
    expect(await sendTextLimitNotices(db, crypto, system, now, b.id)).toBe(1);
    expect(await sendTextLimitNotices(db, crypto, system, now, b.id)).toBe(0);
    await sent(b.id, 100, at);
    expect(await sendTextLimitNotices(db, crypto, system, now, b.id)).toBe(1);
    expect(await sendTextLimitNotices(db, crypto, system, now, b.id)).toBe(0);
    expect((await b.req("GET", "/texting")).json()).toMatchObject({ used: 500, included: 500 });
  });
});
