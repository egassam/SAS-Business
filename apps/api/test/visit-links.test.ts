import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { sendDueReminders } from "../src/email.js";
import { emailChangeLink } from "../src/visit-links.js";
import { H, setupApp, signUp } from "./helpers.js";

const PUBLIC = "https://app.example.com";
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: PUBLIC }));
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
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
/** Email bodies are quoted-printable: undo soft line breaks so links can be found whole. */
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const tokenIn = (raw: string) => /\/visit#([A-Za-z0-9_-]+)/.exec(body(raw))?.[1] ?? null;
const mailTo = (to: string) => inbox.filter((m) => m.to === to).at(-1);
let n = 0;

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
  const slug = `hh-visit-${++n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] });
  const owner = `owner${n}-${Date.now() % 100000}@example.com`;
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: owner, contactPhone: "(555) 010-0000", remindersEnabled: true, reminderHours: 72 });
  const client = `jamie${n}-${Date.now() % 100000}@example.com`;
  const visit = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/visit/${url}`, headers: H, payload });
  return { businessId, ownerId, req, svc, slug, owner, client, visit };
}

describe("clients cancel or change a visit from their email link", () => {
  it("the booking confirmation has the link; the client moves the visit; the business is told without the client's name", async () => {
    const t = await setup();
    const d = plusDays(utcToday(), 5);
    const booked = await app.inject({ method: "POST", url: `/api/book/${t.slug}`, headers: H, payload: { serviceId: t.svc, date: d, startMinute: 540, name: "Jamie Rivera", email: t.client, phone: "(555) 010-1234" } });
    const confirmation = mailTo(t.client)!;
    expect(body(confirmation.raw)).toContain(`${PUBLIC}/visit#`);
    expect(body(confirmation.raw)).toContain("until 24 hours before");
    expect(booked.json().changeByLink).toBe(true);
    const token = tokenIn(confirmation.raw)!;

    const info = (await t.visit("open", { token })).json();
    expect(info).toMatchObject({ business: "Healing Hands", date: d, startMinute: 540, durationMinutes: 60, staffName: "Test", canChange: true, canReschedule: true, phone: "(555) 010-0000" });
    expect(JSON.stringify(info)).not.toMatch(/Jamie|massage/i);

    const times = (await t.visit("slots", { token, date: d })).json().times;
    expect(times).toEqual([555, 570, 585, 600, 615, 630, 645, 660]); // its own 9:00 is not a change; 9:15 overlaps only itself
    const moved = await t.visit("move", { token, date: d, startMinute: 600 });
    expect(moved.statusCode).toBe(200);

    const visits = (await t.req("GET", `/appointments?from=${d}&to=${d}`)).json().visits;
    expect(visits.map((v: { startMinute: number }) => v.startMinute)).toEqual([600]);
    expect(visits[0]).toMatchObject({ clientName: "Jamie Rivera", serviceName: "60-minute massage" });

    // The old link is used up; the client's new email has a fresh one for the new time.
    expect((await t.visit("open", { token })).statusCode).toBe(404);
    const toClient = mailTo(t.client)!;
    expect(body(toClient.raw)).toContain("is now on");
    expect(body(toClient.raw)).toContain("10:00 AM");
    const fresh = tokenIn(toClient.raw)!;
    expect(fresh).not.toBe(token);
    expect((await t.visit("open", { token: fresh })).json()).toMatchObject({ date: d, startMinute: 600 });

    const notice = mailTo(t.owner)!;
    expect(body(notice.raw)).toContain("A client moved their visit with Test");
    expect(body(notice.raw)).not.toMatch(/Jamie|Rivera|massage/i);

    // Cancel with the fresh link: gone from the schedule; the link can't be used twice.
    expect((await t.visit("cancel", { token: fresh })).statusCode).toBe(200);
    expect((await t.req("GET", `/appointments?from=${d}&to=${d}`)).json().visits).toEqual([]);
    expect((await t.visit("cancel", { token: fresh })).statusCode).toBe(404);
    expect(body(mailTo(t.client)!.raw)).toContain("is cancelled");
    expect(body(mailTo(t.owner)!.raw)).toContain("A client cancelled their visit");
    const audit = (await db.query("SELECT action, actor_user_id FROM audit_events WHERE business_id = $1 AND action LIKE 'appointment.client_%' ORDER BY seq", [t.businessId])).rows;
    expect(audit).toEqual([{ action: "appointment.client_move", actor_user_id: null }, { action: "appointment.client_cancel", actor_user_id: null }]);
  });

  it("in a repeating series, only that one visit changes", async () => {
    const t = await setup();
    const clientId = (await t.req("POST", "/clients", { name: "Morgan Lee", email: t.client })).json().id;
    const d = plusDays(utcToday(), 4);
    const id = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, date: d, startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [weekday(d)], end: { type: "never" } } })).json().id;
    const link = (await emailChangeLink(db, { businessId: t.businessId, appointmentId: id, visitDate: d, startMinute: 600, timezone: "UTC", publicUrl: PUBLIC }))!;
    expect((await t.visit("cancel", { token: link.split("#")[1] })).statusCode).toBe(200);
    const visits = (await t.req("GET", `/appointments?from=${d}&to=${plusDays(d, 14)}`)).json().visits;
    expect(visits.map((v: { date: string }) => v.date)).toEqual([plusDays(d, 7), plusDays(d, 14)]);
  });

  it("closer than 24 hours, the link says to call; a visit staff already changed makes the link stop working", async () => {
    const t = await setup();
    const clientId = (await t.req("POST", "/clients", { name: "Morgan Lee", email: t.client })).json().id;
    const d = plusDays(utcToday(), 3);
    const id = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, date: d, startMinute: 540, durationMinutes: 60 })).json().id;
    const token = (await emailChangeLink(db, { businessId: t.businessId, appointmentId: id, visitDate: d, startMinute: 540, timezone: "UTC", publicUrl: PUBLIC }))!.split("#")[1]!;
    // No link is made for a visit already within 24 hours.
    expect(await emailChangeLink(db, { businessId: t.businessId, appointmentId: id, visitDate: d, startMinute: 540, timezone: "UTC", publicUrl: PUBLIC, now: Date.parse(`${d}T00:00:00Z`) })).toBeNull();

    // Pretend the visit is tonight (less than 24 hours away).
    const today = utcToday();
    await db.query("UPDATE appointments SET start_date = $2, start_minute = 1380, duration_minutes = 60 WHERE id = $1", [id, today]);
    await db.query("UPDATE visit_links SET visit_date = $2, expires_at = now() + interval '2 days' WHERE appointment_id = $1", [id, today]);
    expect((await t.visit("open", { token })).json().canChange).toBe(false);
    const late = await t.visit("cancel", { token });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: "too_late" });
    expect(late.json().message).toContain("call (555) 010-0000");
    expect((await t.visit("move", { token, date: plusDays(today, 2), startMinute: 600 })).json().error).toBe("too_late");

    // Staff moves it: the client's old link no longer works.
    await db.query("UPDATE appointments SET start_date = $2, start_minute = 540, duration_minutes = 60 WHERE id = $1", [id, d]);
    await db.query("UPDATE visit_links SET visit_date = $2 WHERE appointment_id = $1", [id, d]);
    expect((await t.visit("open", { token })).statusCode).toBe(200);
    await t.req("POST", `/appointments/${id}/move`, { date: d, newDate: plusDays(d, 1), newStartMinute: 600 });
    expect((await t.visit("open", { token })).statusCode).toBe(404);
    expect((await t.visit("open", { token: "x".repeat(43) })).statusCode).toBe(404);
  });

  it("refuses a time that isn't open", async () => {
    const t = await setup();
    const clientId = (await t.req("POST", "/clients", { name: "Morgan Lee", email: t.client })).json().id;
    const d = plusDays(utcToday(), 3);
    const id = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, date: d, startMinute: 540, durationMinutes: 60 })).json().id;
    const other = (await t.req("POST", "/clients", { name: "Sam Park" })).json().id;
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: other, date: d, startMinute: 660, durationMinutes: 60 });
    const token = (await emailChangeLink(db, { businessId: t.businessId, appointmentId: id, visitDate: d, startMinute: 540, timezone: "UTC", publicUrl: PUBLIC }))!.split("#")[1]!;
    for (const startMinute of [660, 780, 540]) expect((await t.visit("move", { token, date: d, startMinute })).json().error).toBe("slot_taken");
    expect((await t.visit("open", { token })).statusCode).toBe(200); // nothing changed, the link still works
  });

  it("reminders carry the link while the visit is more than 24 hours away", async () => {
    const t = await setup();
    const clientId = (await t.req("POST", "/clients", { name: "Morgan Lee", email: t.client })).json().id;
    // Far ahead, with a pretend clock: the reminder run covers every business in the shared test
    // database, so its window must not reach other tests' visits.
    const d = plusDays(utcToday(), 40);
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, date: d, startMinute: 600, durationMinutes: 60 });
    await sendDueReminders(db, crypto, Date.parse(`${d}T10:00:00Z`) - 60 * 3_600_000, { publicUrl: PUBLIC, businessId: t.businessId });
    const reminder = mailTo(t.client)!;
    expect(body(reminder.raw)).toContain("reminder of your appointment");
    expect(tokenIn(reminder.raw)).not.toBeNull();
  });
});
