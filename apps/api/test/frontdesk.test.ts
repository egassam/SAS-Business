import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { EMPTY_HEALTH_HISTORY, defaultStaffAgreement } from "@sas/core";
const DEFAULT_STAFF_AGREEMENT = defaultStaffAgreement("Shared Space");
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

const utcToday = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Owner A (massage), chiropractor B, and front desk F. */
async function practice() {
  const people = await Promise.all([signUp(app), signUp(app), signUp(app)]);
  const [a, b, f] = people;
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: a!.cookie }, payload: { name: "Shared Space", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const id = async (cookie: string) => (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const [aId, bId, fId] = [await id(a!.cookie), await id(b!.cookie), await id(f!.cookie)];
  await db.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,'staff','chiropractic'), ($1,$3,'front_desk',NULL)", [businessId, bId, fId]);
  const as = (cookie: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  return { businessId, A: as(a!.cookie), B: as(b!.cookie), F: as(f!.cookie), aId, bId, fId };
}

describe("front desk", () => {
  it("sees nothing until signing the confidentiality agreement; then names, contact and the full schedule, never clinical details", async () => {
    const p = await practice();
    const jamie = (await p.A("POST", "/clients", { name: "Jamie Massage", phone: "555-010-0001" })).json().id;
    const morgan = (await p.B("POST", "/clients", { name: "Morgan Chiro" })).json().id;
    const day = plusDays(utcToday(), 2);
    await p.A("POST", "/appointments", { staffUserId: p.aId, clientId: jamie, date: day, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
    // Clinical details for Jamie: a SOAP note and a health history with a caution.
    const noteId = (await p.A("POST", "/notes", { clientId: jamie, content: { subjective: "ZZCLINICAL low back pain", objective: "", assessment: "", plan: "", areas: [], techniques: [], pressure: "", painBefore: null, painAfter: null } })).json().id;
    const { token } = (await p.A("POST", `/clients/${jamie}/intake/requests`, { kinds: ["health_history"], mode: "in_person" })).json();
    await app.inject({ method: "POST", url: "/api/intake/submit", headers: H, payload: { token, healthHistory: { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1985-01-01", emergencyName: "Sam", emergencyPhone: "555", hadMassageBefore: true, conditions: ["pregnant"], medications: "ZZMED" }, signature: { name: "Jamie Massage", signer: "client", relationship: "" } } });

    // Before signing: like any other provider (Busy, no clients).
    const before = (await p.F("GET", "/agreement")).json();
    expect(before.text).toContain("CONFIDENTIALITY AGREEMENT: Shared Space");
    expect(before.text).toContain("my work with Shared Space ends");
    expect(before).toMatchObject({ required: true, signedAt: null, text: DEFAULT_STAFF_AGREEMENT, signed: null });
    expect((await p.F("GET", "/clients")).json().clients).toEqual([]);
    expect((await p.F("GET", `/appointments?from=${day}&to=${day}`)).json().visits[0]).toMatchObject({ busy: true, clientName: "Busy" });

    // Signing needs the box and a typed name.
    expect((await p.F("POST", "/agreement/sign", { name: "Fran Desk", agreed: false })).statusCode).toBe(400);
    expect((await p.F("POST", "/agreement/sign", { name: "Fran Desk", agreed: true })).statusCode).toBe(200);
    expect((await p.F("GET", "/agreement")).json().signed).toMatchObject({ name: "Fran Desk", text: DEFAULT_STAFF_AGREEMENT });

    // After: every client's name and contact, and the schedule with names.
    expect((await p.F("GET", "/clients")).json().clients.map((c: { name: string }) => c.name).sort()).toEqual(["Jamie Massage", "Morgan Chiro"]);
    expect((await p.F("GET", `/clients/${jamie}/contact`)).json().phone).toBe("555-010-0001");
    expect((await p.F("GET", `/appointments?from=${day}&to=${day}`)).json().visits[0]).toMatchObject({ busy: false, clientName: "Jamie Massage" });
    // Never clinical: no notes, no form answers, no health cautions.
    const page = (await p.F("GET", `/clients/${jamie}`)).json();
    expect(page).toMatchObject({ name: "Jamie Massage", limited: true, notes: [] });
    expect((await p.F("GET", `/notes/${noteId}`)).statusCode).toBe(404);
    const intake = (await p.F("GET", `/clients/${jamie}/intake`)).json();
    expect(intake).toMatchObject({ cautions: [], limited: true });
    expect(intake.healthHistory).toBeTruthy(); // whether it is signed: yes
    expect((await p.F("GET", `/intake/forms/${intake.forms[0].id}`)).statusCode).toBe(404);
    expect(JSON.stringify([page, intake])).not.toMatch(/ZZCLINICAL|ZZMED|Pregnant/);
    expect((await p.F("POST", "/notes", { clientId: jamie })).statusCode).toBe(403);
    // Providers still see their own clinical details.
    expect((await p.A("GET", `/clients/${jamie}/intake`)).json().cautions).toEqual(["Pregnant"]);
  });

  it("books, adds clients for a provider and checks out for everyone; cannot share or import; is not a provider", async () => {
    const p = await practice();
    await p.F("POST", "/agreement/sign", { name: "Fran Desk", agreed: true });
    const jamie = (await p.A("POST", "/clients", { name: "Jamie Massage" })).json().id;
    const day = plusDays(utcToday(), 3);
    const book = (staffUserId: string, clientId: string, startMinute: number) =>
      p.F("POST", "/appointments", { staffUserId, clientId, date: day, startMinute, durationMinutes: 60, recurrence: null, allowOutsideHours: true });
    expect((await book(p.aId, jamie, 600)).statusCode).toBe(201);
    // Provider privacy still holds: Jamie has not agreed to share with the chiropractor.
    expect((await book(p.bId, jamie, 720)).json().error).toBe("client_not_shared");
    // A new client is added for a provider, and becomes that provider's client.
    expect((await p.F("POST", "/clients", { name: "New Person" })).statusCode).toBe(400);
    const newbie = (await p.F("POST", "/clients", { name: "New Person", providerId: p.bId })).json().id;
    expect((await p.B("GET", `/clients/${newbie}`)).statusCode).toBe(200);
    expect((await p.A("GET", `/clients/${newbie}`)).statusCode).toBe(404);
    expect((await book(p.bId, newbie, 780)).statusCode).toBe(201);
    // Checkout for anyone.
    expect((await p.F("POST", "/sales", { clientId: jamie, lines: [{ kind: "custom", name: "Massage", unitCents: 9000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 9000 }] })).statusCode).toBe(201);
    // Cannot share clients, import, or be booked.
    expect((await p.F("PUT", `/clients/${jamie}/sharing`, { shareAll: true, sharedWith: [], clientAgreed: true })).statusCode).toBe(403);
    expect((await p.F("POST", "/clients/import", { clients: [{ name: "X" }] })).statusCode).toBe(403);
    expect((await p.A("GET", "/staff")).json().staff.map((s: { id: string }) => s.id)).not.toContain(p.fId);
    expect((await book(p.fId, jamie, 900)).statusCode).toBe(400);
  });

  it("the owner sees who signed; new wording applies to new signatures; a new front desk signs again", async () => {
    const p = await practice();
    await p.F("POST", "/agreement/sign", { name: "Fran Desk", agreed: true });
    expect((await p.A("GET", "/team")).json().members.find((m: { userId: string }) => m.userId === p.fId).agreementSignedAt).toBeTruthy();
    expect((await p.F("PUT", "/agreement/text", { text: "x".repeat(50) })).statusCode).toBe(403);
    expect((await p.A("PUT", "/agreement/text", { text: "Our own confidentiality wording for the front desk, version two." })).statusCode).toBe(200);
    expect((await p.F("GET", "/agreement")).json().signed.text).toBe(DEFAULT_STAFF_AGREEMENT); // kept as signed
    // The chiropractor moved to the front desk must sign first.
    await p.A("PUT", `/team/members/${p.bId}`, { role: "front_desk", specialty: null });
    const b = (await p.B("GET", "/agreement")).json();
    expect(b).toMatchObject({ required: true, signedAt: null, text: "Our own confidentiality wording for the front desk, version two." });
    expect((await db.query("SELECT text FROM staff_agreements WHERE user_id = $1", [p.fId])).rows.map((r) => r.text)).toEqual([DEFAULT_STAFF_AGREEMENT]);
    await expect(db.query("DELETE FROM staff_agreements WHERE user_id = $1", [p.fId])).rejects.toThrow(/append-only/);
  });
});
