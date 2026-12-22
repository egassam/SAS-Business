import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { DEFAULT_INSURANCE_PERMISSION, EMPTY_INTAKE_POLICY, EMPTY_PERSON, EMPTY_SOAP } from "@sas/core";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp } from "./helpers.js";

/** Insurance on the intake form, checked once, then on claims by itself (owner, 2026-12-22). Fake people and insurers. */
let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
const ago = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const person = { ...EMPTY_PERSON, firstName: "Jamie", lastName: "Fakeperson", dob: "1990-02-03", sex: "F", address: "1 Main St", city: "Manhattan", state: "KS", zip: "66502", phone: "555-010-0100" };
const answers = (o: object = {}, policy: object = {}) => ({
  using: true, person, policies: [{ ...EMPTY_INTAKE_POLICY, company: "fake health plan", memberId: "SECRETID1", ...policy }], accident: { kind: "none", date: "", state: "" }, permissionAgreed: true, cards: [], ...o,
});
const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers: H, payload });

async function setup() {
  const { cookie } = await signUp(app);
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Spine", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false, menu_off = array_remove(menu_off, 'insurance') WHERE id = $1", [id]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url = "", payload?: object) =>
    app.inject({ method, url: `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const own = as(cookie);
  const clientId = (await own("POST", "/clients", { name: "Jamie Fakeperson" })).json().id as string;
  const link = async (kinds = ["insurance"]) => (await own("POST", `/clients/${clientId}/intake/requests`, { kinds, mode: "link" })).json().token as string;
  const sign = async (insurance: object, token?: string) => post("/api/intake/submit", { token: token ?? (await link()), insurance, signature: { name: "Jamie Fakeperson", signer: "client", relationship: "" } });
  const role = async (r: string) => {
    const s = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: s.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3,now())", [id, uid, r]);
    return as(s.cookie);
  };
  const waiting = async (who = own) => (await who("GET", `/clients/${clientId}/insurance-check`)).json().waiting;
  const use = (formId: string, body: object, who = own) => who("POST", `/clients/${clientId}/insurance-check/${formId}`, body);
  const insured = async () => (await own("GET", `/insurance/clients/${clientId}`)).json();
  const code = async () => {
    await own("POST", "/insurance/codes", { code: "zz001", modifiers: ["aa"], label: "Fake service", chargeCents: 5000, units: 2, serviceId: null });
    return (await own("GET", "/insurance")).json().codes[0] as { id: string; code: string; modifiers: string[]; label: string };
  };
  return { id, me, own, clientId, link, sign, role, waiting, use, insured, code };
}
type T = Awaited<ReturnType<typeof setup>>;
const summary = async (t: T) => (await t.own("GET", `/clients/${t.clientId}/intake`)).json();
const actions = async (t: T) => (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1", [t.id])).rows as Array<{ action: string; m: string | null }>;

describe("insurance on the intake form", () => {
  it("is asked for only where insurance is billed, and once a year", async () => {
    const t = await setup();
    expect((await summary(t)).needed).toEqual(["health_history", "consent", "insurance"]);
    expect((await t.sign({ ...answers(), using: false, policies: [] })).statusCode).toBe(200);
    expect((await summary(t)).needed).toEqual(["health_history", "consent"]);
    expect(await t.waiting()).toBeNull(); // they pay themselves, and nothing was on file
    await db.query("UPDATE businesses SET menu_off = array_append(menu_off, 'insurance') WHERE id = $1", [t.id]);
    expect((await t.own("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["insurance"], mode: "link" })).statusCode).toBe(400);
    expect((await t.own("GET", "/intake/settings")).json().insuranceText).toBeNull();
    const other = await setup();
    await db.query("UPDATE businesses SET menu_off = array_append(menu_off, 'insurance') WHERE id = $1", [other.id]);
    expect((await summary(other)).needed).toEqual(["health_history", "consent"]);
  });

  it("says what's missing, keeps the answers and cards encrypted, and the front desk uses them in one tap", async () => {
    const t = await setup();
    await t.own("POST", "/insurance/payers", { name: "Fake Health Plan", kind: "group", address: "PO Box 1", city: "Topeka", state: "KS", zip: "66601", phone: "" });
    const token = await t.link();
    const open = (await post("/api/intake/open", { token })).json();
    expect(open).toMatchObject({ kinds: ["insurance"], insuranceText: DEFAULT_INSURANCE_PERMISSION, insuranceOnFile: false });
    const missing = (await t.sign(answers({ permissionAgreed: false }, { memberId: "" }), token)).json().problems;
    expect(Object.keys(missing).sort()).toEqual(["insurance.permission.agreed", "insurance.policies.0.memberId"]);
    expect((await t.sign(answers({ cards: [{ policy: 0, side: "front", image: "data:image/png;base64,AAAA" }] }), token)).statusCode).toBe(400);
    expect((await t.sign(answers({ cards: [{ policy: 0, side: "front", image: JPEG }, { policy: 0, side: "back", image: JPEG }] }), token)).statusCode).toBe(200);
    const raw = (await db.query("SELECT f.content_enc, c.file_enc FROM intake_forms f JOIN intake_cards c ON c.form_id = f.id WHERE f.client_id = $1", [t.clientId])).rows;
    expect(raw).toHaveLength(2);
    expect(raw[0].content_enc).not.toContain("SECRETID1");
    expect(Buffer.from(raw[0].file_enc).subarray(0, 2).toString("hex")).not.toBe("ffd8");

    // Nothing is on the client's coverage until someone compares it with the card.
    expect((await t.insured()).policies).toEqual([]);
    const desk = await t.role("front_desk");
    const w = await t.waiting(desk);
    expect(w.answers.policies[0]).toMatchObject({ company: "fake health plan", memberId: "SECRETID1" });
    expect(w.matches).toEqual([w.payers[0].id]); // the same company, however it's written
    expect(w.cards.map((c: { side: string }) => c.side)).toEqual(["front", "back"]);
    const card = await desk("GET", `/intake/cards/${w.cards[0].id}`);
    expect(card.headers["content-type"]).toBe("image/jpeg");
    expect(card.rawPayload.subarray(0, 2).toString("hex")).toBe("ffd8");
    // The bookkeeper and other businesses see none of it.
    const keeper = await t.role("bookkeeper");
    const stranger = await setup();
    expect((await keeper("GET", `/clients/${t.clientId}/insurance-check`)).statusCode).toBe(403);
    expect((await keeper("GET", `/intake/cards/${w.cards[0].id}`)).statusCode).toBe(403);
    expect((await stranger.own("GET", `/clients/${t.clientId}/insurance-check`)).statusCode).toBe(404);
    expect((await stranger.own("GET", `/intake/cards/${w.cards[0].id}`)).statusCode).toBe(404);

    expect((await t.use(w.formId, { use: true, payerIds: w.matches }, desk)).statusCode).toBe(200);
    expect((await t.use(w.formId, { use: true, payerIds: w.matches }, desk)).json().error).toBe("already_done");
    const got = await t.insured();
    expect(got.patient).toMatchObject({ lastName: "Fakeperson", dob: "1990-02-03", address: "1 Main St" });
    expect(got.policies).toMatchObject([{ payer: "Fake Health Plan", rank: 1, details: { memberId: "SECRETID1" } }]);
    expect(got.start.signatureOnFile).toBe(true);
    expect((await t.own("GET", `/clients/${t.clientId}`)).json()).toMatchObject({ phone: "555-010-0100", birthday: "02-03" });
    const log = await actions(t);
    for (const a of ["intake.insurance_view", "intake.card_view", "intake.insurance_use"]) expect(log.map((x) => x.action)).toContain(a);
    expect(log.map((x) => x.m).join()).not.toMatch(/SECRETID1|Fakeperson|1990/);
  });

  it("a returning client fills in what's on file only with the right date of birth, and says what changed", async () => {
    const t = await setup();
    await t.sign(answers({ accident: { kind: "auto", date: "2026-11-02", state: "ks" }, policies: [{ ...EMPTY_INTAKE_POLICY, company: "Fake Health Plan", memberId: "SECRETID1" }, { ...EMPTY_INTAKE_POLICY, company: "Second Fake Plan", memberId: "SECRETID2" }] }));
    const w = await t.waiting();
    expect(w.matches).toEqual([null, null]);
    expect((await t.use(w.formId, { use: true, payerIds: [null, null] })).statusCode).toBe(200); // both companies added
    expect((await t.insured()).start).toMatchObject({ auto: true, autoState: "KS", onsetDate: "2026-11-02" });

    const token = await t.link();
    const open = (await post("/api/intake/open", { token })).json();
    expect(open.insuranceOnFile).toBe(true);
    expect(JSON.stringify(open)).not.toMatch(/SECRETID|Fakeperson|1990/); // the link alone shows nothing
    expect((await post("/api/intake/prefill", { token, dateOfBirth: "1990-02-04" })).statusCode).toBe(403);
    const file = (await post("/api/intake/prefill", { token, dateOfBirth: "1990-02-03" })).json();
    expect(file.policies.map((p: { memberId: string }) => p.memberId)).toEqual(["SECRETID1", "SECRETID2"]);
    // Nothing changed: nothing for staff to check.
    expect((await t.sign(answers({ person: file.person, policies: file.policies }), token)).statusCode).toBe(200);
    expect(await t.waiting()).toBeNull();

    // Guessing stops after 5 tries, even with the right date then.
    const guess = await t.link();
    for (let i = 0; i < 5; i++) await post("/api/intake/prefill", { token: guess, dateOfBirth: "2000-01-01" });
    const last = await post("/api/intake/prefill", { token: guess, dateOfBirth: "1990-02-03" });
    expect(last.json().message).toMatch(/Too many tries/);

    // A new member ID: the coverage is changed in place, and the second insurance not mentioned stays.
    await t.sign(answers({ person: file.person, policies: [{ ...file.policies[0], memberId: "SECRETID9" }] }));
    let again = await t.waiting();
    expect(again.keeps).toBe("Second Fake Plan");
    await t.use(again.formId, { use: true, payerIds: again.matches });
    expect((await t.insured()).policies.map((p: { details: { memberId: string } }) => p.details.memberId)).toEqual(["SECRETID9", "SECRETID2"]);

    // Set aside changes nothing; then they pay themselves, which ends both.
    await t.sign(answers({ person: file.person }, { memberId: "WRONG" }));
    again = await t.waiting();
    await t.use(again.formId, { use: false, payerIds: [] });
    expect((await t.insured()).policies).toHaveLength(2);
    await t.sign({ ...answers(), using: false, policies: [] });
    again = await t.waiting();
    expect(again.ends).toHaveLength(2);
    await t.use(again.formId, { use: true, payerIds: [] });
    expect((await t.insured()).policies).toEqual([]);
  });

  it("signing a note makes a draft claim from what the provider picked, or says why not", async () => {
    const t = await setup();
    const code = await t.code();
    const billing = { diagnoses: ["m5450"], services: [{ id: code.id, code: code.code, modifiers: code.modifiers, label: code.label }] };
    const note = async (extra: object = {}) => {
      const id = (await t.own("POST", "/notes", { clientId: t.clientId, content: { ...EMPTY_SOAP, objective: "Tight.", ...extra } })).json().id as string;
      return { id, sign: async () => (await t.own("POST", `/notes/${id}/sign`, {})).json() };
    };
    const first = await note({ billing });
    expect((await t.own("GET", `/notes/${first.id}/compare`)).json().billing).toMatchObject({ insured: false, codes: [{ code: "ZZ001", label: "Fake service" }] });
    expect((await first.sign()).claim).toBe("no_insurance");
    await t.sign(answers());
    expect((await (await note({ billing })).sign()).claim).toBe("to_check");
    const w = await t.waiting();
    await t.use(w.formId, { use: true, payerIds: w.matches });
    expect((await (await note()).sign()).claim).toBe("nothing_picked");
    expect((await t.own("POST", "/notes", { clientId: t.clientId, content: { ...EMPTY_SOAP, billing: { ...billing, diagnoses: ["back"] } } })).statusCode).toBe(400);

    const made = (await (await note({ billing })).sign()).claim;
    expect(made.number).toBe(1001);
    const claim = (await t.own("GET", `/insurance/claims/${made.id}`)).json();
    expect(claim).toMatchObject({ status: "draft", totalCents: 5000, details: { diagnoses: ["M54.50"], signatureOnFile: true, lines: [{ date: ago(0), code: "ZZ001", modifiers: ["AA"], units: 2, pointers: "A", providerId: t.me }] } });
    // The same day isn't billed twice, and the company typed by the client still needs its claims address.
    expect((await (await note({ billing })).sign()).claim).toBe("billed");
    expect(claim.problems.map((p: { text: string }) => p.text)).toContain("Add the insurance company's claims address.");
    expect(claim.problems.map((p: { text: string }) => p.text)).not.toContain("Add the client's date of birth.");

    // Turned off: notes sign as before, with no claim.
    await db.query("UPDATE businesses SET menu_off = array_append(menu_off, 'insurance') WHERE id = $1", [t.id]);
    const off = await note({ billing });
    expect((await t.own("GET", `/notes/${off.id}/compare`)).json().billing).toBeNull();
    expect((await off.sign()).claim).toBe("off");
  });

  it("the owner words the permission; signed forms keep theirs", async () => {
    const t = await setup();
    await t.sign(answers());
    const s = (await t.own("GET", "/intake/settings")).json();
    const save = (insuranceText?: string) => t.own("PUT", "/intake/settings", { consentText: s.consentText, privacyNotice: false, linkDays: 7, ...(insuranceText ? { insuranceText } : {}) });
    expect((await save("My own fake permission wording.")).statusCode).toBe(200);
    await save(); // left out: unchanged
    expect((await t.own("GET", "/intake/settings")).json().insuranceText).toBe("My own fake permission wording.");
    const form = (await summary(t)).insurance.id;
    expect((await t.own("GET", `/intake/forms/${form}`)).json().content.permission.text).toBe(DEFAULT_INSURANCE_PERMISSION);
    await save(DEFAULT_INSURANCE_PERMISSION);
    expect((await db.query("SELECT intake_insurance_text AS t FROM businesses WHERE id = $1", [t.id])).rows[0].t).toBeNull();
  });
});
