import { describe, expect, it } from "vitest";
import { assetEntries, assetValueOn, depreciationByYear, depreciationSchedule, disposalGain, isBalanced, lastOfMonth, loanEntries, loanPayment, loanSchedule, macrsYears, splitLoanPayments, type AssetFact } from "../src/index.js";

const table: AssetFact = { category: "equipment", inServiceDate: "2026-03-15", costCents: 120000, salvageCents: 0, method: "straight_line", lifeMonths: 60, macrsClass: "7", bonusBps: 10000 };
const total = (rows: Array<{ cents: number }>) => rows.reduce((t, r) => t + r.cents, 0);

describe("depreciation", () => {
  it("straight-line spreads cost less salvage over the months, from the month it's put to use", () => {
    const s = depreciationSchedule({ ...table, salvageCents: 20000 });
    expect(s).toHaveLength(60);
    expect(s[0]).toEqual({ month: "2026-03", cents: 1667 });
    expect(s.at(-1)).toEqual({ month: "2031-02", cents: 1666 });
    expect(total(s)).toBe(100000);
  });

  it("MACRS follows the IRS half-year tables, spread over the months of each tax year", () => {
    expect(macrsYears(100000, "7", 3)).toEqual([14290, 24490, 17490, 12490, 8930, 8920, 8930, 4460]);
    expect(macrsYears(100001, "5", 1).reduce((a, b) => a + b, 0)).toBe(100001);
    const s = depreciationSchedule({ ...table, method: "macrs", macrsClass: "5" });
    expect(depreciationByYear({ ...table, method: "macrs", macrsClass: "5" })).toEqual([
      { year: 2026, cents: 24000 },
      { year: 2027, cents: 38400 },
      { year: 2028, cents: 23040 },
      { year: 2029, cents: 13824 },
      { year: 2030, cents: 13824 },
      { year: 2031, cents: 6912 },
    ]);
    expect(s[0]).toEqual({ month: "2026-03", cents: 2400 }); // 24000 over March-December
    expect(total(s)).toBe(120000);
    // Buildings: 39-year straight-line, mid-month.
    const b = macrsYears(3900000, "39", 1);
    expect(b[0]).toBe(95833); // 11.5 of 12 months of 1/39
    expect(b.reduce((a, c) => a + c, 0)).toBe(3900000);
  });

  it("Section 179 takes it all the first month; bonus takes its share, then MACRS", () => {
    expect(depreciationSchedule({ ...table, method: "section_179" })).toEqual([{ month: "2026-03", cents: 120000 }]);
    const s = depreciationSchedule({ ...table, method: "bonus", bonusBps: 6000, macrsClass: "5" });
    expect(s[0]!.cents).toBe(72000 + 960); // 60% now, plus March's MACRS on the rest
    expect(total(s)).toBe(120000);
  });

  it("posts the months that have ended, and on selling, the gain or loss", () => {
    const a = { ...table, paidFrom: "checking", disposal: null };
    const e = assetEntries(a, "2026-05-31");
    expect([...e.keys()]).toEqual(["buy", "dep:2026-03", "dep:2026-04", "dep:2026-05"]);
    expect(e.get("dep:2026-04")).toEqual({ date: "2026-04-30", basis: "both", lines: [{ account: "depreciation", debit: 2000, credit: 0 }, { account: "accumulated_depreciation", debit: 0, credit: 2000 }] });
    for (const x of e.values()) expect(isBalanced(x)).toBe(true);
    expect(assetValueOn(table, "2026-04-29")).toEqual({ accumulatedCents: 2000, bookCents: 118000 });
    expect(lastOfMonth("2028-02")).toBe("2028-02-29");

    // Sold in July for $1,000: depreciation stops after June (4 months, $8,000), so the book value is $1,120: a $120 loss.
    expect(disposalGain(table, "2026-07-10", 100000)).toBe(-12000);
    const sold = assetEntries({ ...a, disposal: { date: "2026-07-10", proceedsCents: 100000, account: "checking" } }, "2026-12-31");
    expect([...sold.keys()].filter((k) => k.startsWith("dep:"))).toHaveLength(4);
    expect(sold.get("sell")!.lines).toEqual([
      { account: "checking", debit: 100000, credit: 0 },
      { account: "accumulated_depreciation", debit: 8000, credit: 0 },
      { account: "equipment", debit: 0, credit: 120000 },
      { account: "loss_on_sale", debit: 12000, credit: 0 },
    ]);
    expect(isBalanced(sold.get("sell")!)).toBe(true);
    // Already in the opening balances: no purchase entry; months before the books start left out.
    const opening = assetEntries({ ...a, paidFrom: null }, "2026-05-31", (m) => m >= "2026-05");
    expect([...opening.keys()]).toEqual(["dep:2026-05"]);
  });
});

describe("loans", () => {
  const terms = { principalCents: 2000000, rateBps: 600, termMonths: 36, firstPaymentDate: "2026-02-01" };
  it("works out the payment and the schedule", () => {
    expect(loanPayment(terms)).toBe(60844);
    const s = loanSchedule(terms);
    expect(s).toHaveLength(36);
    expect(s[0]).toEqual({ n: 1, date: "2026-02-01", paymentCents: 60844, interestCents: 10000, principalCents: 50844, balanceCents: 1949156 });
    expect(s.at(-1)!.balanceCents).toBe(0);
    expect(s.reduce((t, r) => t + r.principalCents, 0)).toBe(2000000);
    expect(loanPayment({ principalCents: 1000, rateBps: 0, termMonths: 3 })).toBe(334);
  });

  it("splits payments into interest and principal; extra payments go to principal; too much is refused", () => {
    const r = splitLoanPayments(2000000, 600, [
      { id: "b", date: "2026-03-01", cents: 60844, extra: false },
      { id: "a", date: "2026-02-01", cents: 60844, extra: false },
      { id: "c", date: "2026-03-15", cents: 100000, extra: true },
    ]);
    expect(r.error).toBeNull();
    expect(r.rows.map((x) => [x.id, x.interestCents, x.principalCents, x.balanceCents])).toEqual([
      ["a", 10000, 50844, 1949156],
      ["b", 9746, 51098, 1898058],
      ["c", 0, 100000, 1798058],
    ]);
    expect(splitLoanPayments(1000, 1200, [{ id: "x", date: "2026-01-01", cents: 2000, extra: false }]).error).toMatch(/more than the \$10\.00 still owed/);
    const e = loanEntries({ date: "2026-01-05", principalCents: 2000000, receivedInto: "checking", account: "loans" }, [{ id: "a", date: "2026-02-01", principalCents: 50844, interestCents: 10000, account: "checking" }]);
    expect(e.get("in")!.lines).toEqual([{ account: "checking", debit: 2000000, credit: 0 }, { account: "loans", debit: 0, credit: 2000000 }]);
    expect(e.get("pay:a")!.lines).toEqual([{ account: "loans", debit: 50844, credit: 0 }, { account: "interest", debit: 10000, credit: 0 }, { account: "checking", debit: 0, credit: 60844 }]);
  });
});
