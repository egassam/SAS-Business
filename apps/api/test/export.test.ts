import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { csvCell, exportPlan, isSecretColumn } from "../src/export.js";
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

const PASSWORD = "correct horse battery";

async function practice(clientName: string) {
  const { cookie, email } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]); // two-step sign-in is tested elsewhere
  const req = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: clientName, email: "client@example.com" })).json().id as string;
  return { cookie, email, businessId, req, clientId };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(cell), (cell = "");
    else if (ch === "\r") continue;
    else if (ch === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else cell += ch;
  }
  return rows;
}

describe("download all data", () => {
  it("gives the owner a ZIP with every kind of record, encrypted fields opened, and no secrets", async () => {
    const t = await practice("Jordan Fakeclient");
    const other = await practice("Someone Elsewhere");
    const { id: expenseId } = (await t.req("POST", "/expenses", { date: "2026-12-01", category: "supplies", amountCents: 4599, method: "card", vendor: "Oil Supply Co", note: "" })).json();
    const pdf = Buffer.from("%PDF-1.7\nZZPDF receipt\n%%EOF");
    expect((await t.req("POST", `/expenses/${expenseId}/receipts`, { dataBase64: pdf.toString("base64") })).statusCode).toBeLessThan(300);

    // Quick phrases for notes come along too (loose end (d) under item 16).
    const owner = (await db.query("SELECT user_id FROM memberships WHERE business_id = $1", [t.businessId])).rows[0].user_id;
    await db.query("INSERT INTO note_phrases (business_id, user_id, phrases_enc) VALUES ($1,$2,$3)", [t.businessId, owner, crypto.encrypt(JSON.stringify(["Tolerated treatment well."]))]);

    const res = await t.req("POST", "/export", { password: PASSWORD });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="business-data-\d{4}-\d{2}-\d{2}\.zip"$/);
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const names = Object.keys(files);
    for (const f of ["README.txt", "business.csv", "clients.csv", "expenses.csv", "expense_receipts.csv", "team.csv", "activity_log.csv", "memberships.csv"]) expect(names).toContain(f);

    const clients = parseCsv(strFromU8(files["clients.csv"]!));
    expect(clients[0]).toContain("name");
    expect(clients[0]).not.toContain("name_enc");
    expect(clients[0]!.some((h) => /lookup|_enc$/.test(h))).toBe(false);
    const nameCol = clients[0]!.indexOf("name");
    expect(clients.slice(1).map((r) => r[nameCol])).toEqual(["Jordan Fakeclient"]);
    // Nothing from the other business, anywhere in the file.
    const all = names.map((n) => strFromU8(files[n]!)).join("\n");
    expect(all).not.toContain("Someone Elsewhere");
    expect(all).not.toContain(other.businessId);

    expect(strFromU8(files["note_phrases.csv"]!)).toContain("Tolerated treatment well.");
    // The receipt is a file, and the CSV says which.
    const receipts = parseCsv(strFromU8(files["expense_receipts.csv"]!));
    const file = receipts[1]![receipts[0]!.indexOf("file")]!;
    expect(file).toMatch(/^files\/expense_receipts\/.+\.pdf$/);
    expect(Buffer.from(files[file]!).equals(pdf)).toBe(true);

    // The team file names the owner; no password or two-step secret anywhere.
    expect(strFromU8(files["team.csv"]!)).toContain(t.email);
    const business = parseCsv(strFromU8(files["business.csv"]!));
    expect(business[0]!.some((h) => /smtp_pass|password|secret|token/.test(h))).toBe(false);
    expect(all).not.toMatch(/\$argon2/);

    await expect.poll(async () => (await db.query("SELECT 1 FROM audit_events WHERE business_id = $1 AND action = 'business.export' AND outcome = 'success'", [t.businessId])).rowCount).toBe(1);
    const done = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'business.export' AND outcome = 'success'", [t.businessId])).rows[0];
    expect(done.metadata.files).toBe(1);
    expect(done.metadata.unreadable).toBe(0);
    expect(JSON.stringify(done.metadata)).not.toContain("Jordan");
  });

  it("needs the password again (audited), and is for the owner only", async () => {
    const t = await practice("Riley Fakeclient");
    const wrong = await t.req("POST", "/export", { password: "not the password" });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().message).toBe("That password is not right.");
    const denied = await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'business.export' AND outcome = 'denied'", [t.businessId]);
    expect(denied.rows[0].metadata).toEqual({ reason: "bad_password" });

    const stranger = await signUp(app);
    const res = await app.inject({ method: "POST", url: `/api/businesses/${t.businessId}/export`, headers: { ...H, cookie: stranger.cookie }, payload: { password: PASSWORD } });
    expect(res.statusCode).toBe(404);
  });

  it("covers every table that holds a business's records", async () => {
    const plan = await exportPlan(db);
    const tables = plan.map((p) => p.table);
    const withBusiness = (await db.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'business_id' AND table_name NOT LIKE 'audit_events_%' AND table_name NOT LIKE 'audit_check%'")).rows.map((r) => r.table_name);
    for (const t of withBusiness) expect(tables).toContain(t);
    // Child records reached through their parent.
    for (const t of ["sale_lines", "invoice_lines", "soap_addenda", "pay_run_lines"]) expect(tables).toContain(t);
    for (const t of ["users", "sessions", "schema_migrations"]) expect(tables).not.toContain(t);
    for (const p of plan) for (const c of p.columns) expect(isSecretColumn(p.table, c.name)).toBe(false);
  });

  it("keeps spreadsheets from running cell values as formulas", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell("plain")).toBe("plain");
    expect(isSecretColumn("users", "password_hash")).toBe(true);
    expect(isSecretColumn("visit_links", "token_hash")).toBe(true);
    expect(isSecretColumn("clients", "email_lookup")).toBe(true);
    expect(isSecretColumn("portal_codes", "code_hash")).toBe(true);
    expect(isSecretColumn("portal_sessions", "email_hash")).toBe(true);
    expect(isSecretColumn("businesses", "smtp_pass_enc")).toBe(true);
    expect(isSecretColumn("clients", "name_enc")).toBe(false);
  });
});
