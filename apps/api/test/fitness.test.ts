import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { forgetFormerMembers } from "../src/fitness.js";
import { type RecordingAi, H, lastPortalCode, portalCodes, setupApp, signUp, uniqueEmail } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let ai: RecordingAi;
beforeAll(async () => {
  ({ app, db, ai } = await setupApp({ PUBLIC_URL: "https://app.example.com", RATE_LIMIT_PER_MINUTE: "2000" }));
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const PLAN = { name: "Unlimited", access: "unlimited", period: "month", priceCents: 0, signupFeeCents: 0, minTermMonths: 0, earlyCancelFeeCents: 0, discountPercent: 0, family: "none", addonCents: 0, maxPeople: 1, taxable: false };
type M = "GET" | "POST" | "PUT" | "DELETE";

async function gym() {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const req = (method: M, url: string, payload?: object, c = cookie) => app.inject({ method, url: `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const staff = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [id, userId, role]);
    return { cookie: u.cookie, userId };
  };
  const client = async (name: string, email = uniqueEmail()) => ({ id: (await req("POST", "/clients", { name, email })).json().id as string, email });
  const planId = (await req("POST", "/membership-plans", PLAN)).json().id as string;
  const join = async (clientId: string) => (await req("POST", "/memberships", { planId, clientId, agreed: true, signedName: "Jamie Rivera" })).json().id as string;
  expect((await req("PUT", "/fitness", { on: true })).statusCode).toBe(200);
  expect((await req("POST", "/fitness/exercises/starter", {})).json().added).toBeGreaterThan(20);
  const code = (await req("GET", "/fitness")).json().link.split("/").pop() as string;
  const pub = (method: M, url: string, payload?: object, c = "") => app.inject({ method, url: `/api/workouts/${code}${url}`, headers: { ...H, ...(c ? { cookie: c } : {}) }, ...(payload ? { payload } : {}) });
  const phone = async (email: string) => {
    expect((await pub("POST", "/code", { email })).statusCode).toBe(200);
    const r = await pub("POST", "/login", { email, code: lastPortalCode(email) });
    expect(r.statusCode, r.body).toBe(200);
    const k = r.cookies.find((x) => x.name === "sas_workout")!;
    return { cookie: `sas_workout=${k.value}`, k, people: r.json().people as Array<{ id: string; name: string; access: string }> };
  };
  const exercises = (await pub("GET", "")).json().exercises as Array<{ id: string; code: string; name: string; swaps: string[]; areas: string[] }>;
  const ex = (name: string) => exercises.find((e) => e.name === name)!;
  return { id, cookie, req, staff, client, join, code, pub, phone, ex };
}
const aSet = (exerciseId: string, extra: object = {}) => ({ id: randomUUID(), exerciseId, at: new Date().toISOString(), set: { weight: 135, reps: 8 }, ...extra });

describe("workouts: the sign on a machine", () => {
  it("shows anyone how to use it, takes a broken report, and nothing about people; off means not found", async () => {
    const t = await gym();
    const page = await t.pub("GET", "");
    expect(page.json()).toMatchObject({ business: "Iron Oak Gym", people: [] });
    const press = t.ex("Leg press");
    expect((await t.pub("POST", `/exercises/${press.code}/broken`, { note: "The seat is stuck" })).statusCode).toBe(201);
    expect((await db.query("SELECT note_enc FROM fitness_broken WHERE business_id = $1", [t.id])).rows[0].note_enc).not.toContain("seat");
    expect((await t.pub("GET", "")).json().exercises.find((e: { name: string }) => e.name === "Leg press").broken).toBe(true);
    // Everyone on the team sees it, the front desk too, and marks it fixed.
    const desk = await t.staff("front_desk");
    const b = (await t.req("GET", "/fitness", undefined, desk.cookie)).json().broken;
    expect(b).toMatchObject([{ name: "Leg press", note: "The seat is stuck" }]);
    expect((await t.req("POST", `/fitness/broken/${b[0].id}/fixed`, {}, desk.cookie)).statusCode).toBe(200);
    expect((await t.req("GET", "/fitness")).json().broken).toEqual([]);
    const signs = (await t.req("GET", "/fitness/signs")).json().signs;
    expect(signs.find((s: { name: string }) => s.name === "Leg press").url).toBe(`https://app.example.com/workout/${t.code}/${press.code}`);
    await t.req("PUT", "/fitness", { on: false });
    expect((await t.pub("GET", "")).statusCode).toBe(404);
  });

  it("the exercise list: only providers change it, links must be https, and logged ones keep what's written down", async () => {
    const t = await gym();
    const desk = await t.staff("front_desk");
    const body = { name: "Sled push", measure: "weight_reps", areas: ["thighs"], swaps: [t.ex("Leg curl").id] };
    expect((await t.req("POST", "/fitness/exercises", body, desk.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", "/fitness/exercises", { ...body, videoUrl: "javascript:alert(1)" })).statusCode).toBe(400);
    const other = await gym();
    expect((await t.req("POST", "/fitness/exercises", { ...body, swaps: [other.ex("Leg curl").id] })).statusCode).toBe(400);
    const id = (await t.req("POST", "/fitness/exercises", { ...body, videoUrl: "https://youtu.be/abc" })).json().id;
    expect((await other.req("PUT", `/fitness/exercises/${id}`, body)).statusCode).toBe(404);
    const c = await t.client("Jamie Rivera");
    await t.join(c.id);
    const p = await t.phone(c.email);
    await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(id)] }, p.cookie);
    expect((await t.req("PUT", `/fitness/exercises/${id}`, { ...body, measure: "reps" })).statusCode).toBe(409);
    expect((await t.req("DELETE", `/fitness/exercises/${id}`)).statusCode).toBe(200);
    expect((await t.pub("GET", `/people/${c.id}/history`, undefined, p.cookie)).json().sets).toHaveLength(1);
    // Adding the app's list again brings nothing back that's there or was removed.
    await t.req("DELETE", `/fitness/exercises/${t.ex("Plank").id}`);
    expect((await t.req("POST", "/fitness/exercises/starter", {})).json().added).toBe(0);
  });
});

describe("workouts: a member's phone", () => {
  it("signs in once with an emailed code, only for people who may use it, and says the same to everyone", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const before = portalCodes.length;
    const no = await t.pub("POST", "/code", { email: c.email });
    expect(no.statusCode).toBe(200);
    expect(portalCodes.length).toBe(before);
    await t.join(c.id);
    const yes = await t.pub("POST", "/code", { email: c.email });
    expect(yes.json()).toEqual(no.json());
    const code = lastPortalCode(c.email);
    expect((await t.pub("POST", "/login", { email: c.email, code: code === "000000" ? "111111" : "000000" })).statusCode).toBe(401);
    // The same code twice at once: one phone.
    const both = await Promise.all([1, 2].map(() => t.pub("POST", "/login", { email: c.email, code })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    const k = both.find((r) => r.statusCode === 200)!.cookies.find((x) => x.name === "sas_workout")!;
    expect(k).toMatchObject({ httpOnly: true, sameSite: "Strict", path: `/api/workouts/${t.code}` });
    const cookie = `sas_workout=${k.value}`;
    expect((await t.pub("GET", "", undefined, cookie)).json().people).toEqual([{ id: c.id, name: "Jamie", access: "full" }]);
    // Another gym's page doesn't know this phone.
    const other = await gym();
    expect((await other.pub("GET", "", undefined, cookie)).json().people).toEqual([]);
    await t.pub("POST", "/logout", {}, cookie);
    expect((await t.pub("GET", `/people/${c.id}/history`, undefined, cookie)).statusCode).toBe(401);
  });

  it("keeps each set once however often it's sent, encrypted, with last time shown, and refuses what can't be saved", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const stranger = await t.client("Sam Lee");
    await t.join(c.id);
    const p = await t.phone(c.email);
    const e = t.ex("Leg press");
    const s = aSet(e.id);
    const older = aSet(e.id, { at: new Date(Date.now() - 2 * 86_400_000).toISOString(), set: { weight: 120, reps: 10 } });
    const send = (sets: object[], who = c.id) => t.pub("POST", `/people/${who}/sets`, { sets }, p.cookie);
    expect((await send([s, older])).json()).toEqual({ saved: 2, refused: [] });
    expect((await send([s])).json()).toEqual({ saved: 0, refused: [] });
    const bad = [aSet(e.id, { set: { weight: 10 } }), aSet(randomUUID()), aSet(e.id, { at: "2020-01-01T00:00:00Z" })];
    expect((await send(bad)).json().refused.map((r: { id: string }) => r.id)).toEqual(bad.map((b) => b.id));
    expect((await send([aSet(e.id)], stranger.id)).statusCode).toBe(404);
    expect((await db.query("SELECT set_enc FROM fitness_sets WHERE id = $1", [s.id])).rows[0].set_enc).toMatch(/^v2\./);
    const view = (await t.pub("GET", `/people/${c.id}/exercises/${e.id}`, undefined, p.cookie)).json();
    expect(view.today).toMatchObject([{ id: s.id, set: { weight: 135, reps: 8 } }]);
    expect(view.last.sets).toMatchObject([{ set: { weight: 120, reps: 10 } }]);
    expect((await t.pub("DELETE", `/people/${c.id}/sets/${older.id}`, undefined, p.cookie)).statusCode).toBe(404);
    expect((await t.pub("DELETE", `/people/${c.id}/sets/${s.id}`, undefined, p.cookie)).statusCode).toBe(200);
    const audit = JSON.stringify((await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'fitness.%'", [t.id])).rows);
    expect(audit).toContain("fitness.sets_add");
    // Random ids can hold any digits, so they're left out of the look for the weight.
    expect(audit.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "")).not.toMatch(/135|Jamie|Leg press/);
  });

  it("looks but doesn't add once the membership is over, unless a trainer has them", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const account = await t.join(c.id);
    const p = await t.phone(c.email);
    const e = t.ex("Leg press");
    await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(e.id)] }, p.cookie);
    await db.query("UPDATE member_accounts SET start_date = start_date - 40, cancelled_at = now(), ends_on = (now() - interval '3 days')::date WHERE id = $1", [account]);
    expect((await t.pub("GET", "", undefined, p.cookie)).json().people[0].access).toBe("look");
    expect((await t.pub("GET", `/people/${c.id}/history`, undefined, p.cookie)).json().sets).toHaveLength(1);
    expect((await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(e.id)] }, p.cookie)).statusCode).toBe(403);
    const trainer = await t.staff("staff");
    expect((await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] })).statusCode).toBe(200);
    expect((await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(e.id)] }, p.cookie)).statusCode).toBe(200);
  });
});

describe("workouts: who on the team sees what", () => {
  it("only the person's trainer and the owner see workouts; This hurts without a trainer goes to the owner and managers", async () => {
    const t = await gym();
    const [trainer, other, manager, desk] = await Promise.all([t.staff("staff"), t.staff("staff"), t.staff("manager"), t.staff("front_desk")]);
    const c = await t.client("Jamie Rivera");
    await t.join(c.id);
    const p = await t.phone(c.email);
    const e = t.ex("Leg press");
    await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(e.id)] }, p.cookie);
    const hurt = () => t.pub("POST", `/people/${c.id}/hurts`, { id: randomUUID(), exerciseId: e.id, region: "knee_l", note: "Sharp pain" }, p.cookie);
    const first = await hurt();
    // Approved swaps, without the ones that load the knee.
    expect(first.json().swaps.map((s: { name: string }) => s.name)).toEqual(["Glute bridge", "Leg curl", "Seated row", "Chest press"]);
    expect((await db.query("SELECT detail_enc FROM fitness_hurts WHERE business_id = $1", [t.id])).rows[0].detail_enc).not.toMatch(/knee|Sharp/);
    const hurts = async (cookie: string) => (await t.req("GET", "/fitness/hurts", undefined, cookie)).json().hurts as Array<{ id: string; clientId: string | null; where: string; note: string }>;
    const sees = async (cookie: string) => (await t.req("GET", `/fitness/people/${c.id}`, undefined, cookie)).statusCode;
    expect(await hurts(t.cookie)).toMatchObject([{ clientId: c.id, where: "Left knee", note: "Sharp pain" }]);
    expect(await hurts(manager.cookie)).toMatchObject([{ clientId: null, where: "Left knee" }]);
    expect(await hurts(trainer.cookie)).toEqual([]);
    expect(await hurts(desk.cookie)).toEqual([]);
    expect(await Promise.all([t.cookie, trainer.cookie, manager.cookie, desk.cookie].map(sees))).toEqual([200, 404, 404, 403]);
    // A provider can't make themselves the trainer of someone they can't see.
    expect((await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [other.userId] }, other.cookie)).statusCode).toBe(404);
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    expect(await sees(trainer.cookie)).toBe(200);
    expect(await sees(other.cookie)).toBe(404);
    expect(await hurts(manager.cookie)).toEqual([]);
    const mine = await hurts(trainer.cookie);
    expect(mine).toHaveLength(1);
    expect((await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId, other.userId] }, trainer.cookie)).statusCode).toBe(403);
    expect((await t.req("POST", `/fitness/hurts/${mine[0]!.id}/seen`, {}, other.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", `/fitness/hurts/${mine[0]!.id}/seen`, {}, trainer.cookie)).statusCode).toBe(200);
    expect(await hurts(t.cookie)).toEqual([]);
    expect((await t.req("GET", "/fitness/people", undefined, trainer.cookie)).json().people).toMatchObject([{ id: c.id, name: "Jamie Rivera", yours: true }]);
    expect((await t.req("GET", "/fitness/people", undefined, other.cookie)).json().people).toEqual([]);
  });
});

describe("workouts: programs", () => {
  const prog = (exerciseId: string, name = "Legs") => ({ name, about: "", days: [{ name: "", items: [{ exerciseId, sets: 3, target: "8 to 12 reps", note: "" }] }] });

  it("makes, changes and removes programs, encrypted; ready-made ones are offered to members", async () => {
    const t = await gym();
    const other = await gym();
    expect((await t.req("POST", "/fitness/programs", prog(other.ex("Leg press").id))).statusCode).toBe(400);
    expect((await t.req("POST", "/fitness/programs", { name: "Empty", days: [{ items: [] }] })).statusCode).toBe(400);
    const id = (await t.req("POST", "/fitness/programs", prog(t.ex("Leg press").id, "Legs for Jamie"))).json().id;
    expect((await db.query("SELECT program_enc FROM fitness_programs WHERE id = $1", [id])).rows[0].program_enc).not.toContain("Jamie");
    expect((await other.req("PUT", `/fitness/programs/${id}`, prog(other.ex("Leg press").id))).statusCode).toBe(404);
    expect((await t.req("POST", "/fitness/programs/starter", {})).json().added).toBe(4);
    expect((await t.req("POST", "/fitness/programs/starter", {})).json().added).toBe(0);
    expect((await t.req("DELETE", `/fitness/programs/${id}`)).statusCode).toBe(200);
    const list = (await t.req("GET", "/fitness/programs")).json().programs;
    expect(list).toHaveLength(4);
    expect(list.every((p: { forMembers: boolean }) => p.forMembers)).toBe(true);
    const desk = await t.staff("front_desk");
    expect((await t.req("GET", "/fitness/programs", undefined, desk.cookie)).statusCode).toBe(403);
  });

  it("the AI gets only the choices and exercise names, and the draft isn't saved", async () => {
    const t = await gym();
    await t.client("Jamie Rivera");
    const ask = { goal: "strength", level: "new", days: 2, minutes: 45 };
    const r = await t.req("POST", "/fitness/programs/draft", ask);
    expect(r.json().program.name).toBe("Draft");
    expect(ai.lastProgram!.ask).toEqual(ask);
    expect(Object.keys(ai.lastProgram!.exercises[0]!).sort()).toEqual(["areas", "equipment", "id", "measure", "name"]);
    // Nothing typed can ride along.
    expect((await t.req("POST", "/fitness/programs/draft", { ...ask, note: "Jamie has a bad knee" })).statusCode).toBe(400);
    expect((await t.req("GET", "/fitness/programs")).json().programs).toEqual([]);
  });

  it("giving a program makes the giver the trainer and opens workouts without a membership; the copy is the person's own", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const [trainer, other] = [await t.staff("staff"), await t.staff("staff")];
    const programId = (await t.req("POST", "/fitness/programs", prog(t.ex("Leg press").id))).json().id;
    const give = (body: object, cookie = t.cookie) => t.req("PUT", `/fitness/people/${c.id}/plan`, body, cookie);
    // A provider who can't see the client can't give them one.
    expect((await give({ programId }, other.cookie)).statusCode).toBe(404);
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    expect((await give({ programId }, trainer.cookie)).statusCode).toBe(200);
    const p = await t.phone(c.email);
    expect(p.people[0]!.access).toBe("full");
    const plan = async () => (await t.pub("GET", `/people/${c.id}/plan`, undefined, p.cookie)).json();
    expect(await plan()).toMatchObject({ plan: { self: false, program: { name: "Legs", days: [{ name: "Day 1" }] } }, choices: [] });
    await t.req("PUT", `/fitness/programs/${programId}`, prog(t.ex("Leg press").id, "Changed"));
    expect((await plan()).plan.program.name).toBe("Legs");
    expect((await t.pub("PUT", `/people/${c.id}/plan`, { programId: null }, p.cookie)).statusCode).toBe(409);
    // Their own version, then ended.
    expect((await give({ program: prog(t.ex("Leg curl").id, "Just for them") }, trainer.cookie)).json().plan.program.name).toBe("Just for them");
    await give({}, trainer.cookie);
    expect((await plan()).plan).toBeNull();
    // Logged by the trainer during a session.
    const s = aSet(t.ex("Leg press").id);
    expect((await t.req("POST", `/fitness/people/${c.id}/sets`, { sets: [s] }, other.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", `/fitness/people/${c.id}/sets`, { sets: [s] }, trainer.cookie)).json()).toEqual({ saved: 1 });
    expect((await t.pub("GET", `/people/${c.id}/history`, undefined, p.cookie)).json().sets).toMatchObject([{ id: s.id, byTrainer: true }]);
    expect((await t.req("DELETE", `/fitness/people/${c.id}/sets/${s.id}`, undefined, trainer.cookie)).statusCode).toBe(200);
  });

  it("a member picks one of the offered programs; a trainer who left the team no longer counts", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    await t.join(c.id);
    const p = await t.phone(c.email);
    const hidden = (await t.req("POST", "/fitness/programs", prog(t.ex("Leg press").id))).json().id;
    await t.req("POST", "/fitness/programs/starter", {});
    const get = async () => (await t.pub("GET", `/people/${c.id}/plan`, undefined, p.cookie)).json();
    const { choices } = await get();
    expect(choices).toHaveLength(4);
    expect((await t.pub("PUT", `/people/${c.id}/plan`, { programId: hidden }, p.cookie)).statusCode).toBe(404);
    expect((await t.pub("PUT", `/people/${c.id}/plan`, { programId: choices[0].id }, p.cookie)).statusCode).toBe(200);
    expect((await get()).plan).toMatchObject({ self: true, program: { name: choices[0].program.name } });
    const [trainer, manager] = [await t.staff("staff"), await t.staff("manager")];
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    await db.query("DELETE FROM memberships WHERE business_id = $1 AND user_id = $2", [t.id, trainer.userId]);
    await t.pub("POST", `/people/${c.id}/hurts`, { id: randomUUID(), exerciseId: t.ex("Leg press").id, region: "knee_l" }, p.cookie);
    expect((await t.req("GET", "/fitness/hurts", undefined, manager.cookie)).json().hurts).toHaveLength(1);
  });
});

describe("workouts: progress", () => {
  const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
  async function member() {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const account = await t.join(c.id);
    const p = await t.phone(c.email);
    const me = (method: M, url: string, payload?: object) => t.pub(method, `/people/${c.id}${url}`, payload, p.cookie);
    return { t, c, account, me };
  }

  it("bests come from the sets; goals follow them; measurements and photos ask for 18 or older first", async () => {
    const { t, c, me } = await member();
    const e = t.ex("Leg press");
    await me("POST", "/sets", { sets: [aSet(e.id, { set: { weight: 100, reps: 8 } }), aSet(e.id, { set: { weight: 120, reps: 5 } })] });
    expect((await me("POST", "/goals", { kind: "lift", exerciseId: e.id, weight: 240 })).statusCode).toBe(201);
    expect((await me("POST", "/goals", { kind: "own", text: "Run a 5K", by: "2027-06-01" })).statusCode).toBe(201);
    expect((await me("POST", "/measures", { day: "2026-01-02", body: { weight: 180 } })).statusCode).toBe(403);
    expect((await me("POST", "/photos", { image: JPEG })).statusCode).toBe(403);
    await me("POST", "/age", { adult: true });
    expect((await me("POST", "/measures", { day: "2026-01-02", body: { weight: 180, waist: 34 } })).statusCode).toBe(201);
    expect((await me("POST", "/measures", { day: "2099-01-02", body: { weight: 180 } })).statusCode).toBe(400);
    const v = (await me("GET", "/progress")).json();
    expect(v.bests).toMatchObject([{ name: "Leg press", set: { weight: 120, reps: 5 } }]);
    expect(v.goals).toHaveLength(2);
    expect(v.measures).toMatchObject([{ body: { weight: 180, waist: 34 } }]);
    const own = v.goals.find((g: { goal: { kind: string } }) => g.goal.kind === "own");
    await me("PUT", `/goals/${own.id}`, { reached: true });
    expect((await me("GET", "/progress")).json().goals.at(-1).reachedOn).toMatch(/^\d{4}/);
    const csv = await me("GET", "/download");
    expect(csv.headers["content-disposition"]).toContain("workouts.csv");
    expect(csv.body).toContain("Workout,Leg press,120 lb × 5");
    expect(csv.body).toContain("Run a 5K");
    for (const [table, col] of [["fitness_goals", "goal_enc"], ["fitness_measures", "body_enc"]]) expect((await db.query(`SELECT ${col} AS v FROM ${table} WHERE client_id = $1`, [c.id])).rows[0].v).toMatch(/^v2\./);
    // Someone else's items aren't reachable.
    const other = await member();
    expect((await other.me("DELETE", `/goals/${own.id}`)).statusCode).toBe(404);
  });

  it("photos: private until the person chooses who sees them; gone from view when that person stops being their trainer", async () => {
    const { t, c, me } = await member();
    const trainer = await t.staff("staff");
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    await me("POST", "/age", { adult: true });
    const id = (await me("POST", "/photos", { image: JPEG })).json().id;
    expect((await me("GET", `/photos/${id}`)).headers["content-type"]).toBe("image/jpeg");
    const raw = (await db.query("SELECT file_enc FROM fitness_photos WHERE id = $1", [id])).rows[0].file_enc as Buffer;
    expect(raw.includes(Buffer.from("JFIF"))).toBe(false);
    const see = async (cookie: string) => (await t.req("GET", `/fitness/people/${c.id}/photos/${id}`, undefined, cookie)).statusCode;
    // Not even the owner.
    expect([await see(t.cookie), await see(trainer.cookie)]).toEqual([404, 404]);
    expect((await t.req("GET", `/fitness/people/${c.id}/progress`)).json()).toMatchObject({ photosOpen: false, photos: [] });
    const viewers = (await me("GET", "/progress")).json().viewers;
    expect(viewers).toHaveLength(2);
    await me("PUT", "/photo-viewers", { userIds: [trainer.userId] });
    expect([await see(t.cookie), await see(trainer.cookie)]).toEqual([404, 200]);
    expect((await t.req("POST", `/fitness/people/${c.id}/photos`, { image: JPEG }, trainer.cookie)).statusCode).toBe(403);
    expect((await t.req("DELETE", `/fitness/people/${c.id}/photos/${id}`, undefined, trainer.cookie)).statusCode).toBe(403);
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [] });
    expect(await see(trainer.cookie)).toBe(404);
  });

  it("under 18: no measurements or photos, and marking it deletes any there were", async () => {
    const { t, c, me } = await member();
    await me("POST", "/age", { adult: true });
    await me("POST", "/photos", { image: JPEG });
    await me("POST", "/measures", { day: "2026-01-02", body: { weight: 120 } });
    expect((await t.req("PUT", `/fitness/clients/${c.id}/minor`, { minor: true })).statusCode).toBe(200);
    expect((await db.query("SELECT (SELECT count(*) FROM fitness_photos WHERE client_id = $1) + (SELECT count(*) FROM fitness_measures WHERE client_id = $1) AS n", [c.id])).rows[0].n).toBe("0");
    expect((await me("GET", "/progress")).json().body).toBe("minor");
    // Saying "I'm 18" on the phone doesn't undo it.
    expect((await me("POST", "/age", { adult: true })).statusCode).toBe(403);
    expect((await me("POST", "/photos", { image: JPEG })).statusCode).toBe(403);
    expect((await t.req("POST", `/fitness/people/${c.id}/measures`, { day: "2026-01-02", body: { weight: 120 } })).statusCode).toBe(403);
    expect((await me("POST", "/goals", { kind: "own", text: "Run a mile" })).statusCode).toBe(201);
  });

  it("after leaving: look and download for a year, starting over if they come back, then deleted", async () => {
    const { t, c, account, me } = await member();
    await me("POST", "/sets", { sets: [aSet(t.ex("Leg press").id)] });
    await db.query("UPDATE member_accounts SET start_date = start_date - 40, cancelled_at = now(), ends_on = (now() - interval '3 days')::date WHERE id = $1", [account]);
    await forgetFormerMembers(db);
    const lapsed = async () => (await db.query("SELECT lapsed_on FROM fitness_people WHERE client_id = $1", [c.id])).rows[0]?.lapsed_on ?? null;
    expect(await lapsed()).not.toBeNull();
    const v = (await me("GET", "/progress")).json();
    expect(v.canAdd).toBe(false);
    expect(v.keptUntil > v.today).toBe(true);
    expect((await me("GET", "/download")).statusCode).toBe(200);
    expect((await me("POST", "/goals", { kind: "own", text: "x" })).statusCode).toBe(403);
    // Back again.
    await db.query("UPDATE member_accounts SET cancelled_at = NULL, ends_on = NULL WHERE id = $1", [account]);
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [(await t.staff("staff")).userId] });
    await forgetFormerMembers(db);
    expect(await lapsed()).toBeNull();
    // Gone for over a year.
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [] });
    await db.query("UPDATE member_accounts SET cancelled_at = now(), ends_on = (now() - interval '3 days')::date WHERE id = $1", [account]);
    await db.query("UPDATE fitness_people SET lapsed_on = (now() - interval '367 days')::date WHERE client_id = $1", [c.id]);
    expect((await me("GET", "/progress")).statusCode).toBe(401);
    await forgetFormerMembers(db);
    expect((await db.query("SELECT 1 FROM fitness_sets WHERE client_id = $1", [c.id])).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM clients WHERE id = $1", [c.id])).rowCount).toBe(1);
  });
});

describe("workouts: a gym's shared Wi-Fi", () => {
  it("members' pages don't use up the limit the rest of the app has for one internet address", async () => {
    const small = await setupApp({ RATE_LIMIT_PER_MINUTE: "20" });
    const get = (url: string) => small.app.inject({ method: "GET", url });
    for (let i = 0; i < 40; i++) expect((await get("/api/workouts/NOTAGYM1")).statusCode).toBe(404);
    expect((await get("/api/auth/me")).statusCode).toBe(401);
    for (let i = 0; i < 20; i++) await get("/api/auth/me");
    expect((await get("/api/auth/me")).statusCode).toBe(429);
    await small.app.close();
    await small.db.end();
  });
});

describe("workouts: the team side", () => {
  const smtpMail: string[] = [];
  let smtp: SMTPServer;
  beforeAll(async () => {
    smtp = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS", "AUTH"], onData: (s, _x, done) => { let d = ""; s.on("data", (c) => (d += c)); s.on("end", () => { smtpMail.push(d); done(); }); } });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  });
  afterAll(() => new Promise<void>((r) => smtp.close(() => r())));
  const ANSWERS = { week: 4, energy: 2, sleep: 3, note: "Knee felt sore on Friday" };

  it("weekly check-in: one a week, encrypted, changed until read, read only by the trainer and the owner", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const [trainer, other] = [await t.staff("staff"), await t.staff("staff")];
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    const p = await t.phone(c.email);
    const me = (method: M, url: string, payload?: object) => t.pub(method, `/people/${c.id}${url}`, payload, p.cookie);
    expect((await me("PUT", "/checkin", { week: 4 })).statusCode).toBe(400);
    expect((await me("PUT", "/checkin", ANSWERS)).statusCode).toBe(200);
    expect((await me("PUT", "/checkin", { ...ANSWERS, week: 5 })).statusCode).toBe(200);
    const team = (await me("GET", "/team")).json();
    expect(team).toMatchObject({ checkin: { week: 5, seen: false }, notesOk: false });
    expect(team.trainers).toHaveLength(1);
    expect((await db.query("SELECT answers_enc FROM fitness_checkins WHERE client_id = $1", [c.id])).rows[0].answers_enc).not.toContain("Knee");
    expect((await t.req("GET", "/fitness/checkins", undefined, other.cookie)).json().checkins).toEqual([]);
    const mine = (await t.req("GET", "/fitness/checkins", undefined, trainer.cookie)).json().checkins;
    expect(mine).toMatchObject([{ name: "Jamie Rivera", answers: { week: 5, note: ANSWERS.note } }]);
    expect((await t.req("POST", `/fitness/checkins/${mine[0].id}/seen`, {}, other.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", `/fitness/checkins/${mine[0].id}/seen`, {}, trainer.cookie)).statusCode).toBe(200);
    expect((await me("PUT", "/checkin", ANSWERS)).statusCode).toBe(409);
    expect((await t.req("GET", `/fitness/people/${c.id}/checkins`)).json().checkins).toHaveLength(1);
    expect((await me("GET", "/download")).body).toContain("Weekly check-in");
  });

  it("notes: only with the client's OK, only the trainer and those who see the record, and hidden when it's taken back", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    const [trainer, other] = [await t.staff("staff"), await t.staff("staff")];
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    const url = `/fitness/clients/${c.id}/notes`;
    const text = "Tight left shoulder, go easy overhead";
    expect((await t.req("POST", url, { text }, trainer.cookie)).statusCode).toBe(409);
    expect((await t.req("PUT", `${url}-ok`, { ok: true }, trainer.cookie)).statusCode).toBe(400);
    const p = await t.phone(c.email);
    expect((await t.pub("PUT", `/people/${c.id}/notes-ok`, { ok: true }, p.cookie)).statusCode).toBe(200);
    // The owner added the client, so is their provider here (the massage therapist).
    expect((await t.req("POST", url, { text })).statusCode).toBe(201);
    const read = (await t.req("GET", url, undefined, trainer.cookie)).json();
    expect(read).toMatchObject({ ok: true, byClient: true, notes: [{ text, mine: false }] });
    expect((await db.query("SELECT note_enc FROM fitness_notes WHERE client_id = $1", [c.id])).rows[0].note_enc).not.toContain("shoulder");
    expect((await t.req("GET", url, undefined, other.cookie)).statusCode).toBe(404);
    expect((await t.req("DELETE", `${url}/${read.notes[0].id}`, undefined, trainer.cookie)).statusCode).toBe(404);
    await t.pub("PUT", `/people/${c.id}/notes-ok`, { ok: false }, p.cookie);
    expect((await t.req("GET", url, undefined, trainer.cookie)).json()).toMatchObject({ ok: false, notes: [] });
    expect((await t.req("POST", url, { text }, trainer.cookie)).statusCode).toBe(409);
    const audits = (await db.query("SELECT metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'fitness.note%'", [t.id])).rows;
    expect(audits.length).toBeGreaterThan(3);
    expect(audits.map((a) => a.m).join()).not.toContain("shoulder");
  });

  it("slipping away: says why, only to the trainer and owner, and sends the message once, never to someone who said no", async () => {
    const t = await gym();
    const [c, fine] = [await t.client("Jamie Rivera"), await t.client("Robin Chen")];
    const account = await t.join(c.id);
    await t.join(fine.id);
    const [trainer, other] = [await t.staff("staff"), await t.staff("staff")];
    await t.req("PUT", `/fitness/clients/${c.id}/trainers`, { trainers: [trainer.userId] });
    await db.query("UPDATE member_accounts SET start_date = start_date - 40 WHERE id = $1", [account]);
    await db.query("UPDATE membership_members SET added_at = added_at - interval '40 days' WHERE account_id = $1", [account]);
    const p = await t.phone(c.email);
    await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(t.ex("Leg press").id)] }, p.cookie);
    await db.query("UPDATE fitness_sets SET day = day - 20 WHERE client_id = $1", [c.id]);
    const list = async (cookie?: string) => (await t.req("GET", "/fitness/slipping", undefined, cookie ?? t.cookie)).json().people;
    const [x] = await list(trainer.cookie);
    expect(x).toMatchObject({ name: "Jamie Rivera", cantEmail: null, lastSent: null });
    expect(x.reasons).toEqual(["Hasn't come in for 40 days", "No workout logged for 20 days"]);
    expect(x.message).not.toMatch(/leg press|workout/i);
    expect(await list()).toHaveLength(1);
    expect(await list(other.cookie)).toEqual([]);
    const send = (cookie = trainer.cookie) => t.req("POST", `/fitness/people/${c.id}/message`, { text: x.message }, cookie);
    expect((await send(other.cookie)).statusCode).toBe(404);
    expect((await send()).json().error).toBe("email_not_set_up");
    await db.query("UPDATE businesses SET smtp_host = '127.0.0.1', smtp_port = $2, smtp_secure = false, smtp_user = NULL, email_from_address = 'gym@example.com', marketing_address_enc = (SELECT name_enc FROM clients WHERE id = $3) WHERE id = $1", [t.id, (smtp.server.address() as AddressInfo).port, c.id]);
    const sent = await send();
    expect(sent.statusCode, sent.body).toBe(200);
    expect(smtpMail).toHaveLength(1);
    expect(smtpMail[0]).toContain(c.email);
    expect(smtpMail[0]).toMatch(/unsubscribe/i);
    expect((await send()).statusCode).toBe(409);
    expect((await list())[0].lastSent).not.toBeNull();
    await db.query("UPDATE clients SET marketing_emails = false WHERE id = $1", [c.id]);
    expect((await send()).json().error).toBe("cannot_email");
    expect((await list())[0].cantEmail).toMatch(/Call or text/);
  });
});

describe("workouts in the client portal", () => {
  async function portal(t: Awaited<ReturnType<typeof gym>>, email: string) {
    const slug = `gym-${randomUUID().slice(0, 12)}`;
    await db.query("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [t.id, slug]);
    const call = (method: M, url: string, payload?: object, cookie = "") => app.inject({ method, url: `/api/portal/${slug}${url}`, headers: { ...H, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });
    await call("POST", "/code", { email });
    const cookie = `sas_portal=${(await call("POST", "/login", { email, code: lastPortalCode(email) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    const open = async () => {
      const r = await call("POST", "/workouts", {}, cookie);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().path).toBe(`/workout/${t.code}`);
      return r.cookies.find((c) => c.name === "sas_workout_portal")!;
    };
    return { slug, call, cookie, open };
  }
  const peopleOn = async (t: Awaited<ReturnType<typeof gym>>, cookie: string) => (await t.pub("GET", "", undefined, cookie)).json();

  it("says what's next, what was last and what's answered, for people who can use workouts and nobody else", async () => {
    const t = await gym();
    const jamie = await t.client("Jamie Rivera");
    const riley = await t.client("Riley Rivera", jamie.email);
    const p = await portal(t, jamie.email);
    expect((await p.call("GET", "/workouts")).statusCode).toBe(401);
    expect((await p.call("GET", "/workouts", undefined, p.cookie)).json()).toEqual({ people: [] });
    expect((await p.call("POST", "/workouts", {}, p.cookie)).statusCode).toBe(404);
    await t.join(jamie.id);
    const get = async () => (await p.call("GET", "/workouts", undefined, p.cookie)).json().people;
    expect(await get()).toEqual([{ id: jamie.id, name: "Jamie Rivera", access: "full", next: null, last: null, answers: 0 }]);

    const [press, curl] = [t.ex("Leg press"), t.ex("Leg curl")];
    const item = (e: { id: string }) => ({ exerciseId: e.id, sets: 3, target: "10 reps", note: "" });
    const program = { name: "Legs twice", about: "", days: [{ name: "Day A", items: [item(press)] }, { name: "Day B", items: [item(curl), item(press)] }] };
    const put = await t.req("PUT", `/fitness/people/${jamie.id}/plan`, { program });
    expect(put.statusCode, put.body).toBe(200);
    const yesterday = new Date(Date.now() - 86400_000).toISOString();
    await t.req("POST", `/fitness/people/${jamie.id}/sets`, { sets: [aSet(press.id, { at: yesterday }), aSet(press.id, { at: yesterday })] });
    expect(await get()).toMatchObject([{ next: { program: "Legs twice", day: "Day B", exercises: 2, startedToday: false }, last: { day: yesterday.slice(0, 10), exercises: ["Leg press"] } }]);
    await t.req("POST", `/fitness/people/${jamie.id}/sets`, { sets: [aSet(curl.id)] });
    expect(await get()).toMatchObject([{ next: { day: "Day B", startedToday: true }, last: { exercises: ["Leg curl"] } }]);
    expect(JSON.stringify(await get())).not.toContain(riley.id);

    const audit = (await db.query("SELECT resource_id, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action = 'portal.workouts_view'", [t.id])).rows;
    expect(audit.length).toBeGreaterThan(2);
    expect(JSON.stringify(audit)).not.toMatch(/Jamie|Legs|example/);
    await t.req("PUT", "/fitness", { on: false });
    expect(await get()).toEqual([]);
  });

  it("opens workouts with no second code, only as long as the portal: idle, 8 hours, Sign out on either side, or the portal turned off", async () => {
    const t = await gym();
    const c = await t.client("Jamie Rivera");
    await t.join(c.id);
    const p = await portal(t, c.email);
    const k = await p.open();
    expect(k).toMatchObject({ path: `/api/workouts/${t.code}`, httpOnly: true, sameSite: "Strict" });
    expect(k.maxAge).toBeUndefined();
    const phone = `sas_workout_portal=${k.value}`;
    expect(await peopleOn(t, phone)).toMatchObject({ people: [{ id: c.id, access: "full" }], withPortal: true, portalPath: `/portal/${p.slug}` });
    expect((await t.pub("POST", `/people/${c.id}/sets`, { sets: [aSet(t.ex("Leg press").id)] }, phone)).json().saved).toBe(1);
    // The same token isn't the kind that stays signed in.
    expect((await peopleOn(t, `sas_workout=${k.value}`)).people).toEqual([]);

    const idle = (m: number) => db.query("UPDATE portal_sessions SET last_seen_at = now() - $2 * interval '1 minute' WHERE business_id = $1", [t.id, m]);
    await idle(29);
    expect((await peopleOn(t, phone)).people).toHaveLength(1);
    // Working out kept the portal awake too.
    await idle(20);
    await peopleOn(t, phone);
    expect(Number((await db.query("SELECT extract(epoch FROM now() - last_seen_at) AS s FROM portal_sessions WHERE business_id = $1", [t.id])).rows[0].s)).toBeLessThan(60);
    await idle(31);
    expect((await peopleOn(t, phone)).people).toEqual([]);
    expect((await t.pub("GET", `/people/${c.id}/history`, undefined, phone)).statusCode).toBe(401);

    const again = async () => {
      const q = await portal(t, c.email);
      return { q, phone: `sas_workout_portal=${(await q.open()).value}` };
    };
    await db.query("DELETE FROM portal_codes WHERE business_id = $1", [t.id]);
    const a = await again();
    await db.query("UPDATE portal_sessions SET expires_at = now() - interval '1 second' WHERE business_id = $1", [t.id]);
    expect((await peopleOn(t, a.phone)).people).toEqual([]);
    await db.query("DELETE FROM portal_codes WHERE business_id = $1", [t.id]);
    const b = await again();
    await db.query("UPDATE businesses SET portal_enabled = false WHERE id = $1", [t.id]);
    expect((await peopleOn(t, b.phone)).people).toEqual([]);
    await db.query("UPDATE businesses SET portal_enabled = true WHERE id = $1", [t.id]);
    expect((await peopleOn(t, b.phone)).people).toHaveLength(1);
    await b.q.call("POST", "/logout", {}, b.q.cookie);
    expect((await peopleOn(t, b.phone)).people).toEqual([]);
    await db.query("DELETE FROM portal_codes WHERE business_id = $1", [t.id]);
    const d = await again();
    expect((await t.pub("POST", "/logout", {}, d.phone)).statusCode).toBe(200);
    expect((await d.q.call("GET", "/me", undefined, d.q.cookie)).statusCode).toBe(401);
  });

  it("a phone signed in with its own code stays signed in; someone else's portal on it goes first, and only while it lasts", async () => {
    const t = await gym();
    const jamie = await t.client("Jamie Rivera");
    const alex = await t.client("Alex Kim");
    await t.join(jamie.id);
    await t.join(alex.id);
    const own = await t.phone(jamie.email);
    const p = await portal(t, jamie.email);
    const both = `${own.cookie}; sas_workout_portal=${(await p.open()).value}`;
    // The same person: the longer sign-in counts, with the way back to the portal.
    expect(await peopleOn(t, both)).toMatchObject({ people: [{ id: jamie.id }], withPortal: false, portalPath: `/portal/${p.slug}` });
    await p.call("POST", "/logout", {}, p.cookie);
    expect(await peopleOn(t, both)).toMatchObject({ people: [{ id: jamie.id }], portalPath: null });

    const q = await portal(t, alex.email);
    const shared = `${own.cookie}; sas_workout_portal=${(await q.open()).value}`;
    expect(await peopleOn(t, shared)).toMatchObject({ people: [{ id: alex.id }], withPortal: true });
    expect((await t.pub("GET", `/people/${jamie.id}/history`, undefined, shared)).statusCode).toBe(404);
    await q.call("POST", "/logout", {}, q.cookie);
    expect((await peopleOn(t, shared)).people).toMatchObject([{ id: jamie.id }]);
    // One gym's portal opens nothing at another.
    const other = await gym();
    expect((await peopleOn(other, shared)).people).toEqual([]);
  });
});
