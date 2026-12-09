import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { grantProvider } from "../src/client-access.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
let n = 0;

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  // A second therapist, so two visits can be at the same time.
  const other = await signUp(app);
  const otherId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: other.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [businessId, otherId]);
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id as string;
  const client = async (name: string) => {
    const id = (await req("POST", "/clients", { name })).json().id as string;
    await grantProvider(db, businessId, id, otherId, "created", ownerId);
    return id;
  };
  const book = (staffUserId: string, clientId: string, date: string, startMinute: number, extra: object = {}) =>
    req("POST", "/appointments", { staffUserId, clientId, serviceId: svc, date, startMinute, durationMinutes: 60, allowOutsideHours: true, ...extra });
  return { businessId, req, ownerId, otherId, otherCookie: other.cookie, svc, client, book };
}

describe("rooms", () => {
  it("puts each visit in a free room, refuses a time when every room is taken, and checks a chosen room", async () => {
    const t = await setup();
    const day = plusDays(utcToday(), 10);
    const [a, b, c] = [await t.client("Avery Stone"), await t.client("Blair Kim"), await t.client("Casey Fox")];
    // Without rooms, nothing changes.
    expect((await t.book(t.ownerId, a, plusDays(day, 1), 600)).statusCode).toBe(201);

    expect((await t.req("POST", "/rooms", { name: " " })).statusCode).toBe(400);
    const r1 = (await t.req("POST", "/rooms", { name: "Room 1" })).json().id as string;
    expect((await t.req("POST", "/rooms", { name: "room 1" })).statusCode).toBe(409);
    expect((await t.book(t.ownerId, a, day, 600)).statusCode).toBe(201);
    // Same time, another therapist: the only room is taken.
    const full = await t.book(t.otherId, b, day, 630);
    expect(full.statusCode).toBe(409);
    expect(full.json().message).toBe(`No room is free at that time on ${day}. Choose another time.`);

    const r2 = (await t.req("POST", "/rooms", { name: "Room 2" })).json().id as string;
    expect((await t.book(t.otherId, b, day, 630)).statusCode).toBe(201);
    // A chosen room is checked, never swapped for another.
    const taken = await t.book(t.otherId, c, day, 540, { roomId: r1, durationMinutes: 90 }); // 9:00–10:30 overlaps Avery in Room 1
    expect(taken.statusCode).toBe(409);
    expect(taken.json().message).toBe(`Room 1 is already booked at that time on ${day}. Choose another room or time.`);
    expect((await t.book(t.ownerId, c, day, 720, { roomId: r2 })).statusCode).toBe(201);

    const visits = (await t.req("GET", `/appointments?from=${day}&to=${day}`)).json().visits as Array<{ appointmentId: string; clientName: string; roomName: string | null; roomId: string | null }>;
    expect(visits.map((v) => [v.clientName, v.roomName])).toEqual([
      ["Avery Stone", "Room 1"],
      ["Blair Kim", "Room 2"],
      ["Casey Fox", "Room 2"],
    ]);
    expect(visits[0]!.roomId).toBe(r1);

    // Change a visit's room: checked the same way.
    const avery = visits[0]!.appointmentId;
    expect((await t.req("PUT", `/appointments/${avery}/room`, { roomId: r2 })).statusCode).toBe(409); // Blair is in Room 2 from 10:30
    // Move Avery to 9:00: the same room if free.
    const moved = await t.req("POST", `/appointments/${avery}/move`, { date: day, newDate: day, newStartMinute: 540 });
    expect(moved.statusCode).toBe(201);
    expect((await t.req("PUT", `/appointments/${moved.json().id}/room`, { roomId: r2 })).json()).toEqual({ roomId: r2, roomName: "Room 2" });

    const audit = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'room.%' OR (business_id = $1 AND action = 'appointment.room') ORDER BY occurred_at", [t.businessId])).rows;
    expect(audit.map((r) => r.action)).toEqual(["room.create", "room.create", "appointment.room"]);
  });

  it("keeps a repeating series in one room on every date, and uses another when that one is busy", async () => {
    const t = await setup();
    const day = plusDays(utcToday(), 14);
    const [a, b] = [await t.client("Avery Stone"), await t.client("Blair Kim")];
    const r1 = (await t.req("POST", "/rooms", { name: "Room 1" })).json().id as string;
    const r2 = (await t.req("POST", "/rooms", { name: "Room 2" })).json().id as string;
    // A one-time visit in Room 1, three weeks out.
    expect((await t.book(t.otherId, b, plusDays(day, 21), 600, { roomId: r1 })).statusCode).toBe(201);
    // A weekly series at the same time can't have Room 1 every week, so it gets Room 2.
    const weekly = { freq: "weekly", interval: 1, weekdays: [new Date(`${day}T00:00:00Z`).getUTCDay()], end: { type: "never" } };
    expect((await t.book(t.ownerId, a, day, 600, { recurrence: weekly })).statusCode).toBe(201);
    const v = (await t.req("GET", `/appointments?from=${day}&to=${plusDays(day, 28)}`)).json().visits as Array<{ clientName: string; roomId: string; date: string }>;
    expect(v.filter((x) => x.clientName === "Avery Stone").every((x) => x.roomId === r2)).toBe(true);
    expect(v.filter((x) => x.clientName === "Avery Stone")).toHaveLength(5);
  });

  it("skips services that don't use a room, limits others to certain rooms, and closes rooms", async () => {
    const t = await setup();
    const day = plusDays(utcToday(), 5);
    const [a, b] = [await t.client("Avery Stone"), await t.client("Blair Kim")];
    const r1 = (await t.req("POST", "/rooms", { name: "Room 1" })).json().id as string;
    const couples = (await t.req("POST", "/rooms", { name: "Couples room" })).json().id as string;
    const mobile = (await t.req("POST", "/services", { name: "Mobile massage", durationMinutes: 60 })).json().id as string;
    expect((await t.req("PUT", `/services/${mobile}/rooms`, { usesRoom: false })).statusCode).toBe(200);
    // The regular massage uses Room 1 only.
    expect((await t.req("PUT", `/services/${t.svc}/rooms`, { usesRoom: true, roomIds: [r1] })).statusCode).toBe(200);
    const svcs = (await t.req("GET", "/services")).json().services as Array<{ id: string; usesRoom: boolean; roomIds: string[] }>;
    expect(svcs.find((s) => s.id === t.svc)).toMatchObject({ usesRoom: true, roomIds: [r1] });

    expect((await t.book(t.ownerId, a, day, 600)).statusCode).toBe(201);
    // The couples room is free, but this service can't use it.
    expect((await t.book(t.otherId, b, day, 600)).statusCode).toBe(409);
    expect((await t.book(t.otherId, b, day, 600, { roomId: couples })).json().message).toBe("This service can't use that room. Choose another room.");
    // A mobile massage needs no room.
    const m = await t.req("POST", "/appointments", { staffUserId: t.otherId, clientId: b, serviceId: mobile, date: day, startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    expect(m.statusCode).toBe(201);

    // A closed room takes no new visits.
    expect((await t.req("PUT", `/rooms/${r1}`, { name: "Room 1", active: false })).statusCode).toBe(200);
    expect((await t.book(t.ownerId, a, plusDays(day, 1), 600)).json().message).toBe("None of the rooms this service uses are open. Check the Rooms page.");
    const rooms = (await t.req("GET", "/rooms")).json().rooms;
    expect(rooms).toEqual([
      { id: couples, name: "Couples room", active: true },
      { id: r1, name: "Room 1", active: false },
    ]);
    // Only the owner (and admins) manage rooms.
    const staffReq = (await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/rooms`, headers: { ...H, cookie: t.otherCookie }, payload: { name: "Room 3" } })).statusCode;
    expect(staffReq).toBe(403);
  });

  it("offers online only the times when a room is free too", async () => {
    const t = await setup();
    const day = plusDays(utcToday(), 7);
    const a = await t.client("Avery Stone");
    // Both therapists work 9:00–12:00 every day.
    const hours = { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) };
    await t.req("PUT", `/staff/${t.ownerId}/hours`, hours);
    await t.req("PUT", `/staff/${t.otherId}/hours`, hours);
    const slug = `rooms-${++n}-${Date.now() % 100000}`;
    expect((await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [t.svc] })).statusCode).toBe(200);
    await t.req("POST", "/rooms", { name: "Room 1" });
    // The owner has a visit 10:00–11:00 in the only room; the other therapist is free then, but the room isn't.
    expect((await t.book(t.ownerId, a, day, 600)).statusCode).toBe(201);
    const slots = (await app.inject({ method: "GET", url: `/api/book/${slug}/slots?serviceId=${t.svc}&date=${day}` })).json().times as number[];
    expect(slots).toEqual([540, 660]);
    // Booking 10:00 anyway is refused as taken.
    const res = await app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { agreePolicy: true, serviceId: t.svc, date: day, startMinute: 600, name: "Sam Lee", email: "sam@example.com", phone: "(555) 010-2222" } });
    expect(res.statusCode).toBe(409);
    const ok = await app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { agreePolicy: true, serviceId: t.svc, date: day, startMinute: 660, name: "Sam Lee", email: "sam@example.com", phone: "(555) 010-2222" } });
    expect(ok.statusCode).toBe(201);
    const v = (await t.req("GET", `/appointments?from=${day}&to=${day}`)).json().visits as Array<{ startMinute: number; roomName: string }>;
    expect(v.map((x) => [x.startMinute, x.roomName])).toEqual([
      [600, "Room 1"],
      [660, "Room 1"],
    ]);
  });
});
