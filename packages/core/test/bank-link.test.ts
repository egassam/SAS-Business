import { describe, expect, it } from "vitest";
import { SUBSCRIPTION_PRICES, alreadyUploaded, bankLinkAccountType, bankLinkDays, bankLinkMonths, bankLinkStart, planPrice, plaidLine, stripeFcLine } from "../src/index.js";

describe("live bank connection (part 8)", () => {
  it("included in every plan for up to 5 accounts, then $2 each (owner, 2026-12-20)", () => {
    const base = planPrice(1, 1).totalCents;
    expect([0, 1, 5].map((n) => planPrice(1, 1, SUBSCRIPTION_PRICES, "monthly", n).totalCents)).toEqual([base, base, base]);
    const p = planPrice(1, 1, SUBSCRIPTION_PRICES, "monthly", 7);
    expect(p.lines.map((l) => [l.kind, l.quantity, l.cents])).toEqual([
      ["solo", 1, 4900],
      ["bank_link_extra", 2, 400],
    ]);
    expect(p.lines[1]!.label).toBe("2 more connected bank accounts");
    // Paying for the year: 10 months' price for each part.
    expect(planPrice(1, 1, SUBSCRIPTION_PRICES, "yearly", 7).lines[1]!.cents).toBe(4000);
  });

  it("where the first pull starts", () => {
    expect(bankLinkStart("2026-12-17", "2026-01-01")).toBe("2026-01-01");
    expect(bankLinkStart("2026-12-17", null)).toBe("2026-01-01");
    expect(bankLinkStart("2026-12-17", "2026-01-01", "2026-06")).toBe("2026-06-01");
    // Never more than 730 days back, never after today.
    expect(bankLinkStart("2026-12-17", "2020-01-01")).toBe("2024-12-18");
    expect(bankLinkStart("2026-12-17", "2027-01-01")).toBe("2026-12-17");
    expect(bankLinkDays("2026-12-01", "2026-12-17")).toBe(30);
    expect(bankLinkDays("2026-01-01", "2026-12-17")).toBe(351);
    expect(bankLinkDays("2020-01-01", "2026-12-17")).toBe(730);
    expect(bankLinkMonths("2026-12-17").slice(0, 2)).toEqual(["2026-12", "2026-11"]);
    expect(bankLinkMonths("2026-12-17")).toHaveLength(24);
    expect(bankLinkMonths("2026-12-17")[23]).toBe("2025-01");
  });

  it("provider lines become statement lines, money in positive", () => {
    expect(plaidLine({ transaction_id: "t1", account_id: "a", amount: 12.5, date: "2026-12-01", name: "FAKE COFFEE 123", merchant_name: "Fake Coffee" })).toEqual({
      date: "2026-12-01",
      amountCents: -1250,
      description: "Fake Coffee",
      ref: "plaid:t1",
    });
    expect(plaidLine({ transaction_id: "t2", account_id: "a", amount: -300, date: "2026-12-02", name: "Deposit" })!.amountCents).toBe(30000);
    expect(plaidLine({ transaction_id: "t3", account_id: "a", amount: 5, date: "2026-12-02", pending: true })).toBeNull();
    expect(plaidLine({ transaction_id: "t4", account_id: "a", amount: 5, date: "2026-12-02", iso_currency_code: "CAD" })).toBeNull();
    // 2026-12-02 03:00 UTC is still December 1 in Chicago.
    const t = { id: "fctxn_1", account: "fca_1", amount: -4200, currency: "usd", description: "Fake Supply", status: "posted" as const, transacted_at: Date.UTC(2026, 11, 2, 3) / 1000 };
    expect(stripeFcLine(t, "America/Chicago")).toEqual({ date: "2026-12-01", amountCents: -4200, description: "Fake Supply", ref: "stripe:fctxn_1" });
    expect(stripeFcLine({ ...t, status: "pending" })).toBeNull();
    expect(stripeFcLine({ ...t, status: "void" })).toBeNull();
  });

  it("lines already in from an uploaded statement are claimed once, nearest date first", () => {
    const uploaded = [
      { date: "2026-12-01", amountCents: -1250 },
      { date: "2026-12-03", amountCents: -1250 },
      { date: "2026-12-05", amountCents: 9900 },
    ];
    expect(alreadyUploaded([{ date: "2026-12-03", amountCents: -1250 }, { date: "2026-12-02", amountCents: -1250 }, { date: "2026-12-02", amountCents: -1250 }, { date: "2026-12-12", amountCents: 9900 }], uploaded)).toEqual([1, 0, -1, -1]);
    expect(bankLinkAccountType("credit")).toBe("liability");
    expect(bankLinkAccountType("depository")).toBe("asset");
  });
});
