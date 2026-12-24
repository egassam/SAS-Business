import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { handReminderText } from "@sas/core";
import type { Db } from "../src/db.js";
import { newBusiness, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const made = await newBusiness(app, db, { name: "Bright Studio", templateId: "salon", timezone: "UTC" });
  const t = { req: made.req, member: made.member, businessId: made.id };
  await db.query("UPDATE businesses SET contact_phone = '(785) 555-0100', phone_contact = 'both' WHERE id = $1", [t.businessId]);
  const owner = made.ownerId;
  const client = async (name: string, phone?: string) => (await t.req("POST", "/clients", { name, ...(phone ? { phone } : {}) })).json().id as string;
  const book = async (clientId: string, minute: number, date = day(2), extra = {}) =>
    (await t.req("POST", "/appointments", { staffUserId: owner, clientId, date, startMinute: minute, durationMinutes: 30, allowOutsideHours: true, ...extra })).json().id as string;
  const list = async (date = day(2)) => (await t.req("GET", `/hand-texts?date=${date}`)).json();
  return { ...t, owner, client, book, list };
}

describe("text reminders by hand", () => {
  it("the words: business, day, times and how to change it; never a name or service", () => {
    expect(handReminderText({ business: "Bright Studio", date: "2026-12-08", minutes: [600], phone: "(785) 555-0100", phoneVia: "both" })).toBe(
      "Bright Studio: Reminder of your appointment Tue, Dec 8 at 10:00 AM. To change it, reply to this text or call (785) 555-0100.",
    );
    expect(handReminderText({ business: "Bright Studio", date: "2026-12-08", minutes: [840, 600], phone: "(785) 555-0100", phoneVia: "text" })).toBe(
      "Bright Studio: Reminder of your appointments Tue, Dec 8 at 10:00 AM and 2:00 PM. To change them, reply to this text.",
    );
  });

  it("lists everyone that day once, marks who hasn't agreed, and remembers who was texted", async () => {
    const t = await setup();
    const yes = await t.client("Jamie Rivera", "(785) 555-0142");
    const no = await t.client("Morgan Lee", "785-555-0143");
    const none = await t.client("Avery Stone");
    await t.req("PUT", `/clients/${yes}/texts`, { ok: true });
    await t.book(yes, 600);
    await t.book(yes, 840);
    // A weekly visit made before shows on its day too.
    await t.book(no, 660, day(2 - 7), { recurrence: { freq: "weekly", interval: 1, weekdays: [new Date(day(2)).getUTCDay()], end: { type: "never" } } });
    await t.book(none, 720);
    await t.book(no, 600, day(3));
    const r = await t.list();
    expect(r.clients.map((c: { name: string; minutes: number[]; textOk: boolean; to: string | null }) => [c.name, c.minutes, c.textOk, c.to])).toEqual([
      ["Jamie Rivera", [600, 840], true, "+17855550142"],
      ["Morgan Lee", [660], false, "+17855550143"],
      ["Avery Stone", [720], false, null],
    ]);
    expect(r.clients[0].text).not.toMatch(/Jamie|Rivera/);
    expect(r.clients[0].sentAt).toBeNull();

    expect((await t.req("PUT", "/hand-texts", { clientId: yes, date: day(2), sent: true })).statusCode).toBe(200);
    expect((await t.list()).clients[0]).toMatchObject({ sentAt: expect.any(String), changed: false });
    // Another visit that day after the text: a new one is needed.
    await t.book(yes, 900);
    expect((await t.list()).clients[0]).toMatchObject({ changed: true });
    await t.req("PUT", "/hand-texts", { clientId: yes, date: day(2), sent: false });
    expect((await t.list()).clients[0].sentAt).toBeNull();
    // Not booked that day: nothing to mark.
    expect((await t.req("PUT", "/hand-texts", { clientId: none, date: day(3), sent: true })).statusCode).toBe(404);
    // Cancelled visits and visits already over aren't listed.
    expect((await t.list(day(-5))).clients).toEqual([]);
    expect((await t.req("GET", "/hand-texts?date=soon")).statusCode).toBe(400);

    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'hand_texts%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["hand_texts.list", "hand_texts.mark"]));
    expect(JSON.stringify(audit)).not.toMatch(/Jamie|555-01/);
  });

  it("someone who replied STOP is marked, and one already texted by the app too", async () => {
    const t = await setup();
    const c = await t.client("Casey Reed", "785-555-0144");
    const a = await t.book(c, 600);
    await db.query("INSERT INTO text_log (business_id, kind, client_id, appointment_id, visit_date, status) VALUES ($1,'reminder',$2,$3,$4,'sent')", [t.businessId, c, a, day(2)]);
    expect((await t.list()).clients[0]).toMatchObject({ autoSent: true, stopped: false });
    await db.query("UPDATE text_log SET status = 'opted_out' WHERE business_id = $1", [t.businessId]);
    expect((await t.list()).clients[0]).toMatchObject({ autoSent: false, stopped: true });
    // They agreed again later.
    await t.req("PUT", `/clients/${c}/texts`, { ok: true });
    expect((await t.list()).clients[0].stopped).toBe(false);
  });

  it("other providers' clients stay private: counted, never named; the front desk sees them, and strangers get nothing", async () => {
    const t = await setup();
    const c = await t.client("Riley Private", "785-555-0145");
    await t.book(c, 600);
    await db.query("DELETE FROM client_access WHERE client_id = $1", [c]);
    await db.query("UPDATE clients SET share_all = false WHERE id = $1", [c]);
    expect(await t.list()).toMatchObject({ clients: [], others: 1 });
    expect((await t.req("PUT", "/hand-texts", { clientId: c, date: day(2), sent: true })).statusCode).toBe(404);
    const desk = await t.member("front_desk");
    const seen = await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/hand-texts?date=${day(2)}`, headers: { cookie: desk.cookie } });
    expect(seen.json()).toMatchObject({ clients: [{ name: "Riley Private" }], others: 0 });
    const { cookie } = await signUp(app);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/hand-texts?date=${day(2)}`, headers: { cookie } })).statusCode).toBe(404);
  });

  it("a staff provider gets only their own visits, even with a shared client", async () => {
    const t = await setup();
    const c = await t.client("Jamie Rivera", "785-555-0146");
    await t.book(c, 600);
    await db.query("UPDATE clients SET share_all = true WHERE id = $1", [c]);
    const { cookie, userId: staff } = await t.member("staff");
    const mine = async () => (await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/hand-texts?date=${day(2)}`, headers: { cookie } })).json();
    expect(await mine()).toMatchObject({ clients: [], others: 0 });
    await db.query("UPDATE appointments SET staff_user_id = $2 WHERE business_id = $1", [t.businessId, staff]);
    expect((await mine()).clients.map((x: { name: string }) => x.name)).toEqual(["Jamie Rivera"]);
  });
});
