import { describe, expect, it } from "vitest";
import {
  TAX_LINES,
  balanceSheet,
  defaultChart,
  defaultTaxLine,
  isBalanced,
  ownerMoneyEntry,
  partnershipCloseEntry,
  sharesOk,
  splitByShares,
  taxFormFor,
  taxLineReport,
  type TaxForm,
} from "../src/index.js";

describe("tax lines", () => {
  it("gives every income and expense account in every default chart a line on its business type's return", () => {
    for (const entity of ["sole_owner", "single_llc", "partnership", "s_corp", "c_corp"] as const) {
      const form = taxFormFor(entity);
      for (const a of defaultChart(entity)) {
        const line = defaultTaxLine(form, a);
        if (["income", "expense", "other_income", "other_expense"].includes(a.type)) expect(TAX_LINES[form].some((t) => t.id === line), `${entity} ${a.key}`).toBe(true);
        else expect(line).toBeNull();
      }
    }
    expect(taxFormFor("single_llc")).toBe("schedule_c");
    expect(defaultTaxLine("schedule_c", { key: "expense_rent", type: "expense" })).toBe("20b");
    expect(defaultTaxLine("1120s", { key: "expense_advertising", type: "expense" })).toBe("16");
    expect(defaultTaxLine("1065", { key: "refunds", type: "income" })).toBe("1b");
    expect(defaultTaxLine("schedule_c", { key: null, type: "income" })).toBe("1");
    expect(defaultTaxLine("1120", { key: null, type: "other_expense" })).toBe("26");
  });

  it("adds up profit and loss by tax line, with contra income on returns and allowances", () => {
    const form: TaxForm = "schedule_c";
    const r = taxLineReport(form, [
      { code: "4000", name: "Service sales", type: "income", contra: false, taxLine: "1", debitCents: 0, creditCents: 100000 },
      { code: "4100", name: "Product sales", type: "income", contra: false, taxLine: "1", debitCents: 0, creditCents: 20000 },
      { code: "4910", name: "Refunds", type: "income", contra: true, taxLine: "2", debitCents: 5000, creditCents: 0 },
      { code: "6000", name: "Rent", type: "expense", contra: false, taxLine: "20b", debitCents: 30000, creditCents: 0 },
      { code: "6990", name: "Mystery", type: "expense", contra: false, taxLine: null, debitCents: 700, creditCents: 0 },
      { code: "1000", name: "Checking", type: "asset", contra: false, taxLine: null, debitCents: 99999, creditCents: 0 },
    ]);
    expect(r.lines.find((x) => x.id === "1")!.cents).toBe(120000);
    expect(r.lines.find((x) => x.id === "2")!.cents).toBe(-5000);
    expect(r.incomeCents).toBe(115000);
    expect(r.deductionCents).toBe(30000);
    expect(r.profitCents).toBe(85000);
    expect(r.notOnReturn).toEqual([{ code: "6990", name: "Mystery", cents: 700 }]);
  });
});

describe("owner money and the partnership close", () => {
  it("posts money in and out to the right equity account for each business type", () => {
    const e = ownerMoneyEntry("sole_owner", { date: "2027-01-05", kind: "in", cents: 50000, owner: 0, moneyAccount: "checking" });
    expect(e.lines).toEqual([{ account: "checking", debit: 50000, credit: 0 }, { account: "owner_investment", debit: 0, credit: 50000 }]);
    expect(ownerMoneyEntry("partnership", { date: "2027-01-05", kind: "out", cents: 100, owner: 1, moneyAccount: "cash" }).lines[0]!.account).toBe("draws_1");
    expect(ownerMoneyEntry("s_corp", { date: "2027-01-05", kind: "out", cents: 100, owner: 0, moneyAccount: "cash" }).lines[0]!.account).toBe("distributions");
    expect(ownerMoneyEntry("c_corp", { date: "2027-01-05", kind: "out", cents: 100, owner: 0, moneyAccount: "cash" }).lines[0]!.account).toBe("dividends");
    expect(ownerMoneyEntry("c_corp", { date: "2027-01-05", kind: "in", cents: 100, owner: 0, moneyAccount: "cash" }).lines[1]!.account).toBe("paid_in_capital");
  });

  it("splits by shares without losing a cent, and checks shares add to 100%", () => {
    expect(splitByShares(100, [3333, 3333, 3334])).toEqual([33, 33, 34]);
    expect(splitByShares(101, [5000, 5000])).toEqual([51, 50]);
    expect(splitByShares(-101, [6000, 4000])).toEqual([-61, -40]);
    expect(sharesOk([6000, 4000])).toBe(true);
    expect(sharesOk([6000, 3000])).toBe(false);
    expect(sharesOk([])).toBe(false);
  });

  it("closes a partnership year: profit into capital by share, draws into capital", () => {
    const e = partnershipCloseEntry(2027, "cash", 90000, [6000, 4000], [20000, 0])!;
    expect(isBalanced(e)).toBe(true);
    expect(e.date).toBe("2027-12-31");
    const net = (k: string) => e.lines.filter((x) => x.account === k).reduce((t, x) => t + x.credit - x.debit, 0);
    expect(net("retained_earnings")).toBe(-90000);
    expect(net("capital_0")).toBe(54000 - 20000);
    expect(net("capital_1")).toBe(36000);
    expect(net("draws_0")).toBe(20000);
    // A loss comes off capital.
    const loss = partnershipCloseEntry(2027, "accrual", -1000, [5000, 5000], [0, 0])!;
    expect(loss.lines.find((x) => x.account === "retained_earnings")!.credit).toBe(1000);
    expect(partnershipCloseEntry(2027, "cash", 0, [5000, 5000], [0, 0])).toBeNull();
  });
});

describe("balance sheet", () => {
  it("shows balances the way people read them and always balances", () => {
    const b = balanceSheet(
      [
        { code: "1000", name: "Checking", type: "asset", key: "checking", netCents: 250000 },
        { code: "1590", name: "Accumulated depreciation", type: "asset", key: "accumulated_depreciation", netCents: -10000 },
        { code: "2100", name: "Business credit card", type: "liability", key: "credit_card", netCents: -30000 },
        { code: "3000", name: "Owner's investment", type: "equity", key: "owner_investment", netCents: -100000 },
        { code: "3100", name: "Owner's draws", type: "equity", key: "owner_draws", netCents: 40000 },
        { code: "3900", name: "Retained earnings", type: "equity", key: "retained_earnings", netCents: 0 },
      ],
      70000,
      80000,
    );
    expect(b.assets.map((a) => a.cents)).toEqual([250000, -10000]);
    expect(b.liabilities[0]!.cents).toBe(30000);
    expect(b.equity).toEqual([
      { code: "3000", name: "Owner's investment", cents: 100000 },
      { code: "3100", name: "Owner's draws", cents: -40000 },
      { code: "3900", name: "Retained earnings", cents: 70000 },
      { code: "", name: "Profit this year", cents: 80000 },
    ]);
    expect(b.assetsCents).toBe(b.liabilitiesCents + b.equityCents);
  });
});
