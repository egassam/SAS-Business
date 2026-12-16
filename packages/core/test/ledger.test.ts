import { describe, expect, it } from "vitest";
import { ENTITY_TYPES, accountLabel, balances, defaultChart, isBalanced, netIncome, postCredit, postDues, postDuesEarned, postExpense, postInvoicePayment, postInvoiceSent, postMileage, postOwnerMoney, postPayout, postPrepaidKept, postRefund, giftEntries, ledgerMethod, packageEntries, postRefundParts, postSale, postSaleParts, splitProportional, type JournalEntry } from "../src/ledger.js";
import { refundParts, saleParts, type SaleFact } from "../src/accounting.js";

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

describe("ledger: sales from the reports' own numbers", () => {
  it("posts a sale and a part refund exactly as saleParts and refundParts split them", () => {
    const fact: SaleFact = {
      id: "s1", date: "2027-01-10", taxCents: 300, tipCents: 1000, totalCents: 0, orderDiscountCents: 0,
      lines: [
        { kind: "service", name: "Fake massage", unitCents: 9000, quantity: 1, discountCents: 1000, taxable: false },
        { kind: "product", name: "Fake lotion", unitCents: 3000, quantity: 1, discountCents: 0, taxable: true },
        { kind: "package", name: "Fake 5-pack", unitCents: 40000, quantity: 1, discountCents: 0, taxable: false },
        { kind: "custom", name: "Fake drop-in", unitCents: 2000, quantity: 1, discountCents: 0, taxable: false },
        { kind: "surcharge", name: "Credit card surcharge (3%)", unitCents: 1650, quantity: 1, discountCents: 0, taxable: false },
      ],
    };
    const parts = saleParts(fact);
    const total = parts.incomeCents + parts.packagesCents + parts.giftsCents + parts.taxCents + parts.tipCents;
    const sale = postSaleParts("2027-01-10", parts, total, [{ method: ledgerMethod("cash"), cents: 5000 }, { method: ledgerMethod("card_external"), cents: total - 5000 }]);
    expect(isBalanced(sale)).toBe(true);
    const on = (e: JournalEntry, account: string) => e.lines.filter((l) => l.account === account).reduce((a, l) => a + l.credit - l.debit, 0);
    expect(on(sale, "sales_services")).toBe(9000);
    expect(on(sale, "discounts")).toBe(-1000);
    expect(on(sale, "sales_other")).toBe(2000);
    expect(on(sale, "surcharges")).toBe(1650);
    expect(on(sale, "packages_owed")).toBe(40000);
    expect(on(sale, "card_clearing")).toBe(-(total - 5000));
    // Short of the total: the rest is owed by the client.
    expect(on(postSaleParts("2027-01-10", parts, total, [{ method: "cash", cents: total - 100 }]), "receivable")).toBe(-100);

    const r = refundParts(parts, total, 10000);
    const refund = postRefundParts("2027-01-12", parts, r, ledgerMethod("cash"));
    expect(isBalanced(refund)).toBe(true);
    expect(on(refund, "refunds")).toBe(-r.incomeCents);
    expect(on(refund, "packages_owed")).toBe(-r.prepaidCents);
    expect(on(refund, "cash")).toBe(10000);
    expect(ledgerMethod("card_online")).toBe("card");
    expect(ledgerMethod("something_new")).toBe("other");
  });
});

describe("ledger: gift certificates and packages", () => {
  const gift = { createdDate: "2027-01-05", expiresOn: "2032-01-05" as string | null, initialCents: 10000, voidedDate: null as string | null, voidRefundCents: 0, voidMethod: null, voidedByOrderRefund: false, opening: false };
  it("counts gift certificates when Profit and loss does: cash on the sale day, accrual after expiry, never if it never expires", () => {
    const uses = [{ id: "u1", date: "2027-02-01", cents: 4000 }];
    const soon = giftEntries(gift, uses, "2027-03-01");
    expect([...soon.keys()].sort()).toEqual(["cash:count", "cash:use:u1"]);
    expect(soon.get("cash:count")!.lines).toEqual([{ account: "gifts_owed", debit: 10000, credit: 0 }, { account: "prepaid_kept", debit: 0, credit: 10000 }]);
    const later = giftEntries(gift, uses, "2032-01-06");
    expect(later.get("accrual:count")!.lines[0]).toEqual({ account: "gifts_owed", debit: 6000, credit: 0 });
    expect(giftEntries({ ...gift, expiresOn: null }, uses, "2099-01-01").has("accrual:count")).toBe(false);
    // Voided before it expired, with $20 handed back: accrual keeps the rest; both books show the money going back.
    const voided = giftEntries({ ...gift, voidedDate: "2027-03-01", voidRefundCents: 2000, voidMethod: "cash" }, uses, "2027-03-02");
    expect(voided.get("accrual:kept")!.lines[0]).toEqual({ account: "gifts_owed", debit: 4000, credit: 0 });
    expect(voided.get("void_refund")!.basis).toBe("both");
    expect(voided.get("cash:back")!.lines[0]).toEqual({ account: "prepaid_kept", debit: 2000, credit: 0 });
    for (const e of [...soon.values(), ...later.values(), ...voided.values()]) expect(isBalanced(e)).toBe(true);
  });
  it("posts a package's opening value, corrections, refunds and what was kept", () => {
    const m = packageEntries({ createdDate: "2027-01-02", priceCents: 20000, opening: true, closedDate: "2027-05-01", keptCents: 1500 }, [{ id: "c1", date: "2027-02-01", deltaCents: -5000 }], [{ id: "r1", date: "2027-05-01", cents: 3000, method: "cash" }]);
    expect(m.get("open")!.lines[1]).toEqual({ account: "packages_owed", debit: 0, credit: 25000 });
    expect(m.get("corr:c1")!.lines[0]).toEqual({ account: "packages_owed", debit: 5000, credit: 0 });
    expect(m.get("refund:r1")!.lines[1]).toEqual({ account: "cash", debit: 0, credit: 3000 });
    expect(m.get("kept")!.lines[1]).toEqual({ account: "prepaid_kept", debit: 0, credit: 1500 });
  });
});
