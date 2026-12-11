import { describe, expect, it } from "vitest";
import { cardFeeCents, feePercentText, surchargeBpsOn, surchargeLabel, surchargeNotice } from "../src/card-fee.js";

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

describe("surcharge", () => {
  const s = { bps: 300, startsOn: "2027-01-07" };
  it("is charged from its start date on", () => {
    expect(surchargeBpsOn(s, "2027-01-06")).toBe(0);
    expect(surchargeBpsOn(s, "2027-01-07")).toBe(300);
    expect(surchargeBpsOn({ bps: 300, startsOn: null }, "2026-12-11")).toBe(300);
    expect(surchargeBpsOn({ bps: 0, startsOn: null }, "2027-02-01")).toBe(0);
  });
  it("tells customers ahead, then states the rule", () => {
    expect(surchargeNotice(s, "2026-12-11")).toBe(
      "Starting January 7, 2027, a 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.",
    );
    expect(surchargeNotice(s, "2027-01-07")).toBe("A 3% surcharge applies to credit card payments. There is no surcharge on debit cards or cash.");
    expect(surchargeNotice({ bps: 0, startsOn: null }, "2027-01-07")).toBeNull();
    expect(surchargeLabel(250)).toBe("Credit card surcharge (2.5%)");
  });
});
