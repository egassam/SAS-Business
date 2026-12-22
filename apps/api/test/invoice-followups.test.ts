import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { zonedToUtc } from "@sas/core";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { runInvoiceFollowUps } from "../src/invoice-jobs.js";
import { H, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let port = 0;
const inbox: Array<{ to: string; raw: string }> = [];

beforeAll(async () => {
  ({ app, db, crypto } = await setupApp());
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

const TZ = "America/Chicago";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, hour: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return zonedToUtc(y, m, d, hour, 0, 0, TZ);
};
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const mailbox = { host: "127.0.0.1", secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 };

async function setup(withEmail = true) {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "massage", timezone: TZ } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  if (withEmail) expect((await req("PUT", "/email/settings", { ...mailbox, port })).statusCode).toBe(200);
  const org = (await req("POST", "/clients", { name: "Lakeside Senior Center", email: "billing@lakeside.example" })).json().id as string;
  const invoice = async (invoiceDate: string, termsDays = 15) =>
    (
      await req("POST", "/invoices", {
        clientId: org, invoiceDate, termsDays,
        lines: [{ serviceDate: invoiceDate, description: "Chair massage, Monday 9 AM to 1 PM", quantityHundredths: 400, unitCents: 7500, taxable: false }],
      })
    ).json().id as string;
  return { businessId, req, org, invoice };
}

describe("repeating invoices", () => {
  it("makes a draft copy on each date, once, moving line dates along", async () => {
    const t = await setup(false);
    const id = await t.invoice(today());
    const start = addDays(today(), 7);
    expect((await t.req("PUT", `/invoices/${id}/repeat`, { every: "week", startDate: addDays(today(), -1), mode: "draft" })).statusCode).toBe(400);
    expect((await t.req("PUT", `/invoices/${id}/repeat`, { every: "week", startDate: start, mode: "email" })).statusCode).toBe(400); // no address
    expect((await t.req("PUT", `/invoices/${id}/repeat`, { every: "week", startDate: start, mode: "draft" })).statusCode).toBe(200);

    // Not yet: the start date is next week.
    expect((await runInvoiceFollowUps(db, crypto, at(today(), 12))).made).toBe(0);
    // Too early in the day: waits for 9 AM.
    expect((await runInvoiceFollowUps(db, crypto, at(start, 7))).made).toBe(0);
    expect((await runInvoiceFollowUps(db, crypto, at(start, 10))).made).toBe(1);
    expect((await runInvoiceFollowUps(db, crypto, at(start, 11))).made).toBe(0); // once per date

    const list = (await t.req("GET", "/invoices?show=draft")).json().invoices as Array<{ id: string; invoiceDate: string; totalCents: number }>;
    const made = list.find((i) => i.id !== id)!;
    expect(made.invoiceDate).toBe(start);
    expect(made.totalCents).toBe(30000);
    const v = (await t.req("GET", `/invoices/${made.id}`)).json();
    expect(v.lines[0].serviceDate).toBe(start);
    expect(v.madeBySchedule).toBe(true);
    const src = (await t.req("GET", `/invoices/${id}`)).json();
    expect(src.repeat).toMatchObject({ every: "week", nextDate: addDays(start, 7), mode: "draft", active: true, lastError: null });
    const repeats = (await t.req("GET", "/invoice-repeats")).json().repeats;
    expect(repeats).toHaveLength(1);
    expect(repeats[0]).toMatchObject({ invoiceId: id, clientName: "Lakeside Senior Center", nextDate: addDays(start, 7) });

    expect((await t.req("DELETE", `/invoices/${id}/repeat`)).statusCode).toBe(200);
    expect((await t.req("GET", "/invoice-repeats")).json().repeats).toHaveLength(0);
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'invoice.repeat%' ORDER BY occurred_at", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(["invoice.repeat", "invoice.repeat_list", "invoice.repeat_stop", "invoice.repeat_list"]);
    expect(JSON.stringify(audit)).not.toContain("Lakeside");
  });

  it("numbers and emails each copy in email mode, with the PDF attached", async () => {
    const t = await setup();
    const id = await t.invoice(today());
    const start = addDays(today(), 3);
    expect((await t.req("PUT", `/invoices/${id}/repeat`, { every: "month", startDate: start, mode: "email", emailTo: "ap@lakeside.example" })).statusCode).toBe(200);
    const stored = (await db.query("SELECT email_to_enc FROM invoice_schedules WHERE invoice_id = $1", [id])).rows[0];
    expect(stored.email_to_enc).not.toContain("lakeside");
    const before = inbox.length;
    const r = await runInvoiceFollowUps(db, crypto, at(start, 10));
    expect(r).toMatchObject({ made: 1, sent: 1, failed: 0 });
    const mail = inbox.slice(before).find((m) => m.to === "ap@lakeside.example")!;
    expect(mail).toBeTruthy();
    expect(mail.raw).toContain("application/pdf");
    expect(body(mail.raw)).toMatch(/Invoice INV-\d{4} from Healing Hands/);
    const sent = (await t.req("GET", "/invoices?show=all")).json().invoices.find((i: { id: string; invoiceDate: string }) => i.id !== id);
    expect(sent.status).toBe("unpaid");
    expect(sent.number).toBeGreaterThan(0);
  });

  it("stops when the invoice it copies is voided", async () => {
    const t = await setup();
    const id = await t.invoice(today());
    await t.req("POST", `/invoices/${id}/send`, { how: "mark" });
    await t.req("PUT", `/invoices/${id}/repeat`, { every: "2weeks", startDate: today(), mode: "draft" });
    await t.req("POST", `/invoices/${id}/void`);
    const r = await runInvoiceFollowUps(db, crypto, at(today(), 10));
    expect(r.made).toBe(0);
    expect((await t.req("GET", `/invoices/${id}`)).json().repeat).toMatchObject({ active: false });
  });
});

describe("overdue reminders", () => {
  it("sends each chosen step once, only for emailed invoices that are still owed", async () => {
    const t = await setup();
    expect((await t.req("PUT", "/invoice-settings", { nextNumber: 1, termsDays: 15, reminderDays: [5] })).statusCode).toBe(400); // not a choice
    expect((await t.req("PUT", "/invoice-settings", { nextNumber: 1, termsDays: 15, reminderDays: [3, 14] })).statusCode).toBe(200);
    expect((await t.req("GET", "/invoice-settings")).json().reminderDays).toEqual([3, 14]);

    // Emailed, due 4 days ago.
    const emailed = await t.invoice(addDays(today(), -19));
    expect((await t.req("POST", `/invoices/${emailed}/send`, { how: "email", to: "ap@lakeside.example" })).statusCode).toBe(200);
    // Printed (marked as sent): never reminded automatically.
    const printed = await t.invoice(addDays(today(), -19));
    await t.req("POST", `/invoices/${printed}/send`, { how: "mark" });
    // Emailed and paid.
    const paid = await t.invoice(addDays(today(), -19));
    await t.req("POST", `/invoices/${paid}/send`, { how: "email", to: "ap@lakeside.example" });
    await t.req("POST", `/invoices/${paid}/payments`, { paidDate: today(), amountCents: 30000, method: "check" });

    const before = inbox.length;
    expect(await runInvoiceFollowUps(db, crypto, at(today(), 10))).toMatchObject({ sent: 1, failed: 0 });
    const mails = inbox.slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe("ap@lakeside.example");
    expect(body(mails[0]!.raw)).toMatch(/Subject: .*Reminder/);
    expect(body(mails[0]!.raw)).toContain("A friendly reminder: invoice INV-");
    expect(mails[0]!.raw).toContain("application/pdf");
    // Not again for the same step.
    expect((await runInvoiceFollowUps(db, crypto, at(today(), 11))).sent).toBe(0);
    // The next step, 14 days past due.
    expect((await runInvoiceFollowUps(db, crypto, at(addDays(today(), 10), 11))).sent).toBe(1);

    const v = (await t.req("GET", `/invoices/${emailed}`)).json();
    expect(v.emails.filter((e: { kind: string }) => e.kind === "reminder")).toHaveLength(2);
    expect(v.emailTo).toBe("ap@lakeside.example");
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'invoice.reminder' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => a.metadata.step)).toEqual([3, 14]);
    expect(JSON.stringify(audit)).not.toContain("lakeside");
  });

  it("can be stopped per invoice, and sent by hand", async () => {
    const t = await setup();
    await t.req("PUT", "/invoice-settings", { nextNumber: 1, termsDays: 15, reminderDays: [1] });
    const id = await t.invoice(addDays(today(), -20));
    await t.req("POST", `/invoices/${id}/send`, { how: "email", to: "ap@lakeside.example" });
    expect((await t.req("PUT", `/invoices/${id}/reminders`, { off: true })).statusCode).toBe(200);
    expect((await runInvoiceFollowUps(db, crypto, at(today(), 10))).sent).toBe(0);

    const before = inbox.length;
    expect((await t.req("POST", `/invoices/${id}/remind`, { to: "owner2@lakeside.example" })).statusCode).toBe(200);
    expect(inbox.slice(before).map((m) => m.to)).toEqual(["owner2@lakeside.example"]);
    // A draft can't be reminded.
    const draft = await t.invoice(today());
    expect((await t.req("POST", `/invoices/${draft}/remind`, { to: "ap@lakeside.example" })).statusCode).toBe(409);
  });
});

describe("unpaid invoices by age", () => {
  it("adds what each client owes by how late it is", async () => {
    const t = await setup(false);
    const other = (await t.req("POST", "/clients", { name: "Pine Street Office" })).json().id as string;
    const make = async (clientId: string, invoiceDate: string, cents: number) => {
      const id = (await t.req("POST", "/invoices", { clientId, invoiceDate, termsDays: 0, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents: cents, taxable: false }] })).json().id;
      await t.req("POST", `/invoices/${id}/send`, { how: "mark" });
      return id;
    };
    await make(t.org, today(), 10000);
    await make(t.org, addDays(today(), -45), 20000);
    const late = await make(other, addDays(today(), -100), 50000);
    await t.req("POST", `/invoices/${late}/payments`, { paidDate: today(), amountCents: 10000, method: "check" });
    await t.req("POST", "/invoices", { clientId: t.org, invoiceDate: today(), termsDays: 0, lines: [{ description: "Draft", quantityHundredths: 100, unitCents: 999, taxable: false }] });

    const a = (await t.req("GET", "/invoices/aging")).json();
    expect(a.rows.map((r: { clientName: string }) => r.clientName)).toEqual(["Pine Street Office", "Lakeside Senior Center"]);
    expect(a.rows[0].buckets.d90_plus).toBe(40000);
    expect(a.rows[1].buckets).toEqual({ current: 10000, d1_30: 0, d31_60: 20000, d61_90: 0, d90_plus: 0 });
    expect(a.totalCents).toBe(70000);
  });
});
