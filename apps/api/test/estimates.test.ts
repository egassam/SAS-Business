import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { checkEstimateDeposits, remindEstimates } from "../src/estimates.js";
import { stripeApi } from "../src/stripe.js";
import { H, newBusiness, setupApp, uniqueEmail } from "./helpers.js";

/** Estimates (owner, 2026-12-24): sent, approved or declined by the client, a deposit by card, then an invoice. Fake data and a stand-in for Stripe. */
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let stripeServer: Server;
let base = "";
const inbox: Array<{ to: string; raw: string }> = [];
const intents = new Map<string, { id: string; status: string; amount: number; client_secret: string }>();
const refunds: Array<string | null> = [];
const toStripe: string[] = [];
beforeAll(async () => {
  stripeServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const form = new URLSearchParams(body);
      const path = new URL(req.url!, "http://x").pathname;
      toStripe.push(decodeURIComponent(body));
      if (req.method === "POST" && path === "/v1/refunds") return refunds.push(form.get("amount")), send(200, { id: "re_1", status: "succeeded" });
      if (req.method === "POST" && path === "/v1/payment_intents") {
        const t = form.get("confirmation_token") ?? "";
        if (t.includes("declined")) return send(402, { error: { type: "card_error", message: "Your card was declined." } });
        const o = { id: `pi_est${intents.size + 1}`, status: t.includes("3ds") ? "requires_action" : "succeeded", amount: Number(form.get("amount")), client_secret: "x_secret_x" };
        intents.set(o.id, o);
        return send(200, o);
      }
      const [, id, cancel] = /^\/v1\/payment_intents\/(\w+)(\/cancel)?$/.exec(path) ?? [];
      const got = id ? intents.get(id) : undefined;
      if (got && cancel) got.status = "canceled";
      send(got ? 200 : req.method === "GET" ? 200 : 404, got ?? { data: [] });
    });
  });
  await new Promise<void>((r) => stripeServer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(stripeServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: "https://app.example.com", STRIPE_API_BASE: base }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw: raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=") });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await new Promise<void>((r) => stripeServer.close(() => r()));
  await app.close();
  await db.end();
});

let n = 0;
const WORK = "12 Oak St, Manhattan, KS 66502";
const day = (d: number) => new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);

async function builder(opts: { cards?: boolean; email?: boolean } = {}) {
  const t = await newBusiness(app, db, { name: "Bright Cleaning", templateId: "services" });
  await db.query("UPDATE businesses SET timezone = 'UTC' WHERE id = $1", [t.id]);
  if (opts.email !== false) await t.req("PUT", "/email/settings", { host: "127.0.0.1", port: (smtp.server.address() as AddressInfo).port, secure: false, user: "", password: "", fromName: "Bright Cleaning", fromAddress: `desk${uniqueEmail()}`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  if (opts.cards) expect((await t.req("PUT", "/stripe", { publishableKey: "pk_test_abc123", secretKey: "sk_test_good" })).statusCode).toBe(200);
  const email = uniqueEmail();
  const jamie = await t.client("Jamie Rivera", { email });
  const body = (over: object = {}) => ({
    clientId: jamie, note: "Thanks for asking us", workAddress: WORK, deposit: { kind: "percent", value: 25 },
    lines: [
      { description: "Deep clean the kitchen", quantityHundredths: 200, unitCents: 10000 },
      { description: "Windows", quantityHundredths: 100, unitCents: 6000, optional: true },
      { description: "Garage", quantityHundredths: 100, unitCents: 4000, optional: true },
    ],
    ...over,
  });
  const make = async (over: object = {}) => {
    const r = await t.req("POST", "/estimates", body(over));
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const get = async (id: string) => (await t.req("GET", `/estimates/${id}`)).json();
  const send = (id: string, how: object = { how: "email", to: email }) => t.req("POST", `/estimates/${id}/send`, how);
  const link = async (id: string) => ((await send(id)).json().url as string).split("#")[1]!;
  const ip = `10.44.${(++n / 250) | 0}.${(n % 250) + 1}`;
  const pub = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/estimate/${url}`, remoteAddress: ip, headers: H, payload });
  const approve = async (token: string, extras: number[] = [], expectedCents = 20000) => {
    const p = (await pub("open", { token })).json();
    return pub("answer", { token, answer: "approve", name: "Jamie Rivera", version: p.version, extras: extras.map((i) => p.lines[i].id), expectedCents });
  };
  const mails = (to = email) => inbox.filter((m) => m.to === to).map((m) => m.raw);
  const owner = crypto.decrypt((await db.query("SELECT email_enc FROM users WHERE id = $1", [t.ownerId])).rows[0].email_enc);
  const credit = async () => (await t.req("GET", `/clients/${jamie}/credit`)).json().balanceCents as number;
  return { ...t, email, jamie, body, make, get, send, link, pub, approve, mails, owner, credit };
}

describe("making and sending", () => {
  it("saves a draft encrypted, numbers it when sent, and emails the client a private link and PDF", async () => {
    const t = await builder();
    const id = await t.make();
    expect(await t.get(id)).toMatchObject({ number: null, status: "draft", totalCents: 20000, depositCents: 5000, workAddress: WORK, expiresOn: day(30) });
    expect(JSON.stringify([(await db.query("SELECT * FROM estimates WHERE id = $1", [id])).rows, (await db.query("SELECT * FROM estimate_lines WHERE estimate_id = $1", [id])).rows])).not.toMatch(/kitchen|Oak|Thanks/);
    const url = (await t.send(id)).json().url as string;
    expect(url).toMatch(/^https:\/\/app\.example\.com\/estimate#[\w-]{32}$/);
    const [mail] = t.mails();
    expect(mail).toMatch(/Subject: Estimate EST-0001 from Bright Cleaning: \$200\.00/);
    expect(mail).toContain(url);
    expect(mail).toContain("EST-0001.pdf");
    expect(mail).toContain("optional extras");
    expect(mail).not.toMatch(/kitchen|Oak/);
    // The next one gets the next number; sending the first again keeps its own and its link.
    expect((await t.send(id)).json().url).toBe(url);
    const second = await t.make();
    await t.send(second, { how: "link" });
    expect((await t.get(second)).number).toBe(2);
    expect((await t.req("GET", "/estimates")).json().estimates.map((e: { status: string }) => e.status)).toEqual(["sent", "sent"]);
    const pdf = await t.req("GET", `/estimates/${id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    const log = JSON.stringify((await db.query("SELECT action, resource_id, metadata FROM audit_events WHERE business_id = $1", [t.id])).rows);
    expect(log).toContain("estimate.send");
    expect(log).not.toMatch(/kitchen|Jamie|Oak St|@example/);
  });

  it("checks what's typed, and says how to send without email set up", async () => {
    const t = await builder({ email: false });
    const bad = async (over: object) => (await t.req("POST", "/estimates", t.body(over))).json().message as string;
    expect(await bad({ lines: [] })).toMatch(/at least one line/);
    expect(await bad({ lines: [{ description: "Extra", quantityHundredths: 100, unitCents: 100, optional: true }] })).toMatch(/isn't an optional extra/);
    expect(await bad({ deposit: { kind: "percent", value: 120 } })).toMatch(/100 percent/);
    expect(await bad({ expiresOn: day(-2) })).toMatch(/past/);
    const id = await t.make();
    expect((await t.send(id)).json().message).toMatch(/Set up email first/);
    expect((await t.get(id)).status).toBe("draft");
    expect((await t.send(id, { how: "link" })).json().url).toContain("/estimate#");
  });

  it("is only for the owner's side, only where it's on, and never across businesses", async () => {
    const t = await builder();
    const id = await t.make();
    const other = await builder();
    expect((await other.req("GET", `/estimates/${id}`)).statusCode).toBe(404);
    expect((await other.req("POST", "/estimates", other.body({ clientId: t.jamie }))).statusCode).toBeGreaterThanOrEqual(400);
    await db.query("UPDATE businesses SET menu_off = array_append(menu_off, 'estimates') WHERE id = $1", [t.id]);
    expect((await t.req("GET", "/estimates")).statusCode).toBe(404);
  });
});

describe("the client's answer", () => {
  it("approves with extras by typing a name; the owner is told by email and on Home, and the client gets a copy", async () => {
    const t = await builder();
    const id = await t.make();
    const token = await t.link(id);
    const page = (await t.pub("open", { token })).json();
    expect(page).toMatchObject({ business: "Bright Cleaning", name: "EST-0001", status: "sent", clientName: "Jamie Rivera", workAddress: WORK, takesCards: false, publishableKey: null });
    expect(JSON.stringify(page)).not.toContain(t.email);
    expect((await t.pub("answer", { token, answer: "approve", name: "", version: page.version, expectedCents: 20000 })).json().message).toMatch(/full name/);
    expect((await t.approve(token, [1], 20000)).json().message).toMatch(/\$260\.00/);
    expect((await t.approve(token, [0], 20000)).statusCode).toBe(400);
    const done = await t.approve(token, [1], 26000);
    expect(done.json()).toMatchObject({ status: "approved", depositCents: 6500, emailed: true, decidedName: "Jamie Rivera" });
    expect(await t.get(id)).toMatchObject({ status: "approved", totalCents: 26000, decidedName: "Jamie Rivera", decidedByBusiness: false, lines: [{}, { chosen: true }, { chosen: false }] });
    const [told] = t.mails(t.owner).filter((m) => m.includes("was approved"));
    expect(told).toMatch(/Subject: Estimate EST-0001 was approved: \$260\.00/);
    expect(told).toContain(`https://app.example.com/estimates/${id}`);
    expect(told).not.toMatch(/Jamie|kitchen|Oak/);
    expect(t.mails().at(-1)).toMatch(/You approved estimate EST-0001/);
    // Home shows it until something is done with it.
    const home = async () => (await t.req("GET", "/estimates?answered=1")).json().estimates;
    expect(await home()).toMatchObject([{ id, status: "approved", clientName: "Jamie Rivera" }]);
    expect((await t.approve(token, [], 20000)).json().message).toMatch(/already approved/);
    expect((await t.req("PUT", `/estimates/${id}`, t.body())).statusCode).toBe(409);
    await t.req("POST", `/estimates/${id}/seen`, {});
    expect(await home()).toEqual([]);
  });

  it("declines with a reason, and a changed or expired estimate can't be approved", async () => {
    const t = await builder();
    const id = await t.make();
    const token = await t.link(id);
    const old = (await t.pub("open", { token })).json().version;
    expect((await t.req("PUT", `/estimates/${id}`, t.body({ deposit: null }))).statusCode).toBe(200);
    expect((await t.pub("answer", { token, answer: "approve", name: "Jamie Rivera", version: old, expectedCents: 20000 })).json().message).toMatch(/just changed/);
    await db.query("UPDATE estimates SET expires_on = $2 WHERE id = $1", [id, day(-1)]);
    expect((await t.pub("open", { token })).json().status).toBe("expired");
    expect((await t.approve(token)).json().message).toMatch(/expired/);
    expect((await t.send(id)).json().message).toMatch(/has expired/);
    await t.req("PUT", `/estimates/${id}`, t.body({ expiresOn: day(5) }));
    const version = (await t.pub("open", { token })).json().version;
    expect((await t.pub("answer", { token, answer: "decline", name: "Jamie Rivera", version, note: "Too much for now" })).json().status).toBe("declined");
    expect(await t.get(id)).toMatchObject({ status: "declined", declineNote: "Too much for now" });
    expect(t.mails(t.owner).at(-1)).toMatch(/was declined/);
    expect(t.mails(t.owner).join("")).not.toContain("Too much");
    expect((await t.pub("open", { token: "a".repeat(32) })).statusCode).toBe(404);
  });

  it("can be approved by the business, copied, closed, and deleted while a draft", async () => {
    const t = await builder();
    const id = await t.make();
    const extra = (await t.get(id)).lines[2].id;
    expect((await t.req("POST", `/estimates/${id}/approve`, { extras: [extra] })).statusCode).toBe(200);
    expect(await t.get(id)).toMatchObject({ number: 1, status: "approved", totalCents: 24000, decidedByBusiness: true });
    expect((await t.req("GET", "/estimates?answered=1")).json().estimates).toHaveLength(1);
    const copy = (await t.req("POST", `/estimates/${id}/copy`, {})).json().id;
    expect(await t.get(copy)).toMatchObject({ status: "draft", totalCents: 20000, workAddress: WORK, depositKind: "percent", lines: [{}, { optional: true, chosen: false }, {}] });
    const token = await t.link(copy);
    expect((await t.req("DELETE", `/estimates/${copy}`)).statusCode).toBe(409);
    await t.req("POST", `/estimates/${copy}/close`, {});
    expect((await t.pub("open", { token })).json().status).toBe("cancelled");
    expect((await t.approve(token)).statusCode).toBe(409);
    expect((await t.req("DELETE", `/estimates/${await t.make()}`)).statusCode).toBe(200);
  });
});

describe("after the yes", () => {
  it("makes one draft invoice with what they approved, and the paid deposit comes off when it's sent", async () => {
    const t = await builder({ cards: true });
    const id = await t.make();
    expect((await t.req("POST", `/estimates/${id}/invoice`, {})).statusCode).toBe(409);
    const token = await t.link(id);
    await t.approve(token, [1], 26000);
    // A declined card, then a good one; Stripe gets only the amount and our ids.
    const pay = (card: string, expectedCents = 6500) => t.pub("deposit", { token, confirmationTokenId: `ctoken_${card}`, expectedCents });
    expect((await pay("declined")).json()).toEqual({ status: "failed", message: "Your card was declined." });
    expect((await pay("good", 1)).statusCode).toBe(409);
    expect((await pay("good")).json()).toEqual({ status: "paid" });
    expect((await pay("good")).statusCode).toBe(409);
    expect(toStripe.join("\n")).not.toMatch(/Jamie|kitchen|Oak|estimate#/);
    expect(await t.credit()).toBe(6500);
    expect(t.mails().at(-1)).toMatch(/Deposit received/);
    expect(t.mails(t.owner).at(-1)).toMatch(/Deposit paid on estimate EST-0001: \$65\.00/);
    expect((await t.req("POST", `/estimates/${id}/close`, {})).json().message).toMatch(/Give it back first/);

    const made = await t.req("POST", `/estimates/${id}/invoice`, {});
    expect(made.statusCode).toBe(201);
    const invoiceId = made.json().id as string;
    expect((await t.req("POST", `/estimates/${id}/invoice`, {})).json().id).toBe(invoiceId);
    const invoice = async () => (await t.req("GET", `/invoices/${invoiceId}`)).json();
    expect(await invoice()).toMatchObject({ state: "draft", totalCents: 26000, workAddress: WORK, note: "Estimate EST-0001", estimate: { id, number: 1, depositCents: 6500 }, payments: [], lines: [{ description: "Deep clean the kitchen" }, { description: "Windows" }] });
    expect((await t.req("POST", `/invoices/${invoiceId}/send`, { how: "email", to: t.email })).statusCode).toBe(200);
    expect(await invoice()).toMatchObject({ state: "sent", balanceCents: 19500, payments: [{ method: "credit", amountCents: 6500 }] });
    expect(t.mails().at(-1)).toContain("Amount due: $195.00");
    expect(await t.credit()).toBe(0);
    expect((await t.req("POST", `/estimates/${id}/deposit/refund`, {})).json().message).toMatch(/already came off an invoice/);
    expect(await t.get(id)).toMatchObject({ invoice: { id: invoiceId, number: 1 }, deposit: { status: "paid", onInvoice: true } });
    // Taken off the invoice: the money is on their account again, and can go back to the card.
    await t.req("DELETE", `/invoices/${invoiceId}/payments/${(await invoice()).payments[0].id}`);
    expect(await t.credit()).toBe(6500);
    expect((await t.req("POST", `/estimates/${id}/deposit/refund`, {})).json()).toEqual({ refundedCents: 6500 });
    expect(refunds).toContain("6500");
    expect(await t.credit()).toBe(0);
  });

  it("finishes the bank's check, and lets go of a payment left part-way", async () => {
    const t = await builder({ cards: true });
    const token = await t.link(await t.make());
    await t.approve(token);
    const pay = (card: string) => t.pub("deposit", { token, confirmationTokenId: `ctoken_${card}`, expectedCents: 5000 });
    const first = (await pay("3ds")).json();
    expect(first.status).toBe("action");
    // Left there; the hourly check drops it, so it can't be charged later.
    await db.query("UPDATE estimate_deposits SET created_at = now() - interval '1 hour' WHERE id = $1", [first.depositId]);
    await checkEstimateDeposits(db, crypto, stripeApi(base));
    expect([...intents.values()].at(-1)!.status).toBe("canceled");
    const again = (await pay("3ds")).json();
    [...intents.values()].at(-1)!.status = "succeeded";
    expect((await t.pub("deposit/finish", { token, depositId: again.depositId })).json()).toEqual({ status: "paid" });
    expect((await t.pub("deposit/finish", { token, depositId: again.depositId })).json()).toEqual({ status: "paid" });
    expect(await t.credit()).toBe(5000);
  });

  it("records a deposit paid by check, gives it back, and remembers the booked job", async () => {
    const t = await builder();
    const id = await t.make({ deposit: { kind: "amount", value: 7500 } });
    expect((await t.req("POST", `/estimates/${id}/deposit`, { method: "check" })).statusCode).toBe(409);
    await t.req("POST", `/estimates/${id}/approve`, {});
    expect((await t.req("POST", `/estimates/${id}/deposit`, { method: "check" })).statusCode).toBe(200);
    expect((await t.req("POST", `/estimates/${id}/deposit`, { method: "check" })).statusCode).toBe(409);
    expect(await t.credit()).toBe(7500);
    expect((await t.req("POST", `/estimates/${id}/deposit/refund`, {})).json()).toEqual({ refundedCents: 7500 });
    expect(await t.credit()).toBe(0);
    const booked = await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.jamie, date: day(5), startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect((await t.req("POST", `/estimates/${id}/booked`, { appointmentId: booked.json().id })).statusCode).toBe(200);
    expect(await t.get(id)).toMatchObject({ visit: { date: day(5), startMinute: 600 } });
    expect((await t.req("GET", "/estimates?answered=1")).json().estimates).toEqual([]);
  });

  it("reminds once, in the daytime, and not when it's off, answered or expired", async () => {
    const t = await builder();
    const [due, answered, expired] = [await t.make(), await t.make(), await t.make()];
    for (const id of [due, answered, expired]) await t.send(id);
    await t.req("POST", `/estimates/${answered}/approve`, {});
    await db.query("UPDATE estimates SET expires_on = $2 WHERE id = $1", [expired, day(-1)]);
    const noon = Date.parse(`${day(4)}T12:00:00Z`);
    const mine = () => t.mails().filter((m) => m.includes("Subject: Reminder: estimate"));
    await remindEstimates(db, crypto, "https://app.example.com", Date.parse(`${day(4)}T03:00:00Z`));
    await db.query("UPDATE businesses SET estimate_remind_days = 0 WHERE id = $1", [t.id]);
    await remindEstimates(db, crypto, "https://app.example.com", noon);
    expect(mine()).toHaveLength(0);
    expect((await t.req("PUT", "/estimate-settings", { validDays: 14, remindDays: 3 })).statusCode).toBe(200);
    await remindEstimates(db, crypto, "https://app.example.com", noon);
    await remindEstimates(db, crypto, "https://app.example.com", noon);
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toContain("EST-0001");
    expect((await t.get(await t.make())).expiresOn).toBe(day(14));
  });
});
