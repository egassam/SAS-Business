import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { sendCampaignBatch } from "../src/campaigns.js";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth(_a, _s, cb) {
      cb(null, { user: "test" });
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(resolve));
  await app.close();
  await db.end();
});

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const daysAgo = (n: number) => new Date(Date.parse(`${today()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

async function setup(withMail = true) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  if (withMail) {
    await req("PUT", "/email/settings", {
      host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
      fromName: "Healing Hands", fromAddress: "owner@healinghands.example", contactPhone: "", remindersEnabled: false, reminderHours: 24,
    });
  }
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const client = async (name: string, email: string | null, lastVisit: string | null) => {
    const id = (await req("POST", "/clients", { name, ...(email ? { email } : {}) })).json().id as string;
    if (lastVisit) await db.query("INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by) SELECT $1, COALESCE(MAX(receipt_number),0)+1, $2, $3, 0,0,0,0,0,0,0,0, $4 FROM sales WHERE business_id = $1", [businessId, id, lastVisit, ownerId]);
    return id;
  };
  return { businessId, req, member, client };
}

const special = { subject: "A treat for you, {first name}", body: "Hi {first name},\n\n20% off at {business} this month.", buttonText: "Book now", buttonUrl: "https://nosasbusiness.com/book/healing-hands", audience: "all", audienceDays: 90 };

async function drain(id: string, t: Awaited<ReturnType<typeof setup>>) {
  for (let i = 0; i < 20; i++) {
    await sendCampaignBatch(db, crypto);
    const c = (await t.req("GET", `/campaigns/${id}`)).json();
    if (c.state !== "sending") return c;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("campaign never finished");
}

describe("email campaigns", () => {
  it("sends one personal copy to each customer who can get it, with the address and how to stop, and never twice", async () => {
    const t = await setup();
    await t.client("Jamie Rivera", "jamie@example.com", daysAgo(10));
    await t.client("Sam Lee", "sam@example.com", daysAgo(200));
    await t.client("No Email Person", null, daysAgo(5));
    const said = await t.client("Pat Morgan", "pat@example.com", null);
    await t.req("PUT", `/clients/${said}/marketing`, { enabled: false });
    expect((await t.req("GET", "/campaigns/audience?audience=all&days=90")).json()).toEqual({ count: 2, noEmail: 1, saidNo: 1, limited: 0 });
    expect((await t.req("GET", "/campaigns/audience?audience=lapsed&days=90")).json().count).toBe(1);
    expect((await t.req("GET", "/campaigns/audience?audience=recent&days=30")).json().count).toBe(1);

    const id = (await t.req("POST", "/campaigns", special)).json().id;
    // The wording is encrypted.
    expect(JSON.stringify((await db.query("SELECT * FROM campaigns WHERE id = $1", [id])).rows)).not.toContain("treat");
    // A mailing address is required before sending.
    expect((await t.req("POST", `/campaigns/${id}/send`)).json().message).toMatch(/mailing address/);
    await t.req("PUT", "/campaign-settings", { address: "12 Elm St, Springfield, IL 62701" });

    // A test goes only to the address given.
    const before = inbox.length;
    expect((await t.req("POST", `/campaigns/${id}/test`, { to: "owner@healinghands.example", name: "Casey Owner" })).statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    expect(inbox.at(-1)!.raw).toContain("Test: A treat for you, Casey");

    const sent = await t.req("POST", `/campaigns/${id}/send`);
    expect(sent.json()).toEqual({ ok: true, recipients: 2 });
    const done = await drain(id, t);
    expect(done).toMatchObject({ state: "sent", counts: { sent: 2, failed: 0, waiting: 0 } });
    const mails = inbox.slice(before + 1);
    expect(mails.map((m) => m.to).sort()).toEqual(["jamie@example.com", "sam@example.com"]);
    const jamie = mails.find((m) => m.to === "jamie@example.com")!.raw;
    expect(jamie).toContain("A treat for you, Jamie");
    expect(jamie).toContain("12 Elm St, Springfield, IL 62701");
    expect(jamie).toMatch(/unsubscribe/i);
    expect(jamie).toContain("List-Unsubscribe: <mailto:owner@healinghands.example?subject=unsubscribe>");
    expect(jamie).not.toContain("Sam");
    // Running the sender again sends nothing more; a sent campaign can't be sent or changed again.
    expect(await sendCampaignBatch(db, crypto)).toEqual({ sent: 0, failed: 0 });
    expect(inbox.length).toBe(before + 3);
    expect((await t.req("POST", `/campaigns/${id}/send`)).statusCode).toBe(409);
    expect((await t.req("PUT", `/campaigns/${id}`, special)).statusCode).toBe(409);
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'campaign.%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(["campaign.create", "campaign.test", "campaign.send"]);
    expect(JSON.stringify(audit)).not.toContain("jamie");
  });

  it("skips someone who says no after it starts, and stops when cancelled", async () => {
    const t = await setup();
    await t.req("PUT", "/campaign-settings", { address: "12 Elm St" });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await t.client(`Client ${i}`, `c${i}@example.com`, null));
    const id = (await t.req("POST", "/campaigns", special)).json().id;
    // Hold the sender so the send doesn't start before the test changes things.
    await db.query("INSERT INTO job_leases (name, holder, expires_at) VALUES ('campaign-sender', 'test-hold', now() + interval '1 hour') ON CONFLICT (name) DO UPDATE SET holder = 'test-hold', expires_at = now() + interval '1 hour'");
    await t.req("POST", `/campaigns/${id}/send`);
    await t.req("PUT", `/clients/${ids[0]}/marketing`, { enabled: false });
    await db.query("DELETE FROM job_leases WHERE name = 'campaign-sender'");
    // One email at a time until one has gone (the person who said no is skipped, not sent to).
    let sentSoFar = 0;
    for (let i = 0; i < 3 && sentSoFar === 0; i++) sentSoFar += (await sendCampaignBatch(db, crypto, 1)).sent;
    expect(sentSoFar).toBe(1);
    expect((await t.req("POST", `/campaigns/${id}/cancel`)).statusCode).toBe(200);
    const c = (await t.req("GET", `/campaigns/${id}`)).json();
    expect(c).toMatchObject({ state: "cancelled", counts: { sent: 1, waiting: 0 } });
    expect(c.counts.skipped).toBe(2);
  });

  it("schedules a campaign for a day and time, goes out by itself, and reports who got it and when (review idea 15)", async () => {
    const t = await setup();
    await t.req("PUT", "/campaign-settings", { address: "12 Elm St" });
    const jamie = await t.client("Jamie Rivera", "jamie.s@example.com", null);
    const id = (await t.req("POST", "/campaigns", special)).json().id;
    expect((await t.req("POST", `/campaigns/${id}/send`, { date: daysAgo(1), minute: 540 })).json().message).toMatch(/hasn't passed/);
    const later = daysAgo(-3);
    const res = await t.req("POST", `/campaigns/${id}/send`, { date: later, minute: 9 * 60 });
    expect(res.statusCode, res.body).toBe(200);
    expect((await t.req("GET", `/campaigns/${id}`)).json()).toMatchObject({ state: "scheduled", scheduledFor: res.json().scheduledFor });
    const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(new Date(res.json().scheduledFor));
    expect(hour).toBe("9:00 AM");
    // Not yet; and it can't be changed while it waits, until it's a draft again.
    const before = inbox.length;
    await sendCampaignBatch(db, crypto);
    expect(inbox.length).toBe(before);
    expect((await t.req("PUT", `/campaigns/${id}`, special)).statusCode).toBe(409);
    expect((await t.req("POST", `/campaigns/${id}/cancel`)).statusCode).toBe(200);
    expect((await t.req("GET", `/campaigns/${id}`)).json()).toMatchObject({ state: "draft", scheduledFor: null });
    // Scheduled again; someone added after that still gets it, because the group is chosen when it goes out.
    await t.req("POST", `/campaigns/${id}/send`, { date: later, minute: 540 });
    const sam = await t.client("Sam Lee", "sam.s@example.com", null);
    await db.query("UPDATE campaigns SET scheduled_for = now() - interval '1 minute' WHERE id = $1", [id]);
    // Email off: it waits and says so.
    await db.query("UPDATE businesses SET smtp_host = NULL WHERE id = $1", [t.businessId]);
    await sendCampaignBatch(db, crypto);
    expect((await t.req("GET", `/campaigns/${id}`)).json()).toMatchObject({ state: "scheduled", problem: "email_off" });
    await db.query("UPDATE businesses SET smtp_host = '127.0.0.1' WHERE id = $1", [t.businessId]);
    await sendCampaignBatch(db, crypto);
    const done = await drain(id, t);
    expect(done).toMatchObject({ state: "sent", problem: null, counts: { sent: 2 } });
    const report = (await t.req("GET", `/campaigns/${id}/recipients`)).json().people;
    expect(report).toMatchObject([{ clientId: jamie, name: "Jamie Rivera", status: "sent" }, { clientId: sam, name: "Sam Lee", status: "sent" }]);
    expect(Math.abs(Date.parse(report[0].sentAt) - Date.now())).toBeLessThan(60_000);
    const audit = JSON.stringify((await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'campaign.%'", [t.businessId])).rows);
    expect(audit).toContain("campaign.report_view");
    expect(audit).not.toContain("Jamie");
    expect((await t.req("GET", `/campaigns/${id}/recipients`, undefined, await t.member("staff"))).statusCode).toBe(403);
  });

  it("skips anyone who already got this week's most marketing emails (review idea 5)", async () => {
    const t = await setup();
    await t.req("PUT", "/campaign-settings", { address: "12 Elm St" });
    expect((await t.req("GET", "/campaign-settings")).json().weeklyCap).toBe(2);
    expect((await t.req("PUT", "/campaign-settings/limit", { weeklyCap: 1 })).statusCode).toBe(200);
    await t.client("Jamie Rivera", "jamie.l@example.com", null);
    const send = async () => {
      const id = (await t.req("POST", "/campaigns", special)).json().id as string;
      const r = await t.req("POST", `/campaigns/${id}/send`);
      if (r.statusCode === 200) await drain(id, t);
      return { id, r };
    };
    expect((await send()).r.statusCode).toBe(200);
    expect((await t.req("GET", "/campaigns/audience?audience=all")).json()).toMatchObject({ count: 0, limited: 1 });
    expect((await send()).r.json().message).toMatch(/as many marketing emails this week/);
    // Someone new gets it; Jamie is on the report as skipped, with why.
    await t.client("Sam Lee", "sam.l@example.com", null);
    const { id } = await send();
    expect((await t.req("GET", `/campaigns/${id}/recipients`)).json().people).toMatchObject([{ name: "Jamie Rivera", status: "skipped", reason: "limit" }, { name: "Sam Lee", status: "sent" }]);
    // No limit: everyone again.
    await t.req("PUT", "/campaign-settings/limit", { weeklyCap: null });
    expect((await t.req("GET", "/campaigns/audience?audience=all")).json()).toMatchObject({ count: 2, limited: 0 });
  });

  it("checks the wording and who may send", async () => {
    const t = await setup(false);
    expect((await t.req("POST", "/campaigns", { ...special, subject: "" })).json().message).toBe("Add a subject line.");
    expect((await t.req("POST", "/campaigns", { ...special, buttonUrl: "" })).json().message).toMatch(/web address the button goes to/);
    const id = (await t.req("POST", "/campaigns", special)).json().id;
    await t.client("Jamie Rivera", "jamie@example.com", null);
    await t.req("PUT", "/campaign-settings", { address: "12 Elm St" });
    expect((await t.req("POST", `/campaigns/${id}/send`)).json().message).toMatch(/Set up email first/);
    for (const role of ["staff", "front_desk", "bookkeeper"]) expect((await t.req("GET", "/campaigns", undefined, await t.member(role))).statusCode).toBe(403);
    // A manager only reaches the customers they may see (none of the owner's here).
    const manager = await t.member("manager");
    expect((await t.req("GET", "/campaigns/audience?audience=all&days=90", undefined, manager)).json().count).toBe(0);
    expect((await t.req("DELETE", `/campaigns/${id}`)).statusCode).toBe(200);
  });
});
