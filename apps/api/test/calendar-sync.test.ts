import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { calendarFetcher, refreshDueCalendars } from "../src/calendar-refresh.js";
import type { FieldCrypto } from "../src/crypto.js";
import { logSafeUrl } from "../src/log-url.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: "https://app.example.com" }));
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plus = (n: number) => new Date(Date.parse(`${utcToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const compact = (d: string) => d.replace(/-/g, "");

async function setup() {
  const { cookie } = await signUp(app);
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3, now())", [businessId, id, role]);
    return { cookie: u.cookie, id };
  };
  await req("PUT", `/staff/${me}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1020 })) });
  const svc = (await req("POST", "/services", { name: "Swedish Massage", durationMinutes: 60 })).json().id;
  const client = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
  return { businessId, me, req, member, cookie, svc, client };
}

const feedPath = (url: string) => new URL(url).pathname;

describe("calendar sync", () => {
  it("a subscribe address: only 'Appointment' unless the owner confirms a BAA; a new address stops the old", async () => {
    const t = await setup();
    const appt = await t.req("POST", "/appointments", { staffUserId: t.me, clientId: t.client, serviceId: t.svc, date: plus(2), startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [new Date(`${plus(2)}T00:00:00Z`).getUTCDay()], end: { type: "never" } } });
    expect(appt.statusCode).toBe(201);
    const made = await t.req("POST", "/calendar-sync/feeds", { scope: "mine" });
    expect(made.statusCode).toBe(201);
    const { url } = made.json();
    expect(url).toMatch(/^https:\/\/app\.example\.com\/api\/cal\/[A-Za-z0-9_-]+\.ics$/);
    const feed = await app.inject({ method: "GET", url: feedPath(url) });
    expect(feed.statusCode).toBe(200);
    expect(feed.headers["content-type"]).toContain("text/calendar");
    expect(feed.body).toContain(`DTSTART:${compact(plus(2))}T100000Z`);
    expect(feed.body).toContain("SUMMARY:Appointment\r\n");
    expect(feed.body).not.toContain("Jamie");
    expect(feed.body).not.toContain("Swedish");
    // Weekly, for a year ahead.
    expect(feed.body.split("BEGIN:VEVENT").length - 1).toBeGreaterThanOrEqual(52);
    // The token never reaches the server log.
    expect(logSafeUrl(feedPath(url))).toBe("/api/cal/[hidden]");
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'calendar_feed.read' AND business_id = $1", [t.businessId])).rows;
    expect(audit[0].metadata).toMatchObject({ detail: "none" });
    expect(JSON.stringify(audit)).not.toContain("Jamie");

    // Client details only with the owner's BAA confirmation.
    const feedId = (await t.req("GET", "/calendar-sync")).json().feeds[0].id;
    expect((await t.req("PUT", `/calendar-sync/feeds/${feedId}`, { detail: "initials" })).json().error).toBe("baa_required");
    expect((await t.req("PUT", `/calendar-sync/feeds/${feedId}`, { detail: "initials", baaConfirmed: true })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: feedPath(url) })).body).toContain("SUMMARY:Appointment – J.R.");
    await t.req("PUT", `/calendar-sync/feeds/${feedId}`, { detail: "full", baaConfirmed: true });
    expect((await app.inject({ method: "GET", url: feedPath(url) })).body).toContain("SUMMARY:Jamie Rivera – Swedish Massage");

    // A new address: the old one stops working.
    const again = (await t.req("POST", "/calendar-sync/feeds", { scope: "mine" })).json().url;
    expect((await app.inject({ method: "GET", url: feedPath(url) })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: feedPath(again) })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/cal/not-a-real-token-at-all-000000.ics" })).statusCode).toBe(404);
  });

  it("who gets what: the front desk gets the whole business as 'Appointment with <name>'; staff only their own; leaving stops it", async () => {
    const t = await setup();
    await t.req("POST", "/appointments", { staffUserId: t.me, clientId: t.client, serviceId: t.svc, date: plus(3), startMinute: 600, durationMinutes: 60, recurrence: null });
    const desk = await t.member("front_desk");
    const staff = await t.member("staff");
    expect((await t.req("POST", "/calendar-sync/feeds", { scope: "business" }, staff.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", "/calendar-sync/feeds", { scope: "mine", detail: "full", baaConfirmed: true }, staff.cookie)).statusCode).toBe(403);
    const staffFeed = (await t.req("POST", "/calendar-sync/feeds", { scope: "mine" }, staff.cookie)).json().url;
    expect((await app.inject({ method: "GET", url: feedPath(staffFeed) })).body).not.toContain("BEGIN:VEVENT");
    const deskFeed = (await t.req("POST", "/calendar-sync/feeds", { scope: "business" }, desk.cookie)).json().url;
    const body = (await app.inject({ method: "GET", url: feedPath(deskFeed) })).body;
    expect(body).toMatch(/SUMMARY:Appointment with \S+/);
    expect(body).not.toContain("Jamie");
    await db.query("DELETE FROM memberships WHERE business_id = $1 AND user_id = $2", [t.businessId, desk.id]);
    expect((await app.inject({ method: "GET", url: feedPath(deskFeed) })).statusCode).toBe(404);
  });

  it("busy times in: they block online-style checks and warn staff, and only their person sees the title", async () => {
    const t = await setup();
    const d = compact(plus(4));
    let ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:x1", "SUMMARY:Kid's soccer", `DTSTART:${d}T140000Z`, `DTEND:${d}T153000Z`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const asked: string[] = [];
    calendarFetcher.get = async (url) => {
      asked.push(url);
      return ics;
    };
    expect((await t.req("POST", "/calendar-sync/links", { url: "https://example.com/cal.ics" })).statusCode).toBe(400);
    const link = await t.req("POST", "/calendar-sync/links", { url: "webcal://calendar.google.com/calendar/ical/x/private-abc/basic.ics" });
    expect(link.statusCode).toBe(201);
    expect(link.json()).toMatchObject({ label: "Google Calendar", busyCount: 1 });
    expect(asked).toEqual(["https://calendar.google.com/calendar/ical/x/private-abc/basic.ics"]);
    // The address is stored encrypted.
    const stored = (await db.query("SELECT url_enc FROM calendar_links WHERE business_id = $1", [t.businessId])).rows[0].url_enc as string;
    expect(stored).not.toContain("private-abc");
    expect(crypto.decrypt(stored)).toContain("private-abc");

    // Staff booking over it is warned, and can book anyway.
    const over = await t.req("POST", "/appointments", { staffUserId: t.me, clientId: t.client, date: plus(4), startMinute: 870, durationMinutes: 60, recurrence: null });
    expect(over.statusCode).toBe(409);
    expect(over.json().error).toBe("busy_personal");
    expect((await t.req("POST", "/appointments", { staffUserId: t.me, clientId: t.client, date: plus(4), startMinute: 870, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).statusCode).toBe(201);

    // Online booking never offers it.
    const slug = `cal-sync-${Date.now() % 1_000_000}`;
    expect((await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [t.svc] })).statusCode).toBe(200);
    const times = (await app.inject({ method: "GET", url: `/api/book/${slug}/slots?serviceId=${t.svc}&date=${plus(4)}` })).json().times as number[];
    expect(times).not.toContain(840);
    expect(times).not.toContain(900);
    expect(times).toContain(930);

    // The schedule shows it: its title to its person only.
    const desk = await t.member("front_desk");
    const mine = (await t.req("GET", `/appointments?from=${plus(4)}&to=${plus(4)}`)).json().busyTimes;
    expect(mine).toEqual([expect.objectContaining({ userId: t.me, startMinute: 840, durationMinutes: 90, title: "Kid's soccer" })]);
    const theirs = (await t.req("GET", `/appointments?from=${plus(4)}&to=${plus(4)}`, undefined, desk.cookie)).json().busyTimes;
    expect(theirs).toEqual([expect.objectContaining({ title: null })]);

    // The calendar changes: the next read replaces the busy times; a broken address keeps the last good ones.
    ics = ics.replace("T140000Z", "T090000Z").replace("T153000Z", "T100000Z");
    await db.query("UPDATE calendar_links SET checked_at = now() - interval '1 hour' WHERE business_id = $1", [t.businessId]);
    await refreshDueCalendars(db, crypto);
    expect((await t.req("GET", `/appointments?from=${plus(4)}&to=${plus(4)}`)).json().busyTimes[0].startMinute).toBe(540);
    calendarFetcher.get = async () => "<html>not found</html>";
    const linkId = (await t.req("GET", "/calendar-sync")).json().links[0].id;
    expect((await t.req("POST", `/calendar-sync/links/${linkId}/refresh`)).json()).toMatchObject({ ok: false });
    expect((await t.req("GET", "/calendar-sync")).json().links[0].error).toMatch(/isn't a calendar/);
    expect((await t.req("GET", `/appointments?from=${plus(4)}&to=${plus(4)}`)).json().busyTimes).toHaveLength(1);
    // Removing the calendar removes its busy times.
    expect((await t.req("DELETE", `/calendar-sync/links/${linkId}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/appointments?from=${plus(4)}&to=${plus(4)}`)).json().busyTimes).toEqual([]);
  });
});
