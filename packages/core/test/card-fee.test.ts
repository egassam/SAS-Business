import { describe, expect, it } from "vitest";
import { cardFeeCents, feePercentText } from "../src/card-fee.js";

describe("card fee", () => {
  it("is charged on credit cards only, rounded to the cent, and never above 3%", () => {
    expect(cardFeeCents(10000, 300, "credit")).toBe(300);
    expect(cardFeeCents(7500, 275, "credit")).toBe(206); // 206.25
    expect(cardFeeCents(10000, 300, "debit")).toBe(0);
    expect(cardFeeCents(10000, 300, "prepaid")).toBe(0);
    expect(cardFeeCents(10000, 300, "unknown")).toBe(0);
    expect(cardFeeCents(10000, 0, "credit")).toBe(0);
    expect(cardFeeCents(10000, 500, "credit")).toBe(300);
  });
  it("shows the percent", () => {
    expect(feePercentText(300)).toBe("3%");
    expect(feePercentText(250)).toBe("2.5%");
  });
});
