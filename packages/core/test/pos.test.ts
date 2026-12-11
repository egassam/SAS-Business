import { describe, expect, it } from "vitest";
import {
  cashAppPayLink,
  checkPayments,
  computeTotals,
  formatCents,
  isCashtag,
  isVenmoUsername,
  parseDollars,
  parsePercentBps,
  validateSale,
  venmoPayLink,
  type SaleLine,
} from "../src/pos.js";

const massage: SaleLine = { kind: "service", name: "60-minute massage", unitCents: 9000, quantity: 1, taxable: false };
const oil: SaleLine = { kind: "product", name: "Massage oil", unitCents: 1599, quantity: 2, taxable: true };

describe("sale totals", () => {
  it("adds items, tax on taxable items only, and a tip", () => {
    expect(computeTotals({ lines: [massage, oil], taxRateBps: 825, tipCents: 1800 })).toEqual({
      subtotalCents: 12198,
      surchargeCents: 0,
      discountCents: 0,
      taxCents: 264, // 8.25% of 31.98 = 2.638... -> 2.64
      tipCents: 1800,
      totalCents: 12198 + 264 + 1800,
    });
  });

  it("adds a credit card surcharge on top: no discount share, no tax", () => {
    const surcharge = { kind: "surcharge" as const, name: "Credit card surcharge (3%)", unitCents: 300, quantity: 1, taxable: true };
    const without = computeTotals({ lines: [massage, oil], orderDiscountCents: 1000, taxRateBps: 825 });
    const withIt = computeTotals({ lines: [massage, oil, surcharge], orderDiscountCents: 1000, taxRateBps: 825 });
    expect(withIt).toMatchObject({ subtotalCents: without.subtotalCents, taxCents: without.taxCents, surchargeCents: 300, totalCents: without.totalCents + 300 });
    expect(validateSale({ lines: [surcharge], orderDiscountCents: 100 })).toBe("The discount is more than the sale.");
  });

  it("applies line discounts before tax", () => {
    const t = computeTotals({ lines: [{ ...oil, discountCents: 598 }], taxRateBps: 1000 });
    expect(t).toMatchObject({ discountCents: 598, taxCents: 260, totalCents: 2600 + 260 });
  });

  it("shares a whole-sale discount across items so tax only counts the taxable share", () => {
    // $100 service (not taxed) + $100 product (taxed), $20 off the sale: $10 off each.
    const t = computeTotals({
      lines: [{ ...massage, unitCents: 10000 }, { ...oil, unitCents: 10000, quantity: 1 }],
      orderDiscountCents: 2000,
      taxRateBps: 1000,
    });
    expect(t).toMatchObject({ discountCents: 2000, taxCents: 900, totalCents: 18000 + 900 });
  });

  it("never loses a cent when sharing an odd discount", () => {
    const lines: SaleLine[] = [1, 2, 3].map((i) => ({ kind: "product", name: `P${i}`, unitCents: 333, quantity: 1, taxable: true }));
    const t = computeTotals({ lines, orderDiscountCents: 100, taxRateBps: 0 });
    expect(t.totalCents).toBe(999 - 100);
  });

  it("rounds tax half up", () => {
    expect(computeTotals({ lines: [{ ...oil, unitCents: 100, quantity: 1 }], taxRateBps: 50 }).taxCents).toBe(1); // 0.5 cents -> 1
    expect(computeTotals({ lines: [{ ...oil, unitCents: 100, quantity: 1 }], taxRateBps: 49 }).taxCents).toBe(0);
  });

  it("explains problems", () => {
    expect(validateSale({ lines: [] })).toMatch(/at least one/);
    expect(validateSale({ lines: [{ ...oil, discountCents: 99999 }] })).toMatch(/more than its price/);
    expect(validateSale({ lines: [massage], orderDiscountCents: 9001 })).toMatch(/more than the sale/);
    expect(validateSale({ lines: [{ ...massage, quantity: 0 }] })).toMatch(/Quantities/);
    expect(validateSale({ lines: [massage], taxRateBps: 5000 })).toMatch(/tax rate/);
    expect(validateSale({ lines: [massage, oil], tipCents: 500, taxRateBps: 825 })).toBeNull();
  });
});

describe("payments", () => {
  it("cash with change", () => {
    expect(checkPayments(9500, [{ method: "cash", amountCents: 9500, tenderedCents: 10000 }])).toEqual({ problem: null, changeCents: 500 });
  });
  it("split between cash and Venmo", () => {
    expect(checkPayments(12000, [{ method: "cash", amountCents: 2000 }, { method: "venmo", amountCents: 10000 }]).problem).toBeNull();
  });
  it("says what is still owed or overpaid", () => {
    expect(checkPayments(12000, [{ method: "check", amountCents: 10000, reference: "1042" }]).problem).toBe("$20.00 is still to be paid.");
    expect(checkPayments(12000, [{ method: "cashapp", amountCents: 12500 }]).problem).toBe("The payments are $5.00 more than the total.");
  });
  it("rejects change on non-cash and cash given that is too little", () => {
    expect(checkPayments(1000, [{ method: "venmo", amountCents: 1000, tenderedCents: 2000 }]).problem).toMatch(/Only cash/);
    expect(checkPayments(1000, [{ method: "cash", amountCents: 1000, tenderedCents: 500 }]).problem).toMatch(/less than/);
  });
});

describe("amounts and handles", () => {
  it("formats and parses money", () => {
    expect(formatCents(123456)).toBe("$1,234.56");
    expect(formatCents(5)).toBe("$0.05");
    expect(parseDollars("$1,234.5")).toBe(123450);
    expect(parseDollars("12")).toBe(1200);
    expect(parseDollars("1.234")).toBeNull();
    expect(parseDollars("abc")).toBeNull();
    expect(parsePercentBps("8.25%")).toBe(825);
  });
  it("builds Venmo and Cash App links with the amount and no note", () => {
    expect(venmoPayLink("Healing-Hands", 9550)).toBe("https://venmo.com/Healing-Hands?txn=pay&amount=95.50");
    expect(cashAppPayLink("HealingHands", 9550)).toBe("https://cash.app/$HealingHands/95.50");
    expect(venmoPayLink("Healing-Hands", 100)).not.toMatch(/note/);
  });
  it("checks usernames", () => {
    expect(isVenmoUsername("Healing-Hands")).toBe(true);
    expect(isVenmoUsername("ab")).toBe(false);
    expect(isCashtag("HealingHands")).toBe(true);
    expect(isCashtag("$HealingHands")).toBe(false);
  });
});

import { nextSessionValue } from "../src/pos.js";

describe("package session values", () => {
  it("splits evenly when it can", () => {
    expect(nextSessionValue(80000, 10, 0, 0)).toBe(8000);
    expect(nextSessionValue(80000, 10, 9, 72000)).toBe(8000);
  });
  it("gives the leftover cents to the last session so the total is exact", () => {
    let used = 0;
    const values: number[] = [];
    for (let i = 0; i < 3; i++) {
      const v = nextSessionValue(10000, 3, i, used);
      values.push(v);
      used += v;
    }
    expect(values).toEqual([3333, 3333, 3334]);
    expect(used).toBe(10000);
  });
  it("is zero when nothing is left", () => {
    expect(nextSessionValue(10000, 5, 5, 10000)).toBe(0);
  });
  it("after a correction, splits the value left over the sessions left, exactly", () => {
    // 10-pack for $800, 6 used ($480), corrected to 4 sessions left worth $250 (rate 6250).
    const price = 48000 + 25000;
    let used = 48000;
    const values: number[] = [];
    for (let i = 6; i < 10; i++) {
      const v = nextSessionValue(price, 10, i, used, 6250);
      values.push(v);
      used += v;
    }
    expect(values).toEqual([6250, 6250, 6250, 6250]);
    expect(used).toBe(price);
    expect(nextSessionValue(10000, 4, 1, 0, 3333)).toBe(3333);
    expect(nextSessionValue(10000, 4, 3, 6666)).toBe(3334);
  });
});

import { newGiftCode, normalizeGiftCode } from "../src/pos.js";
import { randomBytes } from "node:crypto";

describe("gift certificate codes", () => {
  it("look like GFT-XXXX-XXXX-XXXX with no confusable characters", () => {
    for (let i = 0; i < 200; i++) {
      const code = newGiftCode((n) => randomBytes(n));
      expect(code).toMatch(/^GFT-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    }
  });
  it("accept what people type, in any case and spacing", () => {
    expect(normalizeGiftCode("gft 7k3m q9xd 2wpa")).toBe("GFT-7K3M-Q9XD-2WPA");
    expect(normalizeGiftCode("7K3MQ9XD2WPA")).toBe("GFT-7K3M-Q9XD-2WPA");
    expect(normalizeGiftCode("GFT-7K3M-Q9XD-2WP")).toBeNull();
    expect(normalizeGiftCode("GFT-0O1I-Q9XD-2WPA")).toBeNull();
  });
});

import { giftExpired, giftExpiresOn, giftExpiryRule, giftExpiryText, giftHowTo, giftLongDate } from "../src/pos.js";

describe("gift certificate expiration", () => {
  it("is the same day, the chosen years later; February 29 lasts to March 1", () => {
    expect(giftExpiresOn("2026-12-09", 5)).toBe("2031-12-09");
    expect(giftExpiresOn("2028-02-29", 5)).toBe("2033-03-01");
    expect(giftExpiresOn("2026-12-09", null)).toBeNull();
  });
  it("is good through its last day", () => {
    expect(giftExpired("2031-12-09", "2031-12-09")).toBe(false);
    expect(giftExpired("2031-12-09", "2031-12-10")).toBe(true);
    expect(giftExpired(null, "2099-01-01")).toBe(false);
  });
  it("says so on the certificate and before buying", () => {
    expect(giftLongDate("2031-12-09")).toBe("December 9, 2031");
    expect(giftExpiryText("2031-12-09")).toBe("Expires December 9, 2031.");
    expect(giftExpiryText(null)).toBe("This certificate does not expire.");
    expect(giftExpiryRule(5)).toBe("Gift certificates expire 5 years after purchase.");
    expect(giftHowTo(null, null, "2031-12-09")).toBe("Show this code when you book or check out. Expires December 9, 2031.");
  });
});
