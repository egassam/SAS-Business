import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { sendDueReminders } from "../src/email.js";
import { MockSmsSender } from "../src/sms.js";
import { H, setupApp, signUp } from "./helpers.js";

const DATA_KEY = randomBytes(32).toString("base64");
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ SMS_PROVIDER: "mock", DATA_KEY }));
});
afterAll(async () => {
  await app.close();
  await db.end();
});

/** The business's own texting number (one number, one business), approved unless said otherwise. */
const giveNumber = async (businessId: string, status = "on") => {
  const id = `phone-${businessId}`;
  await db.query("UPDATE businesses SET text_number_id = $2 WHERE id = $1", [businessId, id]);
  await db.query("INSERT INTO texting_addons (business_id, status, approved_at) VALUES ($1, $2, now()) ON CONFLICT (business_id) DO UPDATE SET status = $2", [businessId, status]);
  return id;
};

async function setup({ number = true } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const settings = { host: "", port: 465, secure: true, user: "", fromName: "", fromAddress: "", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 };
  if (number) await giveNumber(businessId);
  return { businessId, ownerId, req, settings };
}
// Monday 2026-12-07 at 12:00 UTC; a visit Tuesday at 10:00 is 22 hours away.
const NOW = Date.UTC(2026, 11, 7, 12, 0);

describe("text reminders", () => {
  it("texts only clients who agreed, starting with the business's name and no client details; once per visit", async () => {
    const t = await setup();
    const sms = new MockSmsSender();
    // Turned on by the owner (no email account needed).
    expect((await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true })).statusCode).toBe(200);
    expect((await t.req("GET", "/email/settings")).json()).toMatchObject({ textReminders: true, hasTextNumber: true, textingAvailable: true });
    const yes = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "(785) 555-0142" })).json().id;
    const no = (await t.req("POST", "/clients", { name: "Morgan Lee", phone: "(785) 555-0143" })).json().id;
    const bad = (await t.req("POST", "/clients", { name: "Avery Stone", phone: "555-0144" })).json().id;
    expect((await t.req("PUT", `/clients/${yes}/texts`, { ok: true })).statusCode).toBe(200);
    expect((await t.req("PUT", `/clients/${bad}/texts`, { ok: true })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${yes}`)).json().textOk).toBe(true);
    for (const [clientId, minute] of [[yes, 600], [no, 660], [bad, 720]] as const) {
      await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, date: "2026-12-08", startMinute: minute, durationMinutes: 60, allowOutsideHours: true });
    }
    expect(await sendDueReminders(db, crypto, NOW, { businessId: t.businessId, sms })).toEqual({ sent: 0, failed: 0, texts: { sent: 1, failed: 1 } });
    expect(sms.sent).toEqual([
      { to: "+17855550142", text: "Healing Hands: Reminder of your appointment Tue, Dec 8 at 10:00 AM. To change it, call (785) 555-0100. Reply STOP to opt out.", from: `phone-${t.businessId}` },
    ]);
    // Again: nothing more (the bad number isn't retried).
    expect((await sendDueReminders(db, crypto, NOW + 60_000, { businessId: t.businessId, sms })).texts).toEqual({ sent: 0, failed: 0 });
    const log = (await t.req("GET", "/texts/log")).json().texts as Array<{ status: string; error: string | null; clientName: string }>;
    expect(log.map((l) => l.status).sort()).toEqual(["failed", "sent"]);
    expect(log.find((l) => l.status === "failed")!.error).toBe("The phone number isn't a 10-digit US number.");
    // The log keeps no phone numbers or message text.
    const raw = JSON.stringify((await db.query("SELECT * FROM text_log WHERE business_id = $1", [t.businessId])).rows);
    expect(raw).not.toMatch(/555-01|5550142|5550144|Reminder of/); // phone digits, not "555" (random ids can hold it)
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action = 'client.text_consent'", [t.businessId])).rows;
    expect(audit).toHaveLength(2);
  });

  it("stops texting someone who replied STOP, and when their number changes", async () => {
    const t = await setup();
    const sms = new MockSmsSender();
    await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true });
    const c = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "785-555-0150" })).json().id;
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: c, date: "2026-12-08", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    sms.optedOut.add("+17855550150");
    expect((await sendDueReminders(db, crypto, NOW, { businessId: t.businessId, sms })).texts).toEqual({ sent: 0, failed: 1 });
    expect((await t.req("GET", `/clients/${c}`)).json().textOk).toBe(false);
    expect((await t.req("GET", "/texts/log")).json().texts[0].status).toBe("opted_out");

    // Agreed again, then the number changed: needs a new OK.
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    await t.req("PUT", `/clients/${c}`, { name: "Jamie Rivera", phone: "785-555-0150" });
    expect((await t.req("GET", `/clients/${c}`)).json().textOk).toBe(true);
    await t.req("PUT", `/clients/${c}`, { name: "Jamie Rivera", phone: "785-555-0199" });
    expect((await t.req("GET", `/clients/${c}`)).json().textOk).toBe(false);
  });

  it("a business without its own number can't text, and clients aren't offered it", async () => {
    const t = await setup({ number: false });
    const other = await setup();
    const sms = new MockSmsSender();
    await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true });
    expect((await t.req("GET", "/email/settings")).json()).toMatchObject({ textReminders: true, hasTextNumber: false });
    const c = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "785-555-0161" })).json().id;
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: c, date: "2026-12-08", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect((await sendDueReminders(db, crypto, NOW, { businessId: t.businessId, sms })).texts).toEqual({ sent: 0, failed: 0 });
    expect(sms.sent).toHaveLength(0);
    const slug = `hh-nonum-${Date.now() % 1000000}`;
    await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0 });
    expect((await app.inject({ method: "GET", url: `/api/book/${slug}` })).json().textReminders).toBe(false);
    // Two businesses can't share one number.
    await expect(db.query("UPDATE businesses SET text_number_id = $2 WHERE id = $1", [t.businessId, `phone-${other.businessId}`])).rejects.toThrow(/businesses_text_number/);
  });

  it("while the carriers approve the number, clients can agree and the page says texts start soon", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true });
    const svc = (await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
    await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
    const slug = `hh-soon-${Date.now() % 1000000}`;
    await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
    expect((await app.inject({ method: "GET", url: `/api/book/${slug}` })).json()).toMatchObject({ textReminders: true, textsSoon: false });
    const off = await setupApp({ SMS_PROVIDER: "off", DATA_KEY });
    try {
      expect((await off.app.inject({ method: "GET", url: `/api/book/${slug}` })).json()).toMatchObject({ textReminders: true, textsSoon: true });
      const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const booked = await off.app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { serviceId: svc, date, startMinute: 600, agreePolicy: true, name: "Jamie Rivera", email: "jamie.soon@example.com", phone: "(785) 555-0172", textOk: true } });
      expect(booked.statusCode).toBe(201);
      expect((await db.query("SELECT text_ok, text_ok_source FROM clients WHERE business_id = $1", [t.businessId])).rows[0]).toEqual({ text_ok: true, text_ok_source: "booking" });
    } finally {
      await off.app.close();
      await off.db.end();
    }
  });

  it("another business being live doesn't text from a number that isn't approved yet", async () => {
    const t = await setup();
    await giveNumber(t.businessId, "submitted");
    const sms = new MockSmsSender();
    await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true });
    // The server's texting is on, but not for this business.
    expect((await t.req("GET", "/email/settings")).json()).toMatchObject({ hasTextNumber: true, textingAvailable: false });
    const slug = `hh-wait-${Date.now() % 1000000}`;
    await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0 });
    expect((await app.inject({ method: "GET", url: `/api/book/${slug}` })).json()).toMatchObject({ textReminders: true, textsSoon: true });
    const c = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "785-555-0162" })).json().id;
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: c, date: "2026-12-08", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    await sendDueReminders(db, crypto, NOW, { businessId: t.businessId, sms });
    expect(sms.sent).toHaveLength(0);
    // Turned off by the business: clients aren't asked any more.
    await giveNumber(t.businessId, "canceled");
    expect((await app.inject({ method: "GET", url: `/api/book/${slug}` })).json().textReminders).toBe(false);
  });

  it("sends nothing when the business hasn't turned texts on", async () => {
    const t = await setup();
    const sms = new MockSmsSender();
    const c = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "785-555-0160" })).json().id;
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: c, date: "2026-12-08", startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect((await sendDueReminders(db, crypto, NOW, { businessId: t.businessId, sms })).texts).toEqual({ sent: 0, failed: 0 });
    expect(sms.sent).toHaveLength(0);
  });

  it("online booking: the tick box records the client's OK, and the page offers it only when texts are on", async () => {
    const t = await setup();
    const svc = (await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
    await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
    const slug = `hh-texts-${Date.now() % 1000000}`;
    expect((await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] })).statusCode).toBe(200);
    const pub = (method: "GET" | "POST", payload?: object) => app.inject({ method, url: `/api/book/${slug}`, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
    expect((await pub("GET")).json().textReminders).toBe(false);
    await t.req("PUT", "/email/settings", { ...t.settings, textReminders: true });
    expect((await pub("GET")).json().textReminders).toBe(true);
    const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const booked = await pub("POST", { serviceId: svc, date, startMinute: 600, agreePolicy: true, name: "Jamie Rivera", email: "jamie.texts@example.com", phone: "(785) 555-0170", textOk: true });
    expect(booked.statusCode).toBe(201);
    const c = (await db.query("SELECT text_ok, text_ok_source, text_ok_at FROM clients WHERE business_id = $1", [t.businessId])).rows[0];
    expect(c).toMatchObject({ text_ok: true, text_ok_source: "booking" });
    expect(c.text_ok_at).toBeTruthy();
    // Without the tick, no OK.
    const other = await pub("POST", { serviceId: svc, date, startMinute: 660, agreePolicy: true, name: "Morgan Lee", email: "morgan.texts@example.com", phone: "(785) 555-0171" });
    expect(other.statusCode).toBe(201);
    expect((await db.query("SELECT count(*)::int AS n FROM clients WHERE business_id = $1 AND text_ok", [t.businessId])).rows[0].n).toBe(1);
  });
});
