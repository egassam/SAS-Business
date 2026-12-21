import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import type { FieldCrypto } from "../src/crypto.js";
import { notesToFinish, remindNotesToFinish } from "../src/notes-to-finish.js";
import { H, setupApp, signUp } from "./helpers.js";

/** SOAP notes on a phone (owner, 2026-12-20): notes to finish, the evening email, quick phrases, saved as typed. */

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

// Wednesday 2027-03-10 at 15:00 UTC (the business is on UTC).
const NOW = Date.UTC(2027, 2, 10, 15, 0);

async function setup(hipaa = true) {
  const { cookie, email } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  // Notes count from long ago here; the start date has its own test.
  await db.query("UPDATE businesses SET hipaa = $2, notes_due_from = DATE '2020-01-01' WHERE id = $1", [businessId, hipaa]);
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const client = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id as string;
  const visit = async (date: string, startMinute: number, recurrence: object | null = null) =>
    (await req("POST", "/appointments", { staffUserId: ownerId, clientId: client, date, startMinute, durationMinutes: 60, recurrence, allowOutsideHours: true })).json().id as string;
  return { cookie, email: email as string, businessId, ownerId, req, client, visit };
}

describe("notes to finish", () => {
  it("lists the provider's own started visits of the last two weeks with no signed note", async () => {
    const t = await setup();
    const weekly = await t.visit("2027-02-02", 600, { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } }); // Tuesdays 10:00: 2027-03-02 (signed below) and 03-09 are in the last two weeks; 02-23 is not
    const started = await t.visit("2027-03-10", 840); // today 14:00: started
    await t.visit("2027-03-10", 960); // today 16:00: not yet
    await t.visit("2027-02-01", 600); // more than two weeks ago
    const missed = await t.visit("2027-03-08", 600);
    // A no-show (marked on its day or later, so written straight in for this future date).
    await db.query("INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by, fee_cents, fee_status) VALUES ($1,$2,$3,'2027-03-08','no_show',$4,0,'none')", [t.businessId, missed, t.client, t.ownerId]);
    const signed = (await t.req("POST", "/notes", { clientId: t.client, appointmentId: weekly, visitDate: "2027-03-02", content: { subjective: "S", objective: "O", assessment: "A", plan: "P" } })).json().id;
    expect((await t.req("POST", `/notes/${signed}/sign`)).statusCode).toBe(200);
    const draft = (await t.req("POST", "/notes", { clientId: t.client, appointmentId: weekly, visitDate: "2027-03-09" })).json().id;

    const list = await notesToFinish(db, t.businessId, t.ownerId, NOW);
    expect(list.map((v) => [v.appointmentId, v.date, v.noteId])).toEqual([
      [weekly, "2027-03-09", draft],
      [started, "2027-03-10", null],
    ]);
    // Not a health business and no notes written: nothing to finish.
    const salon = await setup(false);
    await salon.visit("2027-03-09", 600);
    expect(await notesToFinish(db, salon.businessId, salon.ownerId, NOW)).toEqual([]);
  });

  it("counts only visits from the business's start date for notes (owner, 2026-12-21: \"Start is as of January first\")", async () => {
    const t = await setup();
    await t.visit("2027-03-01", 600);
    const kept = await t.visit("2027-03-08", 600);
    await db.query("UPDATE businesses SET notes_due_from = DATE '2027-03-05' WHERE id = $1", [t.businessId]);
    expect((await notesToFinish(db, t.businessId, t.ownerId, NOW)).map((v) => v.appointmentId)).toEqual([kept]);
    // A start date still ahead: nothing yet.
    await db.query("UPDATE businesses SET notes_due_from = DATE '2027-04-01' WHERE id = $1", [t.businessId]);
    expect(await notesToFinish(db, t.businessId, t.ownerId, NOW)).toEqual([]);
    // A new business starts about the day it's made; businesses from before this change start January 1, 2027.
    const fresh = (await db.query("SELECT notes_due_from::text AS d FROM businesses WHERE id = (SELECT id FROM businesses ORDER BY created_at DESC LIMIT 1)")).rows[0].d;
    expect(fresh >= new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)).toBe(true);
  });

  it("shows names on the list (logged with the count only); the front desk can't see it", async () => {
    const t = await setup();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const appt = await t.visit(yesterday, 600);
    const res = await t.req("GET", "/notes/to-finish");
    expect(res.statusCode).toBe(200);
    expect(res.json().visits).toEqual([{ appointmentId: appt, date: yesterday, startMinute: 600, clientId: t.client, clientName: "Jamie Rivera", serviceName: null, noteId: null }]);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'note.to_finish_view'", [t.businessId])).rows;
    expect(audit).toEqual([{ metadata: { count: 1 } }]);
    const desk = await signUp(app);
    const deskId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: desk.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'front_desk')", [t.businessId, deskId]);
    expect((await app.inject({ method: "GET", url: `/api/businesses/${t.businessId}/notes/to-finish`, headers: { cookie: desk.cookie } })).statusCode).toBe(403);
  });

  it("emails each provider once an evening with the count only", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
    await t.visit("2027-03-09", 600);
    await t.visit("2027-03-10", 600);
    const mine = () => inbox.filter((m) => m.to === t.email.toLowerCase());
    // 3 pm: not yet evening.
    await remindNotesToFinish(db, crypto, "https://app.example", NOW);
    expect(mine()).toHaveLength(0);
    const evening = Date.UTC(2027, 2, 10, 18, 30);
    await remindNotesToFinish(db, crypto, "https://app.example", evening);
    expect(mine()).toHaveLength(1);
    const body = mine()[0]!.raw.replace(/=\r?\n/g, "");
    expect(body).toContain("You have 2 SOAP notes to finish");
    expect(body).toContain("https://app.example/notes/to-finish");
    expect(body).not.toMatch(/Jamie|2027-03|March/);
    // Once a day.
    await remindNotesToFinish(db, crypto, "https://app.example", evening + 3_600_000);
    expect(mine()).toHaveLength(1);
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'note.reminder_sent'", [t.businessId])).rows;
    expect(audit).toEqual([{ metadata: { count: 2 } }]);
  });

  it("can be turned off: in the app, from the email's link, and by a mail app's one-tap Unsubscribe", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
    await t.visit("2027-03-09", 600);
    const mine = () => inbox.filter((m) => m.to === t.email.toLowerCase());
    const day = (n: number) => Date.UTC(2027, 2, 10 + n, 18, 30);
    expect((await t.req("GET", "/notes/email")).json()).toEqual({ on: true });

    // The email says why it came and carries the off link and the List-Unsubscribe headers.
    await remindNotesToFinish(db, crypto, "https://app.example", day(0));
    expect(mine()).toHaveLength(1);
    const raw = mine()[0]!.raw.replace(/=\r?\n/g, "").replace(/\r?\n[ \t]+/g, " ");
    expect(raw).toContain("You get this email because you see clients at Healing Hands");
    const token = /notes-email-off#([A-Za-z0-9_-]+)/.exec(raw)![1]!;
    expect(raw).toContain(`List-Unsubscribe: <https://app.example/api/webhooks/notes-email-off?token=${token}>`);
    expect(raw).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
    // Kept encrypted, not in the clear.
    const stored = (await db.query("SELECT notes_email_token_enc FROM memberships WHERE business_id = $1 AND user_id = $2", [t.businessId, t.ownerId])).rows[0];
    expect(stored.notes_email_token_enc).not.toContain(token);

    // The next email uses the same link.
    await remindNotesToFinish(db, crypto, "https://app.example", day(1));
    expect(mine()).toHaveLength(2);
    expect(mine()[1]!.raw.replace(/=\r?\n/g, "")).toContain(`notes-email-off#${token}`);

    // Off in the app: no email.
    expect((await t.req("PUT", "/notes/email", { on: false })).json()).toEqual({ on: false });
    await remindNotesToFinish(db, crypto, "https://app.example", day(2));
    expect(mine()).toHaveLength(2);
    expect((await t.req("PUT", "/notes/email", { on: true })).json()).toEqual({ on: true });
    await remindNotesToFinish(db, crypto, "https://app.example", day(3));
    expect(mine()).toHaveLength(3);

    // The page's button (no sign-in, no request header needed): off.
    const bad = await app.inject({ method: "POST", url: "/api/webhooks/notes-email-off", payload: { token: "x".repeat(43) } });
    expect(bad.statusCode).toBe(404);
    const page = await app.inject({ method: "POST", url: "/api/webhooks/notes-email-off", payload: { token } });
    expect(page.json()).toEqual({ off: true });
    expect((await t.req("GET", "/notes/email")).json()).toEqual({ on: false });
    await remindNotesToFinish(db, crypto, "https://app.example", day(4));
    expect(mine()).toHaveLength(3);

    // A mail app's one-tap Unsubscribe (form data, token in the address).
    await t.req("PUT", "/notes/email", { on: true });
    const oneTap = await app.inject({
      method: "POST",
      url: `/api/webhooks/notes-email-off?token=${token}`,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "List-Unsubscribe=One-Click",
    });
    expect(oneTap.statusCode).toBe(200);
    expect((await t.req("GET", "/notes/email")).json()).toEqual({ on: false });
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'note.reminder_email_%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((r) => [r.action, r.metadata.via])).toEqual([
      ["note.reminder_email_off", "settings"],
      ["note.reminder_email_on", "settings"],
      ["note.reminder_email_off", "email_link"],
      ["note.reminder_email_on", "settings"],
      ["note.reminder_email_off", "email_link"],
    ]);
  });
});

describe("quick phrases and saving as you type", () => {
  it("keeps each provider's phrases encrypted, without repeats, at most 50", async () => {
    const t = await setup();
    expect((await t.req("GET", "/notes/phrases")).json()).toEqual({ phrases: [] });
    const put = await t.req("PUT", "/notes/phrases", { phrases: ["Client tolerated pressure well.", "  Rebook in 2 weeks. ", "Client tolerated pressure well."] });
    expect(put.json()).toEqual({ phrases: ["Client tolerated pressure well.", "Rebook in 2 weeks."] });
    expect((await t.req("GET", "/notes/phrases")).json().phrases).toEqual(["Client tolerated pressure well.", "Rebook in 2 weeks."]);
    const raw = JSON.stringify((await db.query("SELECT * FROM note_phrases WHERE business_id = $1", [t.businessId])).rows);
    expect(raw).not.toContain("tolerated");
    expect((await t.req("PUT", "/notes/phrases", { phrases: Array.from({ length: 51 }, (_, i) => `Phrase ${i}`) })).statusCode).toBe(400);
    const actions = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'note.phrases%' ORDER BY occurred_at", [t.businessId])).rows;
    expect(actions).toEqual([{ action: "note.phrases_update", metadata: { count: 2 } }, { action: "note.phrases_view", metadata: {} }]);
  });

  it("marks saves made as you type in the audit log", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.client })).json().id;
    expect((await t.req("PUT", `/notes/${id}`, { content: { subjective: "Sore neck" }, auto: true })).statusCode).toBe(200);
    expect((await t.req("PUT", `/notes/${id}`, { content: { subjective: "Sore neck." } })).statusCode).toBe(200);
    const rows = (await db.query("SELECT metadata FROM audit_events WHERE resource_id = $1 AND action = 'note.update' ORDER BY occurred_at", [id])).rows;
    expect(rows).toEqual([{ metadata: { auto: true } }, { metadata: {} }]);
  });
});
