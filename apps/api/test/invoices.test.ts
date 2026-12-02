import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import type { Db } from "../src/db.js";
import { pdfSafe } from "../src/invoice-pdf.js";
import { H, setupApp, signUp } from "./helpers.js";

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

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const member = async (role: string) => {
    const u = await signUp(app);
    const uid = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [businessId, uid, role]);
    return u.cookie;
  };
  const org = (await req("POST", "/clients", { name: "Lakeside Senior Center", email: "billing@lakeside.example" })).json().id as string;
  const report = async (id: string, from = addDays(today(), -40), to = addDays(today(), 40)) => (await req("GET", `/reports/${id}?from=${from}&to=${to}`)).json();
  return { businessId, req, member, org, report };
}

const weekly = (clientId: string, invoiceDate = today()) => ({
  clientId,
  invoiceDate,
  termsDays: 15,
  billTo: "Attn: Accounts Payable\n100 Lake Rd\nSpringfield, IL 62701",
  note: "Thank you for having us!",
  lines: [
    { description: "Chair massage, Monday 9 AM to 1 PM", quantityHundredths: 400, unitCents: 7500, taxable: false },
    { description: "Travel", quantityHundredths: 100, unitCents: 2000, taxable: false },
  ],
});

describe("invoices", () => {
  it("makes a draft, numbers it when sent, continuing from the number chosen, and encrypts the details", async () => {
    const t = await setup();
    // Continue from QuickBooks: the last one there was 1041.
    expect((await t.req("PUT", "/invoice-settings", { nextNumber: 1042, termsDays: 15, from: "Healing Hands\n1 Main St", howToPay: "Checks payable to Healing Hands. Zelle: pay@healinghands.example", footer: "Thank you!" })).statusCode).toBe(200);
    const res = await t.req("POST", "/invoices", weekly(t.org));
    expect(res.statusCode).toBe(201);
    const id = res.json().id;
    let inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ state: "draft", status: "draft", number: null, subtotalCents: 32000, taxCents: 0, totalCents: 32000, balanceCents: 0, dueDate: addDays(today(), 15), clientName: "Lakeside Senior Center" });
    expect(inv.lines.map((l: { amountCents: number }) => l.amountCents)).toEqual([30000, 2000]);
    // Nothing readable in the database.
    const raw = JSON.stringify([
      ...(await db.query("SELECT * FROM invoices WHERE id = $1", [id])).rows,
      ...(await db.query("SELECT * FROM invoice_lines WHERE invoice_id = $1", [id])).rows,
      ...(await db.query("SELECT invoice_from_enc, invoice_how_to_pay_enc FROM businesses WHERE id = $1", [t.businessId])).rows,
    ]);
    for (const secret of ["Chair massage", "Lake Rd", "Thank you", "Zelle", "1 Main St"]) expect(raw).not.toContain(secret);

    expect((await t.req("POST", `/invoices/${id}/send`, { how: "mark" })).json()).toMatchObject({ ok: true, number: 1042 });
    inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ state: "sent", status: "unpaid", number: 1042, balanceCents: 32000 });
    // Sending again keeps the number; the next one gets 1043.
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "mark" })).json().number).toBe(1042);
    const second = (await t.req("POST", "/invoices", weekly(t.org))).json().id;
    expect((await t.req("POST", `/invoices/${second}/send`, { how: "mark" })).json().number).toBe(1043);
    // The next number can't go back to one already used.
    const back = await t.req("PUT", "/invoice-settings", { nextNumber: 1043, termsDays: 15 });
    expect(back.statusCode).toBe(400);
    expect(back.json().message).toMatch(/more than INV-1043/);
  });

  it("gives each invoice its own number when many are sent at once", async () => {
    const t = await setup();
    const ids = await Promise.all(Array.from({ length: 8 }, async () => (await t.req("POST", "/invoices", weekly(t.org))).json().id as string));
    const numbers = await Promise.all(ids.map(async (id) => (await t.req("POST", `/invoices/${id}/send`, { how: "mark" })).json().number as number));
    expect([...numbers].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("emails the invoice from the business's mailbox, with the lines and how to pay", async () => {
    const t = await setup();
    await t.req("PUT", "/invoice-settings", { nextNumber: 1, termsDays: 15, howToPay: "Zelle: pay@healinghands.example", footer: "" });
    const id = (await t.req("POST", "/invoices", weekly(t.org))).json().id;
    // Without email set up, it says what to do and the invoice stays a draft.
    const noMail = await t.req("POST", `/invoices/${id}/send`, { how: "email", to: "billing@lakeside.example" });
    expect(noMail.statusCode).toBe(400);
    expect(noMail.json().message).toMatch(/Set up email first/);
    expect((await t.req("GET", `/invoices/${id}`)).json().state).toBe("draft");
    await t.req("PUT", "/email/settings", {
      host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
      fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24,
    });
    const before = inbox.length;
    const res = await t.req("POST", `/invoices/${id}/send`, { how: "email", to: "billing@lakeside.example" });
    expect(res.statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    const mail = inbox.at(-1)!;
    expect(mail.to).toBe("billing@lakeside.example");
    expect(mail.raw).toContain("Invoice INV-0001 from Healing Hands");
    expect(mail.raw).toContain("Chair massage, Monday 9 AM to 1 PM");
    expect(mail.raw).toContain("$320.00");
    expect(mail.raw).toContain("pay@healinghands.example");
    const inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv.emails[0].status).toBe("sent");
  });

  it("records part payments, shows what is still owed and overdue, and counts it in the reports", async () => {
    const t = await setup();
    // An invoice from 20 days ago on Net 15 terms is 5 days overdue.
    const id = (await t.req("POST", "/invoices", weekly(t.org, addDays(today(), -20)))).json().id;
    // Payments need a sent invoice.
    expect((await t.req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 100, method: "check" })).statusCode).toBe(409);
    await t.req("POST", `/invoices/${id}/send`, { how: "mark" });
    let list = (await t.req("GET", "/invoices")).json();
    expect(list.summary).toMatchObject({ openCents: 32000, overdueCents: 32000, overdueCount: 1 });
    expect(list.invoices[0]).toMatchObject({ status: "overdue", daysOverdue: 5 });

    expect((await t.req("POST", `/invoices/${id}/payments`, { paidDate: addDays(today(), 1), amountCents: 100, method: "check" })).statusCode).toBe(400); // future
    const tooMuch = await t.req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 32001, method: "check" });
    expect(tooMuch.json().message).toMatch(/more than the \$320\.00 still owed/);
    const pay = await t.req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 20000, method: "check", reference: "Check 5521" });
    expect(pay.statusCode).toBe(201);
    let inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ status: "overdue", paidCents: 20000, balanceCents: 12000 });
    expect(inv.payments[0]).toMatchObject({ method: "check", reference: "Check 5521", amountCents: 20000 });
    expect(JSON.stringify((await db.query("SELECT * FROM invoice_payments WHERE invoice_id = $1", [id])).rows)).not.toContain("5521");
    // With a payment it can't be changed or voided.
    expect((await t.req("PUT", `/invoices/${id}`, weekly(t.org))).statusCode).toBe(409);
    expect((await t.req("POST", `/invoices/${id}/void`)).statusCode).toBe(409);
    await t.req("POST", `/invoices/${id}/payments`, { paidDate: today(), amountCents: 12000, method: "zelle" });
    inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ status: "paid", balanceCents: 0 });
    list = (await t.req("GET", "/invoices")).json();
    expect(list.summary).toMatchObject({ openCents: 0, overdueCount: 0 });
    expect((await t.req("GET", "/invoices?show=paid")).json().invoices).toHaveLength(1);

    // Income on the invoice date; money in when paid, by method.
    const pl = await t.report("profit-loss");
    expect(pl.tables[0].rows.find((r: { cells: unknown[] }) => r.cells[0] === "Invoices").cells[1]).toBe(32000);
    expect(pl.summary[0]).toMatchObject({ label: "Income", cents: 32000 });
    const money = await t.report("money-in-out");
    const rows = Object.fromEntries(money.tables[0].rows.map((r: { cells: unknown[] }) => [r.cells[0], r.cells[1]]));
    expect(rows).toMatchObject({ Check: 20000, Zelle: 12000, Total: 32000 });
    // A payment removed as a mistake comes out of the totals and the balance.
    await t.req("DELETE", `/invoices/${id}/payments/${inv.payments[1].id}`);
    inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ status: "overdue", balanceCents: 12000 });
    expect(inv.payments[1].removed).toBe(true);
    const money2 = await t.report("money-in-out");
    expect(money2.summary[0].cents).toBe(20000);
  });

  it("charges sales tax on taxable lines and puts it in the sales tax report", async () => {
    const t = await setup();
    await db.query("UPDATE businesses SET tax_rate_bps = 825 WHERE id = $1", [t.businessId]);
    const body = weekly(t.org);
    body.lines.push({ description: "Massage oil", quantityHundredths: 200, unitCents: 1999, taxable: true });
    const id = (await t.req("POST", "/invoices", body)).json().id;
    const inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv).toMatchObject({ subtotalCents: 35998, taxCents: 330, totalCents: 36328 });
    // A draft is not income yet.
    expect((await t.report("profit-loss")).summary[0].cents).toBe(0);
    await t.req("POST", `/invoices/${id}/send`, { how: "mark" });
    const tax = await t.report("sales-tax");
    expect(tax.summary).toEqual([
      expect.objectContaining({ label: "Sales tax to pay", cents: 330 }),
      expect.objectContaining({ label: "Taxable sales", cents: 3998 }),
      expect.objectContaining({ label: "Non-taxable sales", cents: 32000 }),
    ]);
    const pl = await t.report("profit-loss");
    expect(pl.summary[0].cents).toBe(35998); // tax is not income
  });

  it("voids a sent invoice (taking the income back), deletes only drafts, edits and copies", async () => {
    const t = await setup();
    const a = (await t.req("POST", "/invoices", weekly(t.org))).json().id;
    // Edit a draft.
    const changed = weekly(t.org);
    changed.lines = [{ description: "Chair massage, Wednesday", quantityHundredths: 350, unitCents: 7500, taxable: false }];
    expect((await t.req("PUT", `/invoices/${a}`, changed)).statusCode).toBe(200);
    expect((await t.req("GET", `/invoices/${a}`)).json()).toMatchObject({ totalCents: 26250 });
    await t.req("POST", `/invoices/${a}/send`, { how: "mark" });
    expect((await t.req("DELETE", `/invoices/${a}`)).statusCode).toBe(409);
    expect((await t.report("profit-loss")).summary[0].cents).toBe(26250);
    expect((await t.req("POST", `/invoices/${a}/void`)).statusCode).toBe(200);
    expect((await t.req("GET", `/invoices/${a}`)).json()).toMatchObject({ status: "void", balanceCents: 0 });
    expect((await t.report("profit-loss")).summary[0].cents).toBe(0);
    expect((await t.req("POST", `/invoices/${a}/payments`, { paidDate: today(), amountCents: 100, method: "cash" })).statusCode).toBe(409);
    // Copy for next week: a new draft dated today with the same lines.
    const copy = await t.req("POST", `/invoices/${a}/copy`);
    expect(copy.statusCode).toBe(201);
    const c = (await t.req("GET", `/invoices/${copy.json().id}`)).json();
    expect(c).toMatchObject({ state: "draft", number: null, invoiceDate: today(), totalCents: 26250, billTo: changed.billTo, note: changed.note });
    expect(c.lines[0].description).toBe("Chair massage, Wednesday");
    expect((await t.req("DELETE", `/invoices/${c.id}`)).statusCode).toBe(200);
    expect((await t.req("GET", `/invoices/${c.id}`)).statusCode).toBe(404);
  });

  it("keeps each line's service and date, moves the dates forward on a copy, and refuses another business's service", async () => {
    const t = await setup();
    const serviceId = (await t.req("POST", "/services", { name: "Chair massage, per hour", durationMinutes: 60 })).json().id;
    const service = { id: serviceId, name: "Chair massage, per hour" };
    const lastWeek = addDays(today(), -7);
    const body = {
      ...weekly(t.org, lastWeek),
      lines: [
        { serviceDate: lastWeek, serviceId: service.id, description: service.name, quantityHundredths: 400, unitCents: 7500, taxable: false },
        { serviceDate: addDays(lastWeek, 2), serviceId: null, description: "Travel", quantityHundredths: 100, unitCents: 2000, taxable: false },
      ],
    };
    const id = (await t.req("POST", "/invoices", body)).json().id;
    const inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv.lines.map((l: { serviceDate: string; serviceId: string | null }) => [l.serviceDate, l.serviceId])).toEqual([
      [lastWeek, service.id],
      [addDays(lastWeek, 2), null],
    ]);
    // Next week's copy: same services, dates a week later.
    const copy = (await t.req("GET", `/invoices/${(await t.req("POST", `/invoices/${id}/copy`)).json().id}`)).json();
    expect(copy.lines.map((l: { serviceDate: string }) => l.serviceDate)).toEqual([today(), addDays(today(), 2)]);
    expect(copy.lines[0].serviceId).toBe(service.id);
    // A service from another business is refused.
    const other = await setup();
    const foreign = { id: (await other.req("POST", "/services", { name: "Other massage", durationMinutes: 60 })).json().id };
    const bad = await t.req("POST", "/invoices", { ...body, lines: [{ ...body.lines[0], serviceId: foreign.id }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toMatch(/services was not found/);
    // A bad date is refused.
    expect((await t.req("POST", "/invoices", { ...body, lines: [{ ...body.lines[0], serviceDate: "12/7/2026" }] })).statusCode).toBe(400);
  });

  it("keeps private notes on each line: encrypted, copied, and never in the email", async () => {
    const t = await setup();
    await t.req("PUT", "/email/settings", {
      host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
      fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24,
    });
    const body = weekly(t.org);
    body.lines = body.lines.map((l, i) => ({ ...l, privateNote: i === 0 ? "Pay Dana Whitfield 2 hrs, Lee Ortega 2 hrs" : "" }));
    const id = (await t.req("POST", "/invoices", body)).json().id;
    const inv = (await t.req("GET", `/invoices/${id}`)).json();
    expect(inv.lines.map((l: { privateNote: string }) => l.privateNote)).toEqual(["Pay Dana Whitfield 2 hrs, Lee Ortega 2 hrs", ""]);
    expect(JSON.stringify((await db.query("SELECT * FROM invoice_lines WHERE invoice_id = $1", [id])).rows)).not.toContain("Whitfield");
    const before = inbox.length;
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "email", to: "billing@lakeside.example" })).statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    expect(inbox.at(-1)!.raw).toContain("Chair massage");
    expect(inbox.at(-1)!.raw).not.toContain("Whitfield");
    const copy = (await t.req("GET", `/invoices/${(await t.req("POST", `/invoices/${id}/copy`)).json().id}`)).json();
    expect(copy.lines[0].privateNote).toBe("Pay Dana Whitfield 2 hrs, Lee Ortega 2 hrs");
    const tooLong = await t.req("POST", "/invoices", { ...body, lines: [{ ...body.lines[0], privateNote: "x".repeat(1001) }] });
    expect(tooLong.statusCode).toBe(400);
  });

  it("makes a PDF of the invoice to download, and attaches it to the email", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/invoices", weekly(t.org))).json().id;
    const draft = await t.req("GET", `/invoices/${id}/pdf`);
    expect(draft.statusCode).toBe(200);
    expect(draft.headers["content-type"]).toBe("application/pdf");
    expect(draft.headers["content-disposition"]).toBe('attachment; filename="Draft-invoice.pdf"');
    expect(draft.rawPayload.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    await t.req("PUT", "/email/settings", {
      host: "127.0.0.1", port, secure: false, user: "owner@example.com", password: "app-password",
      fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24,
    });
    const before = inbox.length;
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "email", to: "billing@lakeside.example" })).statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    const raw = inbox.at(-1)!.raw;
    expect(raw).toMatch(/Content-Type: application\/pdf; name=INV-0001\.pdf/);
    expect(raw).toContain("The invoice is attached as a PDF (INV-0001.pdf).");
    const sent = await t.req("GET", `/invoices/${id}/pdf`);
    expect(sent.headers["content-disposition"]).toBe('attachment; filename="INV-0001.pdf"');
    // Only people who can see invoices can get the PDF.
    const staff = await t.member("staff");
    expect((await t.req("GET", `/invoices/${id}/pdf`, undefined, staff)).statusCode).toBe(403);
  });

  it("keeps PDF text to characters the PDF fonts have", () => {
    expect(pdfSafe("PO 4471 — thank you! ✨")).toBe("PO 4471 — thank you!");
    expect(pdfSafe("Café “Zoë” 9–11 · €20")).toBe("Café “Zoë” 9–11 · €20");
    expect(pdfSafe("Line one 👍\nLine two")).toBe("Line one\nLine two");
    expect(pdfSafe("东京")).toBe("??");
  });

  it("checks the lines and the client", async () => {
    const t = await setup();
    const empty = await t.req("POST", "/invoices", { ...weekly(t.org), lines: [] });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().message).toBe("Add at least one line.");
    const other = await setup();
    expect((await t.req("POST", "/invoices", weekly(other.org))).statusCode).toBe(404); // another business's client
    const zero = (await t.req("POST", "/invoices", { ...weekly(t.org), lines: [{ description: "Free visit", quantityHundredths: 100, unitCents: 0, taxable: false }] })).json().id;
    expect((await t.req("POST", `/invoices/${zero}/send`, { how: "mark" })).json().message).toMatch(/\$0\.00/);
  });

  it("is only for roles that see client details and money, and each person sees only their clients' invoices", async () => {
    const t = await setup();
    const id = (await t.req("POST", "/invoices", weekly(t.org))).json().id;
    const bookkeeper = await t.member("bookkeeper"); // money, but no client details
    const staff = await t.member("staff"); // client details, but no money
    const admin = await t.member("admin"); // can read money, not change it
    for (const c of [bookkeeper, staff]) {
      expect((await t.req("GET", "/invoices", undefined, c)).statusCode).toBe(403);
      expect((await t.req("POST", "/invoices", weekly(t.org), c)).statusCode).toBe(403);
    }
    // The admin is not this client's provider, so the invoice is not there for them.
    expect((await t.req("GET", "/invoices", undefined, admin)).json().invoices).toHaveLength(0);
    expect((await t.req("GET", `/invoices/${id}`, undefined, admin)).statusCode).toBe(404);
    await db.query("UPDATE clients SET share_all = true WHERE id = $1", [t.org]);
    expect((await t.req("GET", "/invoices?show=all", undefined, admin)).json().invoices).toHaveLength(1);
    expect((await t.req("POST", `/invoices/${id}/send`, { how: "mark" }, admin)).statusCode).toBe(403);
    // Reads and changes are audited, with ids only.
    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'invoice%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["invoice.create", "invoice.list"]));
    expect(JSON.stringify(audit)).not.toContain("Lakeside");
  });
});
