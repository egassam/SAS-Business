import { describe, expect, it } from "vitest";
import { cancelPolicyLines, cancelPolicyText } from "../src/cancel-policy.js";

describe("cancellation policy", () => {
  it("asks for notice even with no fees, and says how to change online", () => {
    expect(cancelPolicyLines({ lateHours: 24, lateFeeCents: 0, noShowFeeCents: 0 })).toEqual([
      "Please give at least 24 hours' notice to cancel or change your appointment.",
      "You can cancel or change online, with the link in your confirmation email, until 24 hours before your appointment.",
    ]);
  });
  it("names the fees and the business's own notice window", () => {
    const lines = cancelPolicyLines({ lateHours: 48, lateFeeCents: 2500, noShowFeeCents: 5000 });
    expect(lines[0]).toContain("48 hours' notice");
    expect(lines[1]).toBe("Cancelling with less than 48 hours' notice has a $25.00 fee.");
    expect(lines[2]).toBe("Missing your appointment without notice has a $50.00 fee.");
  });
  it("adds the owner's own words last, and ignores a blank note", () => {
    expect(cancelPolicyLines({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0, note: "  Emergencies are always excused.  " }).at(-1)).toBe("Emergencies are always excused.");
    expect(cancelPolicyLines({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0, note: "   " })).toHaveLength(2);
    expect(cancelPolicyText({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0 })).toMatch(/^Please give at least 1 hour's notice/);
  });
});
