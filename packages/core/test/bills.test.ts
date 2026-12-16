import { describe, expect, it } from "vitest";
import { billAgingReport, billEntries, billExpenses, billState, form1099Threshold, isBalanced, maskTin, normalizeTin, paymentShares } from "../src/index.js";

// Fake data only.
const bill = { date: "2027-01-05", lines: [{ category: "supplies", cents: 10000 }, { category: "laundry", cents: 5001 }] };

describe("bills", () => {
  it("splits part payments across lines without losing a cent, exact once paid in full", () => {
    const pays = [
      { id: "b", date: "2027-02-01", cents: 5000, account: "checking" },
      { id: "a", date: "2027-01-20", cents: 3333, account: "checking" },
      { id: "c", date: "2027-03-01", cents: 6668, account: "credit_card" },
    ];
    const s = paymentShares(bill.lines, pays);
    for (const p of pays) expect(s.get(p.id)!.reduce((t, c) => t + c, 0)).toBe(p.cents);
    const totals = [0, 1].map((i) => pays.reduce((t, p) => t + s.get(p.id)![i]!, 0));
    expect(totals).toEqual([10000, 5001]);
  });

  it("posts accrual on the bill date and cash when paid; every entry balances", () => {
    const pays = [{ id: "p1", date: "2027-01-20", cents: 6000, account: "checking" }];
    const e = billEntries(bill, pays);
    expect([...e.keys()].sort()).toEqual(["accrual:bill", "accrual:pay:p1", "cash:pay:p1"]);
    for (const x of e.values()) expect(isBalanced(x)).toBe(true);
    expect(e.get("accrual:bill")!.lines).toContainEqual({ account: "payable", debit: 0, credit: 15001 });
    expect(e.get("cash:pay:p1")!.lines.find((l) => l.account === "checking")!.credit).toBe(6000);
    expect(billExpenses(bill, pays, "accrual")).toEqual([
      { date: "2027-01-05", category: "supplies", cents: 10000 },
      { date: "2027-01-05", category: "laundry", cents: 5001 },
    ]);
    expect(billExpenses(bill, pays, "cash").reduce((t, x) => t + x.cents, 0)).toBe(6000);
  });

  it("ages unpaid bills by vendor and knows what's due soon", () => {
    const r = billAgingReport(
      [
        { vendorId: "v1", vendor: "Fake Linen Co", dueDate: "2027-01-10", balanceCents: 1000 },
        { vendorId: "v1", vendor: "Fake Linen Co", dueDate: "2026-11-01", balanceCents: 500 },
        { vendorId: "v2", vendor: "Fake Oils", dueDate: "2027-02-01", balanceCents: 200 },
        { vendorId: "v2", vendor: "Fake Oils", dueDate: "2026-01-01", balanceCents: 0 },
      ],
      "2027-01-15",
    );
    expect(r.rows[0]).toMatchObject({ vendor: "Fake Linen Co", totalCents: 1500, buckets: { d1_30: 1000, d61_90: 500 } });
    expect(r.totals.current).toBe(200);
    expect(r.totalCents).toBe(1700);
    expect(billState({ dueDate: "2027-01-17", balanceCents: 5 }, "2027-01-15")).toBe("due_soon");
    expect(billState({ dueDate: "2027-01-14", balanceCents: 5 }, "2027-01-15")).toBe("overdue");
    expect(billState({ dueDate: "2027-01-14", balanceCents: 0 }, "2027-01-15")).toBe("paid");
  });

  it("1099 threshold by year and tax ids", () => {
    expect(form1099Threshold(2025)).toBe(60000);
    expect(form1099Threshold(2027)).toBe(200000);
    expect(normalizeTin("12-3456789")).toBe("123456789");
    expect(normalizeTin("123-45-678")).toBeNull();
    expect(maskTin("6789")).toBe("•••-••-6789");
  });
});
