import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only.
let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
let n = 0;

const PLAN = {
  name: "Unlimited", access: "unlimited", period: "month", priceCents: 5000, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
  discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, classes: "free",
};

async function setup(opts: { hipaa?: boolean } = {}) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, hipaa = $2 WHERE id = $1", [businessId, !!opts.hipaa]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const remoteAddress = `10.9.${n % 250}.${(++n % 250) + 1}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const staffUser = async (role: string) => {
    const u = await signUp(app);
    const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, id, role]);
    return { cookie: u.cookie, id };
  };
  const planId = (await req("POST", "/membership-plans", PLAN)).json().id as string;
  /** A member who joined `joinedDaysAgo` days ago. */
  const member = async (name: string, joinedDaysAgo = 0) => {
    const clientId = (await req("POST", "/clients", { name })).json().id as string;
    const r = await req("POST", "/memberships", { planId, clientId, agreed: true, signedName: name });
    expect(r.statusCode, r.body).toBe(201);
    const accountId = r.json().id as string;
    const memberId = (await db.query<{ id: string }>("SELECT id FROM membership_members WHERE account_id = $1", [accountId])).rows[0]!.id;
    if (joinedDaysAgo) {
      await db.query("UPDATE member_accounts SET start_date = $2, created_at = now() - make_interval(days => $3) WHERE id = $1", [accountId, plusDays(today(), -joinedDaysAgo), joinedDaysAgo]);
      await db.query("UPDATE membership_members SET added_at = now() - make_interval(days => $2) WHERE id = $1", [memberId, joinedDaysAgo]);
      // Paid up, so the member may come in.
      await db.query("UPDATE membership_charges SET status = 'paid', closed_at = now() WHERE account_id = $1", [accountId]);
    }
    return { clientId, accountId, memberId };
  };
  const visit = (m: { clientId: string; accountId: string; memberId: string }, date: string, at = `${date}T18:20:00Z`) =>
    db.query("INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [businessId, m.accountId, m.memberId, m.clientId, date, at]);
  return { cookie, businessId, ownerId, req, staffUser, member, visit };
}

describe("member reports", () => {
  it("are for the owner, admins and managers only", async () => {
    const t = await setup();
    for (const role of ["admin", "manager"]) expect((await t.req("GET", "/member-reports/members", undefined, (await t.staffUser(role)).cookie)).statusCode).toBe(200);
    for (const role of ["staff", "front_desk", "bookkeeper"]) {
      const c = (await t.staffUser(role)).cookie;
      for (const r of ["members", "busy", "classes", "at-risk"]) expect((await t.req("GET", `/member-reports/${r}`, undefined, c)).statusCode).toBe(403);
    }
    // Only the owner saves the usual "at risk" days.
    expect((await t.req("PUT", "/member-reports/settings", { atRiskDays: 30 }, (await t.staffUser("manager")).cookie)).statusCode).toBe(403);
    expect((await t.req("PUT", "/member-reports/settings", { atRiskDays: 30 })).json().atRiskDays).toBe(30);
    expect((await t.req("PUT", "/member-reports/settings", { atRiskDays: 31 })).statusCode).toBe(400);
  });

  it("members and dues: gained, members now, dues collected and failed payments this month; where memberships stand", async () => {
    const t = await setup();
    const a = await t.member("Avery Stone");
    await t.member("Blake Hart");
    // One paid dues charge, one failed card payment.
    await db.query("UPDATE membership_charges SET status = 'paid', closed_at = now() WHERE account_id = $1", [a.accountId]);
    await db.query("INSERT INTO membership_payments (business_id, account_id, kind, amount_cents, status) VALUES ($1,$2,'auto',5000,'failed')", [t.businessId, a.accountId]);
    const r = (await t.req("GET", "/member-reports/members")).json();
    expect(r.months).toHaveLength(12);
    const now = r.months.at(-1);
    expect(now).toMatchObject({ gained: 2, lost: 0, members: 2, duesCents: 5000, failedPayments: 1, failedCents: 5000 });
    expect(r.now.active + r.now.past_due).toBe(2);
    expect(r.owedCents).toBe(5000);
  });

  it("busy hours count check-ins by weekday and hour; class check-ins count at the class's start, not-shown visits don't count", async () => {
    const t = await setup();
    const a = await t.member("Avery Stone", 40);
    const d = plusDays(today(), -2);
    await t.visit(a, d, `${d}T18:20:00Z`);
    await t.visit(a, d, `${d}T18:50:00Z`);
    // A class at 7 AM, checked in late in the day: counts at 7 AM. A no-show's used visit doesn't count.
    const cls = (await t.req("POST", "/classes", { name: "Spin", description: "", instructorUserId: t.ownerId, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 420, durationMinutes: 45, capacity: 5, dropinCents: 0, startsOn: plusDays(today(), -10), endsOn: null })).json().id as string;
    const sess = (await db.query<{ id: string }>("INSERT INTO class_sessions (business_id, class_id, class_date) VALUES ($1,$2,$3) RETURNING id", [t.businessId, cls, d])).rows[0]!.id;
    for (const status of ["attended", "no_show"]) {
      const b = (await db.query<{ id: string }>("INSERT INTO class_bookings (business_id, session_id, client_id, account_id, member_id, kind, status) VALUES ($1,$2,$3,$4,$5,'member',$6) RETURNING id", [t.businessId, sess, a.clientId, a.accountId, a.memberId, status])).rows[0]!.id;
      await db.query("INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date, created_at, class_booking_id) VALUES ($1,$2,$3,$4,$5,$6,$7)", [t.businessId, a.accountId, a.memberId, a.clientId, d, `${d}T22:00:00Z`, b]);
    }
    const r = (await t.req("GET", "/member-reports/busy?days=30")).json();
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    expect(r.total).toBe(3);
    expect(r.grid[wd][18]).toBe(2);
    expect(r.grid[wd][7]).toBe(1);
    expect(r.grid[wd][22]).toBe(0);
    expect((await t.req("GET", "/member-reports/busy?days=31")).statusCode).toBe(400);
  });

  it("class reports: held, attended, fill rate, no-shows, late cancels and waitlists by class and instructor; cancelled dates aren't held", async () => {
    const t = await setup();
    const coach = await t.staffUser("staff");
    const a = await t.member("Avery Stone", 40);
    const b = await t.member("Blake Hart", 40);
    const start = plusDays(today(), -3);
    const end = plusDays(today(), -1);
    const cls = (await t.req("POST", "/classes", { name: "Spin", description: "", instructorUserId: t.ownerId, roomId: null, weekdays: [0, 1, 2, 3, 4, 5, 6], startMinute: 420, durationMinutes: 45, capacity: 2, dropinCents: 0, startsOn: start, endsOn: end })).json().id as string;
    const session = async (date: string, extra: { cancelled?: boolean; instructor?: string } = {}) =>
      (await db.query<{ id: string }>("INSERT INTO class_sessions (business_id, class_id, class_date, instructor_user_id, cancelled_at) VALUES ($1,$2,$3,$4,$5) RETURNING id", [t.businessId, cls, date, extra.instructor ?? null, extra.cancelled ? new Date() : null])).rows[0]!.id;
    const book = (sess: string, m: typeof a, status: string) =>
      db.query("INSERT INTO class_bookings (business_id, session_id, client_id, account_id, member_id, kind, status) VALUES ($1,$2,$3,$4,$5,'member',$6)", [t.businessId, sess, m.clientId, m.accountId, m.memberId, status]);
    // Day 1: both came (full). Day 2: the coach subbed; one no-show, one late cancel, one still waiting. Day 3: the gym cancelled.
    const s1 = await session(start);
    await book(s1, a, "attended");
    await book(s1, b, "attended");
    const s2 = await session(plusDays(start, 1), { instructor: coach.id });
    await book(s2, a, "no_show");
    await book(s2, b, "late_cancel");
    const c = await t.member("Casey Lin", 40);
    await book(s2, c, "waitlist");
    await session(end, { cancelled: true });
    const r = (await t.req("GET", "/member-reports/classes?days=30")).json();
    expect(r.classes).toEqual([{ id: cls, name: "Spin", held: 2, attended: 2, averagePerClass: 1, fillPercent: 75, noShows: 1, noShowPercent: 33, lateCancels: 1, waitlisted: 1 }]);
    const byName = Object.fromEntries(r.instructors.map((i: { id: string; held: number; attended: number; noShows: number }) => [i.id, i]));
    expect(byName[t.ownerId]).toMatchObject({ held: 1, attended: 2, fillPercent: 100, noShows: 0 });
    expect(byName[coach.id]).toMatchObject({ held: 1, attended: 0, fillPercent: 50, noShows: 1 });
  });

  it("at-risk members: members who may come in but haven't for the chosen days, never frozen ones; names follow the privacy rules; audits hold no names", async () => {
    const t = await setup({ hipaa: true });
    const came = await t.member("Avery Stone", 40);
    await t.visit(came, plusDays(today(), -2));
    const away = await t.member("Blake Hart", 40);
    await t.visit(away, plusDays(today(), -20));
    await t.member("Casey Lin", 30);
    await t.member("Drew Park"); // joined today: not away long enough
    const frozen = await t.member("Emery Fox", 60);
    await db.query("UPDATE member_accounts SET frozen_at = now(), frozen_on = $2 WHERE id = $1", [frozen.accountId, today()]);

    const r = (await t.req("GET", "/member-reports/at-risk")).json();
    expect(r.days).toBe(14);
    expect(r.members.map((m: { name: string; daysAway: number }) => [m.name, m.daysAway])).toEqual([["Casey Lin", 30], ["Blake Hart", 20]]);
    expect(r.members[1].lastVisit).toBe(plusDays(today(), -20));
    expect((await t.req("GET", "/member-reports/at-risk?days=21")).json().members.map((m: { name: string }) => m.name)).toEqual(["Casey Lin"]);
    expect((await t.req("GET", "/member-reports/at-risk?days=22")).statusCode).toBe(400);
    // A manager without access to these clients (HIPAA) sees no one.
    const manager = await t.staffUser("manager");
    expect((await t.req("GET", "/member-reports/at-risk", undefined, manager.cookie)).json().members).toEqual([]);
    // A download is recorded; no names anywhere in the activity log.
    expect((await t.req("POST", "/member-reports/exported", { report: "at_risk", rows: 2 })).statusCode).toBe(200);
    expect((await t.req("POST", "/member-reports/exported", { report: "nope", rows: 2 })).statusCode).toBe(400);
    const audit = (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'member_report.%'", [t.businessId])).rows;
    expect(audit.map((x) => x.action)).toContain("member_report.export");
    expect(audit.map((x) => x.m).join(" ")).not.toMatch(/Casey|Blake/);
  });
});
