import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { DEFAULT_CONSENT_TEXT, EMPTY_HEALTH_HISTORY, EMPTY_SOAP } from "@sas/core";
import type { Db } from "../src/db.js";
import { allPartsOn, shareClient, H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db } = await setupApp());
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth(_a, _s, cb) {
      cb(null, { user: "test" });
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => smtp.close(resolve));
  await app.close();
  await db.end();
});

const chicagoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  await allPartsOn(db, businessId);
  const base = `/api/businesses/${businessId}`;
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera", email: "jamie@example.com" })).json().id as string;
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  return { cookie, businessId, base, ownerId, clientId, req, member };
}

const publicPost = (url: string, payload: object) => app.inject({ method: "POST", url, headers: H, payload });

const history = {
  ...EMPTY_HEALTH_HISTORY,
  dateOfBirth: "1985-04-12",
  emergencyName: "Sam Rivera",
  emergencyPhone: "555-010-0199",
  pressure: "medium",
  hadMassageBefore: true,
  conditions: ["arthritis", "blood_clots", "pregnant"],
  medications: "Blood thinner ZZTESTMED",
};
const signature = { name: "Jamie Rivera", signer: "client", relationship: "" };

describe("intake forms", () => {
  it("a private link: only its hash is kept; the client fills in both forms; answers are encrypted and locked", async () => {
    const t = await setup();
    const res = await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent", "health_history"], mode: "link" });
    expect(res.statusCode).toBe(201);
    const { token, id } = res.json();
    expect(token.length).toBeGreaterThanOrEqual(40);
    const stored = (await db.query("SELECT token_hash, kinds, expires_at FROM intake_requests WHERE id = $1", [id])).rows[0];
    expect(stored.token_hash).not.toBe(token);
    expect(stored.kinds).toEqual(["health_history", "consent"]);
    expect(new Date(stored.expires_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000); // 7 days by default

    // The client's page.
    const open = await publicPost("/api/intake/open", { token });
    expect(open.statusCode).toBe(200);
    expect(open.json()).toMatchObject({ business: "Healing Hands", kinds: ["health_history", "consent"], consentText: DEFAULT_CONSENT_TEXT, privacyNotice: false, inPerson: false });
    expect(JSON.stringify(open.json())).not.toContain("Jamie"); // no client details on the page
    expect((await publicPost("/api/intake/open", { token: "x".repeat(43) })).statusCode).toBe(404);

    // Missing answers come back by field, in plain words.
    const bad = await publicPost("/api/intake/submit", { token, healthHistory: EMPTY_HEALTH_HISTORY, consent: { agreed: false, privacyNoticeReceived: false }, signature: { ...signature, name: "" } });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().problems).sort()).toEqual([
      "consent.agreed", "healthHistory.dateOfBirth", "healthHistory.emergencyName", "healthHistory.emergencyPhone", "healthHistory.hadMassageBefore", "signature.name",
    ]);

    const ok = await publicPost("/api/intake/submit", { token, healthHistory: history, consent: { agreed: true, privacyNoticeReceived: false }, signature });
    expect(ok.statusCode).toBe(200);
    // The link works once.
    expect((await publicPost("/api/intake/submit", { token, healthHistory: history, consent: { agreed: true, privacyNoticeReceived: false }, signature })).statusCode).toBe(404);
    expect((await publicPost("/api/intake/open", { token })).statusCode).toBe(404);

    // Stored encrypted, and never changed or removed.
    const rows = (await db.query("SELECT * FROM intake_forms WHERE client_id = $1", [t.clientId])).rows;
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("ZZTESTMED");
    expect(JSON.stringify(rows)).not.toContain("Jamie Rivera");
    await expect(db.query("UPDATE intake_forms SET signed_date = '2020-01-01' WHERE client_id = $1", [t.clientId])).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM intake_forms WHERE client_id = $1", [t.clientId])).rejects.toThrow(/append-only/);

    // Staff see the status, the conditions to check before treatment, and the forms.
    const summary = (await t.req("GET", `/clients/${t.clientId}/intake`)).json();
    expect(summary.needed).toEqual([]);
    expect(summary.healthHistory).toMatchObject({ date: chicagoToday(), due: false });
    expect(summary.cautions).toEqual(["Blood clots or deep vein thrombosis (DVT)", "Pregnant"]);
    expect(summary.forms.map((f: { kind: string; signedBy: string }) => [f.kind, f.signedBy]).sort()).toEqual([["consent", "Jamie Rivera"], ["health_history", "Jamie Rivera"]]);
    const hh = summary.forms.find((f: { kind: string }) => f.kind === "health_history");
    const view = (await t.req("GET", `/intake/forms/${hh.id}`)).json();
    expect(view.content).toMatchObject({ medications: "Blood thinner ZZTESTMED", conditions: ["blood_clots", "pregnant", "arthritis"] });
    expect(view.signature).toEqual(signature);

    // The activity log has ids only.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'intake.%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["intake.request", "intake.link_open", "intake.submit", "intake.list", "intake.view"]));
    const text = JSON.stringify(audit);
    for (const phi of ["Jamie", "ZZTESTMED", "Sam Rivera", "1985", token]) expect(text).not.toContain(phi);
  });

  it("keeps the consent wording the client agreed to, even after the business changes it; asks for the privacy notice when turned on", async () => {
    const t = await setup();
    const s = (await t.req("GET", "/intake/settings")).json();
    expect(s).toMatchObject({ usingDefault: true, privacyNotice: false, linkDays: 7 });
    expect((await t.req("PUT", "/intake/settings", { consentText: "Version one of our consent wording.", privacyNotice: true, linkDays: 3 })).statusCode).toBe(200);
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
    const missing = await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature });
    expect(missing.json().problems).toHaveProperty(["consent.privacyNoticeReceived"]);
    expect((await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: true }, signature })).statusCode).toBe(200);
    await t.req("PUT", "/intake/settings", { consentText: "Version two, different wording.", privacyNotice: false, linkDays: 3 });
    const form = (await t.req("GET", `/clients/${t.clientId}/intake`)).json().forms[0];
    const view = (await t.req("GET", `/intake/forms/${form.id}`)).json();
    expect(view.content).toEqual({ text: "Version one of our consent wording.", agreed: true, privacyNoticeReceived: true });
  });

  it("a parent or guardian can sign, with their relationship", async () => {
    const t = await setup();
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
    const guardian = { name: "Pat Rivera", signer: "guardian", relationship: "" };
    expect((await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature: guardian })).json().problems).toHaveProperty(["signature.relationship"]);
    expect((await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature: { ...guardian, relationship: "Parent" } })).statusCode).toBe(200);
  });

  it("links run out, can be stopped, and a front-desk session lasts two hours", async () => {
    const t = await setup();
    const a = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
    await db.query("UPDATE intake_requests SET expires_at = now() - interval '1 minute' WHERE id = $1", [a.id]);
    expect((await publicPost("/api/intake/open", { token: a.token })).statusCode).toBe(404);
    const b = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
    expect((await t.req("GET", `/clients/${t.clientId}/intake`)).json().openLinks.map((l: { id: string }) => l.id)).toEqual([b.id]);
    expect((await t.req("POST", `/intake/requests/${b.id}/cancel`)).statusCode).toBe(200);
    expect((await publicPost("/api/intake/open", { token: b.token })).statusCode).toBe(404);
    const c = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "in_person" })).json();
    const left = new Date(c.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(110 * 60_000);
    expect(left).toBeLessThan(121 * 60_000);
    expect((await publicPost("/api/intake/open", { token: c.token })).json().inPerson).toBe(true);
  });

  it("emails the link from the business's mailbox, with no health details", async () => {
    const t = await setup();
    const noMailbox = await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link", emailTo: { base: "http://192.168.1.20:8080" } });
    expect(noMailbox.json().error).toBe("no_mailbox");
    await t.req("PUT", "/email/settings", {
      host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
      fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24,
    });
    const before = inbox.length;
    const res = await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent", "health_history"], mode: "link", emailTo: { base: "http://192.168.1.20:8080/clients/x" } });
    expect(res.statusCode).toBe(201);
    expect(res.json().emailed).toBe(true);
    expect(inbox.length).toBe(before + 1);
    const mail = inbox.at(-1)!;
    expect(mail.to).toBe("jamie@example.com");
    expect(mail.raw.replace(/=\r?\n/g, "")).toContain(`http://192.168.1.20:8080/intake#${res.json().token}`);
    expect(mail.raw).not.toMatch(/health history|massage/i);
    const noEmailClient = (await t.req("POST", "/clients", { name: "No Email" })).json().id;
    expect((await t.req("POST", `/clients/${noEmailClient}/intake/requests`, { kinds: ["consent"], mode: "link", emailTo: { base: "http://192.168.1.20:8080" } })).json().error).toBe("no_email");
  });

  it("the schedule flags upcoming visits until the forms are in", async () => {
    const t = await setup();
    const day = chicagoToday();
    const later = new Date(Date.parse(`${day}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, date: later, startMinute: 600, durationMinutes: 60, recurrence: null });
    const visits = async () => (await t.req("GET", `/appointments?from=${later}&to=${later}`)).json().visits;
    expect((await visits())[0].formsNeeded).toBe(true);
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent", "health_history"], mode: "in_person" })).json();
    await publicPost("/api/intake/submit", { token, healthHistory: history, consent: { agreed: true, privacyNoticeReceived: false }, signature });
    expect((await visits())[0].formsNeeded).toBe(false);
  });

  it("only people allowed to see client details see forms; bookkeepers and other businesses cannot", async () => {
    const t = await setup();
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" })).json();
    await publicPost("/api/intake/submit", { token, consent: { agreed: true, privacyNoticeReceived: false }, signature });
    const formId = (await t.req("GET", `/clients/${t.clientId}/intake`)).json().forms[0].id;
    const keeper = await t.member("bookkeeper");
    expect((await t.req("GET", `/clients/${t.clientId}/intake`, undefined, keeper)).statusCode).toBe(403);
    expect((await t.req("GET", `/intake/forms/${formId}`, undefined, keeper)).statusCode).toBe(403);
    expect((await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "link" }, keeper)).statusCode).toBe(403);
    const staff = await t.member("staff");
    // Another provider sees nothing of the client until the client agrees to share.
    expect((await t.req("GET", `/intake/forms/${formId}`, undefined, staff)).statusCode).toBe(404);
    expect((await t.req("GET", `/clients/${t.clientId}/intake`, undefined, staff)).statusCode).toBe(404);
    await shareClient(app, t.cookie, t.businessId, t.clientId, [(await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff } })).json().user.id]);
    expect((await t.req("GET", `/intake/forms/${formId}`, undefined, staff)).statusCode).toBe(200);
    expect((await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["consent"], mode: "in_person" }, staff)).statusCode).toBe(201);
    expect((await t.req("PUT", "/intake/settings", { consentText: DEFAULT_CONSENT_TEXT, privacyNotice: false, linkDays: 7 }, staff)).statusCode).toBe(403);
    const other = await setup();
    expect((await other.req("GET", `/intake/forms/${formId}`)).statusCode).toBe(404);
    expect((await other.req("GET", `/clients/${t.clientId}/intake`)).statusCode).toBe(404);
  });
});

describe("the form page's sending limit", () => {
  it("refuses too many sends from one address, in plain words", async () => {
    const limited = await setupApp({ INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE: "2" });
    try {
      const send = () => limited.app.inject({ method: "POST", url: "/api/intake/submit", headers: H, payload: { token: "y".repeat(43), signature } });
      expect((await send()).statusCode).toBe(404); // no such link
      expect((await send()).statusCode).toBe(404);
      const third = await send();
      expect(third.statusCode).toBe(429);
      expect(third.json()).toEqual({ error: "rate_limited", message: "Too many tries. Please wait a minute and try again." });
    } finally {
      await limited.app.close();
      await limited.db.end();
    }
  });
});

describe("where it hurts, on a body map (owner, 2026-12-20)", () => {
  it("the client marks pain, tension or numbness; the SOAP note shows it to compare", async () => {
    const t = await setup();
    const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["health_history"], mode: "link" })).json();
    const bad = await publicPost("/api/intake/submit", { token, healthHistory: { ...history, painMarks: [{ region: "lower_back", kind: "trigger" }] }, signature });
    expect(bad.json().problems["healthHistory.painMarks"]).toBe("Unknown kind of mark.");
    const ok = await publicPost("/api/intake/submit", { token, healthHistory: { ...history, painMarks: [{ region: "lower_back", kind: "pain" }, { region: "calf_l", kind: "numbness" }] }, signature });
    expect(ok.statusCode).toBeLessThan(300);
    const formId = (await t.req("GET", `/clients/${t.clientId}/intake`)).json().healthHistory.id;
    expect((await t.req("GET", `/intake/forms/${formId}`)).json().content.painMarks).toEqual([{ region: "lower_back", kind: "pain" }, { region: "calf_l", kind: "numbness" }]);
    const noteId = (await t.req("POST", "/notes", { clientId: t.clientId, content: { ...EMPTY_SOAP, subjective: "x" } })).json().id;
    const cmp = (await t.req("GET", `/notes/${noteId}/compare`)).json();
    expect(cmp.intake.marks).toHaveLength(2);
    expect(cmp.lastVisit).toBeNull();
  });

  it("a new form fills in the next note: exact spots and the client's words, once (owner, 2026-12-22)", async () => {
    const t = await setup();
    const sendForm = async (extra: object) => {
      const { token } = (await t.req("POST", `/clients/${t.clientId}/intake/requests`, { kinds: ["health_history"], mode: "link" })).json();
      expect((await publicPost("/api/intake/submit", { token, healthHistory: { ...history, ...extra }, signature })).statusCode).toBeLessThan(300);
    };
    const start = async (body: object = {}) => (await t.req("GET", `/notes/${(await t.req("POST", "/notes", { clientId: t.clientId, ...body })).json().id}`)).json();

    await sendForm({ reason: "Sore after moving house", painAreas: "Low back", painMarks: [{ region: "lower_back", kind: "pain", x: 165.123, y: 83 }, { region: "calf_l", kind: "numbness" }] });
    const first = await start();
    expect(first.content.marks).toEqual([{ region: "lower_back", kind: "pain", x: 165.1, y: 83 }, { region: "calf_l", kind: "numbness" }]);
    expect(first.content.subjective).toMatch(/^From the client's form, \w+ \d+, \d{4}:\nWhat brings them in: Sore after moving house\nAreas of pain or tension: Low back$/);

    // The client's words alone can't be signed as a note, and the page can't change where they came from.
    expect((await t.req("POST", `/notes/${first.id}/sign`, {})).json().message).toMatch(/only the client's own words/);
    const changed = { ...first.content, objective: "Tight low back.", fromForm: { date: "2020-01-01", text: "x" } };
    expect((await t.req("PUT", `/notes/${first.id}`, { content: changed })).statusCode).toBe(200);
    expect((await t.req("GET", `/notes/${first.id}`)).json().content.fromForm).toEqual(first.content.fromForm);
    expect((await t.req("POST", `/notes/${first.id}/sign`, {})).statusCode).toBe(200);

    // The same form doesn't come back; a newer one does. Content sent along is never changed.
    const second = await start();
    expect(second.content.marks).toBeUndefined();
    expect(second.content.subjective).toBe("");
    await sendForm({ reason: "", painAreas: "", painMarks: [{ region: "upper_back", kind: "tension" }] });
    expect((await start({ content: EMPTY_SOAP })).content.marks).toBeUndefined();
    await sendForm({ reason: "", painAreas: "", painMarks: [{ region: "upper_back", kind: "tension" }] });
    const next = await start();
    expect(next.content).toMatchObject({ subjective: "", marks: [{ region: "upper_back", kind: "tension" }] });
  });
});
