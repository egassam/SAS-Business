import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";
import { jpegSize } from "../src/social.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id;
  // A massage practice handles health information; two-step sign-in is turned off here as the owner can do.
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  return { businessId, req, member };
}

const special = {
  kind: "special",
  format: "post",
  theme: "brand",
  fields: { headline: "Massage special", body: "Treat yourself this month.", badge: "20% off", cta: "Book online", contact: "(555) 010-0000", person: "", title: "", qr: false, qrUrl: "" },
};

describe("design studio", () => {
  it("saves, lists, changes and deletes designs, with the wording encrypted", async () => {
    const t = await setup();
    const res = await t.req("POST", "/designs", special);
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect(JSON.stringify((await db.query("SELECT * FROM marketing_designs WHERE id = $1", [id])).rows)).not.toContain("Massage special");
    expect((await t.req("GET", "/designs")).json().designs[0]).toMatchObject({ id, kind: "special", format: "post", fields: { headline: "Massage special", badge: "20% off" } });
    expect((await t.req("PUT", `/designs/${id}`, { ...special, theme: "warm", format: "story" })).statusCode).toBe(200);
    expect((await t.req("GET", `/designs/${id}`)).json()).toMatchObject({ theme: "warm", format: "story" });
    expect((await t.req("DELETE", `/designs/${id}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/designs/${id}`)).statusCode).toBe(404);
    const audit = (await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'design.%' ORDER BY seq", [t.businessId])).rows.map((r) => r.action);
    expect(audit).toEqual(["design.create", "design.update", "design.delete"]);
  });

  it("checks the wording, makes QR codes, and gives the business details designs start from", async () => {
    const t = await setup();
    const bad = await t.req("POST", "/designs", { ...special, fields: { ...special.fields, qr: true, qrUrl: "my booking page" } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/starting with https/);
    expect((await t.req("POST", "/designs", { ...special, format: "billboard" })).statusCode).toBe(400);
    const qr = await t.req("GET", `/marketing/qr?url=${encodeURIComponent("https://nosasbusiness.com/book/healing-hands")}`);
    expect(qr.json().svg).toMatch(/^<svg/);
    expect((await t.req("GET", "/marketing/qr?url=javascript:alert(1)")).statusCode).toBe(400);
    expect((await t.req("GET", "/marketing/profile")).json()).toMatchObject({ name: "Healing Hands", templateId: "massage", bookingPath: null });
  });

  it("is for the owner, admins and managers; others can't see another business's designs", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/designs", special)).json().id;
    for (const role of ["staff", "bookkeeper", "front_desk"]) expect((await t.req("GET", "/designs", undefined, await t.member(role))).statusCode).toBe(403);
    expect((await t.req("GET", "/designs", undefined, await t.member("manager"))).statusCode).toBe(200);
    const other = await setup();
    expect((await other.req("GET", `/designs/${id}`)).statusCode).toBe(404);
  });

  it("keeps layout, font, color, photo and the web address; checks them (owner, 2026-12-18)", async () => {
    const t = await setup();
    const fancy = { ...special, theme: "custom", fields: { ...special.fields, layout: "photo", font: "elegant", color: "#7c3aed", photo: "stock:hot-stones", photoY: "top", address: true, qrUrl: "https://app.example/gift/hh" } };
    const id = (await t.req("POST", "/designs", fancy)).json().id;
    expect((await t.req("GET", `/designs/${id}`)).json()).toMatchObject({ theme: "custom", fields: { layout: "photo", font: "elegant", color: "#7c3aed", photo: "stock:hot-stones", photoY: "top", address: true } });
    for (const [change, msg] of [
      [{ layout: "sideways" }, /layout/],
      [{ font: "comic" }, /font/],
      [{ color: "purple" }, /color/],
      [{ photo: "stock:nope" }, /photo again/],
      [{ photo: "https://example.com/x.jpg" }, /photo again/],
      [{ address: true, qrUrl: "" }, /web address/],
    ] as const) {
      const r = await t.req("POST", "/designs", { ...fancy, fields: { ...fancy.fields, ...change } });
      expect(r.statusCode, JSON.stringify(change)).toBe(400);
      expect(r.json().message).toMatch(msg);
    }
    // Another business's photo can't be used.
    const other = await setup();
    const theirs = (await other.req("POST", "/photos", { image: jpeg(2000, 1500), thumb: jpeg(320, 240) })).json().id;
    const r = await t.req("POST", "/designs", { ...fancy, fields: { ...fancy.fields, photo: `mine:${theirs}` } });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/isn't in your photos/);
  });

  it("your photos: add, list, view and remove, encrypted and audited by id; only staff who design (owner, 2026-12-18)", async () => {
    const t = await setup();
    const add = await t.req("POST", "/photos", { image: jpeg(2000, 1500), thumb: jpeg(320, 240) });
    expect(add.statusCode).toBe(201);
    const id = add.json().id as string;
    expect(add.json()).toMatchObject({ width: 2000, height: 1500 });
    const row = (await db.query("SELECT jpeg_enc, thumb_enc FROM business_photos WHERE id = $1", [id])).rows[0];
    expect(jpegSize(row.jpeg_enc)).toBeNull(); // stored encrypted
    expect((await t.req("GET", "/photos")).json()).toMatchObject({ photos: [{ id, width: 2000, height: 1500 }], limit: 200 });
    const full = await t.req("GET", `/photos/${id}`);
    expect(full.headers["cache-control"]).toContain("no-store");
    expect(jpegSize(full.rawPayload)).toEqual({ width: 2000, height: 1500 });
    expect(jpegSize((await t.req("GET", `/photos/${id}?size=thumb`)).rawPayload)).toEqual({ width: 320, height: 240 });
    // A design can use it.
    expect((await t.req("POST", "/designs", { ...special, fields: { ...special.fields, layout: "split", photo: `mine:${id}` } })).statusCode).toBe(201);
    // Not a JPEG, or too big: refused.
    expect((await t.req("POST", "/photos", { image: "data:image/png;base64,iVBORw0KGgo=", thumb: jpeg(320, 240) })).statusCode).toBe(400);
    expect((await t.req("POST", "/photos", { image: jpeg(2000, 1500), thumb: `data:image/jpeg;base64,${Buffer.alloc(320_000).toString("base64")}` })).statusCode).toBe(400);
    // Front desk staff and other businesses can't see them.
    const desk = await t.member("staff");
    expect((await t.req("GET", "/photos", undefined, desk)).statusCode).toBe(403);
    expect((await t.req("GET", `/photos/${id}`, undefined, desk)).statusCode).toBe(403);
    const other = await setup();
    expect((await other.req("GET", `/photos/${id}`)).statusCode).toBe(404);
    expect((await other.req("DELETE", `/photos/${id}`)).statusCode).toBe(404);
    const mgr = await t.member("manager");
    expect((await t.req("DELETE", `/photos/${id}`, undefined, mgr)).statusCode).toBe(200);
    expect((await t.req("GET", `/photos/${id}`)).statusCode).toBe(404);
    const audit = (await db.query("SELECT action, resource_id, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'photo.%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(["photo.add", "photo.list", "photo.view", "photo.view", "photo.remove"]);
    expect(audit.filter((a) => a.action !== "photo.list").every((a) => a.resource_id === id)).toBe(true);
  });
});

/** The smallest file read as a JPEG of this size (fake: no real picture). */
function jpeg(width: number, height: number): string {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  return `data:image/jpeg;base64,${b.toString("base64")}`;
}
