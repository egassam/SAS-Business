import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { isPlatformAdmin, isPlatformHome } from "../src/platform-billing.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
});
afterAll(async () => {
  await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE is_platform");
  await app.close();
  await db.end();
});

const req = (cookie: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });

describe("No SAS Business's own business (owner, 2026-12-18: separate the two businesses)", () => {
  it("the admin makes it once; the admin page, early list key and software subscriptions move there and leave the practice", async () => {
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE is_platform AND closed_at IS NULL");
    const admin = await signUp(app);
    const as = req(admin.cookie);
    const adminId = (await as("GET", "/api/auth/me")).json().user.id as string;
    const bcs = (await as("POST", "/api/businesses", { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago", state: "KS" })).json().id as string;
    await db.query("UPDATE businesses SET plan_status = 'comped', modules = array_append(modules, 'software'), early_list_key_enc = $2 WHERE id = $1", [bcs, crypto.encrypt("fake-early-key")]);
    expect((await as("GET", "/api/auth/me")).json()).toMatchObject({ platformAdmin: true, platformBusinessId: null });
    // Before it's made, the practice is where the admin's items show.
    expect(await isPlatformHome(db, bcs, adminId)).toBe(true);

    // Nobody else can make it.
    const stranger = await signUp(app);
    expect((await req(stranger.cookie)("POST", "/api/platform/business")).statusCode).toBe(403);

    const made = await as("POST", "/api/platform/business");
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id as string;
    expect((await as("GET", "/api/auth/me")).json()).toMatchObject({ platformAdmin: true, platformBusinessId: id });
    expect(await isPlatformAdmin(db, adminId)).toBe(true);
    const own = (await as("GET", `/api/businesses/${id}`)).json();
    expect(own).toMatchObject({ name: "No SAS Business", templateId: "software", platform: true, hipaa: false, role: "owner", timezone: "America/Chicago", state: "KS", plan: { status: "comped" } });
    expect(own.modules).toEqual(expect.arrayContaining(["software", "accounting"]));
    // It starts empty, with only the admin in it.
    expect((await db.query("SELECT COUNT(*)::int AS n FROM memberships WHERE business_id = $1", [id])).rows[0].n).toBe(1);
    expect((await db.query("SELECT COUNT(*)::int AS n FROM clients WHERE business_id = $1", [id])).rows[0].n).toBe(0);

    // The practice keeps its own data and is still never billed, but loses No SAS Business's items.
    const practice = (await as("GET", `/api/businesses/${bcs}`)).json();
    expect(practice).toMatchObject({ platform: false, plan: { status: "comped" } });
    expect(practice.modules).not.toContain("software");
    const keys = (await db.query("SELECT id, early_list_key_enc FROM businesses WHERE id = ANY($1)", [[bcs, id]])).rows;
    expect(keys.find((k) => k.id === bcs).early_list_key_enc).toBeNull();
    expect(crypto.decrypt(keys.find((k) => k.id === id).early_list_key_enc)).toBe("fake-early-key");
    expect(await isPlatformHome(db, bcs, adminId)).toBe(false);
    expect(await isPlatformHome(db, id, adminId)).toBe(true);

    // The admin page knows it, and lists it.
    const viewRes = await as("GET", "/api/platform/admin");
    expect(viewRes.statusCode, viewRes.body).toBe(200);
    const view = viewRes.json();
    expect(view.platformBusiness).toEqual({ id, member: true });
    expect(view.businesses.find((b: { id: string }) => b.id === id)).toMatchObject({ platform: true, status: "comped" });
    expect(view.businesses.find((b: { id: string }) => b.id === bcs)).toMatchObject({ platform: false });

    // Only one.
    expect((await as("POST", "/api/platform/business")).statusCode).toBe(409);
    const audit = (await db.query("SELECT actor_user_id, metadata FROM audit_events WHERE action = 'platform.business_create' AND business_id = $1", [id])).rows[0];
    expect(audit.metadata).toEqual({ from: bcs });
  });
});
