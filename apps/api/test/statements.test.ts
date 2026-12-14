import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMPTY_HEALTH_HISTORY } from "@sas/core";
import type { Db } from "../src/db.js";
import { H, lastPortalCode, setupApp, signUp } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
beforeAll(async () => {
  ({ app, db } = await setupApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

let n = 0;
async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ownerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).json().user.id as string;
  const remoteAddress = `10.9.0.${++n}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `/api/businesses/${businessId}${url}`, remoteAddress, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const slug = `st-${n}-${Date.now() % 100000}`;
  expect((await req("PUT", "/booking/settings", { enabled: false, slug, daysAhead: 30, noticeHours: 0, bufferMinutes: 0, portalEnabled: true })).statusCode).toBe(200);
  await req("PUT", "/pos/settings", { taxRateBps: 0, venmoUsername: "", cashtag: "", noShowFeeCents: 0 });
  const email = `rivera.st${n}.${Date.now()}@example.com`;
  const jamie = (await req("POST", "/clients", { name: "Jamie Rivera", email })).json().id as string;
  const riley = (await req("POST", "/clients", { name: "Riley Rivera", email })).json().id as string;
  const other = (await req("POST", "/clients", { name: "Sam Lee", email: `sam.st${n}.${Date.now()}@example.com` })).json().id as string;
  const pub = (url: string, c?: string) => app.inject({ method: "GET", url: `/api/portal/${slug}${url}`, remoteAddress, headers: c ? { cookie: c } : {} });
  const signIn = async () => {
    await app.inject({ method: "POST", url: `/api/portal/${slug}/code`, remoteAddress, headers: H, payload: { email } });
    const res = await app.inject({ method: "POST", url: `/api/portal/${slug}/login`, remoteAddress, headers: H, payload: { email, code: lastPortalCode(email) } });
    expect(res.statusCode, res.body).toBe(200);
    return `sas_portal=${res.cookies.find((x) => x.name === "sas_portal")!.value}`;
  };
  return { businessId, ownerId, req, jamie, riley, other, pub, signIn, slug };
}

describe("statements for insurance in the client portal", () => {
  it("lists services only, what was paid after discounts and refunds, with the provider, tax ID, NPI and date of birth; per person; as a PDF", async () => {
    const t = await setup();
    // The owner's details for statements.
    const settings = (await t.req("GET", "/statement-settings")).json();
    expect(settings.providers).toHaveLength(1);
    expect((await t.req("PUT", "/statement-settings", { taxId: "12-3456789", npi: "123", address: "", providers: [] })).json().message).toBe("An NPI is 10 digits.");
    expect(
      (await t.req("PUT", "/statement-settings", { taxId: "12-3456789", npi: "1234567890", address: "100 Main St\nManhattan, KS 66502", providers: [{ userId: t.ownerId, license: "LMT 4455 (Kansas)", npi: "9876543210" }] })).statusCode,
    ).toBe(200);
    expect(JSON.stringify((await db.query("SELECT statement_tax_id_enc FROM businesses WHERE id = $1", [t.businessId])).rows)).not.toContain("12-3456789");

    // A visit with a massage, oil and a tip; 10% off the order; later $10 refunded.
    const d1 = plusDays(today(), -20);
    const appt = (await t.req("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.jamie, date: d1, startMinute: 600, durationMinutes: 60, recurrence: null, allowOutsideHours: true })).json().id;
    const sale = await t.req("POST", "/sales", {
      clientId: t.jamie, appointmentId: appt, visitDate: d1,
      lines: [
        { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false },
        { kind: "product", name: "Massage oil", unitCents: 1000, quantity: 1, taxable: false },
      ],
      orderDiscountCents: 1000, tipCents: 1500,
      payments: [{ method: "cash", amountCents: 10500 }],
    });
    expect(sale.statusCode, sale.body).toBe(201);
    expect((await t.req("POST", `/sales/${sale.json().id}/refund`, { method: "cash", amountCents: 1000 })).statusCode).toBe(201);
    // A product-only sale: not on the statement.
    await t.req("POST", "/sales", { clientId: t.jamie, lines: [{ kind: "product", name: "Massage oil", unitCents: 1000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 1000 }] });
    // Riley's visit, and another client's: never on Jamie's statement.
    await t.req("POST", "/sales", { clientId: t.riley, lines: [{ kind: "service", name: "30-minute massage", unitCents: 5000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 5000 }] });
    await t.req("POST", "/sales", { clientId: t.other, lines: [{ kind: "service", name: "90-minute massage", unitCents: 13000, quantity: 1, taxable: false }], payments: [{ method: "cash", amountCents: 13000 }] });
    // A paid invoice for Jamie.
    const inv = (await t.req("POST", "/invoices", { clientId: t.jamie, invoiceDate: today(), termsDays: 15, lines: [{ description: "Chair massage", quantityHundredths: 100, unitCents: 4000 }] })).json().id;
    await t.req("POST", `/invoices/${inv}/send`, { how: "mark" });
    expect((await t.req("POST", `/invoices/${inv}/payments`, { paidDate: today(), amountCents: 4000, method: "check" })).statusCode).toBe(201);
    const c = await t.signIn();
    const from = plusDays(today(), -30);
    expect((await t.pub(`/statement?clientId=${t.jamie}&from=${from}&to=${today()}`)).statusCode).toBe(401);
    const st = (await t.pub(`/statement?clientId=${t.jamie}&from=${from}&to=${today()}`, c)).json();
    expect(st.business).toMatchObject({ name: "BCS Wellness", taxId: "12-3456789", npi: "1234567890", address: "100 Main St\nManhattan, KS 66502" });
    expect(st.client.name).toBe("Jamie Rivera");
    // Massage $90 less its share of the $10 order discount ($9) = $81, less its share of the $10 refund
    // (81 of the 90 paid before the tip: $9) = $72. Then the invoice.
    expect(st.lines).toEqual([
      { date: d1, service: "60-minute massage", provider: expect.any(String), providerLicense: "LMT 4455 (Kansas)", providerNpi: "9876543210", amountCents: 7200, note: "$9.00 refunded" },
      { date: today(), service: "Chair massage", provider: "", providerLicense: "", providerNpi: "", amountCents: 4000, note: "Paid on an invoice" },
    ]);
    expect(st.totalCents).toBe(11200);
    // Riley's statement is separate; someone else's client can't be asked for.
    expect((await t.pub(`/statement?clientId=${t.riley}&from=${from}&to=${today()}`, c)).json().lines.map((l: { service: string }) => l.service)).toEqual(["30-minute massage"]);
    expect((await t.pub(`/statement?clientId=${t.other}&from=${from}&to=${today()}`, c)).statusCode).toBe(404);
    // Dates that don't make sense.
    expect((await t.pub(`/statement?clientId=${t.jamie}&from=${today()}&to=${from}`, c)).json().message).toBe("The first date must be on or before the last date.");
    expect((await t.pub(`/statement?clientId=${t.jamie}&from=2020-01-01&to=${today()}`, c)).json().message).toBe("Choose up to 3 years at a time.");
    // A narrower range leaves the older visit off.
    expect((await t.pub(`/statement?clientId=${t.jamie}&from=${plusDays(today(), -5)}&to=${today()}`, c)).json().totalCents).toBe(4000);

    const pdf = await t.pub(`/statement/pdf?clientId=${t.jamie}&from=${from}&to=${today()}`, c);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.headers["cache-control"]).toBe("no-store");
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    // The PDF link opened in a browser without the client's sign-in (shared, or the session ended) goes to the
    // portal's sign-in page, not raw error text; the app's own requests still get the plain error.
    const shared = await app.inject({ method: "GET", url: `/api/portal/${t.slug}/statement/pdf?clientId=${t.jamie}&from=${from}&to=${today()}`, headers: { accept: "text/html,application/xhtml+xml" } });
    expect(shared.statusCode).toBe(303);
    expect(shared.headers.location).toBe(`/portal/${t.slug}`);
    const fromApp = await app.inject({ method: "GET", url: `/api/portal/${t.slug}/statement/pdf?clientId=${t.jamie}&from=${from}&to=${today()}`, headers: { "x-sas-request": "1" } });
    expect(fromApp.statusCode).toBe(401);

    const audit = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'portal.statement%'", [t.businessId])).rows;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["portal.statement_view", "portal.statement_download"]));
    expect(JSON.stringify(audit)).not.toMatch(/Jamie|massage|LMT/i);
  });

  it("shows the date of birth from the latest health history", async () => {
    const t = await setup();
    const { token } = (await t.req("POST", `/clients/${t.jamie}/intake/requests`, { kinds: ["health_history"], mode: "link" })).json();
    const ok = await app.inject({
      method: "POST", url: "/api/intake/submit", headers: H,
      payload: { token, healthHistory: { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1985-04-12", emergencyName: "Sam", emergencyPhone: "555-010-0199", hadMassageBefore: true }, signature: { name: "Jamie Rivera", signer: "client", relationship: "" } },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const c = await t.signIn();
    const st = (await t.pub(`/statement?clientId=${t.jamie}&from=${plusDays(today(), -30)}&to=${today()}`, c)).json();
    expect(st.client).toEqual({ name: "Jamie Rivera", dateOfBirth: "1985-04-12" });
    expect(st.lines).toEqual([]);
    expect(st.totalCents).toBe(0);
  });
});
