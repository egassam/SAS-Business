import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { emergencyEmail } from "../src/routes/emergency.js";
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

const PASSWORD = "correct horse battery";
const today = () => new Date().toISOString().slice(0, 10);

/** A practice: A owns it (massage), B is a staff provider, F is front desk. A's client Jamie, with a note. */
async function practice() {
  const a = await signUp(app);
  const b = await signUp(app);
  const f = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: a.cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const id = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const aId = await id(a.cookie);
  const bId = await id(b.cookie);
  const fId = await id(f.cookie);
  await db.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,'staff','massage')", [businessId, bId]);
  await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,'front_desk', now())", [businessId, fId]);
  const as = (cookie: string) => (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const A = as(a.cookie);
  const jamie = (await A("POST", "/clients", { name: "Jamie Private", phone: "555-010-0001" })).json().id as string;
  const note = (await A("POST", "/notes", { clientId: jamie })).json().id as string;
  const appt = (await A("POST", "/appointments", { staffUserId: aId, clientId: jamie, date: today(), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id as string;
  return { businessId, A, B: as(b.cookie), F: as(f.cookie), aId, bId, aEmail: a.email, jamie, note, appt };
}

async function mailFor(to: string, before: number) {
  for (let i = 0; i < 50; i++) {
    const m = inbox.slice(before).filter((x) => x.to === to);
    if (m.length) return m;
    await new Promise((r) => setTimeout(r, 50));
  }
  return [];
}

describe("emergency (break-glass) access", () => {
  it("a provider finds another provider's client, opens it with a reason and their password, and it runs out", async () => {
    const p = await practice();
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(404);

    // Find by name (at least 3 letters) or from the Busy visit; only clients B can't already open.
    expect((await p.B("POST", "/emergency-access/find", { query: "ja" })).statusCode).toBe(400);
    const found = (await p.B("POST", "/emergency-access/find", { query: "jamie" })).json();
    expect(found.clients).toEqual([{ id: p.jamie, name: "Jamie Private", providers: ["Test"] }]);
    expect((await p.B("POST", "/emergency-access/find", { appointmentId: p.appt })).json().clients.map((c: { id: string }) => c.id)).toEqual([p.jamie]);
    expect((await p.A("POST", "/emergency-access/find", { query: "jamie" })).json().clients).toEqual([]);
    expect((await p.A("POST", "/emergency-access/find", { appointmentId: p.appt })).json().alreadyYours).toBe(true);

    // A reason, the box and the password are all needed.
    const start = { clientId: p.jamie, reason: "covering", confirm: true, password: PASSWORD };
    expect((await p.B("POST", "/emergency-access", { ...start, confirm: false })).statusCode).toBe(400);
    expect((await p.B("POST", "/emergency-access", { ...start, reason: "other" })).json().error).toBe("invalid_input");
    expect((await p.B("POST", "/emergency-access", { ...start, password: "wrong password!" })).json().error).toBe("invalid_password");
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(404);

    const opened = await p.B("POST", "/emergency-access", { ...start, note: "Sam is out sick today" });
    expect(opened.statusCode).toBe(201);
    const { id, expiresAt } = opened.json();
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(3.9 * 3600_000);
    // Opening again keeps the same access (not extended).
    expect((await p.B("POST", "/emergency-access", start)).json()).toEqual({ id, clientId: p.jamie, expiresAt });

    // The whole record: details, notes, forms; the view is marked as emergency.
    const detail = (await p.B("GET", `/clients/${p.jamie}`)).json();
    expect(detail).toMatchObject({ name: "Jamie Private", limited: false, emergency: { id, expiresAt } });
    expect(detail.notes).toHaveLength(1);
    expect((await p.B("GET", `/notes/${p.note}`)).statusCode).toBe(200);
    expect((await p.B("GET", `/clients/${p.jamie}/intake`)).statusCode).toBe(200);
    expect((await p.B("GET", "/emergency-access/open")).json().open).toEqual([{ id, clientId: p.jamie, expiresAt }]);
    // It never makes B the client's provider: B can't change who the client shares with.
    expect((await p.B("GET", `/clients/${p.jamie}/sharing`)).json().canChange).toBe(false);
    expect((await p.B("PUT", `/clients/${p.jamie}/sharing`, { shareAll: true, sharedWith: [], clientAgreed: true })).statusCode).toBe(403);

    const view = (await db.query("SELECT metadata FROM audit_events WHERE action = 'client.view' AND actor_user_id = $1 AND resource_id = $2", [p.bId, p.jamie])).rows;
    expect(view.map((r) => r.metadata)).toContainEqual({ emergencyAccessId: id });
    const startAudit = (await db.query("SELECT outcome, metadata FROM audit_events WHERE action = 'emergency_access.start' AND actor_user_id = $1 ORDER BY seq", [p.bId])).rows;
    expect(startAudit.map((r) => r.outcome)).toEqual(["denied", "success"]);
    expect(JSON.stringify(startAudit)).not.toContain("Sam is out");
    // The note is kept encrypted.
    const stored = (await db.query("SELECT note_enc FROM emergency_access WHERE id = $1", [id])).rows[0];
    expect(stored.note_enc).not.toContain("Sam");

    // After the time runs out, the client is hidden again.
    await db.query("UPDATE emergency_access SET started_at = started_at - interval '5 hours', expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(404);
    expect((await p.B("GET", "/emergency-access/open")).json().open).toEqual([]);
  });

  it("can be ended early by the person or an owner; the front desk can't use it", async () => {
    const p = await practice();
    const id = (await p.B("POST", "/emergency-access", { clientId: p.jamie, reason: "urgent_care", confirm: true, password: PASSWORD })).json().id;
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(200);
    expect((await p.B("POST", `/emergency-access/${id}/end`)).statusCode).toBe(200);
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(404);

    const id2 = (await p.B("POST", "/emergency-access", { clientId: p.jamie, reason: "urgent_care", confirm: true, password: PASSWORD })).json().id;
    expect(id2).not.toBe(id);
    expect((await p.A("POST", `/emergency-access/${id2}/end`)).statusCode).toBe(200);
    expect((await p.B("GET", `/clients/${p.jamie}`)).statusCode).toBe(404);

    // Front desk: not a provider.
    expect((await p.F("POST", "/emergency-access/find", { query: "jamie" })).statusCode).toBe(403);
    expect((await p.F("POST", "/emergency-access", { clientId: p.jamie, reason: "covering", confirm: true, password: PASSWORD })).statusCode).toBe(403);
    // Another business's client: not found.
    const other = await practice();
    expect((await p.B("POST", "/emergency-access", { clientId: other.jamie, reason: "covering", confirm: true, password: PASSWORD })).statusCode).toBe(404);
    expect((await other.A("POST", `/emergency-access/${id2}/end`)).statusCode).toBe(404);
  });

  it("owners and admins are emailed (no client details) and review each use", async () => {
    const p = await practice();
    await p.A("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
    const before = inbox.length;
    const id = (await p.B("POST", "/emergency-access", { clientId: p.jamie, reason: "covering", note: "Covering Jamie's visit", confirm: true, password: PASSWORD })).json().id;
    await p.B("GET", `/clients/${p.jamie}`);
    await p.B("GET", `/notes/${p.note}`);

    const mail = await mailFor(p.aEmail, before);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.raw).toContain("Emergency access was used");
    expect(mail[0]!.raw).not.toContain("Jamie");
    expect(mail[0]!.raw).not.toContain("555-010");

    // Staff can't see the review list.
    expect((await p.B("GET", "/emergency-access")).statusCode).toBe(403);
    const list = (await p.A("GET", "/emergency-access")).json();
    expect(list.toReview).toBe(1);
    expect(list.uses[0]).toMatchObject({ id, person: "Test Owner", client: "Jamie Private", reason: "covering", note: "Covering Jamie's visit", open: true, views: 2, review: null, canReview: true });

    expect((await p.A("POST", `/emergency-access/${id}/review`, { review: "appropriate" })).statusCode).toBe(200);
    expect((await p.A("POST", `/emergency-access/${id}/review`, { review: "follow_up" })).json().error).toBe("already_reviewed");
    const after = (await p.A("GET", "/emergency-access")).json();
    expect(after.toReview).toBe(0);
    expect(after.uses[0]).toMatchObject({ review: "appropriate", reviewer: "Test Owner", canReview: false });
    const audits = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'emergency_access.%' ORDER BY seq", [p.businessId])).rows.map((r) => r.action);
    expect(audits).toEqual(["emergency_access.start", "emergency_access.list", "emergency_access.review", "emergency_access.list"]);
  });

  it("an owner's own use is reviewed by another owner or admin when there is one; the reviewer sees only names they may see", async () => {
    const p = await practice();
    const bob = (await p.B("POST", "/clients", { name: "Bob Own" })).json().id;
    const id = (await p.A("POST", "/emergency-access", { clientId: bob, reason: "client_request", confirm: true, password: PASSWORD })).json().id;
    // Only owner and front desk/staff here: the owner is the only reviewer, so they may review it.
    const solo = (await p.A("GET", "/emergency-access")).json().uses[0];
    expect(solo).toMatchObject({ isYou: true, canReview: true, client: "Bob Own" });
    // With an admin on the team, the admin reviews it.
    const admin = await signUp(app);
    const adminId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: admin.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'admin')", [p.businessId, adminId]);
    expect((await p.A("POST", `/emergency-access/${id}/review`, { review: "appropriate" })).json().error).toBe("own_use");
    const asAdmin = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({ method, url: `/api/businesses/${p.businessId}${url}`, headers: method === "GET" ? { cookie: admin.cookie } : { ...H, cookie: admin.cookie }, ...(payload ? { payload } : {}) });
    const seen = (await asAdmin("GET", "/emergency-access")).json().uses[0];
    // The admin isn't Bob's provider: the client's name stays hidden, their provider is shown.
    expect(seen).toMatchObject({ client: "Another provider's client", clientId: null, providers: ["Test"], canReview: true });
    expect((await asAdmin("POST", `/emergency-access/${id}/review`, { review: "follow_up" })).statusCode).toBe(200);
  });

  it("the email names the person, time and reason only", () => {
    const e = emergencyEmail({ businessName: "Healing Hands", personName: "Sam Lee", when: "December 6, 2026 at 2:15 PM", reason: "urgent_care" });
    expect(e.subject).toBe("Emergency access was used");
    expect(e.text).toContain("Sam Lee used emergency access in Healing Hands on December 6, 2026 at 2:15 PM");
    expect(e.text).toContain("has no client information");
  });
});
