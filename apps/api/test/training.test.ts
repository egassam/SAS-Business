import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { DEFAULT_TRAINING_CONSENT_TEXT, EMPTY_HEALTH_HISTORY, EMPTY_TRAINING_INTAKE, EMPTY_TRAINING_VISIT, SCREENING, type TrainingVisit } from "@sas/core";
import { deleteBusiness } from "../src/closing.js";
import type { Db } from "../src/db.js";
import { notesToFinish } from "../src/notes-to-finish.js";
import { visitKinds } from "../src/training.js";
import { allPartsOn, H, lastPortalCode, setupApp, shareClient, signUp } from "./helpers.js";

/** Personal training forms (owner, 2026-12-23): the client's intake, and the trainer's form after each visit. */
let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

type M = "GET" | "POST" | "PUT" | "DELETE";
const dayAt = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const today = () => dayAt(0);

async function setup() {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Bright Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  await allPartsOn(db, id);
  await db.query("UPDATE businesses SET notes_due_from = DATE '2020-01-01' WHERE id = $1", [id]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: M, url: string, payload?: object, c = cookie) => app.inject({ method, url: `/api/businesses/${id}${url}`, headers: { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const service = async (name: string, extra: object = {}) => (await req("POST", "/services", { name, durationMinutes: 60, priceCents: 7000, ...extra })).json().id as string;
  const training = await service("Personal training session");
  const massage = await service("Swedish massage");
  const client = async (name = "Jamie Rivera") => (await req("POST", "/clients", { name, email: `c-${randomUUID()}@example.com` })).json().id as string;
  let slot = 0;
  const visit = async (clientId: string, serviceId: string, date = today(), startMinute = date > today() ? 60 * slot++ : 0) => {
    const r = await req("POST", "/appointments", { staffUserId: ownerId, clientId, serviceId, date, startMinute, durationMinutes: 60, recurrence: null, allowOutsideHours: true, allowOverlap: true });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const member = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3,now())", [id, userId, role]);
    return { cookie: u.cookie as string, userId };
  };
  /** Workouts on, with the app's exercise list. */
  const workouts = async () => {
    await req("PUT", "/fitness", { on: true });
    await req("POST", "/fitness/exercises/starter", {});
    const list = (await req("GET", "/fitness")).json().exercises as Array<{ id: string; name: string }>;
    return (name: string) => list.find((e) => e.name === name)!;
  };
  /** The client signed in to the portal. */
  const portal = async (clientId: string) => {
    const slug = `gym-${randomUUID().slice(0, 12)}`;
    await db.query("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [id, slug]);
    const email = (await req("GET", `/clients/${clientId}`)).json().email as string;
    const call = (method: M, url: string, payload?: object, c = "") => app.inject({ method, url: `/api/portal/${slug}${url}`, headers: { ...H, cookie: c }, ...(payload ? { payload } : {}) });
    await call("POST", "/code", { email });
    const signedIn = `sas_portal=${(await call("POST", "/login", { email, code: lastPortalCode(email) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    return (method: M, url: string, payload?: object) => call(method, url, payload, signedIn);
  };
  const start = async (clientId: string, appointmentId: string | null, visitDate = today()) => {
    const r = await req("POST", "/training-visits", { clientId, appointmentId, visitDate });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const open = async (form: string) => (await req("GET", `/training-visits/${form}`)).json();
  return { id, cookie, ownerId, req, service, training, massage, client, visit, member, workouts, portal, start, open };
}
const no = Object.fromEntries(SCREENING.map((q) => [q.id, false]));
const intake = { ...EMPTY_TRAINING_INTAKE, dateOfBirth: "1990-05-05", emergencyName: "Sam Rivera", emergencyPhone: "555-010-0199", goals: ["stronger", "sport"], goalDetails: "ZZGOAL a 10K", experience: "some", activity: "often", screening: no };
const signature = { name: "Jamie Rivera", signer: "client", relationship: "" };
const publicPost = (url: string, payload: object) => app.inject({ method: "POST", url, headers: H, payload });
const visitOf = (v: Partial<TrainingVisit>): TrainingVisit => ({ ...EMPTY_TRAINING_VISIT, ...v });

describe("which services are personal training", () => {
  it("is guessed for a new service, changed on the Services screen, and left alone when not sent", async () => {
    const t = await setup();
    const get = async (id: string) => (await t.req("GET", "/services")).json().services.find((s: { id: string }) => s.id === id).training;
    expect(await get(t.training)).toBe(true);
    expect(await get(t.massage)).toBe(false);
    expect(await get(await t.service("Hour with Sam", { training: true }))).toBe(true);
    expect(await get(await t.service("Personal trainer talk", { training: false }))).toBe(false);
    const body = { name: "Swedish massage", durationMinutes: 60, priceCents: 7000, taxable: false };
    expect((await t.req("PUT", `/services/${t.massage}`, { ...body, training: true })).statusCode).toBe(200);
    expect((await t.req("PUT", `/services/${t.massage}`, body)).statusCode).toBe(200);
    expect(await get(t.massage)).toBe(true);
  });
});

describe("the training intake form", () => {
  it("is asked for by service: training only, massage only, or both", async () => {
    const t = await setup();
    const needed = async (c: string) => (await t.req("GET", `/clients/${c}/intake`)).json().needed;
    const [a, b, both, none] = [await t.client("Ana"), await t.client("Bo"), await t.client("Cam"), await t.client("Dee")];
    await t.visit(a, t.training, dayAt(3));
    await t.visit(b, t.massage, dayAt(3));
    await t.visit(both, t.training, dayAt(3));
    await t.visit(both, t.massage, dayAt(5));
    expect(await needed(a)).toEqual(["training", "training_consent"]);
    expect(await needed(b)).toEqual(["health_history", "consent"]);
    expect(await needed(both)).toEqual(["health_history", "training", "consent", "training_consent"]);
    expect(await needed(none)).toEqual(["health_history", "consent"]);
    // Only a past visit: the latest one decides.
    const past = await t.client("Eli");
    await t.visit(past, t.massage, dayAt(-20));
    await t.visit(past, t.training, dayAt(-5));
    expect(await visitKinds(db, t.id, past, today())).toEqual({ training: true, beauty: false, other: false });
    // On the schedule, each visit by its own service.
    const visits = (await t.req("GET", `/appointments?from=${today()}&to=${dayAt(7)}`)).json().visits as Array<{ clientId: string; training: boolean; formsNeeded: boolean }>;
    expect(visits.filter((v) => v.clientId === both).map((v) => [v.training, v.formsNeeded])).toEqual([[true, true], [false, true]]);
  });

  it("the client fills it in; it's encrypted, checked and locked; a yes warns the trainer and the birthday is kept", async () => {
    const t = await setup();
    const c = await t.client();
    await t.visit(c, t.training, dayAt(3));
    const r = await t.req("POST", `/clients/${c}/intake/requests`, { kinds: ["training"], mode: "link" });
    expect(r.statusCode, r.body).toBe(201);
    const token = (r.json().token ?? r.json().path?.split("#")[1]) as string;
    const opened = (await publicPost("/api/intake/open", { token })).json();
    expect(opened).toMatchObject({ kinds: ["training"], questions: [] });
    const bad = await publicPost("/api/intake/submit", { token, training: { ...intake, dateOfBirth: "", goals: [], screening: { ...no, heart: true } }, signature });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().problems)).toEqual(["training.dateOfBirth", "training.goals", "training.screeningDetails"]);
    expect((await publicPost("/api/intake/submit", { token, signature })).statusCode).toBe(400);
    const ok = await publicPost("/api/intake/submit", { token, training: { ...intake, screening: { ...no, heart: true }, screeningDetails: "ZZHEART", painMarks: [{ region: "shoulder_l", kind: "injury" }] }, signature });
    expect(ok.statusCode, ok.body).toBe(200);
    const s = (await t.req("GET", `/clients/${c}/intake`)).json();
    expect(s).toMatchObject({ needed: ["training_consent"], cautions: ["Heart condition or high blood pressure"], trainingOnly: true, training: { date: today(), due: false } });
    const form = (await t.req("GET", `/intake/forms/${s.training.id}`)).json();
    expect(form).toMatchObject({ kind: "training", content: { goals: ["stronger", "sport"], painMarks: [{ kind: "injury" }] } });
    const row = (await db.query("SELECT content_enc FROM intake_forms WHERE client_id = $1", [c])).rows[0];
    expect(row.content_enc).not.toMatch(/ZZGOAL|ZZHEART/);
    await expect(db.query("UPDATE intake_forms SET content_enc = 'x' WHERE client_id = $1", [c])).rejects.toThrow();
    expect((await t.req("GET", `/clients/${c}`)).json().birthday).toBe("05-05");
    expect(JSON.stringify((await db.query("SELECT * FROM audit_events WHERE business_id = $1", [t.id])).rows)).not.toMatch(/ZZGOAL|ZZHEART|Heart condition/);
  });

  it("someone who does both signs all of them on one link", async () => {
    const t = await setup();
    const c = await t.client();
    const r = await t.req("POST", `/clients/${c}/intake/requests`, { kinds: ["consent", "training", "health_history"], mode: "link" });
    const token = (r.json().token ?? r.json().path?.split("#")[1]) as string;
    expect((await publicPost("/api/intake/open", { token })).json().kinds).toEqual(["health_history", "training", "consent"]);
    const ok = await publicPost("/api/intake/submit", {
      token, training: intake, healthHistory: { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1990-05-05", emergencyName: "Sam", emergencyPhone: "555", hadMassageBefore: true }, consent: { agreed: true, privacyNoticeReceived: true }, signature,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await db.query("SELECT kind FROM intake_forms WHERE client_id = $1 ORDER BY kind", [c])).rows.map((x) => x.kind)).toEqual(["consent", "health_history", "training"]);
  });
});

describe("the personal training consent", () => {
  const send = async (t: Awaited<ReturnType<typeof setup>>, c: string, kinds: string[], body: object) => {
    const r = await t.req("POST", `/clients/${c}/intake/requests`, { kinds, mode: "link" });
    expect(r.statusCode, r.body).toBe(201);
    const token = (r.json().token ?? r.json().path?.split("#")[1]) as string;
    return { opened: (await publicPost("/api/intake/open", { token })).json(), sent: await publicPost("/api/intake/submit", { token, signature, ...body }) };
  };
  const yes = { agreed: true, privacyNoticeReceived: true };

  it("has its own wording, is signed once with the privacy notice, and a massage consent doesn't stand in for it", async () => {
    const t = await setup();
    const c = await t.client();
    await t.visit(c, t.training, dayAt(3));
    const settings = (await t.req("GET", "/intake/settings")).json();
    expect(settings.trainingConsentText).toBe(DEFAULT_TRAINING_CONSENT_TEXT);
    const base = { consentText: settings.consentText, privacyNotice: true, linkDays: 7 };
    expect((await t.req("PUT", "/intake/settings", { ...base, trainingConsentText: "Our own words about training here." })).statusCode).toBe(200);
    expect((await t.req("PUT", "/intake/settings", base)).statusCode).toBe(200); // left out: unchanged
    expect((await t.req("GET", "/intake/settings")).json().trainingConsentText).toBe("Our own words about training here.");

    expect((await send(t, c, ["consent"], { consent: yes })).sent.statusCode).toBe(200);
    const needed = async () => (await t.req("GET", `/clients/${c}/intake`)).json().needed;
    expect(await needed()).toEqual(["training", "training_consent"]);
    expect((await send(t, c, ["training_consent"], { consent: yes })).sent.statusCode).toBe(400);
    const no = await send(t, c, ["training_consent"], { trainingConsent: { agreed: false, privacyNoticeReceived: false } });
    expect(Object.keys(no.sent.json().problems)).toEqual(["trainingConsent.agreed", "consent.privacyNoticeReceived"]);
    const ok = await send(t, c, ["training", "training_consent"], { training: intake, trainingConsent: yes });
    expect(ok.opened.trainingConsentText).toBe("Our own words about training here.");
    expect(ok.sent.statusCode, ok.sent.body).toBe(200);
    const s = (await t.req("GET", `/clients/${c}/intake`)).json();
    expect(s.needed).toEqual([]);
    expect((await t.req("GET", `/intake/forms/${s.trainingConsent.id}`)).json()).toMatchObject({ kind: "training_consent", content: { text: "Our own words about training here.", agreed: true, privacyNoticeReceived: true } });
    const v = (await t.req("GET", `/appointments?from=${today()}&to=${dayAt(7)}`)).json().visits.find((x: { clientId: string }) => x.clientId === c);
    expect(v.formsNeeded).toBe(false);
  });

  it("asks about sharing with the other providers only if that was never answered", async () => {
    const t = await setup();
    await t.member("staff");
    const [c, d] = [await t.client("Ana"), await t.client("Bo")];
    const share = async (id: string) => (await db.query("SELECT share_all FROM clients WHERE id = $1", [id])).rows[0].share_all;
    const first = await send(t, c, ["training_consent"], { trainingConsent: { ...yes, shareWithPractice: true } });
    expect(first.opened.askSharing).toBe(true);
    expect(first.sent.statusCode, first.sent.body).toBe(200);
    expect(await share(c)).toBe(true);
    // Signed again: not asked, and the earlier yes stays.
    const again = await send(t, c, ["training_consent"], { trainingConsent: yes });
    expect(again.opened.askSharing).toBe(false);
    expect(again.sent.statusCode).toBe(200);
    expect(await share(c)).toBe(true);
    // Both consents on one link: asked once, both kept.
    const both = await send(t, d, ["consent", "training_consent"], { consent: { ...yes, shareWithPractice: true }, trainingConsent: { ...yes, shareWithPractice: true } });
    expect(both.sent.statusCode, both.sent.body).toBe(200);
    expect(await share(d)).toBe(true);
    expect((await db.query("SELECT kind, share_with_practice AS s FROM intake_forms WHERE client_id = $1 ORDER BY kind", [d])).rows).toEqual([{ kind: "consent", s: true }, { kind: "training_consent", s: null }]);
  });
});

describe("the trainer's visit form", () => {
  it("starts with last time's numbers, saves as typed, and finishing fills in Workouts, progress and what the client sees", async () => {
    const t = await setup();
    const ex = await t.workouts();
    const c = await t.client();
    const [press, curl] = [ex("Leg press"), ex("Leg curl")];
    const earlier = new Date(Date.now() - 3 * 86400_000).toISOString();
    const sets = [80, 90].map((weight) => ({ id: randomUUID(), exerciseId: press.id, at: earlier, set: { weight, reps: 10 } }));
    // The owner can log for anyone they train.
    await t.req("PUT", `/fitness/clients/${c}/trainers`, { trainers: [t.ownerId] });
    expect((await t.req("POST", `/fitness/people/${c}/sets`, { sets })).statusCode).toBeLessThan(300);
    await t.req("PUT", `/fitness/clients/${c}/trainers`, { trainers: [] });

    const appt = await t.visit(c, t.training);
    const f = await t.start(c, appt);
    const again = await t.req("POST", "/training-visits", { clientId: c, appointmentId: appt, visitDate: today() });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "note_exists", noteId: f });
    let v = await t.open(f);
    expect(v).toMatchObject({ clientName: "Jamie Rivera", finishedAt: null, canWrite: true, last: null, draft: { measures: "ask", goals: null } });
    expect(v.content.exercises).toMatchObject([{ exerciseId: press.id, name: "Leg press", sets: [{ done: false, set: { weight: 80, reps: 10 } }, { done: false, set: { weight: 90, reps: 10 } }] }]);
    expect(v.draft.lastTimes[press.id].sets).toHaveLength(2);

    const done = v.content.exercises[0];
    done.sets[0] = { ...done.sets[0], done: true, set: { weight: 85, reps: 10 } };
    const content = visitOf({
      exercises: [done, { exerciseId: curl.id, name: "Wrong name", measure: "reps", plan: "", sets: [{ id: randomUUID(), done: true, set: { weight: 40, reps: 12 } }] }, { exerciseId: null, name: "Sled walk", measure: "cardio", plan: "", sets: [{ id: randomUUID(), done: true, set: { minutes: 5 } }] }],
      energy: 4, effort: 7, form: 2, pain: true, painMarks: [{ region: "hip_l", kind: "pain" }], painNote: "ZZPAIN", next: "ZZNEXT add 5 pounds", homework: "ZZHOME walk daily", body: { weight: 180 }, notes: "ZZNOTES",
    });
    const url = `/training-visits/${f}`;
    const put = await t.req("PUT", url, { content, auto: true });
    expect(put.statusCode, put.body).toBe(200);
    v = await t.open(f);
    expect(v.content.exercises[1].name).toBe("Leg curl"); // from the list, not the page
    // Nothing reaches Workouts, or the client, until it's finished.
    const p = await t.portal(c);
    expect((await p("GET", "/training")).json()).toEqual({ people: [] });
    const noAge = await t.req("POST", `${url}/finish`, {});
    expect(noAge.json().message).toContain("18 or older");
    await t.req("PUT", url, { content: { ...content, adult: true } });
    const fin = await t.req("POST", `${url}/finish`, {});
    expect(fin.statusCode, fin.body).toBe(200);
    expect(fin.json().sets).toBe(2);
    expect((await t.req("POST", `${url}/finish`, {})).statusCode).toBe(409);
    expect((await t.req("PUT", url, { content })).json().error).toBe("note_signed");
    expect((await t.req("DELETE", url)).statusCode).toBe(409);

    // The person who trained them is their trainer now, and sees it all in Workouts.
    const person = (await t.req("GET", `/fitness/people/${c}`)).json();
    expect(person.sets.filter((s: { day: string }) => s.day === today()).map((s: { name: string; set: object }) => [s.name, s.set])).toEqual([["Leg curl", { weight: 40, reps: 12 }], ["Leg press", { weight: 85, reps: 10 }]]);
    expect((await db.query("SELECT 1 FROM fitness_measures WHERE client_id = $1 AND day = $2", [c, today()])).rowCount).toBe(1);

    // The client: exercises and next steps only.
    const seen = (await p("GET", "/training")).json().people;
    expect(seen).toMatchObject([{ id: c, visits: [{ date: today(), exercises: [{ name: "Leg press", sets: "85 lb × 10" }, { name: "Leg curl" }, { name: "Sled walk" }], next: content.next, homework: content.homework }] }]);
    expect(JSON.stringify(seen)).not.toMatch(/ZZPAIN|ZZNOTES|energy|effort|180/);

    // Additions, and the next form's top.
    expect((await t.req("POST", `${url}/additions`, { text: "Forgot: ZZMORE" })).statusCode).toBe(201);
    expect((await t.open(f)).additions).toMatchObject([{ text: "Forgot: ZZMORE" }]);
    const next = await t.open(await t.start(c, null));
    expect(next.last).toMatchObject({ id: f, next: content.next, homework: content.homework, body: "Body weight 180 lb" });
    expect(next.draft.measures).toBe("ok");
    expect((await t.req("GET", `/clients/${c}`)).json().visitForms).toMatchObject([{ finished: false }, { id: f, finished: true, preview: "ZZNOTES" }]);

    const audit = JSON.stringify((await db.query("SELECT * FROM audit_events WHERE business_id = $1", [t.id])).rows);
    for (const a of ["create", "view", "update", "finish", "addition"]) expect(audit).toContain(`training_visit.${a}`);
    expect(audit).not.toMatch(/ZZPAIN|ZZNOTES|ZZNEXT|Jamie/);
    expect(JSON.stringify((await db.query("SELECT * FROM training_visits WHERE business_id = $1", [t.id])).rows)).not.toMatch(/ZZPAIN|ZZNOTES|ZZNEXT/);
    await expect(db.query("UPDATE training_visits SET visit_date = '2026-01-01' WHERE id = $1", [f])).rejects.toThrow(/cannot be changed/);
    await expect(db.query("DELETE FROM training_visits WHERE id = $1", [f])).rejects.toThrow();
  });

  it("starts from their program, brings in sets already logged that day, and never doubles them", async () => {
    const t = await setup();
    const ex = await t.workouts();
    const c = await t.client();
    const press = ex("Leg press");
    await t.req("PUT", `/fitness/clients/${c}/trainers`, { trainers: [t.ownerId] });
    await t.req("PUT", `/fitness/people/${c}/plan`, { program: { name: "Legs", about: "", days: [{ name: "Day A", items: [{ exerciseId: press.id, sets: 3, target: "10 reps", note: "Slow" }] }] } });
    const id = randomUUID();
    const log = (sid: string, weight: number) => t.req("POST", `/fitness/people/${c}/sets`, { sets: [{ id: sid, exerciseId: press.id, at: new Date().toISOString(), set: { weight, reps: 10 } }] });
    await log(id, 70);
    const f = await t.start(c, null);
    const v = await t.open(f);
    expect(v.content.exercises).toMatchObject([{ plan: "3 sets of 10 reps. Slow", sets: [{ id, done: true, set: { weight: 70 } }, { done: false }, { done: false }] }]);
    await log(randomUUID(), 75);
    expect((await t.open(f)).draft.logged).toMatchObject([{ exerciseId: press.id, sets: [{ done: true, set: { weight: 75 } }] }]);
    v.content.exercises[0].sets[0].set.weight = 72; // corrected on the form
    await t.req("PUT", `/training-visits/${f}`, { content: v.content });
    expect((await t.req("POST", `/training-visits/${f}/finish`, {})).statusCode).toBe(200);
    const sets = (await t.req("GET", `/fitness/people/${c}`)).json().sets.map((s: { set: { weight: number } }) => s.set.weight).sort();
    expect(sets).toEqual([72, 75]);
    // Marked under 18: measurements are refused and never shown.
    const m = await t.start(c, null);
    await t.req("PUT", `/fitness/clients/${c}/minor`, { minor: true });
    await t.req("PUT", `/training-visits/${m}`, { content: visitOf({ notes: "x", body: { weight: 100 }, adult: true }) });
    expect((await t.req("POST", `/training-visits/${m}/finish`, {})).json().error).toBe("adults_only");
    expect((await t.open(m)).content.body).toEqual({});
  });

  it("works without Workouts, refuses what isn't right, and is private to people who see the client", async () => {
    const t = await setup();
    const c = await t.client();
    const appt = await t.visit(c, t.training, dayAt(2));
    expect((await t.req("POST", "/training-visits", { clientId: c, appointmentId: appt, visitDate: dayAt(1) })).statusCode).toBe(400);
    const future = await t.start(c, appt, dayAt(2));
    await t.req("PUT", `/training-visits/${future}`, { content: visitOf({ notes: "x" }) });
    expect((await t.req("POST", `/training-visits/${future}/finish`, {})).json().message).toContain("hasn't happened yet");
    const url = `/training-visits/${future}`;
    expect((await t.req("PUT", url, { content: visitOf({ exercises: [{ exerciseId: randomUUID(), name: "x", measure: "reps", plan: "", sets: [] }] }) })).statusCode).toBe(400);
    expect((await t.req("PUT", url, { content: { ...visitOf({}), effort: 11 } })).statusCode).toBe(400);
    const desk = await t.member("front_desk");
    const other = await t.member("staff");
    expect((await t.req("GET", url, undefined, desk.cookie)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await t.req("GET", url, undefined, other.cookie)).statusCode).toBe(404);
    expect((await t.req("POST", "/training-visits", { clientId: c }, desk.cookie)).statusCode).toBe(403);
    expect((await t.req("GET", `/clients/${c}`, undefined, desk.cookie)).json().visitForms ?? []).toEqual([]);
    await shareClient(app, t.cookie, t.id, c, [other.userId]);
    expect((await t.req("GET", url, undefined, other.cookie)).statusCode).toBe(200);
    expect((await t.req("DELETE", url)).statusCode).toBe(200);

    const today1 = await t.start(c, null);
    await t.req("PUT", `/training-visits/${today1}`, { content: visitOf({ exercises: [{ exerciseId: null, name: "Squats", measure: "reps", plan: "", sets: [{ id: randomUUID(), done: true, set: { reps: 10 } }] }] }) });
    expect((await t.req("POST", `/training-visits/${today1}/finish`, {})).json()).toEqual({ ok: true, sets: 0 });
    expect((await db.query("SELECT 1 FROM fitness_trainers WHERE client_id = $1", [c])).rowCount).toBe(0);
    // Merged into another record, and gone with the business.
    const keep = await t.client("Jamie R");
    const merged = await t.req("POST", `/clients/${keep}/merge`, { duplicateId: c });
    expect(merged.statusCode, merged.body).toBe(200);
    expect((await t.open(today1)).clientId).toBe(keep);
    await t.req("POST", `/training-visits/${today1}/additions`, { text: "more" });
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [t.id]);
    await deleteBusiness(db, t.id);
    expect((await db.query("SELECT 1 FROM training_visits WHERE business_id = $1", [t.id])).rowCount).toBe(0);
  });

  it("is a visit form to finish, also where nobody writes SOAP notes, and shows on the schedule", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET hipaa = false WHERE id = $1", [t.id]);
    const c = await t.client();
    const a = await t.visit(c, t.training, dayAt(-1));
    await t.visit(c, t.massage, dayAt(-2));
    const list = async () => (await notesToFinish(db, t.id, t.ownerId)).map((v) => [v.appointmentId, v.training, v.noteId]);
    expect(await list()).toEqual([[a, true, null]]);
    await db.query("UPDATE businesses SET hipaa = true WHERE id = $1", [t.id]);
    expect((await list()).map((x) => x[1])).toEqual([false, true]);
    const f = await t.start(c, a, dayAt(-1));
    expect((await list())[1]).toEqual([a, true, f]);
    await t.req("PUT", `/training-visits/${f}`, { content: visitOf({ notes: "done" }) });
    await t.req("POST", `/training-visits/${f}/finish`, {});
    expect(await list()).toHaveLength(1);
    const v = (await t.req("GET", `/appointments?from=${dayAt(-1)}&to=${dayAt(-1)}`)).json().visits[0];
    expect(v).toMatchObject({ training: true, visitForm: { id: f, finished: true }, note: null });
  });
});
