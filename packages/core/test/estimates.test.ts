import { describe, expect, it } from "vitest";
import { estimateDeposit, estimateStatus, estimateTotals, formatEstimateNumber } from "../src/index.js";

const line = (unitCents: number, over: object = {}) => ({ description: "x", quantityHundredths: 100, unitCents, taxable: false, optional: false, chosen: false, ...over });

describe("estimates", () => {
  it("counts an extra only when it's chosen, with its tax", () => {
    expect(estimateTotals([line(10000), line(5000, { optional: true, taxable: true })], 1000).totalCents).toBe(10000);
    expect(estimateTotals([line(10000), line(5000, { optional: true, chosen: true, taxable: true })], 1000)).toMatchObject({ subtotalCents: 15000, taxCents: 500, totalCents: 15500 });
  });
  it("works out the deposit from the total, never more than it", () => {
    expect(estimateDeposit(15500, "percent", 25)).toBe(3875);
    expect(estimateDeposit(15500, "amount", 5000)).toBe(5000);
    expect(estimateDeposit(4000, "amount", 5000)).toBe(4000);
    expect(estimateDeposit(100, "percent", 10)).toBe(0);
    expect(estimateDeposit(15500, null, 25)).toBe(0);
  });
  it("is good through its last day", () => {
    const e = { state: "sent" as const, expiresOn: "2027-01-10" };
    expect(estimateStatus(e, "2027-01-10")).toBe("sent");
    expect(estimateStatus(e, "2027-01-11")).toBe("expired");
    expect(estimateStatus({ ...e, state: "approved" }, "2027-02-01")).toBe("approved");
    expect(formatEstimateNumber(7)).toBe("EST-0007");
  });
});
