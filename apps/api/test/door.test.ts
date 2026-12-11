import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

// Fake data only. A stand-in for Kisi: key "kisi_good" sees two doors; lock 404 is gone.
const unlocks: Array<{ lock: string; body: string; auth: string }> = [];
let kisiServer: Server;
let kisiDown = false;
let app: FastifyInstance;
let db: Db;
const PUBLIC = "https://app.example.com";
// The gym (fake): a point in Manhattan, Kansas.
const GYM = { lat: 39.1836, lng: -96.5717 };

beforeAll(async () => {
  kisiServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, json: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      if (kisiDown) return send(503, { message: "down" });
      if (req.headers.authorization !== "KISI-LOGIN kisi_good_key_123") return send(401, { message: "Unauthorized" });
      const url = new URL(req.url!, "http://x");
      if (req.method === "GET" && url.pathname === "/locks") return send(200, [{ id: 101, name: "Front door" }, { id: 102, name: "Back door" }]);
      const m = url.pathname.match(/^\/locks\/(\w+)\/unlock$/);
      if (req.method === "POST" && m) {
        if (m[1] === "404") return send(404, { message: "Not found" });
        unlocks.push({ lock: m[1]!, body, auth: req.headers.authorization! });
        return send(200, { message: "Unlocked!" });
      }
      send(404, { message: "Not found" });
    });
  });
  await new Promise<void>((r) => kisiServer.listen(0, "127.0.0.1", r));
  ({ app, db } = await setupApp({ KISI_API_BASE: `http://127.0.0.1:${(kisiServer.address() as AddressInfo).port}`, PUBLIC_URL: PUBLIC }));
});
afterAll(async () => {
  await new Promise<void>((r) => kisiServer.close(() => r()));
  await app.close();
  await db.end();
});

const today = () => new Date().toISOString().slice(0, 10);
let n = 0;
const PLAN = {
  name: "Unlimited", access: "unlimited", period: "month", priceCents: 5000, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0,
  discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false, online: false,
};
const allWeek = (d: { open: number; close: number } | null) => Array.from({ length: 7 }, () => d);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const remoteAddress = `10.8.${n % 250}.${(++n % 250) + 1}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const pub = (url: string, payload: object) => app.inject({ method: "POST", url: `/api${url}`, remoteAddress, headers: H, payload });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const plan = async (extra: object = {}) => (await req("POST", "/membership-plans", { ...PLAN, ...extra })).json().id as string;
  const signUpMember = async (planId: string, name = "Jamie Rivera") => {
    const clientId = (await req("POST", "/clients", { name })).json().id as string;
    const r = await req("POST", "/memberships", { planId, clientId, agreed: true, signedName: name });
    expect(r.statusCode).toBe(201);
    const accountId = r.json().id as string;
    const url = (await req("GET", `/memberships/${accountId}/link`)).json().url as string;
    const token = /\/member#([A-Za-z0-9_-]+)$/.exec(url)![1]!;
    const view = (await pub("/member/view", { token })).json();
    return { accountId, token, memberId: view.people[0].id as string, view };
  };
  const settings = (extra: object = {}) =>
    req("PUT", "/door-settings", { lockId: "101", lockName: "Front door", lat: GYM.lat, lng: GYM.lng, radiusMeters: 46, hours: null, membersOn: true, ...extra });
  return { businessId, req, pub, member, plan, signUpMember, settings };
}

describe("opening the door (Kisi)", () => {
  it("the owner connects Kisi, picks the door, sets its place and hours, and tries it", async () => {
    const t = await setup();
    let s = (await t.req("GET", "/door-settings")).json();
    expect(s).toMatchObject({ connected: false, staffReady: false, membersOn: false });
    expect(s.needs).toHaveLength(3);
    // Only the owner.
    expect((await t.req("GET", "/door-settings", undefined, await t.member("front_desk"))).statusCode).toBe(403);

    expect((await t.req("POST", "/door-settings/kisi", { apiKey: "kisi_wrong_key_99" })).json()).toMatchObject({ error: "kisi_refused" });
    const c = await t.req("POST", "/door-settings/kisi", { apiKey: "kisi_good_key_123" });
    expect(c.statusCode).toBe(200);
    expect(c.json()).toMatchObject({ connected: true, locks: [{ id: "101", name: "Front door" }, { id: "102", name: "Back door" }] });
    // Kept encrypted.
    const stored = (await db.query("SELECT kisi_api_key_enc FROM businesses WHERE id = $1", [t.businessId])).rows[0].kisi_api_key_enc as string;
    expect(stored).not.toContain("kisi_good");

    // Members can't be switched on before the door has a place.
    expect((await t.settings({ lat: null, lng: null })).statusCode).toBe(400);
    expect((await t.settings({ hours: allWeek({ open: 600, close: 500 }) })).statusCode).toBe(400);
    s = (await t.settings({ hours: allWeek({ open: 300, close: 1380 }) })).json();
    expect(s).toMatchObject({ staffReady: true, membersOn: true, lockName: "Front door", needs: [] });
    expect(s.hours[1]).toEqual({ open: 300, close: 1380 });

    const before = unlocks.length;
    expect((await t.req("POST", "/door/test")).statusCode).toBe(200);
    expect(unlocks.slice(before)).toEqual([{ lock: "101", body: "{}", auth: "KISI-LOGIN kisi_good_key_123" }]);
    expect((await db.query("SELECT how, outcome FROM door_opens WHERE business_id = $1", [t.businessId])).rows).toEqual([{ how: "test", outcome: "opened" }]);

    // Disconnecting turns it off for members.
    expect((await t.req("DELETE", "/door-settings/kisi")).json()).toMatchObject({ connected: false, membersOn: false, staffReady: false });
  });

  it("a member in good standing opens it from their page at the gym, within hours; it counts as today's check-in once", async () => {
    const t = await setup();
    const planId = await t.plan();
    const m = await t.signUpMember(planId);
    expect(m.view.door).toBeNull();
    await t.req("POST", "/door-settings/kisi", { apiKey: "kisi_good_key_123" });
    await t.settings();
    const view = (await t.pub("/member/view", { token: m.token })).json();
    expect(view.door).toEqual({ hoursToday: "The door can be opened any time." });

    const at = (extra: object = {}) => t.pub("/member/door", { token: m.token, memberId: m.memberId, lat: GYM.lat + 0.0001, lng: GYM.lng, accuracy: 10, ...extra });
    // From across town: refused.
    const far = await at({ lat: GYM.lat + 0.02 });
    expect(far.statusCode).toBe(403);
    expect(far.json().error).toBe("too_far");
    // Someone else's member id: not found.
    expect((await at({ memberId: "00000000-0000-4000-8000-000000000000" })).statusCode).toBe(404);

    const before = unlocks.length;
    const r = await at();
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, checkedIn: true });
    expect(unlocks.length).toBe(before + 1);
    // Only the lock id goes to Kisi: no name, no location.
    expect(unlocks.at(-1)!.body).toBe("{}");
    // Again the same day (came back in): opens, no second check-in.
    expect((await at()).json()).toEqual({ ok: true, checkedIn: false });
    expect((await db.query("SELECT COUNT(*)::int AS n FROM membership_checkins WHERE member_id = $1", [m.memberId])).rows[0].n).toBe(1);
    // The location is never kept: not in the open record, not in the audit log.
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'membership.door_open' ORDER BY seq", [t.businessId])).rows;
    expect(JSON.stringify(audit)).not.toContain(String(GYM.lat).slice(0, 5));
    expect(audit.map((a) => a.metadata.reason ?? "ok")).toEqual(["too_far", "ok", "ok"]);

    // Outside the door hours (closed all week here): refused with today's hours.
    await t.settings({ hours: allWeek(null) });
    const closed = await at();
    expect(closed.statusCode).toBe(403);
    expect(closed.json().message).toContain("The door is closed today.");

    // Frozen: refused.
    await t.settings({ hours: null });
    await db.query("UPDATE member_accounts SET frozen_at = now(), frozen_on = $2 WHERE id = $1", [m.accountId, today()]);
    const frozen = await at();
    expect(frozen.statusCode).toBe(403);
    expect(frozen.json().message).toContain("frozen");

    // Owner switches it off for members: the button goes away and opening is refused.
    await db.query("UPDATE member_accounts SET frozen_at = NULL, frozen_on = NULL WHERE id = $1", [m.accountId]);
    await t.settings({ membersOn: false });
    expect((await t.pub("/member/view", { token: m.token })).json().door).toBeNull();
    expect((await at()).json().error).toBe("door_off");
  });

  it("a visits plan stops opening it once the month's visits are used", async () => {
    const t = await setup();
    const m = await t.signUpMember(await t.plan({ name: "4 visits", access: "visits", visitsPerMonth: 1 }));
    await t.req("POST", "/door-settings/kisi", { apiKey: "kisi_good_key_123" });
    await t.settings();
    await db.query("INSERT INTO membership_checkins (business_id, account_id, member_id, client_id, visit_date) SELECT business_id, account_id, id, client_id, $2::date - 1 FROM membership_members WHERE id = $1", [m.memberId, today()]);
    const r = await t.pub("/member/door", { token: m.token, memberId: m.memberId, lat: GYM.lat, lng: GYM.lng, accuracy: 5 });
    if (today().slice(8) === "01") expect(r.statusCode).toBe(200); // yesterday was last month
    else expect(r.json().error).toBe("no_visits_left");
  });

  it("staff open it from the check-in screen for someone checked in today; a Kisi failure is reported", async () => {
    const t = await setup();
    const m = await t.signUpMember(await t.plan());
    const desk = await t.member("front_desk");
    expect((await t.req("GET", "/door/status", undefined, desk)).json()).toEqual({ ready: false });
    await t.req("POST", "/door-settings/kisi", { apiKey: "kisi_good_key_123" });
    await t.settings({ lat: null, lng: null, membersOn: false });
    // Staff can open it without the door's place (only members need that).
    expect((await t.req("GET", "/door/status", undefined, desk)).json()).toEqual({ ready: true });
    expect((await t.req("POST", "/door/open", { memberId: m.memberId }, desk)).json().error).toBe("not_checked_in");
    expect((await t.req("POST", "/check-in", { memberId: m.memberId }, desk)).json().checkedIn).toBe(true);
    const before = unlocks.length;
    expect((await t.req("POST", "/door/open", { memberId: m.memberId }, desk)).statusCode).toBe(200);
    expect(unlocks.length).toBe(before + 1);

    kisiDown = true;
    try {
      const r = await t.req("POST", "/door/open", { memberId: m.memberId }, desk);
      expect(r.statusCode).toBe(502);
      expect(r.json().message).toContain("didn't open");
    } finally {
      kisiDown = false;
    }
    expect((await db.query("SELECT how, outcome FROM door_opens WHERE business_id = $1 ORDER BY created_at", [t.businessId])).rows).toEqual([
      { how: "staff", outcome: "opened" },
      { how: "staff", outcome: "failed" },
    ]);
  });
});
