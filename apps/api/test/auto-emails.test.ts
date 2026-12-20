import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { zonedToUtc } from "@sas/core";
import { sendAutoEmails } from "../src/auto-emails.js";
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
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const TZ = "America/Chicago";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const at = (hour: number) => {
  const [y, m, d] = today().split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, hour, 0, 0, TZ);
};
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: TZ } })).json().id;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const client = async (name: string, email?: string) => (await req("POST", "/clients", { name, ...(email ? { email } : {}) })).json().id as string;
  const book = async (clientId: string, days: number, startMinute = 600) =>
    expect((await req("POST", "/appointments", { staffUserId: ownerId, clientId, date: plusDays(today(), days), startMinute, durationMinutes: 60, allowOutsideHours: true })).statusCode).toBe(201);
  return { businessId, req, client, book };
}

describe("automatic emails", () => {
  it("start off with ready-written wording, and need email and a mailing address to turn on", async () => {
    const t = await setup();
    const emails = (await t.req("GET", "/auto-emails")).json().emails;
    expect(emails.map((e: { kind: string; enabled: boolean }) => [e.kind, e.enabled])).toEqual([["miss_you", false], ["first_visit", false], ["birthday", false], ["review", false]]);
    expect(emails[1].body).toContain("first massage");
    const on = { ...emails[0], enabled: true, buttonUrl: "https://example.com/book" };
    expect((await t.req("PUT", "/auto-emails/miss_you", on)).json().message).toContain("Set up email first");
    await t.req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
    expect((await t.req("PUT", "/auto-emails/miss_you", on)).json().message).toContain("mailing address");
    await t.req("PUT", "/campaign-settings", { address: "100 Main St, Springfield, IL 62701" });
    expect((await t.req("PUT", "/auto-emails/miss_you", on)).statusCode).toBe(200);
    expect((await t.req("PUT", "/auto-emails/miss_you", { ...on, days: 9 })).statusCode).toBe(400);
    expect((await t.req("PUT", "/auto-emails/nope", on)).statusCode).toBe(404);
    expect((await t.req("PUT", "/auto-emails/miss_you", { ...on, body: "Hi {name}" })).statusCode).toBe(400);
  });

  it("sends each one once, in the daytime, only to clients who haven't said no", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
    await t.req("PUT", "/campaign-settings", { address: "100 Main St, Springfield, IL 62701" });
    const emails = (await t.req("GET", "/auto-emails")).json().emails as Array<Record<string, unknown>>;
    for (const e of emails) expect((await t.req("PUT", `/auto-emails/${e.kind}`, { ...e, enabled: true, buttonUrl: "https://example.com/book" })).statusCode).toBe(200);

    const late = await t.client("Riley Park", "riley.auto@example.com");
    await t.book(late, -63);
    await t.book(late, -35); // every 4 weeks; 7 days past their usual time
    const fresh = await t.client("Jamie Rivera", "jamie.auto@example.com");
    await t.book(fresh, -2, 720); // first visit 2 days ago
    const bday = await t.client("Sam Lee", "sam.auto@example.com");
    await t.req("PUT", `/clients/${bday}/details`, { birthday: today().slice(5) });
    const saidNo = await t.client("Morgan Lee", "morgan.auto@example.com");
    await t.book(saidNo, -50, 840);
    await t.req("PUT", `/clients/${saidNo}/marketing`, { enabled: false });
    const noEmail = await t.client("Avery Stone");
    await t.book(noEmail, -50, 900);

    // Not at night.
    const before = inbox.length;
    expect(await sendAutoEmails(db, crypto, at(3))).toEqual({ sent: 0, failed: 0 });
    expect(inbox.length).toBe(before);

    const r = await sendAutoEmails(db, crypto, at(15));
    expect(r.failed).toBe(0);
    const mine = inbox.slice(before).filter((m) => m.to.endsWith(".auto@example.com"));
    expect(mine.map((m) => m.to).sort()).toEqual(["jamie.auto@example.com", "riley.auto@example.com", "sam.auto@example.com"]);
    const birthday = body(mine.find((m) => m.to === "sam.auto@example.com")!.raw);
    expect(birthday).toContain("Happy birthday, Sam!");
    expect(birthday).toContain("100 Main St");
    expect(birthday).toMatch(/unsubscribe/i);
    expect(mine.every((m) => /List-Unsubscribe/i.test(m.raw))).toBe(true);
    expect(body(mine.find((m) => m.to === "riley.auto@example.com")!.raw)).toContain("We miss you, Riley!");

    // Never twice.
    const again = inbox.length;
    await sendAutoEmails(db, crypto, at(16));
    expect(inbox.slice(again).filter((m) => m.to.endsWith(".auto@example.com"))).toHaveLength(0);
    const log = (await db.query("SELECT * FROM auto_email_log WHERE business_id = $1", [t.businessId])).rows;
    expect(log).toHaveLength(3);
    expect(JSON.stringify(log)).not.toMatch(/example\.com|Riley|Sam|Jamie/);
    const counts = (await t.req("GET", "/auto-emails")).json().emails.map((e: { sentLast30Days: number }) => e.sentLast30Days);
    expect(counts).toEqual([1, 1, 1, 0]); // Jamie got the first-visit thank-you, so no review request in the same run

    // A test copy to yourself.
    const test = inbox.length;
    expect((await t.req("POST", "/auto-emails/birthday/test", { to: "me.auto@example.com" })).statusCode).toBe(200);
    expect(body(inbox.slice(test)[0]!.raw)).toContain("Test: Happy birthday, Test!");
  });

  it("ask for a review the day after a visit, skipping no-shows, money owed, Don't ask and recent asks", async () => {
    const t = await setup();
    const emailSettings = { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 };
    await t.req("PUT", "/email/settings", emailSettings);
    await t.req("PUT", "/campaign-settings", { address: "100 Main St, Springfield, IL 62701" });
    let review = (await t.req("GET", "/auto-emails")).json().emails.find((e: { kind: string }) => e.kind === "review");
    expect(review.buttonUrl).toBe("");
    expect((await t.req("PUT", "/auto-emails/review", { ...review, enabled: true })).json().message).toContain("review link");
    // The review link saved on the Business page fills the button in.
    await db.query(`UPDATE businesses SET page = COALESCE(page, '{}'::jsonb) || '{"reviewUrl":"https://example.com/review-us"}'::jsonb WHERE id = $1`, [t.businessId]);
    review = (await t.req("GET", "/auto-emails")).json().emails.find((e: { kind: string }) => e.kind === "review");
    expect(review.buttonUrl).toBe("https://example.com/review-us");
    expect((await t.req("PUT", "/auto-emails/review", { ...review, enabled: true })).statusCode).toBe(200);

    const apptOn = async (clientId: string, days: number) =>
      (await db.query<{ id: string }>("SELECT id FROM appointments WHERE client_id = $1 AND start_date = $2", [clientId, plusDays(today(), days)])).rows[0]!.id;
    const ownerId = (await db.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1", [t.businessId])).rows[0]!.user_id;
    const ok = await t.client("Casey Fox", "casey.review@example.com");
    await t.book(ok, -1);
    const missed = await t.client("Drew Hale", "drew.review@example.com");
    await t.book(missed, -9);
    await t.book(missed, -1, 660);
    await db.query("INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by) VALUES ($1,$2,$3,$4,'no_show',$5)", [t.businessId, await apptOn(missed, -1), missed, plusDays(today(), -1), ownerId]);
    const owes = await t.client("Emery Cole", "emery.review@example.com");
    await t.book(owes, -20, 720);
    await t.book(owes, -1, 780);
    await db.query("INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by, fee_status, fee_cents) VALUES ($1,$2,$3,$4,'late_cancel',$5,'owed',2500)", [t.businessId, await apptOn(owes, -20), owes, plusDays(today(), -20), ownerId]);
    const off = await t.client("Finley Ross", "finley.review@example.com");
    await t.book(off, -1, 840);
    expect((await t.req("PUT", `/clients/${off}/review-request`, { off: true })).statusCode).toBe(200);
    const asked = await t.client("Gray Moss", "gray.review@example.com");
    await t.book(asked, -1, 900);
    await db.query("INSERT INTO auto_email_log (business_id, client_id, kind, occasion, status, sent_at) VALUES ($1,$2,'review','2000-01-01','sent', now() - interval '30 days')", [t.businessId, asked]);
    const today2 = await t.client("Harper Vale", "harper.review@example.com");
    await t.book(today2, 0, 960); // today: asked tomorrow, not today

    const before = inbox.length;
    expect((await sendAutoEmails(db, crypto, at(15))).failed).toBe(0);
    const mine = inbox.slice(before).filter((m) => m.to.endsWith(".review@example.com"));
    expect(mine.map((m) => m.to)).toEqual(["casey.review@example.com"]);
    const text = body(mine[0]!.raw);
    expect(text).toContain("How was your massage, Casey?");
    expect(text).toContain("Something not right? Just reply to this email");
    expect(text).toContain("https://example.com/review-us");
    expect(text).toContain("100 Main St");
    // Never twice for one visit.
    const again = inbox.length;
    await sendAutoEmails(db, crypto, at(16));
    expect(inbox.slice(again).filter((m) => m.to.endsWith(".review@example.com"))).toHaveLength(0);

    // The client's page: when last asked, and why they can't be asked now.
    const state = (id: string) => t.req("GET", `/clients/${id}/review-request`).then((r) => r.json());
    expect(await state(ok)).toMatchObject({ off: false, lastAsked: today(), autoOn: true, blocked: null, canSend: true });
    expect((await state(missed)).blocked).toMatch(/no-show/);
    expect((await state(owes)).blocked).toMatch(/owes money/);
    expect(await state(off)).toMatchObject({ off: true, blocked: expect.stringMatching(/Don't ask/) });

    // Asking by hand: once a day, and not when they can't be asked.
    const hand = inbox.length;
    expect((await t.req("POST", `/clients/${asked}/review-request`, {})).statusCode).toBe(200);
    expect(inbox.slice(hand).map((m) => m.to)).toEqual(["gray.review@example.com"]);
    expect((await t.req("POST", `/clients/${asked}/review-request`, {})).json().message).toContain("already asked today");
    const refused = await t.req("POST", `/clients/${missed}/review-request`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toMatch(/no-show/);

    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND (action = 'auto_email.manual' OR metadata->>'fields' = 'review_requests_off' OR metadata->>'for' = 'review_request')", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["auto_email.manual", "client.update", "client.view"]));
    expect(JSON.stringify(audit)).not.toMatch(/example\.com|Gray|Casey/);

    // Front desk can tick Don't ask but not send.
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'front_desk', now())", [t.businessId, uid]);
    const fd = (method: "GET" | "POST" | "PUT", payload?: object) =>
      app.inject({ method, url: `/api/businesses/${t.businessId}/clients/${ok}/review-request`, headers: method === "GET" ? { cookie: u.cookie } : { ...H, cookie: u.cookie }, ...(payload ? { payload } : {}) });
    expect((await fd("GET")).json().canSend).toBe(false);
    expect((await fd("PUT", { off: true })).statusCode).toBe(200);
    expect((await fd("POST", {})).statusCode).toBe(403);
  });

  it("is for the owner, admins and managers", async () => {
    const t = await setup();
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'front_desk', now())", [t.businessId, uid]);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/auto-emails`, headers: { cookie: u.cookie } })).statusCode).toBe(403);
  });
});
