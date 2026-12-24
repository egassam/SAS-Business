import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { deleteBusiness } from "../src/closing.js";
import type { Db } from "../src/db.js";
import { newBusiness, setupApp } from "./helpers.js";

/** New business types and levels or belts (owner, 2026-12-24). */
let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const studio = () => newBusiness(app, db, { templateId: "studio", kindId: "martial_arts" });

describe("kinds of business", () => {
  it("keeps the kind picked under its type, and refuses one that isn't", async () => {
    const t = await studio();
    expect((await t.req("GET", "")).json()).toMatchObject({ templateId: "studio", kindId: "martial_arts", hipaa: false, menuOff: ["workouts", "training", "lessons", "beauty", "job_addresses", "estimates", "intake", "soap", "statements", "insurance"] });
    await expect(newBusiness(app, db, { templateId: "salon", kindId: "martial_arts" })).rejects.toThrow(/Choose a business type/);
    expect((await (await newBusiness(app, db, { templateId: "salon" })).req("GET", "")).json().kindId).toBeNull();
  });
});

describe("levels", () => {
  it("the owner names, orders and removes them; nobody else does", async () => {
    const t = await studio();
    expect((await t.req("POST", "/levels", { starter: "belts" })).statusCode).toBe(201);
    const list = async () => (await t.req("GET", "/levels")).json().levels as Array<{ id: string; name: string }>;
    expect((await list()).map((l) => l.name).slice(0, 2)).toEqual(["White belt", "Yellow belt"]);
    expect((await t.req("POST", "/levels", { starter: "levels" })).statusCode).toBe(409);
    expect((await t.req("POST", "/levels", { name: "white BELT" })).statusCode).toBe(409);
    expect((await t.req("POST", "/levels", { name: " " })).statusCode).toBe(400);
    expect((await t.req("POST", "/levels", { name: "Red belt" })).statusCode).toBe(201);
    const ids = (await list()).map((l) => l.id);
    expect((await t.req("PUT", "/levels-order", { ids: [...ids].reverse() })).statusCode).toBe(200);
    expect((await list())[0]!.name).toBe("Red belt");
    expect((await t.req("PUT", "/levels-order", { ids: ids.slice(1) })).statusCode).toBe(409);
    expect((await t.req("PUT", `/levels/${ids[0]}`, { name: "First belt" })).statusCode).toBe(200);
    const teacher = await t.member("staff");
    expect((await t.req("GET", "/levels", undefined, teacher.cookie)).statusCode).toBe(200);
    expect((await t.req("POST", "/levels", { name: "Mine" }, teacher.cookie)).statusCode).toBe(403);
    const other = await studio();
    expect((await other.req("PUT", `/levels/${ids[0]}`, { name: "Theirs" })).statusCode).toBe(404);
    expect((await other.req("DELETE", `/levels/${ids[0]}`)).statusCode).toBe(404);
  });

  it("a student's level shows with its date on their record and in the portal", async () => {
    const t = await studio();
    const ids = (await t.req("POST", "/levels", { starter: "belts" })).json().ids as string[];
    const email = `student-${t.slug}@example.com`;
    const c = await t.client("Jamie Rivera", { email });
    const portal = await t.portal(email);
    expect((await portal("GET", "/levels")).json()).toEqual({ people: [] });
    const set = (levelId: string, reachedOn: string, cookie?: string) => t.req("POST", `/clients/${c}/levels`, { levelId, reachedOn }, cookie);
    expect((await set(ids[1]!, day(-10))).statusCode).toBe(201);
    // Added late: an older date goes below the newer one.
    const r = await set(ids[0]!, day(-90));
    expect(r.json().history.map((h: { name: string }) => h.name)).toEqual(["Yellow belt", "White belt"]);
    expect((await set(ids[2]!, day(2))).statusCode).toBe(400);
    const other = await studio();
    const theirs = (await other.req("POST", "/levels", { name: "Theirs" })).json().ids[0] as string;
    expect((await set(theirs, day(0))).statusCode).toBe(400);
    // A provider who can't see the client can't see or set it.
    const stranger = await t.member("staff");
    expect((await set(ids[2]!, day(0), stranger.cookie)).statusCode).toBe(404);
    expect((await t.req("GET", `/clients/${c}/levels`, undefined, stranger.cookie)).statusCode).toBe(404);

    // Off the list, it stays on the record.
    expect((await t.req("DELETE", `/levels/${ids[1]}`)).statusCode).toBe(200);
    expect((await portal("GET", "/levels")).json().people).toEqual([{ id: c, name: "Jamie Rivera", levels: [{ name: "Yellow belt", reachedOn: day(-10) }, { name: "White belt", reachedOn: day(-90) }] }]);
    const entry = (await t.req("GET", `/clients/${c}/levels`)).json().history[0].id as string;
    expect((await t.req("DELETE", `/clients/${c}/levels/${entry}`)).json().history).toHaveLength(1);
    expect(await t.audits("client.level_set")).toHaveLength(2);
    expect((await t.audits("portal.levels_view")).length).toBeGreaterThan(0);

    // Turned off in Modules: gone from the portal. A closed business deletes cleanly.
    await db.query("UPDATE businesses SET menu_off = menu_off || '{levels}' WHERE id = $1", [t.id]);
    expect((await portal("GET", "/levels")).json()).toEqual({ people: [] });
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [t.id]);
    await deleteBusiness(db, t.id);
    expect((await db.query("SELECT 1 FROM client_levels WHERE business_id = $1", [t.id])).rowCount).toBe(0);
  });
});
