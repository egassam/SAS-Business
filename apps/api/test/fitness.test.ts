import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { forgetFormerMembers } from "../src/fitness.js";
import { type RecordingAi, H, lastPortalCode, portalCodes, setupApp, signUp, uniqueEmail } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let ai: RecordingAi;
beforeAll(async () => {
  ({ app, db, ai } = await setupApp({ PUBLIC_URL: "https://app.example.com" }));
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
    expect(audit).not.toMatch(/135|Jamie|Leg press/);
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
