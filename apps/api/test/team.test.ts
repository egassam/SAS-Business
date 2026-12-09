import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { shareClient, H, setupApp, signUp, uniqueEmail } from "./helpers.js";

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

async function setup(templateId = "massage") {
  const owner = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "Healing Hands", templateId, timezone: "UTC" } })).json().id as string;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: owner.cookie } })).json().user.id as string;
  if (templateId === "massage") {
    // Health care: two-step sign-in is required, so turn the requirement off for these tests (owner setting).
    await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  }
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = owner.cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const invite = (body: object, cookie = owner.cookie) => req("POST", "/team/invites", body, cookie);
  const pub = (url: string, payload: object, cookie?: string) => app.inject({ method: "POST", url, headers: { ...H, ...(cookie ? { cookie } : {}) }, payload });
  return { owner, ownerId, businessId, base, req, invite, pub };
}

/** A new account with the given email (as the invited person would create on the join page). */
async function account(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/register", headers: H, payload: { name: "Casey Chiro", email, password: "correct horse battery" } });
  expect(res.statusCode).toBe(201);
  const cookie = String(res.headers["set-cookie"]).split(";")[0]!;
  const id = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  return { cookie, id };
}

describe("team: one-click specialties and invitations", () => {
  it("inviting a chiropractor adds chiropractic services once; they join with their own account; only a hash of the link is kept", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const res = await t.invite({ name: "Casey Chiro", email, role: "staff", specialty: "chiropractic" });
    expect(res.statusCode).toBe(201);
    const { token, servicesAdded } = res.json();
    expect(servicesAdded).toBe(3);
    const services = (await t.req("GET", "/services")).json().services;
    expect(services.filter((s: { specialty: string }) => s.specialty === "chiropractic").map((s: { name: string; bookable: boolean; priceCents: number }) => [s.name, s.bookable, s.priceCents])).toEqual([
      ["Chiropractic adjustment", false, 0],
      ["Adjustment with therapy", false, 0],
      ["New patient exam and adjustment", false, 0],
    ]);
    expect(services.filter((s: { specialty: string }) => s.specialty === "massage")).toHaveLength(3);
    // A second chiropractor does not add the services again.
    expect((await t.invite({ email: uniqueEmail(), role: "staff", specialty: "chiropractic" })).json().servicesAdded).toBe(0);
    const stored = (await db.query("SELECT token_hash, email_enc FROM team_invitations WHERE business_id = $1", [t.businessId])).rows;
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(JSON.stringify(stored)).not.toContain(email);

    // The invited person's page.
    const open = await t.pub("/api/team/invite/open", { token });
    expect(open.json()).toMatchObject({ business: "Healing Hands", email, name: "Casey Chiro", role: "staff", specialtyTitle: "Chiropractor" });
    // Someone else's account cannot use it.
    const stranger = await account(uniqueEmail());
    expect((await t.pub("/api/team/invite/accept", { token }, stranger.cookie)).json().error).toBe("wrong_account");
    // The invited email joins.
    const casey = await account(email);
    const joined = await t.pub("/api/team/invite/accept", { token }, casey.cookie);
    expect(joined.json()).toEqual({ ok: true, businessId: t.businessId });
    expect((await t.pub("/api/team/invite/accept", { token }, casey.cookie)).statusCode).toBe(404); // used
    const staff = (await t.req("GET", "/staff")).json().staff;
    expect(staff.find((s: { id: string }) => s.id === casey.id)).toMatchObject({ role: "staff", specialty: "chiropractic" });
    // The owner of a massage practice is a massage therapist.
    expect(staff.find((s: { id: string }) => s.id === t.ownerId)).toMatchObject({ role: "owner", specialty: "massage" });
    // Inviting someone already on the team is refused.
    expect((await t.invite({ email, role: "staff", specialty: "chiropractic" })).json().error).toBe("already_member");

    // Audit: ids, role and specialty only.
    const audit = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'team.%'", [t.businessId])).rows);
    expect(audit).toContain("chiropractic");
    expect(audit).not.toContain(email);
  });

  it("a health-care provider joining a salon makes the business follow health-care rules; a stylist does not", async () => {
    const t = await setup("salon");
    expect((await db.query("SELECT healthcare FROM businesses WHERE id = $1", [t.businessId])).rows[0].healthcare).toBe(false);
    const stylistEmail = uniqueEmail();
    const s = (await t.invite({ email: stylistEmail, role: "staff", specialty: "hair_stylist" })).json();
    await t.pub("/api/team/invite/accept", { token: s.token }, (await account(stylistEmail)).cookie);
    expect((await db.query("SELECT healthcare FROM businesses WHERE id = $1", [t.businessId])).rows[0].healthcare).toBe(false);
    const ptEmail = uniqueEmail();
    const p = (await t.invite({ email: ptEmail, role: "staff", specialty: "physical_therapy" })).json();
    await t.pub("/api/team/invite/accept", { token: p.token }, (await account(ptEmail)).cookie);
    expect((await db.query("SELECT healthcare FROM businesses WHERE id = $1", [t.businessId])).rows[0].healthcare).toBe(true);
  });

  it("lists the team and open invitations; invitations can be cancelled; roles and specialties can change", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const inv = (await t.invite({ name: "Pat Trainer", email, role: "staff", specialty: "personal_training" })).json();
    const team = (await t.req("GET", "/team")).json();
    expect(team.members).toEqual([expect.objectContaining({ role: "owner", specialty: "massage", isYou: true })]);
    expect(team.invites).toEqual([expect.objectContaining({ email, name: "Pat Trainer", role: "staff", specialty: "personal_training" })]);
    expect((await t.req("POST", `/team/invites/${inv.id}/cancel`, {})).statusCode).toBe(200);
    expect((await t.pub("/api/team/invite/open", { token: inv.token })).statusCode).toBe(404);
    expect((await t.req("GET", "/team")).json().invites).toEqual([]);

    // A bookkeeper needs no specialty; anyone else does.
    expect((await t.invite({ email: uniqueEmail(), role: "staff" })).statusCode).toBe(400);
    const keeperEmail = uniqueEmail();
    const k = (await t.invite({ email: keeperEmail, role: "bookkeeper" })).json();
    const keeper = await account(keeperEmail);
    await t.pub("/api/team/invite/accept", { token: k.token }, keeper.cookie);
    expect((await t.req("PUT", `/team/members/${keeper.id}`, { role: "manager", specialty: "esthetician" })).json()).toEqual({ ok: true, servicesAdded: 3 });
    expect((await t.req("PUT", `/team/members/${t.ownerId}`, { role: "admin", specialty: "massage" })).statusCode).toBe(400); // the owner stays the owner
    // Staff cannot see or change the team.
    expect((await t.req("GET", "/team", undefined, keeper.cookie)).statusCode).toBe(403);
    expect((await t.invite({ email: uniqueEmail(), role: "staff", specialty: "massage" }, keeper.cookie)).statusCode).toBe(403);
  });

  it("an unfinished sign-up from an invitation can be removed by the owner, and only that", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const inv = (await t.invite({ name: "Sam Spouse", email, role: "front_desk" })).json();
    expect((await t.req("GET", "/team")).json().invites[0].signUpStartedAt).toBeNull();
    expect((await t.req("POST", `/team/invites/${inv.id}/remove-unfinished`, {})).json().error).toBe("no_unfinished_account");

    // They made the account but never joined.
    const started = await account(email);
    expect((await t.req("GET", "/team")).json().invites[0].signUpStartedAt).toEqual(expect.any(String));
    // Another business can't reach this invitation; staff can't remove anything.
    const other = await setup();
    expect((await other.req("POST", `/team/invites/${inv.id}/remove-unfinished`, {})).statusCode).toBe(404);

    expect((await t.req("POST", `/team/invites/${inv.id}/remove-unfinished`, {})).json()).toEqual({ ok: true });
    expect((await db.query("SELECT 1 FROM users WHERE id = $1", [started.id])).rowCount).toBe(0);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: started.cookie } })).statusCode).toBe(401);
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE action = 'team.unfinished_signup_remove' AND business_id = $1", [t.businessId])).rows;
    expect(audit).toEqual([{ resource_id: started.id, metadata: { invitationId: inv.id } }]);

    // They start again from the same invitation and join.
    const again = await account(email);
    expect((await t.pub("/api/team/invite/accept", { token: inv.token }, again.cookie)).statusCode).toBe(200);

    // Someone on any team is never removed this way.
    const memberEmail = uniqueEmail();
    const theirInv = (await other.invite({ email: memberEmail, role: "bookkeeper" })).json();
    const member = await account(memberEmail);
    await other.pub("/api/team/invite/accept", { token: theirInv.token }, member.cookie);
    const inv2 = (await t.invite({ email: memberEmail, role: "bookkeeper" })).json();
    expect((await t.req("GET", "/team")).json().invites.find((i: { id: string }) => i.id === inv2.id).signUpStartedAt).toBeNull();
    expect((await t.req("POST", `/team/invites/${inv2.id}/remove-unfinished`, {})).statusCode).toBe(409);
    expect((await db.query("SELECT 1 FROM users WHERE id = $1", [member.id])).rowCount).toBe(1);
    expect((await t.req("POST", `/team/invites/${inv2.id}/remove-unfinished`, {}, again.cookie)).statusCode).toBe(403);
  });

  it("someone with upcoming visits cannot be removed until they are moved; then they can", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const inv = (await t.invite({ email, role: "staff", specialty: "massage" })).json();
    const m = await account(email);
    await t.pub("/api/team/invite/accept", { token: inv.token }, m.cookie);
    const clientId = (await t.req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
    await shareClient(app, t.owner.cookie, t.businessId, clientId, [m.id]);
    const appt = (await t.req("POST", "/appointments", { staffUserId: m.id, clientId, date: plusDays(utcToday(), 3), startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id;
    const blocked = await t.req("DELETE", `/team/members/${m.id}`);
    expect(blocked.json().error).toBe("has_visits");
    await t.req("POST", `/appointments/${appt}/cancel`, { date: plusDays(utcToday(), 3) });
    expect((await t.req("DELETE", `/team/members/${m.id}`)).statusCode).toBe(200);
    expect((await t.req("GET", "/staff")).json().staff.map((s: { id: string }) => s.id)).toEqual([t.ownerId]);
    expect((await t.req("DELETE", `/team/members/${t.ownerId}`)).statusCode).toBe(400);
  });

  it("online booking offers each service only with people of its specialty", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const inv = (await t.invite({ email, role: "staff", specialty: "chiropractic" })).json();
    const chiro = await account(email);
    await t.pub("/api/team/invite/accept", { token: inv.token }, chiro.cookie);
    // Owner (massage) works mornings, the chiropractor afternoons.
    const week = [0, 1, 2, 3, 4, 5, 6];
    await t.req("PUT", `/staff/${t.ownerId}/hours`, { hours: week.map((weekday) => ({ weekday, startMinute: 540, endMinute: 720 })) });
    await t.req("PUT", `/staff/${chiro.id}/hours`, { hours: week.map((weekday) => ({ weekday, startMinute: 780, endMinute: 960 })) });
    const services = (await t.req("GET", "/services")).json().services as Array<{ id: string; name: string; specialty: string }>;
    const massage = services.find((s) => s.name === "60-minute massage")!;
    const adjust = services.find((s) => s.name === "Chiropractic adjustment")!;
    const slug = `team-${Date.now()}`;
    await t.req("PUT", "/booking/settings", { enabled: true, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, bookableServiceIds: [massage.id, adjust.id] });
    const day = plusDays(utcToday(), 2);
    const times = async (serviceId: string) => (await app.inject({ method: "GET", url: `/api/book/${slug}/slots?serviceId=${serviceId}&date=${day}` })).json().times as number[];
    const m = await times(massage.id);
    const c = await times(adjust.id);
    expect(m.length).toBeGreaterThan(0);
    expect(c.length).toBeGreaterThan(0);
    expect(m.every((x) => x >= 540 && x < 720)).toBe(true);
    expect(c.every((x) => x >= 780 && x < 960)).toBe(true);
    // Booking a chiropractic time goes to the chiropractor.
    const booked = await app.inject({ method: "POST", url: `/api/book/${slug}`, headers: H, payload: { agreePolicy: true, serviceId: adjust.id, date: day, startMinute: 780, name: "Alex Kim", email: "alex@example.com", phone: "(555) 010-2222" } });
    expect(booked.statusCode).toBe(201);
    const visit = (await t.req("GET", `/appointments?from=${day}&to=${day}`)).json().visits[0];
    expect(visit.staffUserId).toBe(chiro.id);
  });
});
