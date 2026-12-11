import { describe, expect, it } from "vitest";
import { monthsIn, refundParts, reportPeriods, reportToCsv, saleParts, type SaleFact } from "../src/accounting.js";
import { computeTotals } from "../src/pos.js";

const line = (kind: SaleFact["lines"][number]["kind"], unitCents: number, opts: Partial<SaleFact["lines"][number]> = {}) => ({ kind, name: kind, unitCents, quantity: 1, discountCents: 0, taxable: false, ...opts });

function sale(lines: SaleFact["lines"], orderDiscountCents = 0, tipCents = 0, taxRateBps = 825): SaleFact {
  const t = computeTotals({ lines, orderDiscountCents, tipCents, taxRateBps });
  return { id: "s", date: "2026-12-01", taxCents: t.taxCents, tipCents, totalCents: t.totalCents, orderDiscountCents, lines };
}

describe("report periods", () => {
  it("gives months, quarters and years around today", () => {
    const p = Object.fromEntries(reportPeriods("2026-02-14").map((x) => [x.id, [x.from, x.to]]));
    expect(p["this-month"]).toEqual(["2026-02-01", "2026-02-28"]);
    expect(p["last-month"]).toEqual(["2026-01-01", "2026-01-31"]);
    expect(p["this-quarter"]).toEqual(["2026-01-01", "2026-03-31"]);
    expect(p["last-quarter"]).toEqual(["2025-10-01", "2025-12-31"]);
    expect(p["this-year"]).toEqual(["2026-01-01", "2026-12-31"]);
    expect(p["last-year"]).toEqual(["2025-01-01", "2025-12-31"]);
    expect(Object.fromEntries(reportPeriods("2028-01-05").map((x) => [x.id, x.from]))["last-month"]).toBe("2027-12-01");
    expect(reportPeriods("2028-02-10")[0]!.to).toBe("2028-02-29"); // leap year
  });
  it("lists the months in a period", () => {
    expect(monthsIn("2026-11-15", "2027-02-01")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
  });
});

describe("sale parts", () => {
  it("separates income from packages, gift certificates, tax and tip", () => {
    const s = sale([line("service", 9000), line("product", 1599, { taxable: true, quantity: 2 }), line("package", 80000), line("gift", 5000)], 0, 1500);
    const p = saleParts(s);
    expect(p).toMatchObject({ servicesCents: 9000, productsCents: 3198, incomeCents: 12198, packagesCents: 80000, giftsCents: 5000, taxableCents: 3198, nonTaxableCents: 9000, tipCents: 1500 });
    expect(p.taxCents).toBe(264);
    expect(p.incomeCents + p.packagesCents + p.giftsCents + p.taxCents + p.tipCents).toBe(s.totalCents);
  });
  it("takes line and whole-sale discounts out of income, and shares them like checkout does for tax", () => {
    const s = sale([line("service", 10000, { discountCents: 1000 }), line("product", 2000, { taxable: true })], 1100);
    const p = saleParts(s);
    expect(p.discountCents).toBe(2100);
    expect(p.incomeCents).toBe(9900);
    expect(p.taxableCents + p.nonTaxableCents).toBe(9900);
    expect(p.taxableCents).toBe(2000 - Math.floor((1100 * 2000) / 11000)); // same base the tax was charged on
    expect(p.incomeCents + p.taxCents).toBe(s.totalCents);
  });
  it("counts a credit card surcharge as its own income, outside the discount and tax", () => {
    const s = sale([line("service", 10000), line("product", 2000, { taxable: true }), line("surcharge", 330)], 1100);
    const p = saleParts(s);
    expect(p.surchargesCents).toBe(330);
    const plain = saleParts(sale([line("service", 10000), line("product", 2000, { taxable: true })], 1100));
    expect(p.taxableCents).toBe(plain.taxableCents); // same share as without the surcharge
    expect(p.incomeCents).toBe(plain.incomeCents + 330);
    expect(p.incomeCents + p.taxCents).toBe(s.totalCents);
  });
  it("splits a partial refund in proportion, exactly", () => {
    const s = sale([line("service", 9000), line("product", 1000, { taxable: true })], 0, 1000);
    const p = saleParts(s);
    const r = refundParts(p, s.totalCents, 5000);
    expect(r.incomeCents + r.prepaidCents + r.taxCents + r.tipCents).toBe(5000);
    expect(r.tipCents).toBe(Math.floor((5000 * 1000) / s.totalCents));
    expect(refundParts(p, s.totalCents, s.totalCents)).toEqual({ incomeCents: p.incomeCents, prepaidCents: 0, taxCents: p.taxCents, tipCents: p.tipCents });
  });
});

describe("CSV", () => {
  it("writes tables with dollars and blocks spreadsheet formulas", () => {
    const csv = reportToCsv({
      id: "expenses", title: "Expenses", from: "2026-12-01", to: "2026-12-31", summary: [{ label: "Total", cents: 12345 }],
      tables: [{ caption: "By category", columns: [{ label: "Category", type: "text" }, { label: "Amount", type: "money" }, { label: "Share", type: "percent" }], rows: [{ cells: ["=HYPERLINK(1)", -2500, 125] }, { cells: ['Say "hi", ok', 100, null] }] }],
      notes: [],
    });
    expect(csv).toContain("Total,123.45");
    expect(csv).toContain("'=HYPERLINK(1),-25.00,12.5%");
    expect(csv).toContain('"Say ""hi"", ok",1.00,');
  });
});
