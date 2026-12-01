import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { shareClient, H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const TUE = "2026-12-01";

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const clientId = (await app.inject({ method: "POST", url: `${base}/clients`, headers: { ...H, cookie }, payload: { name: "Jamie Rivera" } })).json().id;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const appt = (
    await req("POST", "/appointments", { staffUserId: ownerId, clientId, date: TUE, startMinute: 600, durationMinutes: 60, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } } })
  ).json().id;
  return { cookie, businessId, base, clientId, appt, req };
}

const note = {
  subjective: "Tight shoulders from desk work; headache two days.",
  objective: "Trigger points in upper trapezius, left worse.",
  assessment: "Muscle tension.",
  plan: "Rebook in 2 weeks; stretch at desk.",
  areas: ["shoulder_l", "shoulder_r", "upper_back", "neck_back"],
  pressure: "Firm",
  techniques: ["Deep tissue", "Trigger point"],
  painBefore: 6,
  painAfter: 3,
};

describe("SOAP notes", () => {
  it("writes a draft for a visit, edits it, signs it, and then it is locked", async () => {
    const t = await setup();
    const created = await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE, content: { ...note, plan: "" } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    expect((await t.req("PUT", `/notes/${id}`, { content: note })).statusCode).toBe(200);
    const read = (await t.req("GET", `/notes/${id}`)).json();
    expect(read).toMatchObject({ clientName: "Jamie Rivera", visitDate: TUE, signedAt: null, content: note });
    expect((await t.req("POST", `/notes/${id}/sign`)).statusCode).toBe(200);
    const signed = (await t.req("GET", `/notes/${id}`)).json();
    expect(signed.signedAt).not.toBeNull();
    expect(signed.signedBy).toBe("Test Owner");
    const edit = await t.req("PUT", `/notes/${id}`, { content: { ...note, plan: "changed" } });
    expect(edit.statusCode).toBe(409);
    expect((await t.req("DELETE", `/notes/${id}`)).statusCode).toBe(409);
    // Even a direct database change is refused.
    await expect(db.query("UPDATE soap_notes SET content_enc = 'x' WHERE id = $1", [id])).rejects.toThrow(/cannot be changed/);
    await expect(db.query("DELETE FROM soap_notes WHERE id = $1", [id])).rejects.toThrow(/cannot be deleted/);
  });

  it("adds dated addenda to a signed note, which also cannot change", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.clientId, content: note })).json().id;
    expect((await t.req("POST", `/notes/${id}/addenda`, { text: "Too early" })).statusCode).toBe(409);
    await t.req("POST", `/notes/${id}/sign`);
    expect((await t.req("POST", `/notes/${id}/addenda`, { text: "Client called: headache gone next day." })).statusCode).toBe(201);
    const read = (await t.req("GET", `/notes/${id}`)).json();
    expect(read.addenda).toEqual([expect.objectContaining({ author: "Test Owner", text: "Client called: headache gone next day." })]);
    await expect(db.query("UPDATE soap_addenda SET text_enc = 'x'")).rejects.toThrow();
  });

  it("keeps one note per visit and shows it on the schedule", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE })).json().id;
    const again = await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE });
    expect(again.statusCode).toBe(409);
    expect(again.json().noteId).toBe(id);
    const visits = (await t.req("GET", `/appointments?from=${TUE}&to=2026-12-08`)).json().visits;
    expect(visits[0].note).toEqual({ id, signed: false });
    expect(visits[1].note).toBeNull();
    expect((await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-02" })).statusCode).toBe(400);
  });

  it("refuses empty notes at signing and bad content", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.clientId })).json().id;
    expect((await t.req("POST", `/notes/${id}/sign`)).json().message).toMatch(/at least one section/);
    expect((await t.req("PUT", `/notes/${id}`, { content: { ...note, painAfter: 12 } })).statusCode).toBe(400);
    expect((await t.req("DELETE", `/notes/${id}`)).statusCode).toBe(200);
  });

  it("lists a client's notes, newest first", async () => {
    const t = await setup();
    const a = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE, content: note })).json().id;
    const b = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-08", content: { ...note, subjective: "Much better." } })).json().id;
    const client = (await t.req("GET", `/clients/${t.clientId}`)).json();
    expect(client.name).toBe("Jamie Rivera");
    expect(client.notes.map((n: { id: string }) => n.id)).toEqual([b, a]);
    expect(client.notes[0].preview).toBe("Much better.");
  });
});

describe("privacy and permissions", () => {
  it("stores notes encrypted and keeps their words out of the audit log", async () => {
    const t = await setup();
    await t.req("POST", "/notes", { clientId: t.clientId, content: note });
    const raw = JSON.stringify((await db.query("SELECT * FROM soap_notes")).rows);
    expect(raw).not.toContain("trapezius");
    const audit = JSON.stringify((await db.query("SELECT * FROM audit_events WHERE business_id = $1", [t.businessId])).rows);
    expect(audit).not.toContain("trapezius");
    expect(audit).toContain("note.create");
  });

  it("bookkeepers cannot read notes; staff can write them; other businesses cannot see them", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.clientId, content: note })).json().id;
    const add = async (role: string) => {
      const u = await signUp(app);
      const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
      await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [t.businessId, uid, role]);
      return u.cookie;
    };
    const keeper = await add("bookkeeper");
    expect((await t.req("GET", `/notes/${id}`, undefined, keeper)).statusCode).toBe(403);
    const staff = await add("staff");
    // Not the client's provider: no notes until the client agrees to share.
    expect((await t.req("GET", `/notes/${id}`, undefined, staff)).statusCode).toBe(404);
    expect((await t.req("POST", "/notes", { clientId: t.clientId, content: note }, staff)).statusCode).toBe(400);
    await shareClient(app, t.cookie, t.businessId, t.clientId, [(await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff } })).json().user.id]);
    expect((await t.req("GET", `/notes/${id}`, undefined, staff)).statusCode).toBe(200);
    expect((await t.req("POST", "/notes", { clientId: t.clientId, content: note }, staff)).statusCode).toBe(201);
    const other = await setup();
    expect((await other.req("GET", `/notes/${id}`)).statusCode).toBe(404);
  });
});
