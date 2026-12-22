import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { EMPTY_CLAIM, EMPTY_PERSON, EMPTY_POLICY } from "@sas/core";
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

const ago = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const patient = { ...EMPTY_PERSON, lastName: "Fakeperson", firstName: "Jamie", dob: "1990-02-03", sex: "F", address: "1 Main St", city: "Manhattan", state: "KS", zip: "66502" };

async function setup() {
  const { cookie } = await signUp(app);
  const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Fake Hands", templateId: "massage", timezone: "UTC" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [id]);
  const as = (c: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url = "", payload?: object) =>
    app.inject({ method, url: `/api/businesses/${id}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const own = as(cookie);
  const clientId = (await own("POST", "/clients", { name: "Jamie Fakeperson" })).json().id as string;
  const payer = async (name: string) => (await own("POST", "/insurance/payers", { name, kind: "group", address: "PO Box 1", city: "Topeka", state: "ks", zip: "66601", phone: "" })).json().id as string;
  const first = await payer("Fake Health Plan");
  const second = await payer("Other Fake Plan");
  await own("PUT", "/statement-settings", { taxId: "12-3456789", npi: "", address: "2 Oak Ave\nManhattan, KS 66502", providers: [{ userId: me, license: "", npi: "1234567893" }] });
  const policy = async (payerId: string, rank: 1 | 2) => own("POST", `/insurance/clients/${clientId}/policies`, { payerId, rank, details: { ...EMPTY_POLICY, memberId: `SECRETID${rank}` } });
  const details = (o: object = {}) => ({
    ...EMPTY_CLAIM, diagnoses: ["m54.50"], signatureOnFile: true, lines: [{ date: ago(3), place: "11", code: "zz001", modifiers: ["aa"], pointers: "A", chargeCents: 10000, units: 4, providerId: me }], ...o,
  });
  const role = async (r: string) => {
    const s = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: s.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role, agreement_signed_at) VALUES ($1,$2,$3,now())", [id, uid, r]);
    return as(s.cookie);
  };
  return { id, me, own, clientId, first, second, policy, details, role, stranger: as((await signUp(app)).cookie) };
}
const books = async (id: string) =>
  Number((await db.query("SELECT COALESCE(SUM(l.credit_cents - l.debit_cents), 0) AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id WHERE e.business_id = $1 AND a.key = 'insurance_payments'", [id])).rows[0].n);

describe("insurance billing", () => {
  it("starts turned off in the menu", async () => {
    const t = await setup();
    expect((await t.own("GET")).json().menuOff).toContain("insurance");
  });

  it("makes a claim, says what's missing, prints it, follows the answers and bills the second insurance", async () => {
    const t = await setup();
    const policyId = (await t.policy(t.first, 1)).json().id as string;
    expect((await t.policy(t.second, 1)).json().error).toBe("rank_taken");
    await t.policy(t.second, 2);
    const made = await t.own("POST", "/insurance/claims", { policyId, details: t.details() });
    expect(made.statusCode).toBe(201);
    const url = `/insurance/claims/${made.json().id}`;

    // Not ready: the client's details are missing.
    let c = (await t.own("GET", url)).json();
    expect(c).toMatchObject({ number: 1001, status: "draft", totalCents: 10000 });
    expect(c.problems.map((p: { text: string }) => p.text)).toContain("Add the client's date of birth.");
    expect((await t.own("POST", `${url}/send`)).json().error).toBe("not_ready");
    expect((await t.own("GET", `${url}/form.pdf`)).statusCode).toBe(409);
    expect((await t.own("GET", `${url}/summary.pdf`)).statusCode).toBe(200);
    expect((await t.own("PUT", `/insurance/clients/${t.clientId}/billing`, patient)).statusCode).toBe(200);
    c = (await t.own("GET", url)).json();
    expect(c.problems.filter((p: { kind: string }) => p.kind === "fix")).toEqual([]);
    const pdf = await t.own("GET", `${url}/form.pdf`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    expect((await t.own("POST", `${url}/answers`, { date: ago(0), paidCents: 1, adjustmentCents: 0, clientCents: 0, denied: false, method: "check", note: "" })).json().error).toBe("wrong_status");
    expect((await t.own("POST", `${url}/send`)).statusCode).toBe(200);
    // Sent: kept as it was.
    expect((await t.own("PUT", url, t.details())).json().error).toBe("already_sent");
    expect((await t.own("DELETE", url)).json().error).toBe("already_sent");
    await t.own("PUT", `/insurance/clients/${t.clientId}/billing`, { ...patient, lastName: "Changed" });

    const answer = (o: object) => t.own("POST", `${url}/answers`, { date: ago(0), paidCents: 0, adjustmentCents: 0, clientCents: 0, denied: false, method: "check", note: "", ...o });
    expect((await answer({ denied: true, note: "Fake reason" })).json().status).toBe("denied");
    // Correct it and send it again: the old denial no longer counts.
    await t.own("POST", `${url}/status`, { to: "draft" });
    expect((await t.own("DELETE", url)).json().error).toBe("already_sent");
    await t.own("PUT", url, t.details({ resubmission: "7", originalRef: "FAKE77" }));
    await t.own("POST", `${url}/send`);
    expect((await answer({ paidCents: 20000 })).statusCode).toBe(400);
    const paid = (await answer({ paidCents: 6000, adjustmentCents: 2500, clientCents: 1500 })).json();
    expect(paid.status).toBe("paid");
    expect(await books(t.id)).toBe(6000);

    // The second insurance's claim made itself, with what the first paid.
    const secondClaim = (await t.own("GET", `/insurance/claims/${paid.secondId}`)).json();
    expect(secondClaim).toMatchObject({ number: 1002, status: "draft", payer: "Other Fake Plan", priorPaidCents: 6000, openCents: 4000, firstClaim: { number: 1001 } });
    expect(secondClaim.details).toMatchObject({ diagnoses: ["M54.50"], resubmission: "" });
    // Removing the answer takes the money out of the books again.
    await t.own("DELETE", `${url}/answers/${paid.id}`);
    expect(await books(t.id)).toBe(0);
    expect((await t.own("GET", url)).json()).toMatchObject({ status: "sent", secondClaim: { number: 1002 } });
    expect((await t.own("GET", `/insurance/claims/${paid.secondId}`)).json().priorPaidCents).toBe(0);

    // Nothing about the client is readable in the database or the log.
    const raw = JSON.stringify([
      (await db.query("SELECT * FROM claims WHERE business_id = $1", [t.id])).rows, (await db.query("SELECT * FROM client_policies WHERE business_id = $1", [t.id])).rows,
      (await db.query("SELECT * FROM client_billing WHERE business_id = $1", [t.id])).rows, (await db.query("SELECT * FROM claim_answers WHERE business_id = $1", [t.id])).rows,
      (await db.query("SELECT * FROM audit_events WHERE business_id = $1", [t.id])).rows,
    ]);
    for (const secret of ["M54", "ZZ001", "SECRETID", "Fakeperson", "Fake reason", "1990-02-03"]) expect(raw).not.toContain(secret);
    const actions = new Set((await db.query("SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'insurance.%'", [t.id])).rows.map((r) => r.action));
    for (const a of ["payer_add", "policy_add", "client_update", "claim_create", "claim_view", "claim_print", "claim_summary", "claim_send", "claim_status", "answer_add", "answer_remove"]) expect(actions).toContain(`insurance.${a}`);
  });

  it("counts what insurers pay in the reports and the books, and what they take back", async () => {
    const t = await setup();
    const policyId = (await t.policy(t.first, 1)).json().id as string;
    await t.own("PUT", `/insurance/clients/${t.clientId}/billing`, patient);
    const url = `/insurance/claims/${(await t.own("POST", "/insurance/claims", { policyId, details: t.details() })).json().id}`;
    await t.own("POST", `${url}/send`);
    const answer = (paidCents: number) => t.own("POST", `${url}/answers`, { date: ago(0), paidCents, adjustmentCents: 0, clientCents: 0, denied: false, method: "bank", note: "" });
    await answer(8000);
    expect((await answer(-3000)).json().status).toBe("partly_paid");
    expect(await books(t.id)).toBe(5000);
    const range = `from=${ago(1)}&to=${ago(0)}`;
    const pl = JSON.stringify((await t.own("GET", `/reports/profit-loss?${range}`)).json());
    expect(pl).toContain('["Insurance payments",5000]');
  });

  it("only the client's providers see claims: not the front desk, the bookkeeper, another provider or a stranger", async () => {
    const t = await setup();
    const policyId = (await t.policy(t.first, 1)).json().id as string;
    const claimId = (await t.own("POST", "/insurance/claims", { policyId, details: t.details() })).json().id as string;
    for (const r of ["front_desk", "bookkeeper", "accountant"]) expect((await (await t.role(r))("GET", "/insurance")).statusCode, r).toBe(403);
    expect((await t.stranger("GET", "/insurance")).statusCode).toBe(404);
    const other = await t.role("staff");
    expect((await other("GET", "/insurance")).json().claims).toEqual([]);
    for (const [method, url, body] of [
      ["GET", `/insurance/claims/${claimId}`], ["GET", `/insurance/claims/${claimId}/summary.pdf`], ["PUT", `/insurance/claims/${claimId}`, t.details()], ["DELETE", `/insurance/claims/${claimId}`], ["POST", `/insurance/claims/${claimId}/send`],
      ["GET", `/insurance/clients/${t.clientId}`], ["PUT", `/insurance/clients/${t.clientId}/billing`, patient], ["DELETE", `/insurance/policies/${policyId}`], ["POST", "/insurance/claims", { policyId, details: t.details() }],
    ] as Array<["GET" | "PUT" | "POST" | "DELETE", string, object?]>) expect((await other(method, url, body)).statusCode, `${method} ${url}`).toBe(404);
    // A draft that was never sent can be deleted.
    expect((await t.own("DELETE", `/insurance/claims/${claimId}`)).statusCode).toBe(200);
  });
});
