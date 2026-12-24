import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { allPartsOn, H, lastPortalCode, portalCodes, setupApp, signUp } from "./helpers.js";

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

/** A business with the portal on, a client (two family members on one email) and someone else. */
async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "UTC" } })).json().id;
  await allPartsOn(db, businessId);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const svc = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  const slug = `portal-${++n}-${Date.now() % 100000}`;
  await req("PUT", "/booking/settings", { enabled: false, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0 });
  const email = `jamie.${n}.${Date.now()}@example.com`;
  const jamie = (await req("POST", "/clients", { name: "Jamie Rivera", phone: "555-010-0101", email: email.toUpperCase() })).json().id;
  const riley = (await req("POST", "/clients", { name: "Riley Rivera", email })).json().id;
  const other = (await req("POST", "/clients", { name: "Sam Lee", email: `sam.${n}@example.com` })).json().id;
  const book = async (clientId: string, date: string, startMinute: number) =>
    (await req("POST", "/appointments", { staffUserId: ownerId, clientId, serviceId: svc, date, startMinute, durationMinutes: 60, allowOutsideHours: true })).json();
  const pub = (method: "GET" | "POST" | "PUT", url: string, payload?: object, portalCookie?: string) =>
    app.inject({ method, url: `/api/portal/${slug}${url}`, headers: { ...(method === "GET" ? {} : H), ...(portalCookie ? { cookie: portalCookie } : {}) }, ...(payload ? { payload } : {}) });
  return { cookie, businessId, ownerId, req, svc, slug, email, jamie, riley, other, book, pub };
}

async function signIn(t: Awaited<ReturnType<typeof setup>>) {
  await t.pub("POST", "/code", { email: t.email });
  const res = await t.pub("POST", "/login", { email: t.email, code: lastPortalCode(t.email) });
  expect(res.statusCode).toBe(200);
  const c = res.cookies.find((x) => x.name === "sas_portal")!;
  expect(c).toMatchObject({ httpOnly: true, path: "/api/portal", sameSite: "Strict" });
  return `sas_portal=${c.value}`;
}

describe("client portal", () => {
  it("is off until the owner turns it on", async () => {
    const t = await setup();
    expect((await t.pub("GET", "")).statusCode).toBe(404);
    const settings = (await t.req("GET", "/booking/settings")).json();
    expect(settings.portalEnabled).toBe(false);
    await t.req("PUT", "/booking/settings", { enabled: false, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
    const page = await t.pub("GET", "");
    expect(page.statusCode).toBe(200);
    expect(page.json()).toMatchObject({ business: "Healing Hands", bookingPath: null });
  });

  it("signs in with an emailed code; an unknown email gets the same answer and no email", async () => {
    const t = await setup();
    await t.req("PUT", "/booking/settings", { enabled: true, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
    const sent = portalCodes.length;
    const unknown = await t.pub("POST", "/code", { email: "nobody@example.com" });
    expect(unknown.statusCode).toBe(200);
    expect(portalCodes.length).toBe(sent);
    const known = await t.pub("POST", "/code", { email: t.email });
    expect(Object.keys(known.json())).toEqual(Object.keys(unknown.json()));
    expect(portalCodes.length).toBe(sent + 1);
    // A wrong code, then the right one; it works once.
    const code = lastPortalCode(t.email);
    expect((await t.pub("POST", "/login", { email: t.email, code: code === "000000" ? "111111" : "000000" })).statusCode).toBe(401);
    const ok = await t.pub("POST", "/login", { email: t.email, code });
    expect(ok.statusCode).toBe(200);
    expect((await t.pub("POST", "/login", { email: t.email, code })).statusCode).toBe(401);
    expect((await t.pub("GET", "")).json().bookingPath).toBe(`/book/${t.slug}`);
  });

  it("locks the code after 5 wrong tries", async () => {
    const t = await setup();
    await t.req("PUT", "/booking/settings", { enabled: false, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
    await t.pub("POST", "/code", { email: t.email });
    const code = lastPortalCode(t.email);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await t.pub("POST", "/login", { email: t.email, code: wrong });
    expect((await t.pub("POST", "/login", { email: t.email, code })).statusCode).toBe(401);
  });

  it("shows only this email's people: visits, forms due and contact choices", async () => {
    const t = await setup();
    await t.req("PUT", "/booking/settings", { enabled: false, slug: t.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
    const today = utcToday();
    const soon = await t.book(t.jamie, plusDays(today, 5), 600);
    await t.book(t.riley, plusDays(today, 6), 660);
    await t.book(t.jamie, plusDays(today, -10), 600);
    const others = await t.book(t.other, plusDays(today, 5), 720);
    const cookie = await signIn(t);
    const me = (await t.pub("GET", "/me", undefined, cookie)).json();
    expect(me.clients.map((c: { name: string }) => c.name).sort()).toEqual(["Jamie Rivera", "Riley Rivera"]);
    expect(me.upcoming).toHaveLength(2);
    expect(me.upcoming[0]).toMatchObject({ appointmentId: soon.id, clientName: "Jamie Rivera", service: "60-minute massage", canChange: true });
    expect(me.past).toHaveLength(1);
    expect(JSON.stringify(me)).not.toContain("Sam Lee");
    expect(me.upcoming.some((v: { appointmentId: string }) => v.appointmentId === others.id)).toBe(false);
    expect(me.forms.length).toBe(2); // consent and health history are due for both

    // A change link for their own visit opens the same page as the email link; not for someone else's.
    const link = await t.pub("POST", "/visit-link", { appointmentId: soon.id, date: plusDays(today, 5) }, cookie);
    expect(link.statusCode).toBe(200);
    const visit = await app.inject({ method: "POST", url: "/api/visit/open", headers: H, payload: { token: link.json().token } });
    expect(visit.json()).toMatchObject({ date: plusDays(today, 5), startMinute: 600, canChange: true });
    expect((await t.pub("POST", "/visit-link", { appointmentId: others.id, date: plusDays(today, 5) }, cookie)).statusCode).toBe(404);

    // A forms link for their own forms; not for someone else.
    const forms = await t.pub("POST", "/forms-link", { clientId: t.riley }, cookie);
    expect(forms.statusCode).toBe(200);
    const opened = await app.inject({ method: "POST", url: "/api/intake/open", headers: H, payload: { token: forms.json().token } });
    expect(opened.statusCode).toBe(200);
    expect((await t.pub("POST", "/forms-link", { clientId: t.other }, cookie)).statusCode).toBe(404);

    // Contact choices.
    const put = await t.pub("PUT", "/contact", { clientId: t.jamie, phone: "555-010-0202", emailReminders: true, marketingEmails: false }, cookie);
    expect(put.statusCode).toBe(200);
    const jamie = (await t.pub("GET", "/me", undefined, cookie)).json().clients.find((c: { id: string }) => c.id === t.jamie);
    expect(jamie).toMatchObject({ phone: "555-010-0202", emailReminders: true, marketingEmails: false });
    expect((await t.pub("PUT", "/contact", { clientId: t.other, phone: "1", emailReminders: false, marketingEmails: false }, cookie)).statusCode).toBe(404);

    // The activity log has ids only: never the email address.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'portal.%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["portal.code_sent", "portal.login", "portal.view", "portal.contact_update"]));
    expect(JSON.stringify(audit)).not.toContain(t.email);
  });

  it("a session works only for its own business, ends on sign out, and ends when the email is removed", async () => {
    const t = await setup();
    const u = await setup();
    for (const x of [t, u]) await x.req("PUT", "/booking/settings", { enabled: false, slug: x.slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true });
    const cookie = await signIn(t);
    expect((await u.pub("GET", "/me", undefined, cookie)).statusCode).toBe(401);
    expect((await t.pub("GET", "/me")).statusCode).toBe(401);
    // The business takes the email off both records: the session ends.
    await t.req("PUT", `/clients/${t.jamie}`, { name: "Jamie Rivera", phone: "", email: "" });
    await t.req("PUT", `/clients/${t.riley}`, { name: "Riley Rivera", phone: "", email: "" });
    expect((await t.pub("GET", "/me", undefined, cookie)).statusCode).toBe(401);
    const again = await signIn(u);
    await u.pub("POST", "/logout", {}, again);
    expect((await u.pub("GET", "/me", undefined, again)).statusCode).toBe(401);
  });
});
