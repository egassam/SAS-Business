import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { hrExpiryEmail, hrInviteEmail, remindHrExpiries } from "../src/routes/hr.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

// Fake data only.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString("base64");
const PDF = Buffer.from("%PDF-1.4\n% fake handbook for tests\n").toString("base64");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const inDays = (n: number) => iso(new Date(Date.now() + n * 86400000));

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Wellness", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const staff = await signUp(app);
  const staffId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: staff.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'admin')", [businessId, staffId]);
  return { businessId, req: as(cookie), adminReq: as(staff.cookie), staffId };
}

const pub = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/hr/${url}`, headers: H, payload });

const contact = {
  legalName: "Jordan Fake Lee", otherLastNames: "", street: "1 Test Way", apt: "", city: "Faketown", state: "KS", zip: "66502", phone: "785-555-0100",
  email: "jordan@example.com", dateOfBirth: "1990-04-01", emergencyName: "Sam Lee", emergencyRelationship: "Sister", emergencyPhone: "785-555-0101",
};
const w4 = { filingStatus: "single", multipleJobs: false, dependentsCents: 0, otherIncomeCents: 0, deductionsCents: 0, extraCents: 1000, exempt: false };
const i9 = { status: "citizen", uscisNumber: "", workUntil: "", noEndDate: false, numberKind: "", i94Number: "", passportNumber: "", passportCountry: "", preparerUsed: false, preparerName: "", preparerAddress: "" };
const employeeSubmit = (token: string, docIds: string[], o: object = {}) => ({
  token,
  answers: { contact, w4, stateW4: { onFile: false, status: "" }, i9, pay: { method: "direct_deposit", holder: "Jordan Lee", accountType: "checking" }, licenseNumber: "LMT-0000", licenseState: "KS", agreed: docIds },
  taxId: "123-45-6789",
  routing: "123456780",
  account: "000123456789",
  signature: { name: "Jordan Fake Lee", method: "typed" },
  attest: true,
  ...o,
});

describe("HR onboarding packets", () => {
  it("is for the owner only, and starts with the app's six documents to change", async () => {
    const t = await setup();
    expect((await t.adminReq("GET", "/hr")).statusCode).toBe(403);
    expect((await t.adminReq("GET", "/hr/documents")).statusCode).toBe(403);
    const docs = (await t.req("GET", "/hr/documents")).json().documents;
    expect(docs.map((d: { kind: string }) => d.kind)).toEqual(["offer_letter", "contractor_offer", "contractor_agreement", "confidentiality", "confidentiality_contractor", "handbook"]);
    expect(docs[3].body).toContain("Fake Wellness");
    // Opening again doesn't add them twice.
    expect((await t.req("GET", "/hr/documents")).json().documents).toHaveLength(6);
    const offer = docs[0];
    expect((await t.req("PUT", `/hr/documents/${offer.id}`, { title: "Offer letter", appliesTo: "employee", body: "Welcome {{name}}, {{pay}}." })).statusCode).toBe(200);
    expect((await t.req("GET", "/hr/documents")).json().documents[0].changed).toBe(true);
    expect((await t.req("POST", `/hr/documents/${offer.id}/reset`)).json().body).toContain("{{jobTitle}}");
    const up = await t.req("POST", "/hr/documents", { title: "Handbook", appliesTo: "employee", dataBase64: PDF });
    expect(up.statusCode).toBe(201);
    const file = await t.req("GET", `/hr/documents/${up.json().id}/file`);
    expect(file.headers["content-type"]).toBe("application/pdf");
    expect((await t.req("POST", "/hr/documents", { title: "Bad", appliesTo: "both", dataBase64: Buffer.from("just some text, not a file").toString("base64") })).statusCode).toBe(400);
    const row = (await db.query("SELECT title_enc, body_enc FROM hr_documents WHERE id = $1", [offer.id])).rows[0];
    expect(row.title_enc).not.toContain("Offer");
    expect((await t.req("POST", `/hr/documents/${up.json().id}/archive`)).statusCode).toBe(200);
    expect((await t.req("GET", "/hr/documents")).json().documents).toHaveLength(6);
  });

  it("gives contractors their own confidentiality agreement, once, where the old one for everyone wasn't changed", async () => {
    const list = async (t: Awaited<ReturnType<typeof setup>>) => (await t.req("GET", "/hr/documents")).json().documents.map((d: { kind: string; appliesTo: string }) => `${d.kind}:${d.appliesTo}`);
    // As a business set up before this has it.
    const before = async (t: Awaited<ReturnType<typeof setup>>) => {
      await list(t);
      await db.query("DELETE FROM hr_documents WHERE business_id = $1 AND kind = 'confidentiality_contractor'", [t.businessId]);
      await db.query("UPDATE hr_documents SET applies_to = 'both' WHERE business_id = $1 AND kind = 'confidentiality'", [t.businessId]);
    };
    const t = await setup();
    await before(t);
    const now = await list(t);
    expect(now).toContain("confidentiality:employee");
    expect(now).toContain("confidentiality_contractor:contractor");
    expect(await list(t)).toHaveLength(6);

    const own = await setup();
    await before(own);
    const doc = (await db.query("SELECT id FROM hr_documents WHERE business_id = $1 AND kind = 'confidentiality'", [own.businessId])).rows[0].id;
    await db.query("UPDATE hr_documents SET body_enc = $2 WHERE id = $1", [doc, crypto.encrypt("Our own words.")]);
    expect(await list(own)).toContain("confidentiality:both");
    expect(await list(own)).toHaveLength(5);
  });

  it("takes an employee from the link to payroll, encrypted and logged by id", async () => {
    const t = await setup();
    const docs = (await t.req("GET", "/hr/documents")).json().documents;
    const offer = docs.find((d: { kind: string }) => d.kind === "offer_letter");
    const handbook = (await t.req("POST", "/hr/documents", { title: "Handbook", appliesTo: "employee", dataBase64: PDF })).json().id;
    const start = inDays(7);
    const made = await t.req("POST", "/hr/packets", {
      kind: "employee", name: "Jordan Lee", email: "Jordan@Example.com", jobTitle: "Massage therapist", startDate: start, workState: "KS",
      hourlyCents: 2500, commissionBps: 4000, askLicense: true, documentIds: [offer.id, handbook],
    });
    expect(made.statusCode).toBe(201);
    const { id, token } = made.json();
    // Only the hash of the link is kept.
    const raw = (await db.query("SELECT * FROM hr_packets WHERE id = $1", [id])).rows[0];
    expect(raw.token_hash).not.toBe(token);
    expect(raw.name_enc).not.toContain("Jordan");

    const open = (await pub("open", { token })).json();
    expect(open.kind).toBe("employee");
    expect(open.documents).toHaveLength(2);
    expect(open.documents[0].text).toContain("Jordan Lee");
    expect(open.documents[0].text).toContain("$25.00 an hour and 40% commission");
    expect(open.documents[1].isFile).toBe(true);
    expect((await pub("document", { token, id: open.documents[1].id })).headers["content-type"]).toBe("application/pdf");
    const docIds = open.documents.map((d: { id: string }) => d.id);

    // Problems come back by field: a license is asked for, a bad routing number, no signature.
    const bad = await pub("submit", employeeSubmit(token, docIds, { routing: "123456789", signature: { name: "", method: "typed" } }));
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().problems)).toEqual(expect.arrayContaining(["license", "routing", "signature.name"]));
    expect((await pub("files", { token, kind: "license", label: "Kansas LMT", expiresOn: inDays(20), dataBase64: PNG })).statusCode).toBe(201);
    expect((await pub("files", { token, kind: "id_document", dataBase64: PNG })).statusCode).toBe(400);
    const ok = await pub("submit", employeeSubmit(token, docIds));
    expect(ok.statusCode, ok.body).toBe(200);
    // The link is used up.
    expect((await pub("submit", employeeSubmit(token, docIds))).statusCode).toBe(404);
    expect((await pub("open", { token })).statusCode).toBe(404);

    const row = (await db.query("SELECT * FROM hr_packets WHERE id = $1", [id])).rows[0];
    for (const col of ["answers_enc", "tax_id_enc", "routing_enc", "account_enc", "signature_enc"]) {
      expect(row[col]).toBeTruthy();
      expect(row[col]).not.toMatch(/123456789|123-45-6789|000123456789|Faketown/);
    }
    expect(crypto.decrypt(row.tax_id_enc)).toBe("123456789");

    const detail = await t.req("GET", `/hr/packets/${id}`);
    expect(detail.body).not.toContain("123456789");
    expect(detail.body).not.toContain("000123456789");
    const d = detail.json();
    expect(d.status).toBe("submitted");
    expect(d.taxIdMasked).toBe("•••-••-6789");
    expect(d.accountMasked).toBe("••••6789");
    expect(d.answers.contact.city).toBe("Faketown");
    expect(d.files[0].state).toBe("soon");
    expect(d.toDo).toHaveLength(3);
    expect((await t.req("POST", `/hr/packets/${id}/reveal`, { what: "taxId" })).json().taxId).toBe("123456789");
    expect((await t.req("POST", `/hr/packets/${id}/reveal`, { what: "bank" })).json().routing).toBe("123456780");

    // I-9 Section 2: the owner looks at the original documents.
    const s2 = { firstDay: start, list: "BC", docA: { title: "", issuer: "", number: "", expires: "" }, docB: { title: "Driver's license", issuer: "Kansas", number: "K00-00-0000", expires: inDays(900) }, docC: { title: "Social Security card (unrestricted)", issuer: "SSA", number: "fake", expires: "" }, examinerName: "Owner Fake", examinerTitle: "Owner", notes: "", attest: false };
    expect((await t.req("PUT", `/hr/packets/${id}/i9`, s2)).json().problems.attest).toBeTruthy();
    expect((await t.req("PUT", `/hr/packets/${id}/i9`, { ...s2, attest: true })).statusCode).toBe(200);
    expect((await t.req("PUT", `/hr/packets/${id}/new-hire-report`, { reportedOn: inDays(0) })).statusCode).toBe(200);

    const approved = await t.req("POST", `/hr/packets/${id}/approve`, { userId: t.staffId });
    expect(approved.statusCode, approved.body).toBe(200);
    const person = (await t.req("GET", `/payroll/people/${approved.json().payrollPersonId}`)).json();
    expect(person.name).toBe("Jordan Fake Lee");
    expect(person.tinMasked).toBe("•••-••-6789");
    expect(person.hourlyCents).toBe(2500);
    expect(person.commissionBps).toBe(4000);
    expect(person.w4.extraCents).toBe(1000);
    expect(person.hireDate).toBe(start);
    expect(person.userId).toBe(t.staffId);
    expect((await t.req("POST", `/hr/packets/${id}/approve`, {})).statusCode).toBe(409);
    const after = (await t.req("GET", `/hr/packets/${id}`)).json();
    expect(after.status).toBe("approved");
    expect(after.toDo).toEqual([]);

    const audits = (await db.query("SELECT action, metadata::text AS m FROM audit_events WHERE business_id = $1 AND action LIKE 'hr.%'", [t.businessId])).rows;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["hr.packet_create", "hr.link_open", "hr.submit", "hr.packet_view", "hr.reveal", "hr.i9_section2", "hr.packet_approve"]));
    for (const a of audits) expect(a.m).not.toMatch(/Jordan|123456789|Faketown/);
  });

  it("takes a contractor's W-9 into payroll and, if asked, the 1099 vendors", async () => {
    const t = await setup();
    const docs = (await t.req("GET", "/hr/documents")).json().documents;
    const agreement = docs.find((d: { kind: string }) => d.kind === "contractor_agreement");
    const { id, token } = (await t.req("POST", "/hr/packets", { kind: "contractor", name: "Pat Fake", email: "pat@example.com", startDate: inDays(3), workState: "KS", perServiceCents: 3000, askInsurance: true, documentIds: [agreement.id] })).json();
    const open = (await pub("open", { token })).json();
    expect(open.documents[0].text).toContain("$30.00 per service");
    await pub("files", { token, kind: "insurance", label: "Liability", expiresOn: inDays(300), dataBase64: PNG });
    const w9 = { name: "Pat Fake", businessName: "Pat's Fake Bodywork LLC", taxClass: "individual", llcClass: "", otherClass: "", taxIdKind: "ein", backupWithholding: false };
    const body = {
      token,
      answers: { contact: { ...contact, legalName: "Pat Fake", dateOfBirth: "" }, w9, pay: { method: "check", holder: "", accountType: "checking" }, licenseNumber: "", licenseState: "", agreed: [open.documents[0].id] },
      taxId: "123-45-6789", routing: "", account: "", signature: { name: "Pat Fake", method: "typed" }, attest: true,
    };
    // An EIN was chosen, so the number must be an EIN.
    expect((await pub("submit", { ...body, taxId: "00-1234567" })).json().problems.taxId).toMatch(/EIN/);
    expect((await pub("submit", { ...body, taxId: "12-3456789" })).statusCode).toBe(200);
    const approved = (await t.req("POST", `/hr/packets/${id}/approve`, { alsoVendor: true })).json();
    const vendor = (await db.query("SELECT * FROM vendors WHERE id = $1", [approved.vendorId])).rows[0];
    expect(vendor.is_1099).toBe(true);
    expect(vendor.tin_last4).toBe("6789");
    expect(crypto.decrypt(vendor.name_enc)).toBe("Pat's Fake Bodywork LLC");
    const person = (await t.req("GET", `/payroll/people/${approved.payrollPersonId}`)).json();
    expect(person.kind).toBe("contractor");
    expect(person.perServiceCents).toBe(3000);
  });

  it("sends a new link that keeps what they filled in, and cancelling stops the link", async () => {
    const t = await setup();
    const { id, token } = (await t.req("POST", "/hr/packets", { kind: "employee", name: "Riley Fake", email: "riley@example.com", startDate: inDays(1), workState: "TX", hourlyCents: 1500 })).json();
    expect((await pub("submit", employeeSubmit(token, []))).statusCode).toBe(200);
    const again = (await t.req("POST", `/hr/packets/${id}/resend`, {})).json();
    const open = (await pub("open", { token: again.token })).json();
    expect(open.answers.contact.city).toBe("Faketown");
    expect(open.hasTaxId).toBe(true);
    expect(JSON.stringify(open)).not.toContain("123456789");
    // Blank numbers keep the ones on file.
    expect((await pub("submit", employeeSubmit(again.token, [], { taxId: "", routing: "", account: "" }))).statusCode).toBe(200);
    expect(crypto.decrypt((await db.query("SELECT account_enc FROM hr_packets WHERE id = $1", [id])).rows[0].account_enc)).toBe("000123456789");

    const second = (await t.req("POST", "/hr/packets", { kind: "employee", name: "Gone Fake", email: "gone@example.com", startDate: inDays(1), workState: "TX" })).json();
    expect((await t.req("POST", `/hr/packets/${second.id}/cancel`)).statusCode).toBe(200);
    expect((await pub("open", { token: second.token })).statusCode).toBe(404);
    // Emailing needs email set up.
    expect((await t.req("POST", "/hr/packets", { kind: "employee", name: "Mail Fake", email: "mail@example.com", startDate: inDays(1), workState: "TX", emailTo: { base: "https://app.example.com" } })).statusCode).toBe(400);
    // Another business can't see it.
    const other = await setup();
    expect((await other.req("GET", `/hr/packets/${id}`)).statusCode).toBe(404);
  });

  it("saves the new hire's page as they go, encrypted, without secret numbers, until it's sent", async () => {
    const t = await setup();
    const created = (await t.req("POST", "/hr/packets", { kind: "employee", name: "Jordan Lee", email: "jordan@example.com", jobTitle: "", startDate: inDays(5), workState: "KS", hourlyCents: 2500, salaryCents: 0, perServiceCents: 0, commissionBps: 0, askLicense: false, askInsurance: false, documentIds: [] })).json();
    const { token, id } = created;
    expect(token).toBeTruthy();
    const draft = { contact: { ...contact, city: "Halfway" }, w4: { filingStatus: "single", dependents: "2000" }, stateW4: { onFile: false }, i9, w9: {}, pay: { method: "direct_deposit", holder: "Jordan Lee", accountType: "checking" }, licenseNumber: "", licenseState: "KS", agreed: [] };
    expect((await pub("open", { token })).json().draft).toBeNull();
    expect((await pub("draft", { token, draft })).statusCode).toBe(200);
    const raw = (await db.query("SELECT draft_enc FROM hr_packets WHERE id = $1", [id])).rows[0].draft_enc as string;
    expect(raw).not.toContain("Halfway");
    expect(crypto.decrypt(raw)).toContain("Halfway");
    expect((await pub("open", { token })).json().draft).toMatchObject({ contact: { city: "Halfway" }, w4: { dependents: "2000" } });
    // Secret numbers and the signature are refused, and a wrong link saves nothing.
    expect((await pub("draft", { token, draft: { ...draft, taxId: "123-45-6789" } })).statusCode).toBe(400);
    expect((await pub("draft", { token, draft: { ...draft, pay: { ...draft.pay, account: "000123" } } })).statusCode).toBe(400);
    expect((await pub("draft", { token: "x".repeat(40), draft })).statusCode).toBe(404);
    // The owner doesn't see it until it's sent, and sending clears it.
    expect((await t.req("GET", `/hr/packets/${id}`)).body).not.toContain("Halfway");
    const sent = await pub("submit", employeeSubmit(token, []));
    expect(sent.statusCode, sent.body).toBe(200);
    expect((await db.query("SELECT draft_enc FROM hr_packets WHERE id = $1", [id])).rows[0].draft_enc).toBeNull();
    expect((await pub("draft", { token, draft })).statusCode).toBe(404);
    const log = await db.query("SELECT metadata FROM audit_events WHERE action = 'hr.link_draft_save' AND resource_id = $1", [id]);
    expect(log.rowCount).toBe(1);
    expect(JSON.stringify(log.rows)).not.toContain("Halfway");
  });

  it("lists expiring licenses and emails counts only", async () => {
    const t = await setup();
    const { id } = (await t.req("POST", "/hr/packets", { kind: "contractor", name: "Lic Fake", email: "lic@example.com", startDate: inDays(1), workState: "KS" })).json();
    const f = (await t.req("POST", `/hr/packets/${id}/files`, { kind: "license", label: "LMT", expiresOn: inDays(-1), dataBase64: PNG })).json().id;
    const list = (await t.req("GET", "/hr")).json();
    expect(list.expiring).toEqual([expect.objectContaining({ id: f, name: "Lic Fake", state: "expired" })]);
    expect((await t.req("PUT", `/hr/packets/${id}/files/${f}`, { label: "LMT", expiresOn: inDays(400) })).statusCode).toBe(200);
    expect((await t.req("GET", "/hr")).json().expiring).toEqual([]);
    expect((await t.req("DELETE", `/hr/packets/${id}/files/${f}`)).statusCode).toBe(200);
    const email = hrExpiryEmail({ business: "Fake Wellness", soon: 2, expired: 1, link: "https://example.com/hr" });
    expect(email.text).toContain("1 copy expired, 2 copies expire within 30 days");
    expect((await remindHrExpiries(db, crypto, "https://example.com")).sent).toBe(0);
    const invite = hrInviteEmail({ business: "Fake Wellness", name: "Jordan Lee", link: "https://example.com/hr-packet#x", days: 14 });
    expect(invite.text).not.toMatch(/\$\d/);
  });
});
