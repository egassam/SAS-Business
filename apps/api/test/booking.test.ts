import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db } = await setupApp());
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
let n = 0;

async function setup(enable = true) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  const hidden = (await req("POST", "/services", { name: "Couples massage", durationMinutes: 90 })).json().id;
  // Every day 9:00-12:00.
  await req("PUT", `/staff/${ownerId}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
  const slug = `healing-hands-${++n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: enable, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 15, bookableServiceIds: [svc] });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  const pub = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/book/${slug}${url}`, headers: method === "GET" ? {} : H, ...(payload ? { payload } : {}) });
  return { cookie, businessId, base, ownerId, req, svc, hidden, slug, pub };
}

/** The calendar file attached to an email, decoded (or null). */
function icsIn(raw: string): string | null {
  const at = raw.search(/Content-Type: text\/calendar/i);
  if (at < 0) return null;
  const part = raw.slice(at);
  const start = part.search(/\r?\n\r?\n/);
  const rest = part.slice(start).trimStart();
  const end = rest.search(/\r?\n--/);
  const data = rest.slice(0, end < 0 ? undefined : end);
  return /Content-Transfer-Encoding: base64/i.test(part.slice(0, start)) ? Buffer.from(data.replace(/\s+/g, ""), "base64").toString("utf8") : data.replace(/=\r?\n/g, "");
}

const day = () => plusDays(utcToday(), 7);
const person = { agreePolicy: true, name: "Jamie Rivera", email: "Jamie@Example.com", phone: "(555) 010-1234" };

describe("online booking", () => {
  it("shows the business and only bookable services", async () => {
    const t = await setup();
    const page = (await t.pub("GET", "")).json();
    expect(page).toMatchObject({ name: "Healing Hands", phone: "(555) 010-0000", daysAhead: 30 });
    expect(page.services.map((s: { name: string }) => s.name)).toEqual(["60-minute massage"]);
    expect(page.staff).toHaveLength(1);
  });

  it("offers open times, books one, creates the client and emails a confirmation", async () => {
    const t = await setup();
    const slots = (await t.pub("GET", `/slots?serviceId=${t.svc}&date=${day()}`)).json().times;
    expect(slots).toEqual([540, 615]); // back to back: 9:00, then 10:15 after the 15-minute buffer; 11:30 would end after noon
    const before = inbox.length;
    expect((await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 600, ...person })).statusCode).toBe(409); // 10:00 isn't offered
    const res = await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 615, ...person });
    expect(res.statusCode).toBe(201);
    expect(res.json().emailed).toBe(true);
    expect(inbox.length).toBe(before + 2);
    expect(inbox.at(-1)!.to).toBe("jamie@example.com");
    expect(inbox.at(-1)!.raw).toContain("Your appointment is booked");
    // The business hears about it too: the date, time and who it's with, never the client's name.
    const notice = inbox.at(-2)!;
    expect(notice.to).toBe("owner@example.com");
    expect(notice.raw).toContain("New online booking for");
    expect(notice.raw).not.toContain("Jamie");
    // The time (and the 15-minute buffer around it) is gone now.
    const after = (await t.pub("GET", `/slots?serviceId=${t.svc}&date=${day()}`)).json().times;
    expect(after).toEqual([540]); // 9:00 to 10:00 still fits before the buffer at 10:00
    const clients = (await t.req("GET", "/clients")).json().clients;
    expect(clients).toEqual([expect.objectContaining({ name: "Jamie Rivera", email: "jamie@example.com" })]);
    const visits = (await t.req("GET", `/appointments?from=${day()}&to=${day()}`)).json().visits;
    expect(visits[0]).toMatchObject({ startMinute: 615, clientName: "Jamie Rivera", serviceName: "60-minute massage" });
  });

  it("answers with what the booked screen shows, and the confirmation carries a calendar file without the service", async () => {
    const t = await setup();
    await t.req("PUT", "/page", { enabled: true, slug: `${t.slug}-page`, tagline: "", about: "", address: "12 Elm St, Springfield, IL", phone: "", email: "", website: "", instagram: "", facebook: "", tiktok: "", reviewUrl: "", hoursText: "", showPrices: true, serviceIds: [] });
    expect((await t.pub("GET", "")).json().address).toBe("12 Elm St, Springfield, IL");
    const before = inbox.length;
    const res = await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person });
    expect(res.statusCode).toBe(201);
    const r = res.json();
    const visit = (await db.query("SELECT id FROM appointments WHERE business_id = $1", [t.businessId])).rows[0].id as string;
    expect(r).toMatchObject({ status: "booked", ok: true, date: day(), startMinute: 540, emailed: true, calendar: { uid: `${visit}-${day()}@nosasbusiness`, timezone: "UTC", durationMinutes: 60 } });
    expect(typeof r.staffName).toBe("string");
    expect(r.formsLink).toBeNull(); // no address clients can open yet, so no forms link anywhere
    expect(JSON.stringify(r)).not.toContain("Jamie");
    const mail = inbox.slice(before).find((m) => m.to === "jamie@example.com")!;
    const ics = icsIn(mail.raw)!;
    expect(ics).toContain(`UID:${visit}-${day()}@nosasbusiness`);
    expect(ics).toContain(`DTSTART:${day().replace(/-/g, "")}T090000Z`);
    expect(ics).toContain("at Healing Hands");
    expect(ics).toContain("LOCATION:12 Elm St\\, Springfield\\, IL");
    expect(ics.replace(/\r\n /g, "")).toContain("call (555) 010-0000.");
    expect(ics).not.toMatch(/massage|Jamie|http/i); // no service, no name, no change link
    // The business's own notice has no calendar file.
    expect(icsIn(inbox.slice(before).find((m) => m.to === "owner@example.com")!.raw)).toBeNull();
  });

  it("shows the cancellation policy everywhere, and books only when the client agrees to it", async () => {
    const t = await setup();
    await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", lateCancelFeeCents: 2500, noShowFeeCents: 5000, lateCancelHours: 48, cancelPolicyNote: "Emergencies are always excused." });
    const page = (await t.pub("GET", "")).json();
    expect(page.cancelPolicy).toEqual([
      "Please give more than 48 hours' notice to cancel or change your appointment.",
      "Cancelling with 48 hours' notice or less has a $25.00 fee.",
      "Missing your appointment without notice has a $50.00 fee.",
      "An unpaid cancellation or no-show charge must be paid before you can book again.",
      "You can cancel or change online, with the link in your confirmation email, until 24 hours before your appointment. After that, you must contact us.",
      "Emergencies are always excused.",
    ]);
    expect((await t.req("GET", "/pos/settings")).json().cancelPolicyNote).toBe("Emergencies are always excused.");
    // The business's own website reads the same policy from another address.
    const site = await t.pub("GET", "/policy");
    expect(site.headers["access-control-allow-origin"]).toBe("*");
    expect(site.json()).toEqual({ business: "Healing Hands", lines: page.cancelPolicy });
    // Without agreeing, nothing is booked.
    const { agreePolicy: _, ...noAgree } = person;
    const refused = await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...noAgree });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toContain("cancellation policy");
    expect((await t.req("GET", "/clients")).json().clients).toHaveLength(0);
    // Agreeing books it; the confirmation email carries the policy, and the agreement is kept (ids only).
    const before = inbox.length;
    expect((await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person })).statusCode).toBe(201);
    expect(inbox.length).toBe(before + 2);
    expect(inbox.at(-1)!.raw).toContain("Cancellation policy");
    const agreed = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'booking.policy_agreed'", [t.businessId]);
    expect(agreed.rowCount).toBe(1);
    expect(JSON.stringify(agreed.rows[0].metadata)).not.toContain("Jamie");
  });

  it("doesn't book while the client owes a charge; the page says it wasn't booked and the client on file is emailed", async () => {
    const t = await setup();
    const client = (await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com", phone: "(555) 010-1234" })).json().id as string;
    const appt = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: day(), startMinute: 540, durationMinutes: 60, recurrence: null })).json().id;
    await t.req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", lateCancelFeeCents: 2500 });
    await t.req("POST", `/appointments/${appt}/cancel`, { date: day(), late: true });
    const before = inbox.length;
    // Someone types Jamie's phone with another address: the page says it couldn't be booked, without the reason.
    const refused = await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person, email: "stranger@example.com" });
    const booked = await t.pub("POST", "", { serviceId: t.svc, date: plusDays(utcToday(), 9), startMinute: 540, ...person, name: "Sam Lee", email: "sam@example.com", phone: "(555) 010-9999" });
    expect(refused.statusCode).toBe(200);
    expect(booked.statusCode).toBe(201);
    expect(refused.json()).toEqual({ status: "not_booked", ok: false });
    // No visit was made for Jamie; the email went to Jamie's address on file only, with no amount.
    const visits = await db.query("SELECT count(*)::int AS n FROM appointments WHERE business_id = $1 AND client_id = $2", [t.businessId, client]);
    expect(visits.rows[0].n).toBe(1);
    const sent = inbox.slice(before);
    expect(sent.some((m) => m.to.includes("stranger@example.com"))).toBe(false);
    const notice = sent.find((m) => m.to === "jamie@example.com");
    const body = (notice?.raw ?? "").replace(/=\r?\n/g, "");
    expect(body).toContain("unpaid cancellation or no-show charge");
    expect(body).not.toContain("$");
    expect(body).not.toContain("Jamie");
    const log = await db.query("SELECT status FROM email_log WHERE business_id = $1 AND kind = 'booking_refused'", [t.businessId]);
    expect(log.rows).toEqual([{ status: "sent" }]);
  });

  it("matches a returning client by email instead of adding them twice", async () => {
    const t = await setup();
    await t.req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" });
    await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person });
    expect((await t.req("GET", "/clients")).json().clients).toHaveLength(1);
  });

  it("a phone-only match never gets the typed email or that record's forms link", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/clients", { name: "Jamie Rivera", phone: "(555) 010-1234" })).json().id;
    // Someone else types Jamie's number with their own address.
    expect((await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, agreePolicy: true, name: "Not Jamie", email: "other@example.com", phone: "555-010-1234" })).statusCode).toBe(201);
    const clients = (await t.req("GET", "/clients")).json().clients;
    expect(clients).toHaveLength(1);
    expect((await t.req("GET", `/clients/${id}`)).json().email).toBeFalsy();
    // Seven matching digits are not a match.
    expect((await t.pub("POST", "", { serviceId: t.svc, date: plusDays(utcToday(), 9), startMinute: 540, agreePolicy: true, name: "Sam Lee", email: "sam@example.com", phone: "010-1234" })).statusCode).toBe(201);
    expect((await t.req("GET", "/clients")).json().clients).toHaveLength(2);
  });

  it("refuses a time that was just taken, including by a never-ending series", async () => {
    const t = await setup();
    const client = (await t.req("POST", "/clients", { name: "Morgan Lee" })).json().id;
    const d = plusDays(utcToday(), 14);
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: client, date: utcToday(), startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [weekday(d)], end: { type: "never" } }, allowOutsideHours: true });
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${d}`)).json().times).not.toContain(600);
    const res = await t.pub("POST", "", { serviceId: t.svc, date: d, startMinute: 600, ...person });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("slot_taken");
  });

  it("refuses services that are not bookable, dates too far ahead, robots, and closed pages", async () => {
    const t = await setup();
    expect((await t.pub("GET", `/slots?serviceId=${t.hidden}&date=${day()}`)).statusCode).toBe(404);
    expect((await t.pub("GET", `/slots?serviceId=${t.svc}&date=${plusDays(utcToday(), 45)}`)).json().times).toEqual([]);
    expect((await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person, website: "http://spam" })).statusCode).toBe(400);
    const closed = await setup(false);
    expect((await closed.pub("GET", "")).statusCode).toBe(404);
  });

  it("keeps booking page names unique", async () => {
    const a = await setup();
    const b = await setup();
    const res = await b.req("PUT", "/booking/settings", { enabled: true, slug: a.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 15 });
    expect(res.statusCode).toBe(409);
  });

  it("records online bookings in the audit log without names", async () => {
    const t = await setup();
    await t.pub("POST", "", { serviceId: t.svc, date: day(), startMinute: 540, ...person });
    const rows = (await db.query("SELECT action, actor_user_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'appointment.create'", [t.businessId])).rows;
    expect(rows[0]).toMatchObject({ actor_user_id: null, metadata: expect.objectContaining({ source: "online" }) });
    expect(JSON.stringify(rows)).not.toContain("Jamie");
  });
});

describe("soonest openings and choosing who (owner, 2026-12-20)", () => {
  /** A second person who offers the same services, working 13:00-15:00 every day. */
  async function addPerson(t: Awaited<ReturnType<typeof setup>>) {
    const email = `pat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
    const token = (await t.req("POST", "/team/invites", { email, role: "staff", specialty: "hair_stylist" })).json().token;
    const reg = await app.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "Pat Stylist", email, password: "correct horse battery" } });
    const cookie = String(reg.headers["set-cookie"]).split(";")[0]!;
    await app.inject({ method: "POST", url: "/api/team/invite/accept", headers: { ...H, cookie }, payload: { token } });
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
    expect((await t.req("PUT", `/staff/${id}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 780, endMinute: 900 })) })).statusCode).toBeLessThan(300);
    return id;
  }

  it("lists the next 5 open times across days, and follows the person chosen", async () => {
    const t = await setup();
    // Tomorrow is fully booked for the owner; openings start the day after.
    const tomorrow = plusDays(utcToday(), 1);
    for (const m of [540, 615]) expect((await t.pub("POST", "", { serviceId: t.svc, date: tomorrow, startMinute: m, ...person, email: `c${m}@example.com` })).statusCode).toBe(201);
    const page = (await t.pub("GET", "")).json();
    expect(page.services[0].staffIds).toEqual([t.ownerId]);
    const soon = (await t.pub("GET", `/soonest?serviceId=${t.svc}`)).json().openings as Array<{ date: string; startMinute: number }>;
    expect(soon).toHaveLength(5);
    // Today's times may already have passed, so look from tomorrow on.
    const fromTomorrow = soon.filter((o) => o.date >= tomorrow);
    expect(fromTomorrow[0]).toEqual({ date: plusDays(utcToday(), 2), startMinute: 540 });
    expect(soon.every((o, i) => i === 0 || o.date > soon[i - 1]!.date || (o.date === soon[i - 1]!.date && o.startMinute > soon[i - 1]!.startMinute))).toBe(true);

    const pat = await addPerson(t);
    const page2 = (await t.pub("GET", "")).json();
    expect(page2.services[0].staffIds.sort()).toEqual([t.ownerId, pat].sort());
    const patSoon = (await t.pub("GET", `/soonest?serviceId=${t.svc}&staffId=${pat}`)).json().openings as Array<{ date: string; startMinute: number }>;
    expect(patSoon.filter((o) => o.date >= tomorrow).every((o) => o.startMinute >= 780)).toBe(true);
    // Booking one of Pat's times with Pat chosen books Pat.
    const pick = patSoon.find((o) => o.date >= tomorrow)!;
    expect((await t.pub("POST", "", { serviceId: t.svc, date: pick.date, startMinute: pick.startMinute, staffId: pat, ...person })).statusCode).toBe(201);
    const booked = (await db.query("SELECT staff_user_id FROM appointments WHERE business_id = $1 AND start_date = $2 AND start_minute = $3", [t.businessId, pick.date, pick.startMinute])).rows;
    expect(booked).toEqual([{ staff_user_id: pat }]);
    // The owner's morning time with Pat chosen is refused.
    expect((await t.pub("POST", "", { serviceId: t.svc, date: plusDays(utcToday(), 3), startMinute: 540, staffId: pat, ...person, email: "x@example.com" })).statusCode).toBe(409);
  });

  it("returns none when nothing is open, and refuses services that aren't bookable", async () => {
    const t = await setup();
    await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: [] });
    expect((await t.pub("GET", `/soonest?serviceId=${t.svc}`)).json().openings).toEqual([]);
    expect((await t.pub("GET", `/soonest?serviceId=${t.hidden}`)).statusCode).toBe(404);
  });
});

describe("the booking page's spam limit", () => {
  it("refuses too many bookings from one address, in plain words", async () => {
    const limited = await setupApp({ BOOKING_RATE_LIMIT_PER_MINUTE: "1" });
    try {
      const send = () => limited.app.inject({ method: "POST", url: "/api/book/no-such-page", headers: H, payload: {} });
      expect((await send()).statusCode).not.toBe(429);
      const second = await send();
      expect(second.statusCode).toBe(429);
      expect(second.json().message).toBe("Too many tries. Please wait a minute and try again.");
    } finally {
      await limited.app.close();
      await limited.db.end();
    }
  });
});
