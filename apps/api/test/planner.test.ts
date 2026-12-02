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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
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

const dec = (t: Awaited<ReturnType<typeof setup>>) => t.req("GET", "/posts?from=2026-12-01&to=2026-12-31");

describe("post planner", () => {
  it("fills a month with ideas once, and plans, changes and deletes posts", async () => {
    const t = await setup();
    const fill = (await t.req("POST", "/posts/fill", { month: "2026-12" })).json();
    expect(fill.added).toBeGreaterThan(8);
    let posts = (await dec(t)).json().posts;
    expect(posts).toHaveLength(fill.added);
    expect(posts.every((p: { status: string }) => p.status === "idea")).toBe(true);
    expect(posts.find((p: { date: string }) => p.date === "2026-12-24").caption).toMatch(/Healing Hands gift certificate/);
    // Filling again adds nothing.
    expect((await t.req("POST", "/posts/fill", { month: "2026-12" })).json()).toEqual({ added: 0, skipped: fill.added });
    // Captions are encrypted.
    expect(JSON.stringify((await db.query("SELECT * FROM marketing_posts WHERE business_id = $1", [t.businessId])).rows)).not.toContain("gift certificate");

    const design = (await t.req("POST", "/designs", { kind: "special", format: "post", theme: "brand", fields: { headline: "Holiday special", body: "", badge: "", cta: "", contact: "", person: "", title: "", qr: false, qrUrl: "" } })).json().id;
    const res = await t.req("POST", "/posts", { date: "2026-12-12", channels: ["instagram", "tiktok"], status: "planned", caption: "Holiday special! Book now.", notes: "Use the red design", designId: design });
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    expect((await t.req("PUT", `/posts/${id}`, { date: "2026-12-13", channels: ["instagram"], status: "posted", caption: "Holiday special! Book now.", notes: "", designId: design })).statusCode).toBe(200);
    posts = (await dec(t)).json().posts;
    expect(posts.find((p: { id: string }) => p.id === id)).toMatchObject({ date: "2026-12-13", status: "posted", channels: ["instagram"], designId: design });
    expect((await t.req("DELETE", `/posts/${id}`)).statusCode).toBe(200);
    expect((await dec(t)).json().posts.some((p: { id: string }) => p.id === id)).toBe(false);
  });

  it("checks posts and who may plan", async () => {
    const t = await setup();
    expect((await t.req("POST", "/posts", { date: "2026-12-12", channels: [], caption: "Hi" })).json().message).toMatch(/Choose where/);
    expect((await t.req("POST", "/posts", { date: "2026-12-12", channels: ["instagram"], caption: "" })).json().message).toMatch(/Write the caption/);
    expect((await t.req("POST", "/posts", { date: "2026-12-12", channels: ["myspace"], caption: "Hi" })).statusCode).toBe(400);
    const other = await setup();
    const foreign = (await other.req("POST", "/designs", { kind: "special", format: "post", theme: "brand", fields: { headline: "X", body: "", badge: "", cta: "", contact: "", person: "", title: "", qr: false, qrUrl: "" } })).json().id;
    expect((await t.req("POST", "/posts", { date: "2026-12-12", channels: ["instagram"], caption: "Hi", designId: foreign })).json().message).toBe("That design was not found.");
    for (const role of ["staff", "front_desk", "bookkeeper"]) {
      expect((await t.req("GET", "/posts?from=2026-12-01&to=2026-12-31", undefined, await t.member(role))).statusCode).toBe(403);
    }
  });
});
