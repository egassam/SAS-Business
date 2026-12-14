import { describe, expect, it } from "vitest";
import { ENTITY_TYPES, accountLabel, balances, defaultChart, isBalanced, netIncome, postCredit, postDues, postDuesEarned, postExpense, postInvoicePayment, postInvoiceSent, postMileage, postOwnerMoney, postPayout, postPrepaidKept, postRefund, postSale, splitProportional, type JournalEntry } from "../src/ledger.js";

// Fake data only.
describe("ledger: chart of accounts", () => {
  it("has unique numbers and keys for every business type, with equity to match", () => {
    for (const t of ENTITY_TYPES) {
      const chart = defaultChart(t, ["Alex Example", "Sam Example"]);
      expect(new Set(chart.map((a) => a.code)).size).toBe(chart.length);
      expect(new Set(chart.map((a) => a.key)).size).toBe(chart.length);
      expect(chart.some((a) => a.key === "retained_earnings")).toBe(true);
    }
    expect(defaultChart("partnership", ["Alex Example", "Sam Example"]).filter((a) => a.type === "equity").map(accountLabel)).toEqual(["3000 Capital: Alex Example", "3100 Draws: Alex Example", "3001 Capital: Sam Example", "3101 Draws: Sam Example", "3900 Retained earnings", "3950 Opening balance equity"]);
    expect(defaultChart("s_corp").some((a) => a.key === "distributions")).toBe(true);
    // Owner's answers: no inventory, no "payment apps on the way".
    expect(defaultChart("sole_owner").some((a) => /inventory|on hand/i.test(a.name))).toBe(false);
  });
});

describe("ledger: splitting", () => {
  it("always adds up, remainder on the largest", () => {
    expect(splitProportional(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitProportional(1001, [9000, 1500])).toEqual([858, 143]);
    expect(splitProportional(5, [0, 0])).toEqual([5, 0]);
  });
});

describe("ledger: posting rules", () => {
  const chart = defaultChart("sole_owner");

  it("a month of fake activity balances and gives the expected profit on cash and accrual", () => {
    const entries: JournalEntry[] = [];
    const add = (...e: JournalEntry[]) => {
      for (const x of e) expect(isBalanced(x)).toBe(true);
      entries.push(...e);
    };
    // Massage $90 + product $15 taxed $1.20, $10 discount, $15 tip, paid by card.
    add(postSale({ date: "2027-01-05", lines: [{ kind: "service", cents: 9000 }, { kind: "product", cents: 1500, taxCents: 120 }], discountCents: 1000, tipCents: 1500, payments: [{ method: "card", cents: 11120 }] }));
    // A 5-visit package sold for $400 by Venmo (straight to the bank), then one visit used.
    add(postSale({ date: "2027-01-06", lines: [{ kind: "package", cents: 40000 }], payments: [{ method: "venmo", cents: 40000 }] }));
    add(postSale({ date: "2027-01-07", lines: [{ kind: "service", cents: 8000 }], payments: [{ method: "package", cents: 8000 }] }));
    // $10 of the massage refunded to the card.
    add(postRefund({ date: "2027-01-08", incomeCents: 1000, to: "card" }));
    // Deposit $25 paid, then kept for a no-show.
    add(postCredit("2027-01-09", "in", 2500), postCredit("2027-01-10", "kept", 2500));
    // Invoice $120 sent, $50 paid by check.
    const inv = [{ kind: "service" as const, cents: 12000 }];
    add(postInvoiceSent("2027-01-11", inv), ...postInvoicePayment("2027-01-20", inv, 5000, "check"));
    // Yearly membership $600 paid; one month earned.
    add(...postDues("2027-01-12", 60000, 0, "card", true), postDuesEarned("2027-01-31", 60000, 0));
    // Rent $500 from the bank, supplies $40 on the owner's own card, 10 miles.
    add(postExpense("2027-01-01", "rent", 50000, "bank", "sole_owner"), postExpense("2027-01-15", "supplies", 4000, "owner", "sole_owner"), postMileage("2027-01-16", 725, "sole_owner"));
    // Stripe pays out $100 less $3.20 fees; owner takes $200.
    add(postPayout("2027-01-17", 10000, 320), postOwnerMoney("2027-01-25", "out", 20000, "sole_owner"));
    // A gift certificate balance of $30 expires (kept).
    add(postPrepaidKept("2027-01-31", "gift", 3000));

    const common = 9000 + 1500 - 1000 + 8000 - 1000 + 2500 + 3000 - 50000 - 4000 - 725 - 320;
    // Accrual: the whole invoice and one month of dues. Cash: $50 of the invoice and the whole year.
    expect(netIncome(chart, entries, "accrual")).toBe(common + 12000 + 5000);
    expect(netIncome(chart, entries, "cash")).toBe(common + 5000 + 60000);

    const acc = balances(chart, entries, "accrual");
    expect(acc.get("receivable")).toBe(7000);
    expect(acc.get("packages_owed")).toBe(32000);
    expect(acc.get("credit_owed")).toBe(0);
    expect(acc.get("dues_ahead")).toBe(55000);
    expect(acc.get("tips_owed")).toBe(1500);
    expect(acc.get("sales_tax")).toBe(120);
    expect(acc.get("discounts")).toBe(1000);
    expect(acc.get("refunds")).toBe(1000);
    expect(acc.get("owner_draws")).toBe(20000);
    expect(acc.get("owner_investment")).toBe(4725);
    // Trial balance: debits equal credits across the whole book, on both bases.
    for (const basis of ["cash", "accrual"] as const) {
      let d = 0;
      let c = 0;
      for (const e of entries.filter((x) => x.basis === "both" || x.basis === basis)) for (const l of e.lines) (d += l.debit), (c += l.credit);
      expect(d).toBe(c);
    }
  });

  it("splits a discount between income and a package on the same sale, and yearly dues add up over 12 months", () => {
    const e = postSale({ date: "2027-02-01", lines: [{ kind: "service", cents: 9000 }, { kind: "package", cents: 30000 }], discountCents: 3900, payments: [{ method: "cash", cents: 35100 }] });
    expect(e.lines).toContainEqual({ account: "discounts", debit: 900, credit: 0 });
    expect(balances(chart, [e], "cash").get("packages_owed")).toBe(27000);
    const months = Array.from({ length: 12 }, (_, m) => postDuesEarned("2027-02-28", 59999, m));
    expect(months.reduce((a, x) => a + x.lines[0]!.debit, 0)).toBe(59999);
  });

  it("puts partners' and corporations' owner money in the right accounts, and refuses bad amounts", () => {
    expect(postOwnerMoney("2027-01-01", "out", 100, "partnership", 1).lines[0]!.account).toBe("draws_1");
    expect(postOwnerMoney("2027-01-01", "out", 100, "s_corp").lines[0]!.account).toBe("distributions");
    expect(postMileage("2027-01-01", 100, "partnership", 1).lines[1]!.account).toBe("capital_1");
    expect(() => postExpense("2027-01-01", "rent", -5, "bank", "sole_owner")).toThrow();
    expect(() => postExpense("2027-01-01", "rent", 1.5, "bank", "sole_owner")).toThrow();
  });
});
