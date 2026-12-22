import { describe, expect, it } from "vitest";
import { isOnlineType, onlineTypeLabel, onlineTypes } from "../src/index.js";

// Bank account (ACH) and Cash App Pay besides cards (owner, 2026-12-22).
describe("ways to pay online", () => {
  it("is cards only until the business turns the others on", () => {
    expect(onlineTypes({ achPayments: false, cashAppPayments: false })).toEqual(["card"]);
    expect(onlineTypes({ achPayments: true, cashAppPayments: false })).toEqual(["card", "us_bank_account"]);
    expect(onlineTypes({ achPayments: true, cashAppPayments: true })).toEqual(["card", "us_bank_account", "cashapp"]);
  });
  it("labels a payment by how it was made; an older payment with none was a card", () => {
    expect(onlineTypeLabel("us_bank_account")).toBe("Bank account (ACH)");
    expect(onlineTypeLabel("cashapp")).toBe("Cash App Pay");
    expect(onlineTypeLabel(null)).toBe("Card");
    expect(isOnlineType("link")).toBe(false);
  });
});
