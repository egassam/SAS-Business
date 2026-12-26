import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import type { FastifyInstance } from "fastify";
import { hrDocTemplates, oldOfferLetter } from "@sas/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { H, setupApp, signUp, uniqueEmail } from "./helpers.js";

/** Job offers (owner, 2026-12-25): sent on their own, answered from a private link, then the new-hire packet. Fake data only. */
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
const inbox: Array<{ to: string; raw: string }> = [];
beforeAll(async () => {
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: "https://app.example.com" }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw: raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=") });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const PDF = Buffer.from("%PDF-1.4\n% fake job description\n").toString("base64");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]).toString("base64");
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const base = "https://app.example.com";

async function setup(mailbox = true) {
  const owner = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "Fake Wellness", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const admin = await signUp(app);
  const adminId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: admin.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'admin')", [businessId, adminId]);
  const req = as(owner.cookie);
  if (mailbox) {
    const r = await req("PUT", "/email/settings", { host: "127.0.0.1", port: (smtp.server.address() as AddressInfo).port, secure: false, user: "", password: "", fromName: "Fake Wellness", fromAddress: `desk${uniqueEmail()}`, contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
    expect(r.statusCode, r.body).toBe(200);
  }
  const ownerEmail = crypto.decrypt((await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows[0].email_enc);
  return { businessId, req, adminReq: as(admin.cookie), ownerMail: () => inbox.filter((m) => m.to === ownerEmail).map((m) => m.raw) };
}

const details = { schedule: "Full time, Monday to Friday", location: "12 Test St", reportsTo: "Casey", benefits: "10 days off a year", conditions: "A current license", note: "We loved meeting you." };
const offer = (o: object = {}) => ({ kind: "employee", name: "Jordan Lee", email: uniqueEmail(), jobTitle: "Massage therapist", startDate: inDays(20), workState: "KS", hourlyCents: 2500, replyBy: inDays(7), details, ...o });
const link = (url: string, payload: object) => app.inject({ method: "POST", url: `/api/offer/${url}`, headers: H, payload });
const sign = { agree: true, signature: { name: "Jordan Lee", method: "typed" } };

describe("job offers", () => {
  it("goes from an emailed offer, to a signed answer, to a filled-in packet, encrypted and logged by id", async () => {
    const t = await setup();
    expect((await t.adminReq("GET", "/hr/offers")).statusCode).toBe(403);
    expect((await t.adminReq("POST", "/hr/offers", offer())).statusCode).toBe(403);

    const body = offer({ emailTo: { base }, file: { name: "Job description.pdf", dataBase64: PDF } });
    const made = await t.req("POST", "/hr/offers", body);
    expect(made.statusCode, made.body).toBe(201);
    const { id, token, emailed } = made.json();
    expect(emailed).toBe(true);
    expect((await t.adminReq("GET", `/hr/offers/${id}`)).statusCode).toBe(403);

    // The email has the link, never the pay or the job.
    const mail = inbox.find((m) => m.to === body.email)!.raw;
    expect(mail).toContain(`${base}/offer#${token}`);
    expect(mail).not.toMatch(/25\.00|Massage therapist/);

    const raw = (await db.query("SELECT * FROM hr_offers WHERE id = $1", [id])).rows[0];
    expect(raw.token_hash).not.toBe(token);
    const { file_enc, ...columns } = raw;
    expect(JSON.stringify(columns)).not.toMatch(/Jordan|Massage therapist|Casey|loved meeting|Job description/);
    expect(Buffer.from(file_enc).toString("latin1")).not.toContain("%PDF");

    const open = (await link("open", { token })).json();
    expect(open).toMatchObject({ business: "Fake Wellness", kind: "employee", status: "sent", expired: false, note: details.note, fileName: "Job description.pdf" });
    expect(open.rows).toContainEqual(["Benefits and extras", "10 days off a year"]);
    expect(open.letter).toContain("Dear Jordan Lee");
    expect((await link("file", { token })).headers["content-type"]).toBe("application/pdf");

    const bad = await link("accept", { token, agree: false, signature: { name: "", method: "typed" } });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().problems)).toEqual(["agree", "signature.name"]);
    expect((await link("accept", { token, ...sign })).statusCode).toBe(200);
    // Answered once; the link then opens their signed copy.
    expect((await link("accept", { token, ...sign })).statusCode).toBe(409);
    expect((await link("decline", { token })).statusCode).toBe(409);
    expect((await link("open", { token })).json()).toMatchObject({ status: "accepted", signature: { name: "Jordan Lee" } });
    expect(t.ownerMail().at(-1)).toContain(`https://app.example.com/hr/offers/${id}`);
    expect(t.ownerMail().at(-1)).not.toMatch(/Jordan|Massage therapist/);

    // What they signed can't be changed, sent again or deleted.
    expect((await t.req("DELETE", `/hr/offers/${id}`)).statusCode).toBe(409);
    expect((await t.req("PUT", `/hr/offers/${id}`, offer())).statusCode).toBe(409);
    expect((await t.req("POST", `/hr/offers/${id}/send`, {})).statusCode).toBe(409);

    // The packet starts from it, once.
    const packet = { kind: "employee", name: "Jordan Lee", email: body.email, jobTitle: "Massage therapist", startDate: body.startDate, workState: "KS", hourlyCents: 2500, offerId: id };
    const p = await t.req("POST", "/hr/packets", packet);
    expect(p.statusCode, p.body).toBe(201);
    expect((await t.req("POST", "/hr/packets", packet)).statusCode).toBe(409);
    expect((await t.req("GET", `/hr/packets/${p.json().id}`)).json().offerId).toBe(id);
    expect((await t.req("GET", `/hr/offers/${id}`)).json()).toMatchObject({ state: "paperwork", packetId: p.json().id });
    expect((await t.req("POST", `/hr/offers/${id}/withdraw`, {})).statusCode).toBe(409);
    // A cancelled packet can be started again.
    expect((await t.req("POST", `/hr/packets/${p.json().id}/cancel`)).statusCode).toBe(200);
    expect((await t.req("GET", "/hr/offers")).json().offers[0].state).toBe("accepted");
    expect((await t.req("POST", "/hr/packets", packet)).statusCode).toBe(201);

    const log = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'hr.offer%'", [t.businessId])).rows;
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["hr.offer_create", "hr.offer_view", "hr.offer_list", "hr.offer_link_open", "hr.offer_link_file_view", "hr.offer_accept"]));
    expect(JSON.stringify(log)).not.toMatch(/Jordan|Massage|example\.com/);
  });

  it("takes a question, an answer and a changed offer, and old links can't accept old terms", async () => {
    const t = await setup();
    const { id, token } = (await t.req("POST", "/hr/offers", offer())).json();
    expect((await link("ask", { token, message: "  " })).statusCode).toBe(400);
    expect((await link("ask", { token, message: "Could it be $30 an hour?" })).statusCode).toBe(200);
    expect(t.ownerMail().at(-1)).toContain("a question");
    expect(t.ownerMail().at(-1)).not.toContain("$30");
    expect((await db.query("SELECT body_enc FROM hr_offer_messages WHERE offer_id = $1", [id])).rows[0].body_enc).not.toContain("hour");
    const seen = (await t.req("GET", `/hr/offers/${id}`)).json();
    expect(seen).toMatchObject({ state: "question", messages: [{ fromThem: true, text: "Could it be $30 an hour?" }] });

    // A plain answer: new link, same terms.
    const answered = (await t.req("POST", `/hr/offers/${id}/send`, { message: "Let me look." })).json();
    expect((await link("open", { token })).statusCode).toBe(404);
    expect((await link("open", { token: answered.token })).json().messages).toHaveLength(2);
    expect((await t.req("GET", `/hr/offers/${id}`)).json().state).toBe("waiting");

    // Changed terms: the earlier link can't accept them or the old ones.
    const email = uniqueEmail();
    const changed = await t.req("PUT", `/hr/offers/${id}`, offer({ email, hourlyCents: 3000, message: "Yes, we can.", emailTo: { base } }));
    expect(changed.json()).toMatchObject({ emailed: true });
    expect(inbox.find((m) => m.to === email)!.raw).toContain("Your updated job offer from Fake Wellness");
    expect((await link("accept", { token: answered.token, ...sign })).statusCode).toBe(404);
    const now = (await link("open", { token: changed.json().token })).json();
    expect(now.rows).toContainEqual(["Pay", "$30.00 an hour"]);
    expect(now.letter).toContain("$30.00 an hour");

    // Declining gives the reason; the owner can open it again with a new offer.
    expect((await link("decline", { token: changed.json().token, reason: "Took another job" })).statusCode).toBe(200);
    const no = (await t.req("GET", `/hr/offers/${id}`)).json();
    expect(no.state).toBe("declined");
    expect(no.messages.at(-1)).toMatchObject({ fromThem: true, text: "Took another job" });
    const again = await t.req("PUT", `/hr/offers/${id}`, offer({ hourlyCents: 3500 }));
    expect((await link("open", { token: again.json().token })).json().status).toBe("sent");
  });

  it("stops at the answer-by date, gives more time, and closes", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const { id, token } = (await t.req("POST", "/hr/offers", offer({ email }))).json();
    await db.query("UPDATE hr_offers SET reply_by = $2 WHERE id = $1", [id, inDays(-1)]);
    expect((await link("open", { token })).json().expired).toBe(true);
    expect((await link("accept", { token, ...sign })).statusCode).toBe(409);
    expect((await link("ask", { token, message: "May I have more time?" })).statusCode).toBe(200);
    // Sending it again needs a date that hasn't passed.
    expect((await t.req("POST", `/hr/offers/${id}/send`, {})).json().problems.replyBy).toBeTruthy();
    const more = (await t.req("POST", `/hr/offers/${id}/send`, { replyBy: inDays(3) })).json();
    expect((await link("open", { token: more.token })).json().expired).toBe(false);
    // Not an answer to the question, so it still needs one.
    expect((await t.req("GET", `/hr/offers/${id}`)).json().state).toBe("question");

    expect((await t.req("POST", `/hr/offers/${id}/withdraw`, { tell: true })).json()).toEqual({ emailed: true });
    expect(inbox.filter((m) => m.to === email).at(-1)!.raw).toContain("no longer open");
    expect((await link("accept", { token: more.token, ...sign })).statusCode).toBe(404);
    expect((await t.req("GET", `/hr/offers/${id}`)).json().state).toBe("withdrawn");

    // Deleted for good, by the owner only, with its messages; its link stops too.
    const other = (await t.req("POST", "/hr/offers", offer())).json();
    await link("ask", { token: other.token, message: "Hello?" });
    expect((await t.adminReq("DELETE", `/hr/offers/${other.id}`)).statusCode).toBe(403);
    expect((await t.req("DELETE", `/hr/offers/${other.id}`)).statusCode).toBe(200);
    expect((await link("open", { token: other.token })).statusCode).toBe(404);
    expect((await t.req("DELETE", `/hr/offers/${other.id}`)).statusCode).toBe(404);
    expect((await db.query("SELECT 1 FROM hr_offer_messages WHERE offer_id = $1", [other.id])).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'hr.offer_delete' AND resource_id = $1", [other.id])).rowCount).toBe(1);
  });

  it("keeps a contractor's offer free of employee terms, and checks what's typed", async () => {
    const t = await setup(false);
    const { id, token } = (await t.req("POST", "/hr/offers", offer({ kind: "contractor", hourlyCents: 0, perServiceCents: 4000 }))).json();
    const open = (await link("open", { token })).json();
    expect(JSON.stringify(open)).not.toMatch(/10 days off|Casey|Benefits/);
    expect(open.letter).toContain("not an employee");
    expect((await t.req("GET", `/hr/offers/${id}`)).json().file).toBeNull();

    const bad = await t.req("POST", "/hr/offers", offer({ name: "", hourlyCents: 0, replyBy: inDays(-1) }));
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().problems).sort()).toEqual(["name", "pay", "replyBy"]);
    expect((await t.req("POST", "/hr/offers", offer({ file: { name: "x.pdf", dataBase64: PNG } }))).statusCode).toBe(400);
    // No mailbox: nothing is saved half sent.
    const count = async () => Number((await db.query("SELECT (SELECT count(*) FROM hr_offers WHERE business_id = $1) + (SELECT count(*) FROM hr_packets WHERE business_id = $1) AS n", [t.businessId])).rows[0].n);
    const before = await count();
    expect((await t.req("POST", "/hr/offers", offer({ emailTo: { base } }))).json().error).toBe("no_mailbox");
    expect((await t.req("POST", "/hr/packets", { kind: "contractor", name: "Pat Fake", email: "pat@example.com", startDate: inDays(3), workState: "KS", emailTo: { base } })).statusCode).toBe(400);
    expect(await count()).toBe(before);
    // Another business can't see it.
    expect((await (await setup(false)).req("GET", `/hr/offers/${id}`)).statusCode).toBe(404);
  });

  it("uses the business's own letter, and adds the contractor's letter once to a business set up before", async () => {
    const t = await setup(false);
    const docs = async () => (await t.req("GET", "/hr/documents")).json().documents as Array<{ id: string; kind: string }>;
    await docs();
    await db.query("DELETE FROM hr_documents WHERE business_id = $1 AND kind = 'contractor_offer'", [t.businessId]);
    expect((await docs()).filter((d) => d.kind === "contractor_offer")).toHaveLength(1);
    expect((await docs()).filter((d) => d.kind === "contractor_offer")).toHaveLength(1);
    const letter = (await docs()).find((d) => d.kind === "offer_letter")!;
    // A letter still in the app's earlier words gets the new next step.
    const before = oldOfferLetter(hrDocTemplates("Fake Wellness").find((d) => d.kind === "offer_letter")!.body);
    expect(before).toContain("bring the original documents");
    await db.query("UPDATE hr_documents SET body_enc = $2 WHERE id = $1", [letter.id, crypto.encrypt(before)]);
    await docs();
    const next = (await t.req("POST", "/hr/offers", offer())).json();
    const read = (await link("open", { token: next.token })).json().letter;
    expect(read).toContain("if you accept this offer, we will email you your employee packet");
    expect(read).not.toContain("bring the original documents");
    await t.req("PUT", `/hr/documents/${letter.id}`, { title: "Offer letter", appliesTo: "employee", body: "Join us, {{name}}!" });
    const { token } = (await t.req("POST", "/hr/offers", offer())).json();
    expect((await link("open", { token })).json().letter).toBe("Join us, Jordan Lee!");
    await docs();
    expect(crypto.decrypt((await db.query("SELECT body_enc FROM hr_documents WHERE id = $1", [letter.id])).rows[0].body_enc)).toBe("Join us, {{name}}!");
  });

  it("emails a new hire their packet link", async () => {
    const t = await setup();
    const email = uniqueEmail();
    const r = await t.req("POST", "/hr/packets", { kind: "contractor", name: "Pat Fake", email, startDate: inDays(3), workState: "KS", emailTo: { base } });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().emailed).toBe(true);
    expect(inbox.find((m) => m.to === email)!.raw).toContain("/hr-packet#");
  });
});
