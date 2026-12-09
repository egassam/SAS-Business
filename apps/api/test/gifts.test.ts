import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { giftLongDate } from "@sas/core";
import { sendDueGifts } from "../src/gifts.js";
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
    onAuth: (_a, _s, cb) => cb(null, { user: "t" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  port = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((r) => smtp.close(r));
  await app.close();
  await db.end();
});

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Healing Hands", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  await req("PUT", "/email/settings", { host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Healing Hands", fromAddress: "owner@example.com", contactPhone: "(555) 010-0000", remindersEnabled: false, reminderHours: 24 });
  const massage = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  return { businessId, base, req, massage };
}

const giftLine = (cents: number, gift: Record<string, unknown>) => ({
  kind: "gift", name: "Gift certificate", unitCents: cents, quantity: 1, taxable: true,
  gift: { recipientName: "Avery Stone", fromName: "Jamie Rivera", message: "Happy birthday! Relax and enjoy.", design: "floral", ...gift },
});
const service = (serviceId: string, cents: number) => ({ kind: "service", name: "60-minute massage", unitCents: cents, quantity: 1, taxable: false, serviceId });

async function sellGift(t: Awaited<ReturnType<typeof setup>>, cents: number, gift: Record<string, unknown> = { deliver: "print" }, method = "cash") {
  const res = await t.req("POST", "/sales", { lines: [giftLine(cents, gift)], payments: [{ method, amountCents: cents }] });
  expect(res.statusCode).toBe(201);
  const id = res.json().giftIds[0] as string;
  const full = (await t.req("GET", `/gift-certificates/${id}`)).json();
  return { saleId: res.json().id as string, id, code: full.code as string, full };
}

describe("gift certificates", () => {
  it("sells a customized certificate: money in, recorded as owed, not earned; untaxed", async () => {
    const t = await setup();
    await t.req("PUT", "/pos/settings", { taxRateBps: 825, venmoUsername: "", cashtag: "" });
    const g = await sellGift(t, 10000);
    expect(g.code).toMatch(/^GFT-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(g.full).toMatchObject({ initialCents: 10000, balanceCents: 10000, recipientName: "Avery Stone", fromName: "Jamie Rivera", design: "floral", deliverMethod: "print" });
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json();
    expect(s.summary).toMatchObject({ netCents: 10000, totalCents: 10000, taxCents: 0, giftSoldCents: 10000, giftUsedCents: 0, giftOutstandingCents: 10000 });
    // The code is not stored in plain text.
    const raw = JSON.stringify((await db.query("SELECT * FROM gift_certificates WHERE id = $1", [g.id])).rows);
    expect(raw).not.toContain(g.code);
    expect(raw).not.toContain("Avery");
  });

  it("pays for a massage, in part, leaving the rest on the certificate", async () => {
    const t = await setup();
    const g = await sellGift(t, 10000);
    const typed = g.code.toLowerCase().replace(/-/g, " ");
    const look = (await t.req("GET", `/gift-certificates/lookup?code=${encodeURIComponent(typed)}`)).json();
    expect(look).toMatchObject({ balanceCents: 10000, recipientName: "Avery Stone" });
    const visit = await t.req("POST", "/sales", { lines: [service(t.massage, 9000)], tipCents: 1500, payments: [{ method: "gift", amountCents: 10000, giftCode: typed }, { method: "cash", amountCents: 500 }] });
    expect(visit.statusCode).toBe(201);
    expect((await t.req("GET", `/gift-certificates/${g.id}`)).json().balanceCents).toBe(0);
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary;
    expect(s).toMatchObject({ netCents: 10000 + 500, giftUsedCents: 10000, giftOutstandingCents: 0 });
    expect(s.byMethod.gift).toBe(10000);
    const receipt = (await t.req("GET", `/sales/${visit.json().id}`)).json();
    expect(receipt.payments[0]).toMatchObject({ method: "gift", giftLast4: g.code.slice(-4) });
  });

  it("refuses more than the balance, unknown codes, void certificates, and buying a certificate with one", async () => {
    const t = await setup();
    const g = await sellGift(t, 5000);
    const over = await t.req("POST", "/sales", { lines: [service(t.massage, 9000)], payments: [{ method: "gift", amountCents: 9000, giftCode: g.code }] });
    expect(over.json().message).toBe("That gift certificate has $50.00 left.");
    const unknown = await t.req("POST", "/sales", { lines: [service(t.massage, 100)], payments: [{ method: "gift", amountCents: 100, giftCode: "GFT-2222-3333-4444" }] });
    expect(unknown.json().error).toBe("gift_not_found");
    const giftForGift = await t.req("POST", "/sales", { lines: [giftLine(2000, { deliver: "print" })], payments: [{ method: "gift", amountCents: 2000, giftCode: g.code }] });
    expect(giftForGift.json().message).toMatch(/cannot be used to buy another/);
    expect((await t.req("GET", `/gift-certificates/${g.id}`)).json().balanceCents).toBe(5000);
    expect((await t.req("POST", `/gift-certificates/${g.id}/void`, { method: "cash", amountCents: 5000 })).statusCode).toBe(200);
    const after = await t.req("POST", "/sales", { lines: [service(t.massage, 100)], payments: [{ method: "gift", amountCents: 100, giftCode: g.code }] });
    expect(after.json().error).toBe("gift_void");
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary;
    expect(s).toMatchObject({ giftOutstandingCents: 0, netCents: 0 });
  });

  it("refunding a visit paid by gift certificate puts the amount back on it", async () => {
    const t = await setup();
    const g = await sellGift(t, 10000);
    const visit = (await t.req("POST", "/sales", { lines: [service(t.massage, 9000)], payments: [{ method: "gift", amountCents: 9000, giftCode: g.code }] })).json().id;
    expect((await t.req("POST", `/sales/${visit}/refund`, { method: "gift", amountCents: 9000 })).statusCode).toBe(201);
    expect((await t.req("GET", `/gift-certificates/${g.id}`)).json().balanceCents).toBe(10000);
    expect((await t.req("POST", `/sales/${visit}/refund`, { method: "gift", amountCents: 1 })).statusCode).toBe(400);
  });

  it("emails right away, or at the chosen date and time, with the code and message", async () => {
    const t = await setup();
    const before = inbox.length;
    const now = await sellGift(t, 7500, { deliver: "email", recipientEmail: "avery@example.com" });
    expect(inbox.length).toBe(before + 1);
    const mail = inbox.at(-1)!;
    expect(mail.to).toBe("avery@example.com");
    expect(mail.raw).toContain(now.code);
    expect(mail.raw).toContain("Happy birthday! Relax and enjoy.");
    expect(mail.raw).toContain("$75.00");

    const when = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const later = await sellGift(t, 5000, { deliver: "email", recipientEmail: "avery@example.com", deliverAt: when });
    expect(inbox.length).toBe(before + 1); // not yet
    expect(await sendDueGifts(db, crypto, Date.now())).toEqual({ sent: 0, failed: 0 });
    expect(await sendDueGifts(db, crypto, Date.parse(when) + 60_000)).toEqual({ sent: 1, failed: 0 });
    expect(inbox.at(-1)!.raw).toContain(later.code);
    expect(await sendDueGifts(db, crypto, Date.parse(when) + 120_000)).toEqual({ sent: 0, failed: 0 }); // only once
    expect((await t.req("GET", `/gift-certificates/${later.id}`)).json().deliveredAt).not.toBeNull();
  });

  it("is emailed once when two sends start together (two app copies, or the sale and the job)", async () => {
    const t = await setup();
    const when = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const g = await sellGift(t, 4000, { deliver: "email", recipientEmail: "twice@example.com", deliverAt: when });
    const due = Date.parse(when) + 60_000;
    const copies = () => inbox.filter((m) => m.raw.includes(g.code)).length;
    await Promise.all([sendDueGifts(db, crypto, due), sendDueGifts(db, crypto, due), sendDueGifts(db, crypto, due)]);
    expect(copies()).toBe(1);
    await sendDueGifts(db, crypto, due + 60_000);
    expect(copies()).toBe(1);
    // A staff re-send still works once it's delivered.
    expect((await t.req("POST", `/gift-certificates/${g.id}/send`)).statusCode).toBe(200);
    expect(copies()).toBe(2);
  });

  it("tries again when a send was stopped part way (server restart)", async () => {
    const t = await setup();
    const when = new Date(Date.now() + 6 * 86_400_000).toISOString();
    const g = await sellGift(t, 3000, { deliver: "email", recipientEmail: "restart@example.com", deliverAt: when });
    const log = (await db.query("INSERT INTO email_log (business_id, kind, gift_id, status, attempts) VALUES ($1,'gift',$2,'sending',1) RETURNING id", [t.businessId, g.id])).rows[0].id;
    const copies = () => inbox.filter((m) => m.raw.includes(g.code)).length;
    await sendDueGifts(db, crypto, Date.parse(when) + 60_000); // still under way: left alone
    expect(copies()).toBe(0);
    await db.query("UPDATE email_log SET created_at = now() - interval '11 minutes' WHERE id = $1", [log]);
    await sendDueGifts(db, crypto, Date.parse(when) + 120_000); // stopped 11 minutes ago: counted as failed, sent again
    expect(copies()).toBe(1);
  });

  it("can be re-sent to a new address, and lists every certificate with the total owed", async () => {
    const t = await setup();
    const g = await sellGift(t, 2500);
    expect((await t.req("POST", `/gift-certificates/${g.id}/send`, { email: "new@example.com" })).statusCode).toBe(200);
    expect(inbox.at(-1)!.to).toBe("new@example.com");
    await sellGift(t, 4000);
    const list = (await t.req("GET", "/gift-certificates")).json();
    expect(list.outstandingCents).toBe(6500);
    expect(list.giftCertificates[0].code).toMatch(/^…[2-9A-Z]{4}$/); // the list never shows whole codes
  });

  it("needs an email address to email it, and no discounts", async () => {
    const t = await setup();
    const noEmail = await t.req("POST", "/sales", { lines: [giftLine(5000, { deliver: "email" })], payments: [{ method: "cash", amountCents: 5000 }] });
    expect(noEmail.json().message).toMatch(/recipient's email/);
    const disc = await t.req("POST", "/sales", { lines: [{ ...giftLine(5000, { deliver: "print" }), discountCents: 500 }], payments: [{ method: "cash", amountCents: 4500 }] });
    expect(disc.json().message).toMatch(/cannot be discounted/);
  });

  it("keeps the design, the words at the top and Good for; makes a PDF; and emails the PDF too", async () => {
    const t = await setup();
    const g = await sellGift(t, 10000, { deliver: "print", design: "holiday", headline: "Happy Holidays", goodFor: "a 60-minute massage" });
    expect(g.full).toMatchObject({ design: "holiday", headline: "Happy Holidays", goodFor: "a 60-minute massage" });
    // Stored encrypted, like the message.
    const row = (await db.query("SELECT headline_enc, good_for_enc FROM gift_certificates WHERE id = $1", [g.id])).rows[0];
    expect(row.headline_enc).not.toContain("Holidays");
    expect(crypto.decrypt(row.good_for_enc)).toBe("a 60-minute massage");
    // The list shows neither.
    const listed = (await t.req("GET", "/gift-certificates")).json().giftCertificates[0];
    expect(listed.headline).toBe("");

    const pdf = await t.req("GET", `/gift-certificates/${g.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.headers["content-disposition"]).toContain(g.code.slice(-4));
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE action = 'gift.pdf' AND resource_id = $1", [g.id])).rows;
    expect(audit).toHaveLength(1);

    // Every design makes a PDF, including the business's own colors.
    for (const design of ["classic", "calm", "floral", "celebrate", "winter", "festive", "hearts", "relax", "brand"]) {
      const d = await sellGift(t, 2000, { deliver: "print", design });
      expect((await t.req("GET", `/gift-certificates/${d.id}/pdf`)).statusCode).toBe(200);
    }

    const before = inbox.length;
    expect((await t.req("POST", `/gift-certificates/${g.id}/send`, { email: "avery@example.com" })).statusCode).toBe(200);
    expect(inbox.length).toBe(before + 1);
    const raw = inbox.at(-1)!.raw;
    expect(raw).toContain("application/pdf");
    expect(raw).toContain("Happy Holidays");

    const long = await t.req("POST", "/sales", { lines: [giftLine(5000, { deliver: "print", headline: "x".repeat(41) })], payments: [{ method: "cash", amountCents: 5000 }] });
    expect(long.statusCode).toBe(400);
    const badDesign = await t.req("POST", "/sales", { lines: [giftLine(5000, { deliver: "print", design: "neon" })], payments: [{ method: "cash", amountCents: 5000 }] });
    expect(badDesign.statusCode).toBe(400);
  });

  it("expires by the business's state: Kansas 5 years, New York 9, California never; none until a state is chosen", async () => {
    const t = await setup();
    const before = await sellGift(t, 4000);
    expect(before.full).toMatchObject({ expiresOn: null, expired: false });
    expect((await t.req("GET", "/gift-expiry")).json()).toMatchObject({ state: null, expireYears: null });

    expect((await t.req("PUT", "/state", { state: "ZZ" })).statusCode).toBe(400);
    expect((await t.req("PUT", "/state", { state: "KS" })).json()).toMatchObject({ state: "KS", giftLaw: { years: 5 } });
    expect((await t.req("GET", "")).json().state).toBe("KS");
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'business.state_update' AND business_id = $1", [t.businessId])).rowCount).toBe(1);

    const g = await sellGift(t, 10000);
    const d = today();
    const plus = (n: number) => `${+d.slice(0, 4) + n}${d.slice(4)}`.replace(/-02-29$/, "-03-01");
    expect(g.full.expiresOn).toBe(plus(5));
    // One sold before keeps "does not expire", as printed on it.
    expect((await t.req("GET", `/gift-certificates/${before.id}`)).json().expiresOn).toBeNull();
    const sent = inbox.length;
    expect((await t.req("POST", `/gift-certificates/${g.id}/send`, { email: "avery@example.com" })).statusCode).toBe(200);
    expect(inbox.length).toBe(sent + 1);
    expect(inbox.at(-1)!.raw.replace(/=\r?\n/g, "")).toContain(`Expires ${giftLongDate(g.full.expiresOn)}.`);

    await t.req("PUT", "/state", { state: "NY" });
    expect((await sellGift(t, 2000)).full.expiresOn).toBe(plus(9));
    await t.req("PUT", "/state", { state: "CA" });
    expect((await sellGift(t, 2000)).full.expiresOn).toBeNull();
    expect((await t.req("GET", "/gift-expiry")).json()).toMatchObject({ state: "CA", expireYears: null });

    // Use part of it, then let it pass its last day.
    await t.req("POST", "/sales", { lines: [service(t.massage, 3000)], payments: [{ method: "gift", amountCents: 3000, giftCode: g.code }] });
    const yesterday = new Date(Date.parse(`${d}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    await db.query("UPDATE gift_certificates SET expires_on = $2 WHERE id = $1", [g.id, yesterday]);
    const look = (await t.req("GET", `/gift-certificates/lookup?code=${g.code}`)).json();
    expect(look).toMatchObject({ expired: true, balanceCents: 0, expiresOn: yesterday });
    const use = await t.req("POST", "/sales", { lines: [service(t.massage, 1000)], payments: [{ method: "gift", amountCents: 1000, giftCode: g.code }] });
    expect(use.json().error).toBe("gift_expired");
    expect((await t.req("POST", `/gift-certificates/${g.id}/void`, { method: "cash", amountCents: 0 })).statusCode).toBe(409);
    expect((await t.req("GET", `/gift-certificates/${g.id}`)).json()).toMatchObject({ expired: true, balanceCents: 0, expiredCents: 7000 });
    // No longer owed: 4000 + 2000 + 2000 still are.
    expect((await t.req("GET", "/gift-certificates")).json().outstandingCents).toBe(8000);
  });

  it("lets the owner choose: the state's suggestion, never, or 5 to 10 years; warns when it doesn't match the state", async () => {
    const t = await setup();
    await t.req("PUT", "/state", { state: "KS" });
    expect((await t.req("GET", "/gift-expiry")).json()).toMatchObject({ choice: null, expireYears: 5, stateYears: 5, warning: null });
    expect((await t.req("PUT", "/gift-expiry", { choice: 3 })).statusCode).toBe(400);
    expect((await t.req("PUT", "/gift-expiry", { choice: 7 })).json()).toMatchObject({ choice: 7, expireYears: 7, warning: null });
    const d = today();
    expect((await sellGift(t, 2000)).full.expiresOn).toBe(`${+d.slice(0, 4) + 7}${d.slice(4)}`.replace(/-02-29$/, "-03-01"));
    expect((await t.req("PUT", "/gift-expiry", { choice: 0 })).json()).toMatchObject({ choice: 0, expireYears: null });
    expect((await sellGift(t, 2000)).full.expiresOn).toBeNull();
    // Expiring in a state whose rule is never: allowed, with a warning; the owner's choice wins.
    await t.req("PUT", "/state", { state: "CA" });
    const ca = (await t.req("PUT", "/gift-expiry", { choice: 5 })).json();
    expect(ca).toMatchObject({ expireYears: 5, stateYears: null });
    expect(ca.warning).toMatch(/your responsibility/);
    expect((await sellGift(t, 2000)).full.expiresOn).not.toBeNull();
    // Back to the state's suggestion.
    expect((await t.req("PUT", "/gift-expiry", { choice: null })).json()).toMatchObject({ choice: null, expireYears: null });
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'gift.expiry_setting' AND business_id = $1", [t.businessId])).rowCount).toBe(4);
  });

  it("counts gift certificate money once: when sold (cash basis), or when used or expired (accrual)", async () => {
    const t = await setup();
    const pl = async () => {
      const doc = (await t.req("GET", `/reports/profit-loss?from=${+today().slice(0, 4) - 1}-01-01&to=${today()}`)).json();
      const rows = doc.tables.find((x: { caption: string }) => x.caption === "Income").rows as Array<{ cells: [string, number] }>;
      const cell = (label: string) => rows.find((r) => r.cells[0] === label)?.cells[1] ?? 0;
      return { total: cell("Total income"), sold: cell("Gift certificates sold"), unused: cell("Expired gift certificates (unused balance)"), usedAfter: cell("Paid with gift certificates already counted"), back: cell("Gift certificate money paid back"), services: cell("Services") };
    };
    const g = await sellGift(t, 10000);
    await t.req("POST", "/sales", { lines: [service(t.massage, 3000)], payments: [{ method: "gift", amountCents: 3000, giftCode: g.code }] });

    // Accrual (the default): only the visit is income so far.
    expect(await pl()).toMatchObject({ total: 3000, sold: 0, usedAfter: 0 });
    expect((await t.req("PUT", "/accounting-basis", { basis: "bogus" })).statusCode).toBe(400);
    expect((await t.req("PUT", "/accounting-basis", { basis: "cash" })).json()).toEqual({ accountingBasis: "cash" });
    expect((await t.req("GET", "")).json().accountingBasis).toBe("cash");
    // Cash: the $100 counted when sold; the visit paid with it isn't counted again.
    expect(await pl()).toMatchObject({ total: 10000, sold: 10000, usedAfter: -3000, services: 3000 });
    // Voided with $20 handed back: that comes off income.
    await t.req("POST", `/gift-certificates/${g.id}/void`, { method: "cash", amountCents: 2000 });
    expect(await pl()).toMatchObject({ total: 8000, back: -2000 });

    // Accrual: owed until used or expired. One that never expires stays owed; one used in part then expired counts what was left.
    await t.req("PUT", "/accounting-basis", { basis: "accrual" });
    const never = await sellGift(t, 4000);
    expect(never.full.expiresOn).toBeNull();
    await t.req("PUT", "/state", { state: "KS" });
    const old = await sellGift(t, 5000);
    const used = (await t.req("POST", "/sales", { lines: [service(t.massage, 1000)], payments: [{ method: "gift", amountCents: 1000, giftCode: old.code }] })).json().id;
    // Its use was two days ago and its last day yesterday.
    const day = (n: number) => new Date(Date.parse(`${today()}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    await db.query("UPDATE gift_certificates SET expires_on = $2 WHERE id = $1", [old.id, day(1)]);
    await db.query("UPDATE gift_redemptions SET redeemed_date = $2 WHERE sale_id = $1", [used, day(2)]);
    await db.query("UPDATE sales SET sale_date = $2 WHERE id = $1", [used, day(2)]);
    const r = await pl();
    expect(r).toMatchObject({ unused: 4000, usedAfter: 0, services: 4000 });
    // Visits 4000, the expired one's 4000 left, and the voided one's 5000 kept (100 − 20 back − 30 used).
    expect(r.total).toBe(4000 + 4000 + 5000);
  });
});
