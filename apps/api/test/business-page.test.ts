import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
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

async function setup(name = "Healing Hands") {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name, templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "PUT" | "POST", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  return { businessId, ownerId, req, member };
}

const page = (slug: string, extra: object = {}) => ({
  enabled: true, slug, tagline: "Relax, recover, feel like yourself", about: "Licensed massage in Springfield.", address: "12 Elm St, Springfield, IL",
  phone: "(555) 010-0000", email: "hello@healinghands.example", website: "", instagram: "https://instagram.com/healinghands", facebook: "", tiktok: "",
  reviewUrl: "", hoursText: "", showPrices: true, serviceIds: [], ...extra,
});

describe("business page", () => {
  it("publishes a public page with services, prices and opening hours from working hours", async () => {
    const t = await setup();
    const slug = `healing-${Date.now()}`;
    await t.req("POST", "/services", { name: "60-minute massage", durationMinutes: 60, priceCents: 7000 });
    const hidden = (await t.req("POST", "/services", { name: "Staff only", durationMinutes: 30, priceCents: 0 })).json().id;
    await db.query("UPDATE services SET bookable = false WHERE id = $1", [hidden]);
    await db.query("INSERT INTO staff_hours (business_id, user_id, weekday, start_minute, end_minute) VALUES ($1,$2,1,540,1020), ($1,$2,6,600,840)", [t.businessId, t.ownerId]);
    // Not public until turned on.
    expect((await app.inject({ method: "GET", url: `/api/page/${slug}` })).statusCode).toBe(404);
    expect((await t.req("PUT", "/page", page(slug))).json()).toEqual({ ok: true, slug });
    const pub = await app.inject({ method: "GET", url: `/api/page/${slug}` });
    expect(pub.statusCode).toBe(200);
    const p = pub.json();
    expect(p).toMatchObject({ name: "Healing Hands", tagline: "Relax, recover, feel like yourself", instagram: "https://instagram.com/healinghands", bookingPath: null });
    expect(p.services).toEqual([{ name: "60-minute massage", durationMinutes: 60, priceCents: 7000 }]);
    expect(p.hours[0]).toEqual({ day: "Monday", text: "9 AM to 5 PM" });
    expect(p.hours[1]).toEqual({ day: "Tuesday", text: "Closed" });
    expect(p.serviceIds).toBeUndefined();
    // Prices can be hidden, and typed hours replace the worked-out ones.
    await t.req("PUT", "/page", page(slug, { showPrices: false, hoursText: "By appointment" }));
    const p2 = (await app.inject({ method: "GET", url: `/api/page/${slug}` })).json();
    expect(p2.services[0].priceCents).toBeNull();
    expect(p2.hours).toBeNull();
    expect(p2.hoursText).toBe("By appointment");
    // Turned off: gone.
    await t.req("PUT", "/page", page(slug, { enabled: false }));
    expect((await app.inject({ method: "GET", url: `/api/page/${slug}` })).statusCode).toBe(404);
  });

  it("checks the address and links, keeps addresses unique, and is only for marketing roles", async () => {
    const t = await setup();
    const slug = `taken-${Date.now()}`;
    expect((await t.req("PUT", "/page", page("No Spaces"))).json().message).toMatch(/lowercase letters/);
    expect((await t.req("PUT", "/page", page(slug, { website: "javascript:alert(1)" }))).json().message).toMatch(/website link/);
    expect((await t.req("PUT", "/page", page(slug))).statusCode).toBe(200);
    const other = await setup("Other Spa");
    const clash = await other.req("PUT", "/page", page(slug));
    expect(clash.statusCode).toBe(409);
    expect(clash.json().message).toMatch(/taken/);
    expect((await other.req("PUT", "/page", page(slug + "-x", { serviceIds: ["00000000-0000-4000-8000-000000000000"] }))).statusCode).toBe(400);
    for (const role of ["staff", "front_desk", "bookkeeper"]) expect((await t.req("GET", "/page", undefined, await t.member(role))).statusCode).toBe(403);
    // A new page suggests an address from the business name.
    expect((await other.req("GET", "/page")).json().slug).toBe("other-spa");
  });
});
