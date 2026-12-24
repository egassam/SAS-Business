import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMPTY_BEAUTY_INTAKE, type IntakeKind } from "@sas/core";
import type { Db } from "../src/db.js";
import { newBusiness, setupApp, uniqueEmail } from "./helpers.js";

/** Lash, brow and waxing (owner, 2026-12-24): the beauty form and consent, once a year, and patch test warnings. Fake data only. */
let db: Db;
let app: FastifyInstance;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});
const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const answers = { ...EMPTY_BEAUTY_INTAKE, reactedBefore: false, patchTest: false };
const signature = { name: "Jamie Rivera", signer: "client", relationship: "" };
const ip = () => `10.${randomBytes(3).join(".")}`;

async function studio(templateId = "beauty", kindId: string | null = "lash_brow") {
  const t = await newBusiness(app, db, { templateId, kindId });
  const jamie = await t.client("Jamie Rivera", { email: uniqueEmail() });
  const service = async (name: string, extra: object = {}) => (await t.req("POST", "/services", { name, durationMinutes: 60, priceCents: 9000, ...extra })).json().id as string;
  const book = async (serviceId: string, date: string, clientId = jamie) => {
    const r = await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId, serviceId, date, startMinute: 600, durationMinutes: 60, allowOutsideHours: true });
    if (r.statusCode !== 201) throw new Error(r.body);
    return r.json().id as string;
  };
  const visit = async (id: string, date: string, cookie?: string) => (await t.req("GET", `/appointments?from=${date}&to=${date}`, undefined, cookie)).json().visits.find((v: { appointmentId: string }) => v.appointmentId === id);
  const summary = async (clientId = jamie) => (await t.req("GET", `/clients/${clientId}/intake`)).json();
  const pub = (url: string, payload: object) => app.inject({ method: "POST", url, headers: { "x-sas-request": "1", "x-forwarded-for": ip() }, payload });
  const sign = async (body: object, kinds: IntakeKind[] = ["beauty"]) => {
    const { token } = (await t.req("POST", `/clients/${jamie}/intake/requests`, { kinds, mode: "in_person" })).json();
    return pub("/api/intake/submit", { token, signature, beautyConsent: { agreed: true, privacyNoticeReceived: false }, ...body });
  };
  return { ...t, jamie, service, book, visit, summary, sign, pub };
}

describe("the beauty form and consent", () => {
  it("is asked for on lash, brow and waxing visits, signed, kept private, and due again after a year", async () => {
    const t = await studio();
    const lashes = await t.service("Classic lash set");
    const id = await t.book(lashes, day(3));
    expect(await t.visit(id, day(3))).toMatchObject({ beauty: true, formsNeeded: true, patchTest: "missing" });
    expect(await t.summary()).toMatchObject({ needed: ["beauty"], beautyOn: true, beauty: { date: null, due: true }, healthAsked: false });

    const { token } = (await t.req("POST", `/clients/${t.jamie}/intake/requests`, { kinds: ["beauty"], mode: "link" })).json();
    expect((await t.pub("/api/intake/open", { token })).json()).toMatchObject({ kinds: ["beauty"], beautyConsentText: expect.stringContaining("patch test") });
    const refused = await t.sign({ beauty: { ...answers, reactedBefore: null }, beautyConsent: { agreed: false, privacyNoticeReceived: false } });
    expect(refused.json().problems).toEqual({ "beauty.reactedBefore": expect.any(String), "beautyConsent.agreed": expect.any(String) });
    expect((await t.sign({ beauty: { ...answers, allergies: ["adhesive"], allergyDetails: "Hives from lash glue", patchTest: true, patchTestDate: day(-10), patchTestReacted: false } })).statusCode).toBe(200);

    const s = await t.summary();
    expect(s).toMatchObject({ needed: [], cautions: ["Allergy: lash glue or adhesives"], beauty: { due: false } });
    expect((await t.req("GET", `/intake/forms/${s.beauty.id}`)).json()).toMatchObject({ kind: "beauty", content: { allergyDetails: "Hives from lash glue", consent: { agreed: true, text: expect.stringContaining("aftercare") } } });
    expect(await t.visit(id, day(3))).toMatchObject({ formsNeeded: false, patchTest: null });
    const stored = (await db.query("SELECT content_enc, (SELECT patch_test_enc FROM clients WHERE id = $1) AS patch FROM intake_forms WHERE client_id = $1", [t.jamie])).rows[0];
    expect(stored.content_enc + stored.patch).not.toMatch(/Hives|adhesive|reacted/);
    for (const e of (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1", [t.id])).rows) expect(JSON.stringify(e.metadata ?? {})).not.toMatch(/Hives|adhesive|Jamie/);

    const nextYear = await t.book(lashes, day(370));
    expect((await t.visit(nextYear, day(370))).formsNeeded).toBe(true);
  });

  it("goes with the kind of visit: a salon that waxes asks each for its own form", async () => {
    const t = await studio("salon", null);
    expect((await t.req("GET", "/services")).json().services.every((s: { beauty: boolean }) => !s.beauty)).toBe(true);
    const wax = await t.service("Brow wax");
    // The part is off: nothing changes for them.
    expect((await t.req("GET", "/services")).json().services.find((s: { id: string }) => s.id === wax)).toMatchObject({ beauty: false });
    expect((await t.req("GET", `/clients/${t.jamie}/patch-test`)).statusCode).toBe(404);
    const b = (await t.req("GET", "")).json();
    const { modules, menuOff } = b.business ?? b;
    expect((await t.req("PUT", "/modules", { modules, menuOff: menuOff.filter((x: string) => x !== "beauty" && x !== "intake") })).statusCode).toBe(200);
    expect((await t.req("GET", "/services")).json().services.find((s: { id: string }) => s.id === wax)).toMatchObject({ beauty: true, patchTest: false });
    const id = await t.book(wax, day(2));
    expect((await t.summary()).needed).toEqual(["beauty"]);
    // Waxing needs no patch test.
    expect(await t.visit(id, day(2))).toMatchObject({ formsNeeded: true, patchTest: null });
    const massage = await t.service("60-minute deep tissue");
    await t.book(massage, day(4));
    expect((await t.summary()).needed).toEqual(["health_history", "beauty", "consent"]);
  });

  it("the owner's own wording and months, checked, and only the owner", async () => {
    const t = await studio();
    const s = (await t.req("GET", "/beauty/settings")).json();
    expect(s).toMatchObject({ patchTestMonths: 6, consentText: s.defaultConsentText });
    expect((await t.req("PUT", "/beauty/settings", { consentText: s.consentText, patchTestMonths: 0 })).json().message).toBe("Enter 1 to 24 months.");
    expect((await t.req("PUT", "/beauty/settings", { consentText: "I agree to my fake lash service.", patchTestMonths: 3 })).statusCode).toBe(200);
    const { token } = (await t.req("POST", `/clients/${t.jamie}/intake/requests`, { kinds: ["beauty"], mode: "link" })).json();
    expect((await t.pub("/api/intake/open", { token })).json().beautyConsentText).toBe("I agree to my fake lash service.");
    const desk = await t.member("front_desk");
    expect((await t.req("GET", "/beauty/settings", undefined, desk.cookie)).statusCode).toBe(403);
  });
});

describe("patch tests", () => {
  it("warn when missing, old or bad, never stop a booking, and the front desk doesn't see a reaction", async () => {
    const t = await studio();
    const lashes = await t.service("Lash lift and tint");
    const get = async (cookie?: string) => (await t.req("GET", `/clients/${t.jamie}/patch-test`, undefined, cookie)).json();
    const put = (body: object, cookie?: string) => t.req("PUT", `/clients/${t.jamie}/patch-test`, body, cookie);
    expect(await get()).toMatchObject({ status: "missing", test: null, months: 6 });
    // Booked all the same.
    const id = await t.book(lashes, day(20));
    expect((await put({ date: day(3) })).json().message).toBe("The patch test can't be in the future.");
    expect((await put({ date: day(-170) })).json()).toMatchObject({ status: "ok", test: { reacted: false, from: "staff" } });
    // Good today, but out of date by the visit.
    expect(await t.visit(id, day(20))).toMatchObject({ patchTest: "old" });
    expect((await put({ date: day(0), reacted: true })).json().status).toBe("reacted");
    expect((await t.visit(id, day(20))).patchTest).toBe("reacted");
    const desk = await t.member("front_desk");
    expect((await t.visit(id, day(20), desk.cookie)).patchTest).toBe("old");
    expect(await get(desk.cookie)).toMatchObject({ status: "old", test: null });
    expect((await put({ date: day(0) }, desk.cookie)).statusCode).toBe(403);
    // An older one on the form doesn't replace it.
    expect((await t.sign({ beauty: { ...answers, patchTest: true, patchTestDate: day(-30), patchTestReacted: false } })).statusCode).toBe(200);
    expect((await get()).status).toBe("reacted");
    expect((await put({ date: null })).json()).toMatchObject({ status: "missing", test: null });
    const other = await studio();
    expect((await other.req("GET", `/clients/${t.jamie}/patch-test`)).statusCode).toBe(404);
  });

  it("the newer one stays when two records are merged", async () => {
    const t = await studio();
    const twin = await t.client("Jamie Rivera");
    await t.req("PUT", `/clients/${t.jamie}/patch-test`, { date: day(-100) });
    await t.req("PUT", `/clients/${twin}/patch-test`, { date: day(-5) });
    expect((await t.req("POST", `/clients/${t.jamie}/merge`, { duplicateId: twin })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${t.jamie}/patch-test`)).json().test.date).toBe(day(-5));
  });
});
