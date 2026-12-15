import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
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

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());

async function setup() {
  const { cookie } = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Studio", templateId: "salon", timezone: "America/Chicago" } })).json().id;
  const base = `/api/businesses/${businessId}`;
  const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, c = cookie) =>
    app.inject({ method, url: `${base}${url}`, headers: method === "GET" ? { cookie: c } : { ...H, cookie: c }, ...(payload ? { payload } : {}) });
  const clientId = (await req("POST", "/clients", { name: "Jamie Rivera" })).json().id;
  const massage = (await req("POST", "/services", { name: "60-minute massage", durationMinutes: 60 })).json().id;
  const facial = (await req("POST", "/services", { name: "Facial", durationMinutes: 45 })).json().id;
  const tenPack = (await req("POST", "/package-types", { name: "10-pack (60-minute massage)", sessions: 10, priceCents: 80000, serviceIds: [massage] })).json().id;
  const threePack = (await req("POST", "/package-types", { name: "3-pack", sessions: 3, priceCents: 10000 })).json().id;
  return { businessId, base, req, clientId, massage, facial, tenPack, threePack, cookie };
}

const serviceLine = (serviceId: string, unitCents: number) => ({ kind: "service", name: "60-minute massage", unitCents, quantity: 1, taxable: false, serviceId });
const packageLine = (packageTypeId: string, name: string, unitCents: number) => ({ kind: "package", name, unitCents, quantity: 1, taxable: true, packageTypeId });

describe("packages", () => {
  it("selling a package is money in but a liability, not earned revenue", async () => {
    const t = await setup();
    const sale = await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "venmo", amountCents: 80000 }] });
    expect(sale.statusCode).toBe(201);
    expect(sale.json().taxCents).toBe(0); // never taxed
    const pk = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages;
    expect(pk).toEqual([expect.objectContaining({ name: "10-pack", sessionsTotal: 10, sessionsLeft: 10, valueLeftCents: 80000, nextSessionCents: 8000, source: "sale" })]);
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary;
    expect(s).toMatchObject({ netCents: 80000, packagesSoldCents: 80000, packageSessionsUsedCents: 0, prepaidOwedCents: 80000 });
    expect(s.byMethod.venmo).toBe(80000);
  });

  it("pays for a massage with one session, moving its exact value to earned revenue", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "cash", amountCents: 80000 }] });
    const pkg = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    // The massage is covered by one session ($80) plus a $15 cash tip.
    const visit = await t.req("POST", "/sales", {
      clientId: t.clientId,
      lines: [serviceLine(t.massage, 8000)],
      tipCents: 1500,
      payments: [{ method: "package", amountCents: 8000, clientPackageId: pkg.id }, { method: "cash", amountCents: 1500 }],
    });
    expect(visit.statusCode).toBe(201);
    const after = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    expect(after).toMatchObject({ sessionsLeft: 9, valueLeftCents: 72000 });
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary;
    expect(s).toMatchObject({ netCents: 80000 + 1500, packageSessionsUsedCents: 8000, prepaidOwedCents: 72000 });
    expect(s.byMethod.package).toBe(8000); // shown separately, not counted as money in
    const receipt = (await t.req("GET", `/sales/${visit.json().id}`)).json();
    expect(receipt.payments[0]).toMatchObject({ method: "package", packageName: "10-pack" });
  });

  it("uses every session down to zero with exact cents (a $100 3-pack)", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.threePack, "3-pack", 10000)], payments: [{ method: "cash", amountCents: 10000 }] });
    const id = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].id;
    for (const v of [3333, 3333, 3334]) {
      const r = await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.facial, v)], payments: [{ method: "package", amountCents: v, clientPackageId: id }] });
      expect(r.statusCode).toBe(201);
    }
    const p = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    expect(p).toMatchObject({ sessionsLeft: 0, valueLeftCents: 0 });
    const empty = await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.facial, 1)], payments: [{ method: "package", amountCents: 1, clientPackageId: id }] });
    expect(empty.json().error).toBe("package_empty");
    expect((await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary.prepaidOwedCents).toBe(0);
  });

  it("refuses the wrong amount, the wrong service, and someone else's package", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "cash", amountCents: 80000 }] });
    const id = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].id;
    const wrongAmount = await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.massage, 9000)], payments: [{ method: "package", amountCents: 9000, clientPackageId: id }] });
    expect(wrongAmount.json().message).toBe("One session of that package is worth $80.00.");
    const wrongService = await t.req("POST", "/sales", { clientId: t.clientId, lines: [{ ...serviceLine(t.facial, 8000), name: "Facial" }], payments: [{ method: "package", amountCents: 8000, clientPackageId: id }] });
    expect(wrongService.json().message).toMatch(/cannot be used for this service/);
    const other = (await t.req("POST", "/clients", { name: "Morgan Lee" })).json().id;
    const notTheirs = await t.req("POST", "/sales", { clientId: other, lines: [serviceLine(t.massage, 8000)], payments: [{ method: "package", amountCents: 8000, clientPackageId: id }] });
    expect(notTheirs.json().message).toMatch(/another client/);
    // Nothing was used by the failed attempts.
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].sessionsLeft).toBe(10);
  });

  it("refunding a package-paid visit puts the session back", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "cash", amountCents: 80000 }] });
    const id = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].id;
    const visit = (await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.massage, 8000)], payments: [{ method: "package", amountCents: 8000, clientPackageId: id }] })).json().id;
    expect((await t.req("POST", `/sales/${visit}/refund`, { method: "package", amountCents: 8000 })).statusCode).toBe(201);
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0]).toMatchObject({ sessionsLeft: 10, valueLeftCents: 80000 });
    expect((await t.req("POST", `/sales/${visit}/refund`, { method: "package", amountCents: 8000 })).statusCode).toBe(400); // only once
  });

  it("refunding the whole sale that sold a package closes the package; undoing the refund reopens it", async () => {
    const t = await setup();
    const open = async () => ((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages as Array<{ closed: boolean; name: string; sessionsLeft: number }>).filter((p) => !p.closed);
    const sale = (await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.threePack, "3-pack", 10000)], payments: [{ method: "cash", amountCents: 10000 }] })).json();
    // A part refund leaves the package open (the owner can refund unused sessions on the package itself).
    expect((await t.req("POST", `/sales/${sale.id}/refund`, { method: "cash", amountCents: 4000 })).statusCode).toBe(201);
    expect(await open()).toHaveLength(1);
    // The rest: the sale is fully refunded, so the package is gone from her account, nothing kept or paid twice.
    expect((await t.req("POST", `/sales/${sale.id}/refund`, { method: "cash", amountCents: 6000 })).statusCode).toBe(201);
    expect(await open()).toHaveLength(0);
    const row = (await db.query("SELECT closed_by_sale_refund, kept_cents, refunded_cents FROM client_packages WHERE sale_id = $1", [sale.id])).rows[0];
    expect(row).toEqual({ closed_by_sale_refund: true, kept_cents: 0, refunded_cents: 10000 });
    expect(Number((await db.query("SELECT count(*) FROM package_refunds f JOIN client_packages cp ON cp.id = f.client_package_id WHERE cp.sale_id = $1", [sale.id])).rows[0].count)).toBe(0);
    // Undoing the last refund (written down by mistake) brings the package back.
    const last = (await db.query("SELECT id FROM sale_refunds WHERE sale_id = $1 AND amount_cents = 6000", [sale.id])).rows[0].id;
    expect((await t.req("POST", `/sales/${sale.id}/refunds/${last}/undo`, {})).statusCode).toBe(200);
    expect(await open()).toEqual([expect.objectContaining({ name: "3-pack", sessionsLeft: 3 })]);
  });

  it("refunds unused sessions and closes the package; any amount kept is earned", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "cash", amountCents: 80000 }] });
    const id = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].id;
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.massage, 8000)], payments: [{ method: "package", amountCents: 8000, clientPackageId: id }] });
    expect((await t.req("POST", `/client-packages/${id}/refund`, { method: "cash", amountCents: 72001 })).statusCode).toBe(400);
    expect((await t.req("POST", `/client-packages/${id}/refund`, { method: "cash", amountCents: 70000 })).statusCode).toBe(201);
    const p = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    expect(p).toMatchObject({ closed: true, valueLeftCents: 0, refundedCents: 70000 });
    const s = (await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary;
    expect(s).toMatchObject({ prepaidOwedCents: 0, netCents: 80000 - 70000 });
    expect(s.byMethod.cash).toBe(10000);
  });

  it("records packages bought before No SAS Business, and shows the liability report", async () => {
    const t = await setup();
    const opening = await t.req("POST", `/clients/${t.clientId}/packages`, { name: "20-pack (bought earlier)", sessionsLeft: 7, valueLeftCents: 52500, packageTypeId: t.tenPack });
    expect(opening.statusCode).toBe(201);
    const report = (await t.req("GET", "/packages/outstanding")).json();
    expect(report).toMatchObject({ totalCents: 52500, sessionsLeft: 7 });
    expect(report.packages[0]).toMatchObject({ clientName: "Jamie Rivera", nextSessionCents: 7500, source: "opening" });
    // It was not a sale: no money in today.
    expect((await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary.netCents).toBe(0);
  });

  it("needs a client, and no whole-sale discount, when selling a package", async () => {
    const t = await setup();
    expect((await t.req("POST", "/sales", { lines: [packageLine(t.tenPack, "10-pack", 80000)], payments: [{ method: "cash", amountCents: 80000 }] })).json().message).toMatch(/client/);
    const disc = await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.tenPack, "10-pack", 80000)], orderDiscountCents: 1000, payments: [{ method: "cash", amountCents: 79000 }] });
    expect(disc.json().message).toMatch(/discounts on the package itself/);
    const lineDisc = await t.req("POST", "/sales", { clientId: t.clientId, lines: [{ ...packageLine(t.tenPack, "10-pack", 80000), discountCents: 5000 }], payments: [{ method: "cash", amountCents: 75000 }] });
    expect(lineDisc.statusCode).toBe(201);
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0]).toMatchObject({ valueLeftCents: 75000, nextSessionCents: 7500 });
  });

  it("corrects a package bought before No SAS Business: sessions, value, name and services", async () => {
    const t = await setup();
    const id = (await t.req("POST", `/clients/${t.clientId}/packages`, { name: "10-pack", sessionsLeft: 4, valueLeftCents: 32000 })).json().id;
    // Used one session ($80), then the owner finds the client really had 5 left before that (so 4 now) worth $300.
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.massage, 8000)], payments: [{ method: "package", amountCents: 8000, clientPackageId: id }] });
    const fix = await t.req("PUT", `/client-packages/${id}`, { name: "10-pack (60-minute massage)", sessionsLeft: 4, valueLeftCents: 30000, serviceIds: [t.massage] });
    expect(fix.statusCode).toBe(200);
    const p = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0];
    expect(p).toMatchObject({ name: "10-pack (60-minute massage)", sessionsTotal: 5, sessionsLeft: 4, valueLeftCents: 30000, nextSessionCents: 7500, serviceIds: [t.massage] });
    expect(p.corrections).toEqual([{ date: today(), sessionsBefore: 3, sessionsAfter: 4, valueBefore: 24000, valueAfter: 30000 }]);
    expect((await t.req("GET", "/packages/outstanding")).json().totalCents).toBe(30000);
    // Using every session left earns exactly the corrected value.
    for (let i = 0; i < 4; i++) {
      const r = await t.req("POST", "/sales", { clientId: t.clientId, lines: [serviceLine(t.massage, 7500)], payments: [{ method: "package", amountCents: 7500, clientPackageId: id }] });
      expect(r.statusCode).toBe(201);
    }
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0]).toMatchObject({ sessionsLeft: 0, valueLeftCents: 0 });
    // The facial is no longer covered; the audit trail records the correction with numbers only.
    const audit = await db.query("SELECT metadata FROM audit_events WHERE action = 'package.correct' AND resource_id = $1", [id]);
    expect(audit.rows[0].metadata).toEqual({ sessionsLeftBefore: 3, sessionsLeftAfter: 4, valueLeftBefore: 24000, valueLeftAfter: 30000, nameChanged: true, servicesChanged: true });
  });

  it("keeps the paid value of a package sold here, refuses closed packages and other businesses", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.threePack, "3-pack", 10000)], payments: [{ method: "cash", amountCents: 10000 }] });
    const id = (await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0].id;
    const value = await t.req("PUT", `/client-packages/${id}`, { name: "3-pack", sessionsLeft: 3, valueLeftCents: 12000, serviceIds: [] });
    expect(value.statusCode).toBe(400);
    expect(value.json().message).toMatch(/what the client paid/);
    expect((await t.req("PUT", `/client-packages/${id}`, { name: "3-pack", sessionsLeft: 3, valueLeftCents: 10000, serviceIds: [] })).json().error).toBe("unchanged");
    expect((await t.req("PUT", `/client-packages/${id}`, { name: "3-pack", sessionsLeft: 0, valueLeftCents: 10000, serviceIds: [] })).statusCode).toBe(400);
    // A bonus session: 4 sessions for the same $100.
    expect((await t.req("PUT", `/client-packages/${id}`, { name: "3-pack + 1 free", sessionsLeft: 4, valueLeftCents: 10000, serviceIds: [] })).statusCode).toBe(200);
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0]).toMatchObject({ sessionsTotal: 4, valueLeftCents: 10000, nextSessionCents: 2500 });
    // Money is unchanged by a correction.
    expect((await t.req("GET", `/sales?from=${today()}&to=${today()}`)).json().summary).toMatchObject({ netCents: 10000, prepaidOwedCents: 10000 });
    // Another business can't touch it; closed packages can't change.
    const other = await setup();
    expect((await other.req("PUT", `/client-packages/${id}`, { name: "x", sessionsLeft: 1, valueLeftCents: 0, serviceIds: [] })).statusCode).toBe(404);
    await t.req("POST", `/client-packages/${id}/refund`, { method: "cash", amountCents: 10000 });
    expect((await t.req("PUT", `/client-packages/${id}`, { name: "3-pack", sessionsLeft: 2, valueLeftCents: 0, serviceIds: [] })).statusCode).toBe(409);
  });

  it("edits a package for sale; packages already sold keep their terms", async () => {
    const t = await setup();
    await t.req("POST", "/sales", { clientId: t.clientId, lines: [packageLine(t.threePack, "3-pack", 10000)], payments: [{ method: "cash", amountCents: 10000 }] });
    expect((await t.req("PUT", `/package-types/${t.threePack}`, { name: "3-pack (any service)", sessions: 3, priceCents: 12000, serviceIds: [] })).statusCode).toBe(200);
    expect((await t.req("GET", "/package-types")).json().packageTypes).toContainEqual(expect.objectContaining({ id: t.threePack, name: "3-pack (any service)", priceCents: 12000 }));
    expect((await t.req("GET", `/clients/${t.clientId}/packages`)).json().packages[0]).toMatchObject({ name: "3-pack", priceCents: 10000 });
    expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'package_type.update' AND resource_id = $1", [t.threePack])).rowCount).toBe(1);
  });
});
