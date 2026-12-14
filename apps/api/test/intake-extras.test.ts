import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { DEFAULT_CONSENT_TEXT, EMPTY_HEALTH_HISTORY, EMPTY_SOAP } from "@sas/core";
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

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id as string;
  return { cookie, businessId, ownerId, clientId, req };
}
const publicPost = (url: string, payload: object) => app.inject({ method: "POST", url, headers: H, payload });

const history = { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1985-04-12", emergencyName: "Sam Rivera", emergencyPhone: "555-010-0199", pressure: "medium", hadMassageBefore: false };
const drawing = "M10 50 L20 40 L30 60 L40 40 L50 60 L60 45 L70 50";
const questions = [
  { id: "pets0001", kind: "yes_no", label: "Are you OK with our studio cat?", options: [], required: true },
  { id: "hear0001", kind: "one", label: "How did you hear about us?", options: ["A friend", "Online"], required: false },
  { id: "goal0001", kind: "many", label: "Your goals", options: ["Relax", "Less pain", "Sport"], required: true },
  { id: "note0001", kind: "long", label: "Anything else ZZQUESTION?", options: [], required: false },
];

describe("intake extras", () => {
  it("the owner's own questions: saved, shown on the client's page, answered, kept with their wording", async () => {
    const t = await setup();
    const settings = { consentText: DEFAULT_CONSENT_TEXT, privacyNotice: false, linkDays: 7 };
    expect((await t.req("GET", "/intake/settings")).json().questions).toEqual([]);
    const bad = await t.req("PUT", "/intake/settings", { ...settings, questions: [{ ...questions[1], options: ["Only one"] }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe("Question 1: add at least 2 choices.");
    expect((await t.req("PUT", "/intake/settings", { ...settings, questions })).statusCode).toBe(200);
    expect((await t.req("GET", "/intake/settings")).json().questions).toEqual(questions);
    // Saving other settings without questions leaves them as they are.
    expect((await t.req("PUT", "/intake/settings", { ...settings, linkDays: 5 })).statusCode).toBe(200);
    expect((await t.req("GET", "/intake/settings")).json().questions).toHaveLength(4);

    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["health_history", "consent"], mode: "link" })).json();
    expect((await publicPost("/api/intake/open", { token })).json().questions).toEqual(questions);
    const missing = await publicPost("/api/intake/submit", { token, healthHistory: history, consent: { agreed: true, privacyNoticeReceived: false }, signature: { name: "Jamie Rivera", signer: "client", relationship: "" }, customAnswers: { hear0001: "TV" } });
    expect(missing.json().problems).toEqual({
      "healthHistory.custom.pets0001": "Choose yes or no.",
      "healthHistory.custom.hear0001": "Choose from the list.",
      "healthHistory.custom.goal0001": "Choose an answer.",
    });
    const ok = await publicPost("/api/intake/submit", {
      token, healthHistory: history, consent: { agreed: true, privacyNoticeReceived: false }, signature: { name: "Jamie Rivera", signer: "client", relationship: "" },
      customAnswers: { pets0001: true, hear0001: "A friend", goal0001: ["Sport", "Relax"], note0001: "Allergic to ZZANSWER" },
    });
    expect(ok.statusCode).toBe(200);

    // The owner changes a question later: the signed form keeps the wording the client saw.
    await t.req("PUT", "/intake/settings", { ...settings, questions: [{ ...questions[0], label: "Cats OK?" }] });
    const form = (await t.req("GET", `/clients/${t.clientId}/intake`)).json().forms.find((f: { kind: string }) => f.kind === "health_history");
    const view = (await t.req("GET", `/intake/forms/${form.id}`)).json();
    expect(view.content.custom).toEqual([
      { question: "Are you OK with our studio cat?", kind: "yes_no", answer: true },
      { question: "How did you hear about us?", kind: "one", answer: "A friend" },
      { question: "Your goals", kind: "many", answer: ["Relax", "Sport"] },
      { question: "Anything else ZZQUESTION?", kind: "long", answer: "Allergic to ZZANSWER" },
    ]);
    const rows = JSON.stringify((await db.query("SELECT * FROM intake_forms WHERE client_id = $1", [t.clientId])).rows);
    expect(rows).not.toContain("ZZANSWER");
    expect(rows).not.toContain("ZZQUESTION");
    const audit = JSON.stringify((await db.query("SELECT metadata FROM audit_events WHERE business_id = $1", [t.businessId])).rows);
    expect(audit).not.toContain("ZZANSWER");
    expect(audit).not.toContain("ZZQUESTION");
  });

  it("a drawn signature: needs real strokes and the typed name, is encrypted, and is shown to staff", async () => {
    const t = await setup();
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "in_person" })).json();
    const bad = await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature: { name: "", signer: "client", relationship: "", method: "drawn", drawing: "M1 1 L2 2" } });
    expect(Object.keys(bad.json().problems).sort()).toEqual(["signature.drawing", "signature.name"]);
    const evil = await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature: { name: "Jamie Rivera", signer: "client", relationship: "", method: "drawn", drawing: `${drawing}"/><script>` } });
    expect(evil.json().problems["signature.drawing"]).toMatch(/could not be read/);
    const ok = await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature: { name: "Jamie Rivera", signer: "client", relationship: "", method: "drawn", drawing } });
    expect(ok.statusCode).toBe(200);
    const row = (await db.query("SELECT id, signature_enc FROM intake_forms WHERE client_id = $1", [t.clientId])).rows[0];
    expect(row.signature_enc).not.toContain("M10 50");
    const view = (await t.req("GET", `/intake/forms/${row.id}`)).json();
    expect(view.signature).toEqual({ name: "Jamie Rivera", signer: "client", relationship: "", method: "drawn", drawing });
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'intake.submit'", [t.businessId])).rows;
    expect(audit[0].metadata).toMatchObject({ signature: "drawn" });
    expect(JSON.stringify(audit)).not.toContain("M10");
  });

  it("SOAP templates: a provider's note follows their specialty and keeps it; massage notes are unchanged", async () => {
    const t = await setup();
    const note = async (specialty: string | null) => {
      await db.query("UPDATE memberships SET specialty = $3 WHERE business_id = $1 AND user_id = $2", [t.businessId, t.ownerId, specialty]);
      const r = await t.req("POST", "/notes", { clientId: t.clientId });
      expect(r.statusCode).toBe(201);
      return r.json().id as string;
    };
    const massage = await note("massage");
    expect((await t.req("GET", `/notes/${massage}`)).json().content).toEqual(EMPTY_SOAP);

    const chiro = await note("chiropractic");
    expect((await t.req("GET", `/notes/${chiro}`)).json().content.template).toBe("chiropractic");
    // Someone tries to switch it to another template: it stays chiropractic.
    const saved = await t.req("PUT", `/notes/${chiro}`, { content: { ...EMPTY_SOAP, template: "acupuncture", subjective: "Low back pain", extra: { segments: ["L4", "L5"], techniques: ["Diversified"], rom: "Flexion 70°" } } });
    expect(saved.statusCode).toBe(200);
    expect((await t.req("GET", `/notes/${chiro}`)).json().content).toMatchObject({ template: "chiropractic", extra: { segments: ["L4", "L5"], rom: "Flexion 70°" } });
    const wrong = await t.req("PUT", `/notes/${chiro}`, { content: { ...EMPTY_SOAP, extra: { tongue: "Pale" } } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().message).toBe("Unknown note field.");
    // Only the template's own fields written: it can be signed.
    const acu = await note("acupuncture");
    await t.req("PUT", `/notes/${acu}`, { content: { ...EMPTY_SOAP, extra: { points: "LI4, ST36", methods: ["Needling", "Cupping"] } } });
    expect((await t.req("POST", `/notes/${acu}/sign`, {})).statusCode).toBe(200);
    expect((await t.req("GET", `/notes/${acu}`)).json().content).toMatchObject({ template: "acupuncture", extra: { points: "LI4, ST36" } });
    const pt = await note("physical_therapy");
    expect((await t.req("GET", `/notes/${pt}`)).json().content.template).toBe("physical_therapy");
    const none = await note(null);
    expect((await t.req("GET", `/notes/${none}`)).json().content.template).toBeUndefined();
  });
});
