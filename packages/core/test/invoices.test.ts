import { describe, expect, it } from "vitest";
import { addDays, agingBucket, invoiceAging, nextRepeatDate, reminderStepDue, daysOverdue, formatInvoiceNumber, formatQuantity, invoiceLinesProblem, invoiceStatus, invoiceTotals, parseQuantity } from "../src/invoices.js";

const l = (q: number, unit: number, taxable = false, description = "Chair massage") => ({ description, quantityHundredths: q, unitCents: unit, taxable });

describe("invoice totals", () => {
  it("multiplies quantity by price, rounding each line to the cent", () => {
    const t = invoiceTotals([l(150, 6000), l(100, 2550), l(33, 1000)], 0);
    expect(t.lineCents).toEqual([9000, 2550, 330]);
    expect(t.subtotalCents).toBe(11880);
    expect(t.taxCents).toBe(0);
    expect(t.totalCents).toBe(11880);
  });
  it("rounds half a cent up", () => {
    expect(invoiceTotals([l(50, 1001)], 0).lineCents).toEqual([501]); // 500.5
    expect(invoiceTotals([l(25, 1002)], 0).lineCents).toEqual([251]); // 250.5
  });
  it("charges sales tax on taxable lines only", () => {
    const t = invoiceTotals([l(100, 10000), l(200, 1999, true)], 825);
    expect(t.taxableCents).toBe(3998);
    expect(t.taxCents).toBe(330); // 329.835
    expect(t.totalCents).toBe(10000 + 3998 + 330);
  });
});

describe("invoice checks and formats", () => {
  it("explains what is wrong with the lines", () => {
    expect(invoiceLinesProblem([])).toBe("Add at least one line.");
    expect(invoiceLinesProblem([l(100, 100, false, " ")])).toMatch(/Line 1: choose a service, or describe/);
    expect(invoiceLinesProblem([l(100, 100), l(0, 100)])).toMatch(/Line 2: enter a quantity/);
    expect(invoiceLinesProblem([l(100, -1)])).toMatch(/Line 1: enter a price/);
    expect(invoiceLinesProblem([l(100, 0)])).toBeNull();
  });
  it("reads and writes quantities with up to two decimals", () => {
    expect(parseQuantity("1.5")).toBe(150);
    expect(parseQuantity("2")).toBe(200);
    expect(parseQuantity(".25")).toBe(25);
    expect(parseQuantity("1,000")).toBe(100000);
    expect(parseQuantity("1.234")).toBeNull();
    expect(parseQuantity("abc")).toBeNull();
    expect(formatQuantity(150)).toBe("1.5");
    expect(formatQuantity(125)).toBe("1.25");
    expect(formatQuantity(200)).toBe("2");
    expect(formatQuantity(5)).toBe("0.05");
  });
  it("numbers invoices and adds days", () => {
    expect(formatInvoiceNumber(7)).toBe("INV-0007");
    expect(formatInvoiceNumber(12345)).toBe("INV-12345");
    expect(addDays("2026-12-25", 15)).toBe("2027-01-09");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("invoice status", () => {
  const today = "2026-12-10";
  const s = (state: "draft" | "sent" | "void", paidCents: number, dueDate = "2026-12-15") => invoiceStatus({ state, totalCents: 10000, paidCents, dueDate }, today);
  it("shows draft, unpaid, partly paid, overdue, paid and void", () => {
    expect(s("draft", 0)).toBe("draft");
    expect(s("sent", 0)).toBe("unpaid");
    expect(s("sent", 2500)).toBe("partly_paid");
    expect(s("sent", 2500, "2026-12-09")).toBe("overdue");
    expect(s("sent", 0, "2026-12-10")).toBe("unpaid"); // due today is not late
    expect(s("sent", 10000, "2026-01-01")).toBe("paid");
    expect(s("void", 0)).toBe("void");
  });
  it("counts days overdue", () => {
    expect(daysOverdue("2026-12-01", today)).toBe(9);
    expect(daysOverdue("2026-12-20", today)).toBe(0);
  });
});

describe("repeating invoices", () => {
  it("moves weekly and every-2-weeks invoices by 7 and 14 days", () => {
    expect(nextRepeatDate("2026-12-28", "week")).toBe("2027-01-04");
    expect(nextRepeatDate("2026-12-28", "2weeks")).toBe("2027-01-11");
  });
  it("keeps the day of the month, using the last day in short months", () => {
    expect(nextRepeatDate("2027-01-31", "month", 31)).toBe("2027-02-28");
    expect(nextRepeatDate("2027-02-28", "month", 31)).toBe("2027-03-31");
    expect(nextRepeatDate("2028-01-30", "month", 30)).toBe("2028-02-29");
    expect(nextRepeatDate("2026-12-15", "month")).toBe("2027-01-15");
  });
});

describe("overdue reminders", () => {
  it("sends each step once, when the invoice reaches it", () => {
    expect(reminderStepDue(0, [3, 14], [])).toBeNull();
    expect(reminderStepDue(2, [3, 14], [])).toBeNull();
    expect(reminderStepDue(3, [3, 14], [])).toBe(3);
    expect(reminderStepDue(5, [3, 14], [3])).toBeNull();
    expect(reminderStepDue(14, [3, 14], [3])).toBe(14);
    expect(reminderStepDue(40, [3, 14], [3, 14])).toBeNull();
  });
  it("skips steps already passed, so turning reminders on sends one email at most", () => {
    expect(reminderStepDue(40, [3, 14, 30], [])).toBe(30);
    expect(reminderStepDue(20, [3, 14, 30], [14])).toBeNull();
  });
  it("sends nothing with no steps", () => {
    expect(reminderStepDue(50, [], [])).toBeNull();
  });
});

describe("unpaid invoices by age", () => {
  it("puts days late into buckets", () => {
    expect([0, 1, 30, 31, 60, 61, 90, 91].map(agingBucket)).toEqual(["current", "d1_30", "d1_30", "d31_60", "d31_60", "d61_90", "d61_90", "d90_plus"]);
  });
  it("adds balances by client, biggest first, and skips paid ones", () => {
    const a = invoiceAging(
      [
        { clientId: "a", clientName: "Alex", balanceCents: 5000, dueDate: "2026-12-10" },
        { clientId: "a", clientName: "Alex", balanceCents: 2000, dueDate: "2026-10-01" },
        { clientId: "b", clientName: "Blair", balanceCents: 9000, dueDate: "2026-08-01" },
        { clientId: "c", clientName: "Casey", balanceCents: 0, dueDate: "2026-01-01" },
      ],
      "2026-12-03",
    );
    expect(a.rows.map((r) => r.clientName)).toEqual(["Blair", "Alex"]);
    expect(a.rows[1]!.buckets).toEqual({ current: 5000, d1_30: 0, d31_60: 0, d61_90: 2000, d90_plus: 0 });
    expect(a.rows[1]!.oldestDaysPastDue).toBe(63);
    expect(a.totals.d90_plus).toBe(9000);
    expect(a.totalCents).toBe(16000);
  });
});
