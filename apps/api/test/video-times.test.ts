import type { FastifyInstance } from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fromDay, toDay, weekdayOf } from "@sas/core";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
const dir = mkdtempSync(path.join(tmpdir(), "sas-video-times-"));
beforeAll(async () => {
  ({ app, db } = await setupApp({ RATE_LIMIT_PER_MINUTE: "2000", VIDEO_DIR: dir }));
});
afterAll(async () => {
  await app.close();
  await db.end();
  rmSync(dir, { recursive: true, force: true });
});

const plus = (n: number) => fromDay(toDay(new Date().toISOString().slice(0, 10)) + n);

async function setup() {
  const owner = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = owner.cookie) => app.inject({ method, url: `/api/businesses/${id}${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
  const idOf = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const staff = async (role: string) => {
    const u = await signUp(app);
    const userId = await idOf(u.cookie);
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [id, userId, role]);
    return { cookie: u.cookie, userId };
  };
  const client = async (name: string) => (await call("POST", "/clients", { name })).json().id as string;
  return { id, me: await idOf(owner.cookie), call, staff, client };
}

describe("time to answer videos", () => {
  it("shows on the schedule every week, warns staff, is never offered online, and goes when removed or workouts are off", async () => {
    const t = await setup();
    await t.call("PUT", "/fitness", { on: true });
    const times = `/staff/${t.me}/video-times`;
    const added = await t.call("POST", times, { weekday: weekdayOf(toDay(plus(4))), startMinute: 840, durationMinutes: 60 });
    expect(added.statusCode, added.body).toBe(201);
    expect((await t.call("POST", times, { weekday: weekdayOf(toDay(plus(4))), startMinute: 870, durationMinutes: 30 })).json().error).toBe("overlap");
    expect((await t.call("POST", times, { weekday: 1, startMinute: 1430, durationMinutes: 30 })).statusCode).toBe(400);

    const shown = async () => (await t.call("GET", `/appointments?from=${plus(1)}&to=${plus(14)}`)).json().videoTimes;
    expect(await shown()).toEqual([plus(4), plus(11)].map((date) => ({ id: added.json().id, userId: t.me, date, startMinute: 840, durationMinutes: 60 })));

    // Booking over it is warned, also for a repeating visit that only reaches it later, and can be done anyway.
    const client = await t.client("Jamie Rivera");
    const visit = { staffUserId: t.me, clientId: client, date: plus(4), startMinute: 870, durationMinutes: 60, recurrence: null };
    const over = await t.call("POST", "/appointments", visit);
    expect(over.statusCode).toBe(409);
    expect(over.json()).toMatchObject({ error: "busy_personal", message: expect.stringContaining("answer videos") });
    expect((await t.call("POST", "/appointments", { ...visit, date: plus(1), recurrence: { freq: "daily", interval: 1, end: { type: "never" } } })).json().error).toBe("busy_personal");
    expect((await t.call("POST", "/appointments", { ...visit, startMinute: 900 })).statusCode).toBe(201);
    expect((await t.call("POST", "/appointments", { ...visit, date: plus(11), allowOutsideHours: true })).statusCode).toBe(201);

    // Online booking never offers it.
    const svc = (await t.call("POST", "/services", { name: "Session", durationMinutes: 30, priceCents: 5000 })).json().id as string;
    await t.call("PUT", `/staff/${t.me}/hours`, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute: 540, endMinute: 1080 })) });
    const slug = `video-times-${Date.now() % 1_000_000}`;
    expect((await t.call("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [svc] })).statusCode).toBe(200);
    const slots = async () => (await app.inject({ method: "GET", url: `/api/book/${slug}/slots?serviceId=${svc}&date=${plus(4)}` })).json().times as number[];
    const open = await slots();
    expect(open).toContain(810);
    expect(open).not.toContain(840);
    expect(open).not.toContain(870);

    // Off with workouts, back with them, gone once removed.
    await t.call("PUT", "/fitness", { on: false });
    expect(await shown()).toEqual([]);
    expect(await slots()).toContain(840);
    await t.call("PUT", "/fitness", { on: true });
    expect(await shown()).toHaveLength(2);
    expect((await t.call("DELETE", `${times}/${added.json().id}`)).statusCode).toBe(200);
    expect((await t.call("DELETE", `${times}/${added.json().id}`)).statusCode).toBe(404);
    expect(await shown()).toEqual([]);
    const audit = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'staff.video_time%' ORDER BY action", [t.id])).rows.map((r) => r.action);
    expect(audit).toEqual(["staff.video_time_add", "staff.video_time_remove"]);
  });

  it("each person sets their own; the owner sets anyone's; not the front desk, not another business", async () => {
    const t = await setup();
    const ana = await t.staff("staff");
    const ben = await t.staff("staff");
    const desk = await t.staff("front_desk");
    const block = { weekday: 2, startMinute: 600, durationMinutes: 30 };
    const own = await t.call("POST", `/staff/${ana.userId}/video-times`, block, ana.cookie);
    expect(own.statusCode).toBe(201);
    expect((await t.call("POST", `/staff/${ana.userId}/video-times`, block, ben.cookie)).statusCode).toBe(403);
    expect((await t.call("GET", `/staff/${ana.userId}/video-times`, undefined, ben.cookie)).statusCode).toBe(403);
    expect((await t.call("DELETE", `/staff/${ben.userId}/video-times/${own.json().id}`, undefined, ben.cookie)).statusCode).toBe(404);
    expect((await t.call("POST", `/staff/${desk.userId}/video-times`, block, desk.cookie)).statusCode).toBe(403);
    expect((await t.call("POST", `/staff/${desk.userId}/video-times`, block)).statusCode).toBe(404);
    expect((await t.call("POST", `/staff/${ben.userId}/video-times`, block)).statusCode).toBe(201);
    const other = await setup();
    expect((await other.call("GET", `/staff/${ana.userId}/video-times`)).statusCode).toBe(404);
  });
});

describe("workouts from the schedule", () => {
  it("the Workouts button is only for the client's trainers and the owner, and the count is only a person's own videos", async () => {
    const t = await setup();
    const waiting = async (cookie?: string) => (await t.call("GET", "/fitness/waiting", undefined, cookie)).json();
    expect(await waiting()).toEqual({ on: false, videosOn: false, toAnswer: 0 });
    await t.call("PUT", "/fitness", { on: true });
    const ana = await t.staff("staff");
    const desk = await t.staff("front_desk");
    const [trained, plain] = [await t.client("Jamie Rivera"), await t.client("Robin Lee")];
    await db.query("UPDATE clients SET share_all = true WHERE business_id = $1", [t.id]);
    expect((await t.call("PUT", `/fitness/clients/${trained}/trainers`, { trainers: [t.me] })).statusCode).toBe(200);
    for (const [i, clientId] of [trained, plain].entries())
      expect((await t.call("POST", "/appointments", { staffUserId: ana.userId, clientId, date: plus(2), startMinute: 600 + i * 60, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).statusCode).toBe(201);
    const buttons = async (cookie?: string) => (await t.call("GET", `/appointments?from=${plus(2)}&to=${plus(2)}`, undefined, cookie)).json().visits.map((v: { workouts: boolean }) => v.workouts);
    expect(await buttons()).toEqual([true, false]);
    expect(await buttons(ana.cookie)).toEqual([false, false]); // their visit, but not their trainee
    await t.call("PUT", `/fitness/clients/${trained}/trainers`, { trainers: [t.me, ana.userId] });
    expect(await buttons(ana.cookie)).toEqual([true, false]);
    expect(await buttons(desk.cookie)).toEqual([false, false]);

    // A video for Ana counts for Ana alone; the front desk is never told a number.
    await db.query("WITH k AS (INSERT INTO fitness_form_checks (business_id, client_id, trainer_id, sent_at) VALUES ($1,$2,$3,now()) RETURNING id) INSERT INTO fitness_videos (business_id, check_id, state) SELECT $1, id, 'ready' FROM k", [t.id, trained, ana.userId]);
    expect(await waiting(ana.cookie)).toEqual({ on: true, videosOn: true, toAnswer: 1 });
    expect((await waiting()).toAnswer).toBe(0);
    expect(await waiting(desk.cookie)).toEqual({ on: true, videosOn: false, toAnswer: 0 });
    await t.call("PUT", "/fitness", { on: false });
    expect(await buttons()).toEqual([false, false]);
  });
});
