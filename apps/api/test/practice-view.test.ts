import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp({ RATE_LIMIT_PER_MINUTE: "2000" }));
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function setup() {
  const owner = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "Fake Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET plan_status = 'practice' WHERE id = $1", [id]);
  const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object, cookie = owner.cookie) => app.inject({ method, url: `/api/businesses/${id}${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: owner.cookie } })).json().user.id as string;
  const client = async (name: string, email?: string) => (await call("POST", "/clients", { name, ...(email ? { email } : {}) })).json().id as string;
  const viewAs = (clientId: string, page: string, cookie?: string) => call("POST", "/practice/view-as", { clientId, page }, cookie);
  /** The client's side, with the cookie View as client gave. */
  const side = (r: Awaited<ReturnType<typeof viewAs>>) => {
    const c = r.cookies[0]!;
    return (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, headers: { ...H, cookie: `${c.name}=${c.value}` }, ...(payload ? { payload } : {}) });
  };
  return { id, me, call, client, viewAs, side };
}

describe("view as client", () => {
  it("opens one fake client's portal and workouts with no code, and what they do there is saved", async () => {
    const t = await setup();
    const same = "family@example.com";
    const avery = await t.client("Avery Sample", same);
    const blake = await t.client("Blake Testwell", same);
    const none = await t.client("Casey Placeholder"); // no email at all

    const p = await t.viewAs(avery, "portal");
    expect(p.statusCode, p.body).toBe(200);
    expect(p.cookies[0]).toMatchObject({ name: "sas_portal", path: "/api/portal", httpOnly: true, sameSite: "Strict" });
    const slug = p.json().path.split("/").pop() as string;
    const me = (await t.side(p)("GET", `/api/portal/${slug}/me`)).json();
    // Only the one client, though another has the same email.
    expect(me.clients.map((c: { id: string }) => c.id)).toEqual([avery]);
    expect(me.bookingPath).toBe(`/book/${slug}`);
    expect((await t.side(await t.viewAs(none, "portal"))("GET", `/api/portal/${slug}/me`)).json().clients).toEqual([expect.objectContaining({ id: none, email: "" })]);

    expect((await t.viewAs(avery, "workouts")).json().error).toBe("workouts_off");
    await t.call("PUT", "/fitness", { on: true });
    await t.call("POST", "/fitness/exercises/starter", {});
    expect((await t.viewAs(avery, "workouts")).json().error).toBe("no_workouts");
    await t.call("PUT", `/fitness/clients/${avery}/trainers`, { trainers: [t.me] });
    await t.call("PUT", `/fitness/clients/${blake}/trainers`, { trainers: [t.me] });
    const w = await t.viewAs(avery, "workouts");
    expect(w.statusCode, w.body).toBe(200);
    const gym = w.json().path.split("/").pop() as string;
    const phone = t.side(w);
    const page = (await phone("GET", `/api/workouts/${gym}`)).json();
    expect(page.people).toEqual([{ id: avery, name: "Avery", access: "full" }]);
    const goals = await phone("GET", `/api/workouts/${gym}/people/${avery}/history`);
    expect(goals.statusCode).toBe(200);
    expect((await phone("GET", `/api/workouts/${gym}/people/${blake}/history`)).statusCode).toBe(404);

    // From the portal viewed as Avery: Avery's workouts only, and Back to the app ends those too.
    const open = await t.side(p)("POST", `/api/portal/${slug}/workouts`, {});
    expect(open.statusCode, open.body).toBe(200);
    const via = { cookie: `sas_workout_portal=${open.cookies.find((c) => c.name === "sas_workout_portal")!.value}` };
    const viaPeople = async () => (await app.inject({ method: "GET", url: `/api/workouts/${gym}`, headers: via })).json().people;
    expect(await viaPeople()).toEqual([{ id: avery, name: "Avery", access: "full" }]);
    await t.side(p)("POST", p.json().signOut, {});
    expect(await viaPeople()).toEqual([]);

    // Back to the app ends it.
    expect((await phone("POST", w.json().signOut, {})).statusCode).toBe(200);
    expect((await phone("GET", `/api/workouts/${gym}`)).json().people).toEqual([]);
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'practice.view_as' ORDER BY occurred_at", [t.id])).rows;
    expect(audit.map((a) => [a.resource_id, a.metadata.page])).toEqual([[avery, "portal"], [none, "portal"], [avery, "workouts"]]);
    expect(JSON.stringify(audit)).not.toMatch(/Avery|example\.com/);
  });

  it("never in a real business, not even with a session made while it was practice; not for people who can't see the client; ends after 8 hours", async () => {
    const t = await setup();
    const avery = await t.client("Avery Sample", "avery@example.com");
    await t.call("PUT", "/fitness", { on: true });
    await t.call("PUT", `/fitness/clients/${avery}/trainers`, { trainers: [t.me] });
    const [p, w] = [await t.viewAs(avery, "portal"), await t.viewAs(avery, "workouts")];
    const portal = () => t.side(p)("GET", `/api/portal/${p.json().path.split("/").pop()}/me`);
    const people = async () => (await t.side(w)("GET", `/api/workouts/${w.json().path.split("/").pop()}`)).json().people;
    expect((await portal()).statusCode).toBe(200);
    expect(await people()).toHaveLength(1);

    // Someone who can't open this client, and someone not in the business.
    const other = await signUp(app);
    expect((await t.viewAs(avery, "portal", other.cookie)).statusCode).toBe(404);
    const otherId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: other.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'staff')", [t.id, otherId]);
    expect((await t.viewAs(avery, "portal", other.cookie)).statusCode).toBe(404);
    await db.query("UPDATE clients SET share_all = true WHERE id = $1", [avery]);
    expect((await t.viewAs(avery, "portal", other.cookie)).statusCode).toBe(200);
    await db.query("UPDATE memberships SET role = 'bookkeeper' WHERE business_id = $1 AND user_id = $2", [t.id, otherId]);
    expect((await t.viewAs(avery, "portal", other.cookie)).statusCode).toBe(403);
    const elsewhere = await setup();
    expect((await elsewhere.viewAs(avery, "portal")).statusCode).toBe(404);

    // A real business: refused, and an old session is worth nothing.
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [t.id]);
    expect((await t.viewAs(avery, "portal")).json().error).toBe("not_practice");
    expect(await people()).toEqual([]);
    expect((await portal()).statusCode).toBe(401);
    await db.query("UPDATE businesses SET plan_status = 'practice' WHERE id = $1", [t.id]);
    expect(await people()).toHaveLength(1);
    await db.query("UPDATE fitness_phones SET created_at = now() - interval '9 hours' WHERE business_id = $1", [t.id]);
    expect(await people()).toEqual([]);
  });

  it("ends when the viewed client is merged into another record", async () => {
    const t = await setup();
    const [keep, dup] = [await t.client("Avery Sample"), await t.client("Avery Sample")];
    const p = await t.viewAs(dup, "portal");
    const me = () => t.side(p)("GET", `/api/portal/${p.json().path.split("/").pop()}/me`);
    expect((await me()).statusCode).toBe(200);
    const merged = await t.call("POST", `/clients/${keep}/merge`, { duplicateId: dup });
    expect(merged.statusCode, merged.body).toBe(200);
    expect((await me()).statusCode).toBe(401);
  });

  it("turns the client pages on once, with times to book, and leaves them as someone set them after that", async () => {
    const t = await setup();
    const avery = await t.client("Avery Sample");
    await t.viewAs(avery, "portal");
    const b = (await db.query("SELECT booking_slug, portal_enabled, booking_enabled FROM businesses WHERE id = $1", [t.id])).rows[0];
    expect(b).toMatchObject({ booking_slug: expect.stringMatching(/^practice-[0-9a-f]{10}$/), portal_enabled: true, booking_enabled: true });
    expect((await db.query("SELECT 1 FROM staff_hours WHERE business_id = $1 AND user_id = $2", [t.id, t.me])).rowCount).toBe(5);
    await db.query("UPDATE businesses SET portal_enabled = false WHERE id = $1", [t.id]);
    expect((await t.viewAs(avery, "portal")).json().error).toBe("portal_off");
  });
});
