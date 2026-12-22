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

describe("body map (owner, 2026-12-20)", () => {
  const map = {
    marks: [
      { region: "upper_back", kind: "tension", note: "  tight, better after  ", x: 150.123, y: 45.678 },
      { region: "neck_back", kind: "trigger" },
    ],
    strokes: [[[10, 10], [12.345, 14]]],
  };

  it("saves marks by kind with notes and spots, and freehand lines; refuses bad ones", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/notes", { clientId: t.clientId, content: { ...note, ...map } })).json().id;
    const c = (await t.req("GET", `/notes/${id}`)).json().content;
    expect(c.marks).toEqual([
      { region: "upper_back", kind: "tension", note: "tight, better after", x: 150.1, y: 45.7 },
      { region: "neck_back", kind: "trigger" },
    ]);
    expect(c.strokes).toEqual([[[10, 10], [12.3, 14]]]);
    expect((await t.req("PUT", `/notes/${id}`, { content: { ...note, marks: [{ region: "upper_back", kind: "itchy" }] } })).json().message).toBe("Unknown kind of mark.");
    expect((await t.req("PUT", `/notes/${id}`, { content: { ...note, marks: [{ region: "upper_back", kind: "pain", x: 999, y: 1 }] } })).json().message).toBe("A mark is off the drawing.");
    // Clearing them leaves none stored.
    await t.req("PUT", `/notes/${id}`, { content: { ...note, marks: [], strokes: [] } });
    const cleared = (await t.req("GET", `/notes/${id}`)).json().content;
    expect(cleared.marks).toBeUndefined();
    expect(cleared.strokes).toBeUndefined();
  });

  it("shows the client's last visit's map to compare, and logs reading it", async () => {
    const t = await setup();
    const first = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE, content: { ...note, ...map } })).json().id;
    expect((await t.req("GET", `/notes/${first}/compare`)).json()).toEqual({ lastVisit: null, intake: null, startFrom: null, billing: null });
    const second = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-08", content: note })).json().id;
    const cmp = (await t.req("GET", `/notes/${second}/compare`)).json();
    expect(cmp.lastVisit).toMatchObject({ date: TUE, areas: note.areas, marks: [{ region: "upper_back", kind: "tension" }, { region: "neck_back", kind: "trigger" }] });
    expect(cmp.lastVisit.strokes).toHaveLength(1);
    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'note.view'", [t.businessId])).rows;
    expect(audit.some((a) => a.resource_id === first && a.metadata?.for === "compare")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("tight");
  });
});

describe("start from the last visit's note (owner, 2026-12-20)", () => {
  it("offers the latest signed note before this one, flags copied parts until signing, and logs reading it", async () => {
    const t = await setup();
    const older = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: TUE, content: { ...note, plan: "Older plan." } })).json().id;
    await t.req("POST", `/notes/${older}/sign`, {});
    const last = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-08", content: note })).json().id;
    await t.req("POST", `/notes/${last}/sign`, {});
    // An unsigned draft in between doesn't count.
    await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-15", content: { ...note, plan: "Draft plan." } });
    const today = (await t.req("POST", "/notes", { clientId: t.clientId, appointmentId: t.appt, visitDate: "2026-12-22", content: { ...note, subjective: "", objective: "", assessment: "", plan: "" } })).json().id;
    const from = (await t.req("GET", `/notes/${today}/compare`)).json().startFrom;
    expect(from.date).toBe("2026-12-08");
    expect(from.content).toMatchObject({ plan: note.plan, painBefore: 6 });
    // The oldest signed note has nothing before it.
    expect((await t.req("GET", `/notes/${older}/compare`)).json().startFrom).toBeNull(); // signed: not offered

    // Copied parts are kept as flags on the draft, checked, and dropped when signed.
    expect((await t.req("PUT", `/notes/${today}`, { content: { ...note, copied: ["plan", "subjective"] } })).statusCode).toBe(200);
    expect((await t.req("GET", `/notes/${today}`)).json().content.copied).toEqual(["plan", "subjective"]);
    expect((await t.req("PUT", `/notes/${today}`, { content: { ...note, copied: ["nope"] } })).json().message).toBe("Unknown copied part.");
    expect((await t.req("POST", `/notes/${today}/sign`, {})).statusCode).toBe(200);
    const signed = (await t.req("GET", `/notes/${today}`)).json();
    expect(signed.signedAt).not.toBeNull();
    expect(signed.content.copied).toBeUndefined();
    expect(signed.content.plan).toBe(note.plan);

    const audit = (await db.query("SELECT resource_id, metadata FROM audit_events WHERE business_id = $1 AND action = 'note.view'", [t.businessId])).rows;
    expect(audit.some((a) => a.resource_id === last && a.metadata?.for === "start_from")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("desk");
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
