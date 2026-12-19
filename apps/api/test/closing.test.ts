import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { deleteBusiness, deleteDueBusinesses } from "../src/closing.js";
import type { Db } from "../src/db.js";
import { exportPlan } from "../src/export.js";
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

const PASSWORD = "correct horse battery";
const TUE = "2026-12-08";

async function practice() {
  const { cookie, email } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: "Jordan Fakeclient" })).json().id as string;
  return { cookie, email, businessId, ownerId, req, clientId };
}

/** Rows in every table that has a business_id, for this business (the activity log apart). */
async function rowsLeft(businessId: string) {
  const tables = (await db.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'business_id' AND table_name NOT LIKE 'audit_events%'")).rows.map((r) => r.table_name as string);
  const left: Record<string, number> = {};
  for (const t of tables) {
    const n = Number((await db.query(`SELECT count(*) AS n FROM "${t}" WHERE business_id = $1`, [businessId])).rows[0].n);
    if (n) left[t] = n;
  }
  if (Number((await db.query("SELECT count(*) AS n FROM businesses WHERE id = $1", [businessId])).rows[0].n)) left.businesses = 1;
  return left;
}

describe("closing a business", () => {
  it("needs the password and a yes, then nobody can use it, but the owner can still download and reopen", async () => {
    const t = await practice();
    expect((await t.req("POST", "/close", { password: "wrong", confirm: true })).statusCode).toBe(401);
    expect((await t.req("POST", "/close", { password: PASSWORD })).statusCode).toBe(400);
    const denied = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'business.close' AND outcome = 'denied'", [t.businessId]);
    expect(denied.rows[0].metadata).toEqual({ reason: "bad_password" });

    // Its public pages work before closing.
    await db.query("UPDATE businesses SET booking_enabled = true, booking_slug = $2, page_enabled = true, page_slug = $2 WHERE id = $1", [t.businessId, `hh-${t.businessId.slice(0, 8)}`]);
    const slug = `hh-${t.businessId.slice(0, 8)}`;
    const bookingUrl = `/api/book/${slug}`;
    expect((await app.inject({ method: "GET", url: bookingUrl })).statusCode).toBe(200);

    const closed = await t.req("POST", "/close", { password: PASSWORD, confirm: true });
    expect(closed.statusCode).toBe(200);
    const days = (Date.parse(closed.json().deleteAfter) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    const clients = await t.req("GET", "/clients");
    expect(clients.statusCode).toBe(403);
    expect(clients.json().error).toBe("business_closed");
    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).json();
    expect(me.businesses.find((b: { id: string }) => b.id === t.businessId).closed.deleteAfter).toBe(closed.json().deleteAfter);
    expect((await app.inject({ method: "GET", url: bookingUrl })).statusCode).toBe(404);
    // The owner can still take the data.
    expect((await t.req("POST", "/export", { password: PASSWORD })).statusCode).toBe(200);

    expect((await t.req("POST", "/reopen")).statusCode).toBe(200);
    expect((await t.req("GET", "/clients")).statusCode).toBe(200);
    const actions = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND outcome = 'success' AND action IN ('business.close','business.reopen') ORDER BY seq", [t.businessId])).rows.map((r) => r.action);
    expect(actions).toEqual(["business.close", "business.reopen"]);
  });

  it("deletes everything after 30 days, signed notes, forms and credit included; the activity log stays", async () => {
    const t = await practice();
    const appt = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, date: TUE, startMinute: 600, durationMinutes: 60 })).json().id;
    const noteId = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: appt, visitDate: TUE, content: { subjective: "Sore neck" } })).json().id;
    expect((await t.req("POST", `/notes/${noteId}/sign`)).statusCode).toBe(200);
    expect((await t.req("POST", `/notes/${noteId}/addenda`, { text: "Called to check in." })).statusCode).toBe(201);
    expect((await t.req("POST", `/clients/${t.clientId}/credit`, { kind: "received", amountCents: 5000, method: "zelle", note: "" })).statusCode).toBe(201);
    expect(Object.keys(await rowsLeft(t.businessId))).toEqual(expect.arrayContaining(["clients", "appointments", "soap_notes", "client_credit_entries", "memberships"]));

    // Locked records still can't be deleted on their own, even with the business closed.
    expect((await t.req("POST", "/close", { password: PASSWORD, confirm: true })).statusCode).toBe(200);
    await expect(db.query("DELETE FROM soap_notes WHERE business_id = $1", [t.businessId])).rejects.toThrow(/signed notes/);
    await expect(db.query("DELETE FROM soap_addenda WHERE note_id = $1", [noteId])).rejects.toThrow(/append-only/);

    // Not yet due: nothing happens.
    await deleteDueBusinesses(db);
    expect(await rowsLeft(t.businessId)).not.toEqual({});
    await db.query("UPDATE businesses SET delete_after = now() - interval '1 minute' WHERE id = $1", [t.businessId]);
    expect(await deleteDueBusinesses(db)).toBeGreaterThanOrEqual(1);
    expect(await rowsLeft(t.businessId)).toEqual({});
    expect((await db.query("SELECT 1 FROM soap_addenda WHERE note_id = $1", [noteId])).rowCount).toBe(0);
    // The activity log keeps its entries (ids only), with the deletion recorded, and still checks out.
    const log = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 ORDER BY seq", [t.businessId])).rows.map((r) => r.action);
    expect(log).toContain("business.close");
    expect(log.at(-1)).toBe("business.delete");
    const { checkAuditChains } = await import("../src/audit-check.js");
    expect((await checkAuditChains(db, `b:${t.businessId}`)).broken.size).toBe(0);
    // The owner's account is still there, with no business.
    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).json();
    expect(me.businesses.some((b: { id: string }) => b.id === t.businessId)).toBe(false);
  });

  it("deletes a business with sales of its services, and the download finds every sale line (2026-12-17)", async () => {
    const t = await practice();
    const svc = (await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id as string;
    const sale = await t.req("POST", "/sales", { clientId: t.clientId, lines: [{ kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false, serviceId: svc }], payments: [{ method: "cash", amountCents: 9000 }] });
    expect(sale.statusCode).toBe(201);
    const plan = (await exportPlan(db)).find((p) => p.table === "sale_lines")!;
    expect(plan.where).toMatch(/^"sale_id" IN/);
    expect((await db.query(`SELECT COUNT(*)::int AS n FROM sale_lines WHERE ${plan.where}`, [t.businessId])).rows[0].n).toBe(1);
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [t.businessId]);
    await deleteBusiness(db, t.businessId);
    expect(await rowsLeft(t.businessId)).toEqual({});
  });

  it("never deletes an open business", async () => {
    const t = await practice();
    await deleteBusiness(db, t.businessId);
    expect((await rowsLeft(t.businessId)).businesses).toBe(1);
  });
});

describe("closing your own account", () => {
  it("is refused while you own an open business, then removes your name and email", async () => {
    const t = await practice();
    const close = (c = t.cookie, password = PASSWORD) => app.inject({ method: "POST", url: "/api/auth/close-account", headers: { ...H, cookie: c }, payload: { password, confirm: true } });
    expect((await close(t.cookie, "wrong")).statusCode).toBe(401);
    const refused = await close();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toBe("You still own Healing Hands. Close it first (More, Your data), then close your account.");

    expect((await t.req("POST", "/close", { password: PASSWORD, confirm: true })).statusCode).toBe(200);
    const res = await close();
    expect(res.statusCode).toBe(200);
    expect(res.cookies.find((c) => c.name === "sas_sid")?.value ?? "").toBe("");
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).statusCode).toBe(401);
    const login = await app.inject({ method: "POST", url: "/api/auth/login", headers: H, payload: { email: t.email, password: PASSWORD } });
    expect(login.statusCode).toBe(401);
    const u = (await db.query("SELECT email_lookup, closed_at, mfa_secret_enc, pin_hash FROM users WHERE id = $1", [t.ownerId])).rows[0];
    expect(u.email_lookup).toBe(`closed:${t.ownerId}`);
    expect(u.closed_at).not.toBeNull();
    // The email can be used for a new account.
    expect((await signUp(app, t.email)).cookie).toBeTruthy();
    const audit = await db.query("SELECT 1 FROM audit_events WHERE actor_user_id = $1 AND action = 'user.close' AND outcome = 'success'", [t.ownerId]);
    expect(audit.rowCount).toBe(1);
  });
  it("delete now: only a closed business, only its owner, after the password; then it's gone for good", async () => {
    const t = await practice();
    // Open: refused.
    const open = await t.req("POST", "/delete-now", { password: PASSWORD, confirm: true });
    expect(open.statusCode).toBe(409);
    expect(open.json().message).toMatch(/Only a closed business can be deleted/);
    expect((await t.req("POST", "/close", { password: PASSWORD, confirm: true })).statusCode).toBe(200);
    // Someone else, a wrong password, or no yes: refused.
    const other = await signUp(app);
    expect((await t.req("POST", "/delete-now", { password: PASSWORD, confirm: true }, other.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", "/delete-now", { password: "wrong", confirm: true })).statusCode).toBe(401);
    expect((await t.req("POST", "/delete-now", { password: PASSWORD })).statusCode).toBe(400);
    expect(Object.keys(await rowsLeft(t.businessId)).length).toBeGreaterThan(0);

    const done = await t.req("POST", "/delete-now", { password: PASSWORD, confirm: true });
    expect(done.statusCode, done.body).toBe(200);
    expect(await rowsLeft(t.businessId)).toEqual({});
    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).json();
    expect(me.businesses.map((b: { id: string }) => b.id)).not.toContain(t.businessId);
    const actions = (await db.query("SELECT action, outcome FROM audit_events WHERE business_id = $1 AND action LIKE 'business.delete%' ORDER BY seq", [t.businessId])).rows;
    expect(actions).toEqual([
      { action: "business.delete_now", outcome: "denied" },
      { action: "business.delete_now", outcome: "denied" },
      { action: "business.delete_now", outcome: "success" },
      { action: "business.delete", outcome: "success" },
    ]);
  });
});
