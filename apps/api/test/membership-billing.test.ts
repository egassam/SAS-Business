import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { sendClassReminders } from "../src/class-packs.js";
import { checkWaitingMembershipPayments, runMembershipAutopay, sendMembershipRenewals } from "../src/routes/membership-billing.js";
import { stripeApi } from "../src/stripe.js";
import { H, lastPortalCode, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Stripe: the card token's name says what happens ("declined", "3ds", "debit",
// "laterfails": a card that pays now and is refused when charged later).
type Obj = { id: string; status: string; amount?: number; client_secret: string; payment_method: string; last_payment_error?: { message: string } | null };
const objects = new Map<string, Obj>();
const byKey = new Map<string, Obj>();
const posts: Array<{ path: string; form: URLSearchParams }> = [];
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
      if (req.headers.authorization !== "Bearer sk_test_good") return send(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided" } });
      const url = new URL(req.url!, "http://x");
      const key = req.headers["idempotency-key"] as string | undefined;
      const form = new URLSearchParams(body);
      if (req.method === "POST") posts.push({ path: url.pathname, form });
      if (req.method === "GET" && url.pathname === "/v1/payment_intents") return send(200, { data: [] });
      const ct = url.pathname.match(/^\/v1\/confirmation_tokens\/(ctoken_\w+)$/)?.[1];
      if (req.method === "GET" && ct && ct.includes("bank")) return send(200, { id: ct, payment_method_preview: { type: "us_bank_account" } });
      if (req.method === "GET" && ct) return send(200, { id: ct, payment_method_preview: { type: "card", card: { funding: ct.includes("debit") ? "debit" : "credit" } } });
      const pm = url.pathname.match(/^\/v1\/payment_methods\/(pm_\w+)$/)?.[1];
      if (req.method === "GET" && pm && pm.includes("bank")) return send(200, { id: pm, type: "us_bank_account", us_bank_account: { bank_name: "STRIPE TEST BANK", last4: "6789" } });
      if (req.method === "GET" && pm) return send(200, { id: pm, type: "card", card: { brand: "visa", last4: pm.includes("debit") ? "5556" : "4242", funding: pm.includes("debit") ? "debit" : "credit" } });
      if (req.method === "POST" && url.pathname === "/v1/customers") {
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const c = { id: `cus_${objects.size + 1}`, status: "", client_secret: "", payment_method: "" };
        objects.set(c.id, c);
        if (key) byKey.set(key, c);
        return send(200, c);
      }
      if (req.method === "POST" && (url.pathname === "/v1/payment_intents" || url.pathname === "/v1/setup_intents")) {
        if (key && byKey.has(key)) return send(200, byKey.get(key)!);
        const setup = url.pathname === "/v1/setup_intents";
        if (form.get("off_session")) {
          if (form.get("payment_method")!.includes("laterfails")) return send(402, { error: { type: "card_error", code: "card_declined", message: "Your card was declined." } });
        } else {
          const t = form.get("confirmation_token")!;
          if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        }
        const t = form.get("confirmation_token") ?? "";
        const id = `${setup ? "seti" : "pi"}_${objects.size + 1}`;
        const o: Obj = {
          id, status: t.includes("3ds") ? "requires_action" : !setup && (t.includes("bank") || (form.get("payment_method") ?? "").includes("bank")) ? "processing" : "succeeded", amount: setup ? undefined : Number(form.get("amount")), client_secret: `${id}_secret_x`,
          payment_method: form.get("payment_method") ?? `pm_${t.replace(/^ctoken_/, "")}`,
        };
        objects.set(id, o);
        if (key) byKey.set(key, o);
        return send(200, o);
      }
      const got = url.pathname.match(/^\/v1\/(?:payment_intents|setup_intents)\/(\w+)$/)?.[1];
      if (req.method === "GET" && got && objects.has(got)) return send(200, objects.get(got)!);
      send(404, { error: { type: "invalid_request_error", message: "No such object" } });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "t" }),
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
  ({ app, db, crypto } = await setupApp({ STRIPE_API_BASE: `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`, PUBLIC_URL: PUBLIC }));
});
afterAll(async () => {
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const stripe = () => stripeApi(`http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`);
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const text = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mailsTo = (to: string) => inbox.filter((m) => m.to === to);
const linkIn = (raw: string) => /\/member#([A-Za-z0-9_-]+)/.exec(text(raw))?.[1] ?? null;
let n = 0;
const uniq = () => `${++n}-${Date.now() % 100000}`;

const PLAN = {
  name: "Unlimited", access: "unlimited", period: "month", priceCents: 5000, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
  discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, online: false,
};

async function setup(opts: { email?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const remoteAddress = `10.9.${n % 250}.${(++n % 250) + 1}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (url: string, payload?: object) => app.inject({ method: payload ? "POST" : "GET", url: `/api${url}`, remoteAddress, headers: payload ? H : {}, ...(payload ? { payload } : {}) });
  expect((await req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const slug = `iron-oak-${uniq()}`;
  await db.query("UPDATE businesses SET booking_slug = $2 WHERE id = $1", [businessId, slug]);
  if (opts.email !== false) {
    await req("PUT", "/email/settings", { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "Iron Oak Gym", fromAddress: `owner${uniq()}@example.com`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  }
  const plan = async (extra: object = {}) => {
    const r = await req("POST", "/membership-plans", { ...PLAN, ...extra });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  const client = async (name: string, email = "") => (await req("POST", "/clients", { name, ...(email ? { email } : {}) })).json().id as string;
  /** Signs a client up at the desk (paid by hand until a card is saved). */
  const deskMember = async (planId: string, clientId: string) => {
    const r = await req("POST", "/memberships", { planId, clientId, agreed: true, signedName: "Jamie Rivera" });
    expect(r.statusCode).toBe(201);
    return r.json().id as string;
  };
  /** The token of the member's own page, as staff shows it at the desk. */
  const tokenOf = async (accountId: string) => {
    const r = await req("GET", `/memberships/${accountId}/link`);
    expect(r.statusCode).toBe(200);
    return /\/member#([A-Za-z0-9_-]+)$/.exec(r.json().url)![1]!;
  };
  return { cookie, businessId, slug, req, pub, plan, client, deskMember, tokenOf };
}

describe("joining online", () => {
  it("is offered only for plans the owner chose; the payer names each person, signs, and pays the sign-up fee and first month with tax and surcharge", async () => {
    const t = await setup();
    const hidden = await t.plan({ name: "Hidden" });
    expect((await t.pub(`/join/${t.slug}`)).statusCode).toBe(404);
    const planId = await t.plan({ name: "Family", family: "addon", addonCents: 2000, maxPeople: 4, signupFeeCents: 1000, taxable: true, online: true });
    await db.query("UPDATE businesses SET tax_rate_bps = 1000, card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, plusDays(today(), -1)]);
    const page = (await t.pub(`/join/${t.slug}`)).json();
    expect(page.plans.map((p: { id: string }) => p.id)).toEqual([planId]);
    expect(page.plans).not.toContainEqual(expect.objectContaining({ id: hidden }));
    expect(page.waiver).toContain("RELEASE OF LIABILITY");
    expect(page.publishableKey).toBe("pk_test_abc123");

    // Two people: $10 sign-up + $50 + $20 = $80, tax 10% = $88, credit card surcharge 3% = $2.64.
    const quote = (await t.pub(`/join/${t.slug}/quote`, { confirmationTokenId: "ctoken_fam1", planId, people: 2 })).json();
    expect(quote).toMatchObject({ amountCents: 8800, feeCents: 264, totalCents: 9064, taxCents: 800 });
    const debit = (await t.pub(`/join/${t.slug}/quote`, { confirmationTokenId: "ctoken_debit1", planId, people: 2 })).json();
    expect(debit.feeCents).toBe(0);

    const email = `pat${uniq()}@example.com`;
    const join = (extra: object = {}) =>
      t.pub(`/join/${t.slug}`, {
        confirmationTokenId: "ctoken_fam1", planId, payer: { name: "Pat Rivera", email, phone: "(555) 010-3333" }, others: [{ name: "Sam Rivera" }],
        agreed: true, signedName: "Pat Rivera", guardian: true, expectedTotalCents: 9064, ...extra,
      });
    expect((await join({ agreed: false })).statusCode).toBe(400);
    expect((await join({ expectedTotalCents: 9000 })).statusCode).toBe(409);
    const r = await join();
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe("paid");
    expect(r.json().memberLink).toMatch(/^https:\/\/app\.example\.com\/member#/);
    // A double click: the same card token is one payment and one membership.
    expect((await join()).json().status).toBe("paid");
    const accounts = (await db.query("SELECT id, source, payment, card_label_enc, stripe_customer_id FROM member_accounts WHERE business_id = $1", [t.businessId])).rows;
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ source: "online", payment: "card" });
    expect(crypto.decrypt(accounts[0].card_label_enc)).toBe("Visa ending 4242");
    expect(posts.find((p) => p.path === "/v1/customers" && p.form.get("metadata[ref]"))?.form.toString()).not.toMatch(/Rivera|example\.com/);
    const charge = posts.filter((p) => p.path === "/v1/payment_intents").at(-1)!.form;
    expect(charge.get("setup_future_usage")).toBe("off_session");
    expect(charge.get("amount")).toBe("9064");

    const detail = (await t.req("GET", `/memberships/${accounts[0].id}`)).json();
    expect(detail.people.map((p: { name: string }) => p.name)).toEqual(["Pat Rivera", "Sam Rivera"]);
    expect(detail.charges.every((c: { status: string }) => c.status === "paid")).toBe(true);
    expect(detail).toMatchObject({ payment: "card", card: "Visa ending 4242", source: "online", status: "active" });
    expect(detail.signedName).toMatch(/parent or guardian/);
    const sale = (await db.query("SELECT total_cents, tax_cents FROM sales WHERE business_id = $1", [t.businessId])).rows;
    expect(sale).toEqual([{ total_cents: 9064, tax_cents: 800 }]);
    // Welcome (with the member link) and a receipt; nothing about the plan or health.
    const mails = mailsTo(email);
    expect(mails.map((m) => /Subject: (.*)/.exec(m.raw)![1])).toEqual(expect.arrayContaining(["Welcome to Iron Oak Gym", "Receipt from Iron Oak Gym"]));
    expect(linkIn(mails[0]!.raw)).toBeTruthy();
  });

  it("a declined card makes nothing; the bank's check is finished by the page or the background check", async () => {
    const t = await setup();
    const planId = await t.plan({ online: true });
    const body = (token: string) => ({ confirmationTokenId: token, planId, payer: { name: "Lee Park", email: `lee${uniq()}@example.com`, phone: "(555) 010-4444" }, agreed: true, signedName: "Lee Park", expectedTotalCents: 5000 });
    const no = await t.pub(`/join/${t.slug}`, body("ctoken_declined1"));
    expect(no.statusCode).toBe(402);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM member_accounts WHERE business_id = $1", [t.businessId])).rows[0].n).toBe(0);
    const wait = (await t.pub(`/join/${t.slug}`, body("ctoken_3ds1"))).json();
    expect(wait).toMatchObject({ status: "action", setup: false });
    expect((await t.pub(`/join/${t.slug}/finish`, { paymentId: wait.paymentId })).json().status).toBe("action");
    const pi = (await db.query("SELECT payment_intent_id FROM membership_payments WHERE id = $1", [wait.paymentId])).rows[0].payment_intent_id;
    objects.get(pi)!.status = "succeeded";
    await db.query("UPDATE membership_payments SET created_at = now() - interval '5 minutes' WHERE id = $1", [wait.paymentId]);
    expect(await checkWaitingMembershipPayments(db, crypto, stripe(), PUBLIC)).toMatchObject({ paid: 1 });
    expect((await t.pub(`/join/${t.slug}/finish`, { paymentId: wait.paymentId })).json()).toMatchObject({ status: "paid", memberLink: expect.stringContaining("/member#") });
  });
});

describe("the member's own page", () => {
  it("shows the membership and check-in codes; saving a card pays what is due and turns on automatic payments", async () => {
    const t = await setup();
    const planId = await t.plan({ signupFeeCents: 2500 });
    const email = `jamie${uniq()}@example.com`;
    const jamie = await t.client("Jamie Rivera", email);
    const id = await t.deskMember(planId, jamie);
    // The desk sign-up emails the welcome with the link.
    expect(mailsTo(email).some((m) => /Welcome to Iron Oak Gym/.test(m.raw))).toBe(true);
    const token = await t.tokenOf(id);
    expect(linkIn(mailsTo(email)[0]!.raw)).toBe(token);
    expect((await t.pub("/member/view", { token: "x".repeat(40) })).statusCode).toBe(404);
    const view = (await t.pub("/member/view", { token })).json();
    expect(view).toMatchObject({ business: "Iron Oak Gym", planName: "Unlimited", dueCents: 7500, autopay: false, card: null, cardPayments: true, cancelOnline: false });
    expect(view.people[0]).toMatchObject({ name: "Jamie Rivera", code: expect.stringMatching(/^MBR-/) });

    expect((await t.pub("/member/quote", { token, confirmationTokenId: "ctoken_jr1" })).json()).toMatchObject({ amountCents: 7500, feeCents: 0 });
    const paid = await t.pub("/member/card", { token, confirmationTokenId: "ctoken_jr1", expectedTotalCents: 7500 });
    expect(paid.statusCode).toBe(201);
    const after = (await t.pub("/member/view", { token })).json();
    expect(after).toMatchObject({ dueCents: 0, autopay: true, card: "Visa ending 4242" });
    expect(mailsTo(email).some((m) => /Receipt from Iron Oak Gym/.test(m.raw))).toBe(true);

    // Nothing due: a new card is only saved (no charge).
    const before = posts.filter((p) => p.path === "/v1/payment_intents").length;
    const saved = await t.pub("/member/card", { token, confirmationTokenId: "ctoken_debit2", expectedTotalCents: 0 });
    expect(saved.json().status).toBe("paid");
    expect(posts.filter((p) => p.path === "/v1/payment_intents").length).toBe(before);
    expect((await t.pub("/member/view", { token })).json().card).toBe("Visa ending 5556");

    // A new link: the old one stops working.
    expect((await t.req("POST", `/memberships/${id}/link/new`)).statusCode).toBe(200);
    expect((await t.pub("/member/view", { token })).statusCode).toBe(404);
    // Staff can stop automatic payments.
    expect((await t.req("POST", `/memberships/${id}/stop-autopay`)).statusCode).toBe(200);
    expect((await t.req("GET", `/memberships/${id}`)).json()).toMatchObject({ payment: "manual", card: null });
  });

  it("cancels online only when the owner allows it; asks to freeze, and staff approve or decline", async () => {
    const t = await setup();
    const planId = await t.plan();
    const email = `fr${uniq()}@example.com`;
    const id = await t.deskMember(planId, await t.client("Fran Reyes", email));
    const token = await t.tokenOf(id);
    expect((await t.pub("/member/cancel", { token })).statusCode).toBe(403);

    const from = plusDays(today(), 10);
    const until = plusDays(today(), 40);
    expect((await t.pub("/member/freeze", { token, from: plusDays(today(), -1), until })).statusCode).toBe(400);
    expect((await t.pub("/member/freeze", { token, from, until, reason: "Travel" })).statusCode).toBe(201);
    expect((await t.pub("/member/freeze", { token, from, until })).statusCode).toBe(409);
    expect((await t.pub("/member/view", { token })).json().freezeRequest).toEqual({ from, until });
    const list = (await t.req("GET", "/membership-freeze-requests")).json().requests;
    expect(list).toEqual([expect.objectContaining({ accountId: id, name: "Fran Reyes", from, until, reason: "Travel" })]);
    expect((await t.req("POST", `/membership-freeze-requests/${list[0].id}/approve`)).json()).toMatchObject({ ok: true, emailed: true });
    expect(mailsTo(email).some((m) => /Your membership freeze is approved/.test(m.raw))).toBe(true);
    const d = (await t.req("GET", `/memberships/${id}`)).json();
    expect(d).toMatchObject({ freezeFrom: from, freezeTo: until, status: "active" });
    // The day comes: the membership is frozen.
    await db.query("UPDATE member_accounts SET freeze_from = $2 WHERE id = $1", [id, today()]);
    expect((await t.req("GET", `/memberships/${id}`)).json()).toMatchObject({ status: "frozen", frozenUntil: until, freezeFrom: null });

    // A second member's request is declined.
    const email2 = `gr${uniq()}@example.com`;
    const id2 = await t.deskMember(planId, await t.client("Gil Reyes", email2));
    const token2 = await t.tokenOf(id2);
    expect((await t.pub("/member/freeze", { token: token2, from: today(), until })).statusCode).toBe(201);
    const req2 = (await t.req("GET", "/membership-freeze-requests")).json().requests[0];
    expect((await t.req("POST", `/membership-freeze-requests/${req2.id}/decline`)).statusCode).toBe(200);
    expect(mailsTo(email2).some((m) => /About your membership freeze/.test(m.raw))).toBe(true);
    expect((await t.req("POST", `/membership-freeze-requests/${req2.id}/approve`)).statusCode).toBe(409);

    await t.req("PUT", "/memberships/settings", { cancelOnline: true, graceDays: 7 });
    const c = await t.pub("/member/cancel", { token: token2 });
    expect(c.statusCode).toBe(200);
    // It ends after the month already paid for (charged at sign-up).
    expect(c.json().endsOn > plusDays(today(), 26)).toBe(true);
    expect((await t.pub("/member/view", { token: token2 })).json()).toMatchObject({ cancelled: true });
  });
});

describe("automatic payments", () => {
  it("charges the saved card when dues come up; a refused card is tried again after 1, 3 and 7 days, with emails", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, plusDays(today(), -1)]);
    const planId = await t.plan();
    const email = `ap${uniq()}@example.com`;
    const id = await t.deskMember(planId, await t.client("Avery Park", email));
    const token = await t.tokenOf(id);
    // The first month: $50 + 3% = $51.50, paid now, card saved.
    expect((await t.pub("/member/card", { token, confirmationTokenId: "ctoken_ap1", expectedTotalCents: 5150 })).statusCode).toBe(201);
    // A month later (moved back in time): the next dues come up and the saved card is charged.
    await db.query("UPDATE member_accounts SET billing_anchor = billing_anchor - interval '1 month', start_date = start_date - interval '1 month' WHERE id = $1", [id]);
    await db.query("UPDATE membership_charges SET period_start = period_start - interval '1 month', period_end = period_end - interval '1 month', due_date = due_date - interval '1 month' WHERE account_id = $1", [id]);
    const r = await runMembershipAutopay(db, crypto, stripe(), PUBLIC);
    expect(r.paid).toBeGreaterThanOrEqual(1);
    const off = posts.filter((p) => p.path === "/v1/payment_intents" && p.form.get("off_session")).at(-1)!.form;
    expect(off.get("amount")).toBe("5150");
    expect(off.get("amount_details[surcharge][amount]")).toBe("150");
    expect((await t.req("GET", `/memberships/${id}`)).json().charges.every((c: { status: string }) => c.status === "paid")).toBe(true);

    // A card that is now refused.
    await db.query("UPDATE member_accounts SET stripe_payment_method_id = 'pm_laterfails', billing_anchor = billing_anchor - interval '1 month', start_date = start_date - interval '1 month' WHERE id = $1", [id]);
    await db.query("UPDATE membership_charges SET period_start = period_start - interval '1 month', period_end = period_end - interval '1 month', due_date = due_date - interval '1 month' WHERE account_id = $1", [id]);
    const fails = () => runMembershipAutopay(db, crypto, stripe(), PUBLIC);
    const due = async () => (await db.query("SELECT auto_attempts, next_try_on::text, due_date::text FROM membership_charges WHERE account_id = $1 AND status = 'due'", [id])).rows[0];
    await fails();
    let ch = await due();
    expect(ch.auto_attempts).toBe(1);
    expect(ch.next_try_on).toBe(plusDays(today(), 1));
    expect(mailsTo(email).filter((m) => /didn't go through/.test(m.raw))).toHaveLength(1);
    expect(text(mailsTo(email).find((m) => /didn't go through/.test(m.raw))!.raw)).toContain("Visa ending 4242");
    await fails(); // not again until the next try's day
    expect((await due()).auto_attempts).toBe(1);
    for (const tries of [2, 3, 4]) {
      await db.query("UPDATE membership_charges SET next_try_on = $2 WHERE account_id = $1 AND status = 'due'", [id, today()]);
      await fails();
      ch = await due();
      expect(ch.auto_attempts).toBe(tries);
    }
    expect(ch.next_try_on).toBeNull();
    // An email after the first refusal and after the last; then no more tries.
    expect(mailsTo(email).filter((m) => /didn't go through/.test(m.raw))).toHaveLength(2);
    await fails();
    expect((await due()).auto_attempts).toBe(4);
    // Updating the card on the member's page pays it.
    const q = (await t.pub("/member/quote", { token, confirmationTokenId: "ctoken_ap2" })).json();
    expect((await t.pub("/member/card", { token, confirmationTokenId: "ctoken_ap2", expectedTotalCents: q.totalCents })).statusCode).toBe(201);
    expect(await due()).toBeUndefined();
  });

  it("emails the yearly renewal reminder 30 days before, once", async () => {
    const t = await setup();
    const planId = await t.plan({ period: "year", priceCents: 50000 });
    const email = `yr${uniq()}@example.com`;
    const id = await t.deskMember(planId, await t.client("Yuri Ross", email));
    // Renews in 20 days.
    const anchor = plusDays(today(), 20 - 365);
    await db.query("UPDATE member_accounts SET billing_anchor = $2, start_date = $2 WHERE id = $1", [id, anchor]);
    await db.query("UPDATE membership_charges SET period_start = $2, due_date = $2 WHERE account_id = $1", [id, anchor]);
    await sendMembershipRenewals(db, crypto, PUBLIC);
    await sendMembershipRenewals(db, crypto, PUBLIC);
    const mails = mailsTo(email).filter((m) => /renews soon/.test(m.raw));
    expect(mails).toHaveLength(1);
    expect(text(mails[0]!.raw)).toContain("$500.00");
  });

  it("takes a bank account (ACH) for automatic payments when the business turns it on: paid once it clears, and a returned payment emails both", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET card_fee_bps = 300, surcharge_starts_on = $2 WHERE id = $1", [t.businessId, plusDays(today(), -1)]);
    const planId = await t.plan();
    const email = `bk${uniq()}@example.com`;
    const id = await t.deskMember(planId, await t.client("Blair Kim", email));
    const token = await t.tokenOf(id);
    // Off until the business turns it on.
    expect((await t.pub("/member/view", { token })).json().methodTypes).toEqual(["card"]);
    expect((await t.pub("/member/card", { token, confirmationTokenId: "ctoken_bankoff", expectedTotalCents: 5000 })).json().error).toBe("method_off");
    await db.query("UPDATE businesses SET ach_payments = true WHERE id = $1", [t.businessId]);
    expect((await t.pub("/member/view", { token })).json().methodTypes).toEqual(["card", "us_bank_account"]);

    // The first month from a bank account: no surcharge; pending until it clears; the account is saved for later payments.
    expect((await t.pub("/member/quote", { token, confirmationTokenId: "ctoken_bankbk1" })).json()).toMatchObject({ amountCents: 5000, feeCents: 0 });
    const sent = await t.pub("/member/card", { token, confirmationTokenId: "ctoken_bankbk1", expectedTotalCents: 5000 });
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().status).toBe("pending");
    const pay = posts.filter((p) => p.path === "/v1/payment_intents").at(-1)!.form;
    expect(pay.get("payment_method_types[0]")).toBe("us_bank_account");
    expect(pay.get("amount_details[surcharge][amount]")).toBeNull();
    expect((await t.pub("/member/view", { token })).json()).toMatchObject({ dueCents: 5000, bankPendingCents: 5000 });
    expect((await t.pub("/member/card", { token, confirmationTokenId: "ctoken_debitagain", expectedTotalCents: 5000 })).json().error).toBe("bank_pending");
    // It clears: paid, and the bank account is how later payments are made.
    const pi = [...objects.values()].filter((o) => o.status === "processing").at(-1)!;
    pi.status = "succeeded";
    await db.query("UPDATE membership_payments SET created_at = now() - interval '2 days' WHERE account_id = $1", [id]);
    expect((await checkWaitingMembershipPayments(db, crypto, stripe(), PUBLIC)).paid).toBe(1);
    expect((await t.pub("/member/view", { token })).json()).toMatchObject({ dueCents: 0, bankPendingCents: 0, autopay: true, card: "STRIPE TEST BANK account ending 6789" });
    const sale = (await db.query("SELECT sp.online_type FROM sale_payments sp JOIN sales s ON s.id = sp.sale_id WHERE s.business_id = $1", [t.businessId])).rows;
    expect(sale).toEqual([{ online_type: "us_bank_account" }]);

    // A month later: the saved bank account is charged with no surcharge, and it clears days later.
    const monthBack = async () => {
      await db.query("UPDATE member_accounts SET billing_anchor = billing_anchor - interval '1 month', start_date = start_date - interval '1 month' WHERE id = $1", [id]);
      // Oldest first, one at a time: two charges are never in the same month on the way.
      for (const c of (await db.query("SELECT id FROM membership_charges WHERE account_id = $1 ORDER BY period_start", [id])).rows)
        await db.query("UPDATE membership_charges SET period_start = period_start - interval '1 month', period_end = period_end - interval '1 month', due_date = due_date - interval '1 month' WHERE id = $1", [c.id]);
    };
    await monthBack();
    await runMembershipAutopay(db, crypto, stripe(), PUBLIC);
    const off = posts.filter((p) => p.path === "/v1/payment_intents" && p.form.get("off_session")).at(-1)!.form;
    expect(off.get("payment_method_types[0]")).toBe("us_bank_account");
    expect(off.get("amount")).toBe("5000");
    expect(off.get("amount_details[surcharge][amount]")).toBeNull();
    // Not charged again while it clears, even days later.
    const offCount = () => posts.filter((p) => p.path === "/v1/payment_intents" && p.form.get("off_session")).length;
    const n0 = offCount();
    await db.query("UPDATE membership_payments SET created_at = now() - interval '3 days' WHERE account_id = $1 AND status = 'paying'", [id]);
    await runMembershipAutopay(db, crypto, stripe(), PUBLIC);
    await checkWaitingMembershipPayments(db, crypto, stripe(), PUBLIC);
    expect(offCount()).toBe(n0);
    expect((await db.query("SELECT status FROM membership_payments WHERE account_id = $1 AND kind = 'auto'", [id])).rows).toEqual([{ status: "paying" }]);
    [...objects.values()].filter((o) => o.status === "processing").at(-1)!.status = "succeeded";
    expect((await checkWaitingMembershipPayments(db, crypto, stripe(), PUBLIC)).paid).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM membership_charges WHERE account_id = $1 AND status = 'due'", [id])).rows[0].n).toBe(0);

    // The next month the bank sends it back: nothing recorded, a try counted, and the member and the business are emailed.
    await monthBack();
    await runMembershipAutopay(db, crypto, stripe(), PUBLIC);
    [...objects.values()].filter((o) => o.status === "processing").at(-1)!.status = "requires_payment_method";
    const before = inbox.length;
    await db.query("UPDATE membership_payments SET created_at = now() - interval '5 minutes' WHERE account_id = $1 AND status = 'paying'", [id]);
    expect((await checkWaitingMembershipPayments(db, crypto, stripe(), PUBLIC)).failed).toBe(1);
    const due = (await db.query("SELECT auto_attempts, next_try_on::text FROM membership_charges WHERE account_id = $1 AND status = 'due'", [id])).rows[0];
    expect(due).toEqual({ auto_attempts: 1, next_try_on: plusDays(today(), 1) });
    const mails = inbox.slice(before);
    expect(mails.some((m) => m.to === email && /bank payment of \$50\.00/.test(text(m.raw)) && /\/member#/.test(text(m.raw)))).toBe(true);
    expect(mails.some((m) => m.to !== email && /Bank payment didn't go through/.test(m.raw))).toBe(true);
  });
});


describe("joining while signed in to the client portal", () => {
  it("puts the payer and the family on their own records; not twice, not a member already, and nobody else's", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET portal_enabled = true WHERE id = $1", [t.businessId]);
    const planId = await t.plan({ online: true, family: "addon", addonCents: 2000, maxPeople: 4 });
    const email = `rivera${uniq()}@example.com`;
    const add = async (name: string, e: string) => (await t.req("POST", "/clients", { name, email: e })).json().id as string;
    const [jamie, riley, sam] = [await add("Jamie Rivera", email), await add("Riley Rivera", email), await add("Sam Lee", `sam${uniq()}@example.com`)];
    await t.pub(`/portal/${t.slug}/code`, { email });
    const login = await t.pub(`/portal/${t.slug}/login`, { email, code: lastPortalCode(email) });
    const cookie = `sas_portal=${login.cookies.find((c) => c.name === "sas_portal")!.value}`;
    const join = (over: object = {}, as = cookie) =>
      app.inject({
        method: "POST", url: `/api/portal/${t.slug}/join`, headers: { ...H, cookie: as },
        payload: { confirmationTokenId: `ctoken_debit${uniq().replace("-", "")}`, planId, clientId: jamie, payer: { name: "Typed", email: "typed@example.com", phone: "555-010-0888" }, others: [{ name: "Riley Rivera", clientId: riley }, { name: "Pat Newhere" }], agreed: true, signedName: "Jamie Rivera", expectedTotalCents: 9000, ...over },
      });
    expect((await join({}, "sas_portal=nope")).statusCode).toBe(401);
    expect((await join({ clientId: sam })).statusCode).toBe(404);
    expect((await join({ others: [{ name: "Sam Lee", clientId: sam }] })).statusCode).toBe(404);
    expect((await join({ others: [{ name: "Jamie Rivera", clientId: jamie }] })).statusCode).toBe(400);

    const r = await join();
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().status).toBe("paid");
    const members = (await db.query<{ client_id: string }>("SELECT client_id FROM membership_members WHERE business_id = $1", [t.businessId])).rows.map((x) => x.client_id);
    expect(members).toHaveLength(3);
    expect(members).toEqual(expect.arrayContaining([jamie, riley]));
    // One new person only: Pat. Jamie's new phone number is on the record, and the link went to the email on it.
    const people = (await t.req("GET", "/clients")).json().clients as Array<{ id: string; name: string; phone: string }>;
    expect(people.map((c) => c.name).sort()).toEqual(["Jamie Rivera", "Pat Newhere", "Riley Rivera", "Sam Lee"]);
    expect(people.find((c) => c.id === jamie)!.phone).toBe("555-010-0888");
    expect(mailsTo(email).some((m) => linkIn(m.raw))).toBe(true);
    expect(mailsTo("typed@example.com")).toHaveLength(0);

    const again = await join({ others: [], expectedTotalCents: 5000 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("already_member");
    expect((await db.query("SELECT details_enc FROM membership_joins WHERE business_id = $1", [t.businessId])).rows).toHaveLength(1);
    const details = await app.inject({ method: "GET", url: `/api/portal/${t.slug}/booking-details`, headers: { cookie } });
    expect(details.json().clients.map((c: { member: boolean }) => c.member)).toEqual([true, true]);
  });
});

describe("the membership in the client portal", () => {
  it("opens for whoever pays, only as long as the portal; others on the plan see their own code and no payments", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET portal_enabled = true WHERE id = $1", [t.businessId]);
    const planId = await t.plan({ name: "Family", family: "addon", addonCents: 2000, maxPeople: 4 });
    const u = uniq();
    const [pays, covered, other] = [`pays${u}@example.com`, `covered${u}@example.com`, `none${u}@example.com`];
    const [jamie, riley] = [await t.client("Jamie Rivera", pays), await t.client("Riley Rivera", covered)];
    await t.client("Sam Lee", other);
    const id = (await t.req("POST", "/memberships", { planId, clientId: jamie, otherClientIds: [riley], agreed: true, signedName: "Jamie Rivera" })).json().id as string;

    const call = (method: "GET" | "POST", url: string, cookie: string, payload?: object) => app.inject({ method, url: `/api/portal/${t.slug}${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
    const signIn = async (email: string) => {
      await t.pub(`/portal/${t.slug}/code`, { email });
      return `sas_portal=${(await t.pub(`/portal/${t.slug}/login`, { email, code: lastPortalCode(email) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    };
    const [payer, member, nobody] = [await signIn(pays), await signIn(covered), await signIn(other)];

    const mine = (await call("GET", "/membership", payer)).json().memberships;
    expect(mine).toMatchObject([{ id, planName: "Family", pays: true, people: ["Jamie Rivera", "Riley Rivera"] }]);
    expect(mine[0].dueCents).toBeGreaterThan(0);
    expect((await call("GET", "/membership", nobody)).json().memberships).toEqual([]);
    const seen = await call("GET", "/membership", member);
    expect(seen.json().memberships).toMatchObject([{ id, planName: "Family", pays: false, codes: [{ name: "Riley Rivera" }] }]);
    expect(seen.json().memberships[0].codes).toHaveLength(1);
    expect(seen.body).not.toMatch(/Cents|card|Jamie|planSummary/);

    // Only whoever pays opens the page; the key works for the page and its classes.
    expect((await call("POST", "/membership", member, { id })).statusCode).toBe(404);
    expect((await call("POST", "/membership", "sas_portal=nope", { id })).statusCode).toBe(401);
    const token = /^\/member#(portal-[A-Za-z0-9_-]+)$/.exec((await call("POST", "/membership", payer, { id })).json().path)![1]!;
    expect((await t.pub("/member/view", { token })).json()).toMatchObject({ planName: "Family", portalPath: `/portal/${t.slug}` });
    expect((await t.pub("/member/classes", { token })).statusCode).toBe(200);
    expect((await db.query("SELECT 1 FROM member_portal_links WHERE token_hash = $1", [token])).rowCount).toBe(0);
    const detail = async (cookie: string) => (await call("GET", "/booking-details", cookie)).json().clients[0];
    expect(await detail(payer)).toMatchObject({ member: true, membershipId: id });
    expect(await detail(member)).toMatchObject({ member: true, membershipId: null });
    // The link from the desk or an email still works by itself, with no way back to a portal.
    const own = await t.tokenOf(id);
    expect((await t.pub("/member/view", { token: own })).json().portalPath).toBeNull();

    // Using the page keeps the portal awake; 30 idle minutes, a changed email or Sign out ends both.
    await db.query("UPDATE portal_sessions SET last_seen_at = now() - interval '20 minutes' WHERE business_id = $1", [t.businessId]);
    expect((await t.pub("/member/view", { token })).statusCode).toBe(200);
    expect((await call("GET", "/me", payer)).statusCode).toBe(200);
    await db.query("UPDATE portal_sessions SET last_seen_at = now() - interval '31 minutes' WHERE business_id = $1", [t.businessId]);
    expect((await t.pub("/member/view", { token })).json().error).toBe("portal_signed_out");
    await db.query("UPDATE portal_sessions SET last_seen_at = now() WHERE business_id = $1", [t.businessId]);
    await db.query("UPDATE clients SET email_enc = (SELECT email_enc FROM clients WHERE id = $2) WHERE id = $1", [jamie, riley]);
    expect((await t.pub("/member/view", { token })).statusCode).toBe(401);
    expect((await t.pub("/member/classes", { token })).statusCode).toBe(401);
    const both = await signIn(covered); // they share an email now, so the one who pays is signed in too
    const next = (await call("POST", "/membership", both, { id })).json().path.split("#")[1];
    expect((await t.pub("/member/view", { token: next })).statusCode).toBe(200);
    await call("POST", "/logout", both, {});
    expect((await t.pub("/member/view", { token: next })).statusCode).toBe(401);
    expect((await t.pub("/member/view", { token: own })).statusCode).toBe(200);
  });
});

describe("adults on someone else's membership book their own classes from the portal", () => {
  it("asks for the date of birth once, books and cancels for that adult only, and never sends them the payer's link", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET portal_enabled = true WHERE id = $1", [t.businessId]);
    const planId = await t.plan({ name: "Family", family: "addon", addonCents: 2000, maxPeople: 4, classes: "free" });
    const u = uniq();
    const [pays, covered, kids] = [`pays${u}@example.com`, `covered${u}@example.com`, `kid${u}@example.com`];
    const [jamie, riley, kid] = [await t.client("Jamie Rivera", pays), await t.client("Riley Rivera", covered), await t.client("Casey Rivera", kids)];
    const id = (await t.req("POST", "/memberships", { planId, clientId: jamie, otherClientIds: [riley, kid], agreed: true, signedName: "Jamie Rivera" })).json().id as string;
    const owner = (await db.query("SELECT user_id FROM memberships WHERE business_id = $1", [t.businessId])).rows[0].user_id as string;
    const now = Date.now();
    const at = (n: number) => new Date(now + n * 86400_000).toISOString().slice(0, 10);
    const made = await t.req("POST", "/classes", { name: "Spin", description: "", instructorUserId: owner, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 600, durationMinutes: 45, capacity: 5, dropinCents: 0, startsOn: at(1), endsOn: null });
    expect(made.statusCode, made.body).toBe(201);
    const classId = made.json().id as string;
    const memberOf = async (clientId: string) => (await db.query("SELECT id FROM membership_members WHERE account_id = $1 AND client_id = $2", [id, clientId])).rows[0].id as string;
    const [mJamie, mRiley, mKid] = [await memberOf(jamie), await memberOf(riley), await memberOf(kid)];

    const call = (method: "GET" | "POST", url: string, cookie: string, payload?: object) => app.inject({ method, url: `/api/portal/${t.slug}/member-classes${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
    const signIn = async (email: string) => {
      await t.pub(`/portal/${t.slug}/code`, { email });
      return `sas_portal=${(await t.pub(`/portal/${t.slug}/login`, { email, code: lastPortalCode(email) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    };
    const mails = (to: string) => inbox.filter((m) => m.to === to).map((m) => m.raw.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
    const [payer, member, child] = [await signIn(pays), await signIn(covered), await signIn(kids)];

    // Whoever pays has their own page; signed out gets nothing.
    expect((await call("GET", "", payer)).json().memberships).toEqual([]);
    expect((await call("GET", "", "sas_portal=nope")).statusCode).toBe(401);

    // No date of birth on file: asked first, nothing booked until then. Encrypted, and asked only once.
    expect((await call("GET", "", member)).json().memberships).toMatchObject([{ id, people: [{ id: mRiley, name: "Riley Rivera", age: "ask" }] }]);
    const book = (cookie: string, memberId: string, n = 2) => call("POST", "/book", cookie, { memberId, classId, date: at(n) });
    expect((await book(member, mRiley)).json().error).toBe("adults_only");
    expect((await call("POST", "/birth-date", member, { memberId: mRiley, birthDate: "2999-01-01" })).statusCode).toBe(400);
    expect((await call("POST", "/birth-date", member, { memberId: mKid, birthDate: "1990-03-14" })).statusCode).toBe(404);
    expect((await call("POST", "/birth-date", member, { memberId: mRiley, birthDate: "1990-03-14" })).json()).toEqual({ age: "ok" });
    expect((await call("POST", "/birth-date", member, { memberId: mRiley, birthDate: "1991-03-14" })).statusCode).toBe(409);
    expect((await db.query("SELECT birth_date_enc FROM clients WHERE id = $1", [riley])).rows[0].birth_date_enc).not.toContain("1990");

    // The payer books one too: Riley never sees or cancels it, and can't book for anyone else.
    const token = await t.tokenOf(id);
    const theirs = (await t.pub("/member/classes/book", { token, memberId: mJamie, classId, date: at(2) })).json();
    expect(theirs.email).toMatchObject({ emailed: true });
    expect((await book(member, mJamie)).statusCode).toBe(404);
    expect((await call("POST", "/cancel", member, { bookingId: theirs.id })).statusCode).toBe(404);

    const mine = (await book(member, mRiley)).json();
    expect(mine).toMatchObject({ status: "booked", email: { emailed: true } });
    const seen = (await call("GET", "", member)).json();
    expect(seen.memberships[0].classes.sessions.flatMap((s: { bookings: object[] }) => s.bookings)).toMatchObject([{ id: mine.id, memberId: mRiley }]);
    // The payer sees it on their page.
    expect(JSON.stringify((await t.pub("/member/classes", { token })).json())).toContain(mine.id);

    // Riley's email opens only this booking; the payer's still opens the membership.
    const mail = mails(covered).find((m) => m.includes("You're booked"))!;
    expect(mail).not.toContain("/member#");
    expect(mails(pays).find((m) => m.includes("You're booked"))).toContain("/member#");
    const link = /\/class-booking#([A-Za-z0-9_-]+)/.exec(mail)![1]!;
    expect((await t.pub("/class-booking/view", { token: link })).json()).toMatchObject({ status: "booked", canCancel: true, classesPath: `/portal/${t.slug}` });
    // The reminder too.
    await db.query("UPDATE businesses SET class_reminder_hours = 72 WHERE id = $1", [t.businessId]);
    await db.query("UPDATE class_bookings SET created_at = now() - interval '10 days', changed_at = NULL WHERE id = $1", [mine.id]);
    await sendClassReminders(db, crypto, "https://app.example.com");
    const reminder = mails(covered).find((m) => m.includes("This is a reminder"))!;
    expect(reminder).toContain("/class-booking#");
    expect(reminder).not.toContain("/member#");

    // Cancelled from the portal, then another from the email's link: emailed both times, never with the payer's link.
    expect((await call("POST", "/cancel", member, { bookingId: mine.id })).json()).toMatchObject({ ok: true, email: { emailed: true } });
    const again = (await book(member, mRiley, 3)).json();
    const second = /\/class-booking#([A-Za-z0-9_-]+)/.exec(mails(covered).filter((m) => m.includes("You're booked")).at(-1)!)![1]!;
    expect((await t.pub("/class-booking/cancel", { token: second })).json()).toMatchObject({ ok: true, email: { emailed: true } });
    expect((await db.query("SELECT status FROM class_bookings WHERE id = $1", [again.id])).rows[0].status).toBe("cancelled");
    const gone = mails(covered).filter((m) => m.includes("is cancelled"));
    expect(gone).toHaveLength(2);
    expect(mails(covered).join()).not.toContain("/member#");

    // Under 18: the payer books. The team can clear a wrong date, and then it's asked again.
    expect((await call("POST", "/birth-date", child, { memberId: mKid, birthDate: at(-3650) })).json()).toEqual({ age: "minor" });
    expect((await book(child, mKid)).json().error).toBe("adults_only");
    expect((await t.req("GET", `/clients/${kid}`)).json().birthDate).toBe(at(-3650));
    expect((await t.req("DELETE", `/clients/${kid}/birth-date`)).statusCode).toBe(200);
    expect((await call("GET", "", child)).json().memberships[0].people[0].age).toBe("ask");
    // Marked under 18 by the team counts over any date.
    await db.query("INSERT INTO fitness_people (client_id, business_id, minor) VALUES ($1,$2,true)", [riley, t.businessId]);
    expect((await book(member, mRiley, 4)).json().error).toBe("adults_only");

    const log = JSON.stringify((await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1", [t.businessId])).rows);
    expect(log).toContain("client.age_check");
    expect(log).not.toMatch(/1990|Riley/);
    // Off the plan: nothing to book.
    await db.query("UPDATE membership_members SET removed_at = now() WHERE id = $1", [mRiley]);
    expect((await call("GET", "", member)).json().memberships).toEqual([]);
  });
});
