import { describe, expect, it } from "vitest";
import { cancelPolicyLines, cancelPolicyText } from "../src/cancel-policy.js";

describe("cancellation policy", () => {
  it("asks for notice even with no fees, and says how to change online", () => {
    expect(cancelPolicyLines({ lateHours: 24, lateFeeCents: 0, noShowFeeCents: 0 })).toEqual([
      "Please give more than 24 hours' notice to cancel or change your appointment.",
      "You can cancel or change online, with the link in your confirmation email, until 24 hours before your appointment. After that, you must contact us.",
    ]);
  });
  it("names the fees and the business's own notice window", () => {
    const lines = cancelPolicyLines({ lateHours: 48, lateFeeCents: 2500, noShowFeeCents: 5000 });
    expect(lines[0]).toContain("48 hours' notice");
    expect(lines[1]).toBe("Cancelling with 48 hours' notice or less has a $25.00 fee.");
    expect(lines[2]).toBe("Missing your appointment without notice has a $50.00 fee.");
    expect(lines[3]).toBe("An unpaid cancellation or no-show charge must be paid before you can book again.");
  });
  it("can charge the full price of the appointment for a late cancellation", () => {
    const lines = cancelPolicyLines({ lateHours: 24, lateFeeCents: 2500, lateFullPrice: true, noShowFeeCents: 0 });
    expect(lines[1]).toBe("Cancelling with 24 hours' notice or less is charged the full price of your appointment, unless the time can be filled by another client.");
    expect(lines.join(" ")).not.toContain("$25.00");
    expect(lines.at(-1)).toContain("After that, you must contact us.");
    const both = cancelPolicyLines({ lateHours: 24, lateFeeCents: 0, lateFullPrice: true, noShowFeeCents: 4000, noShowFullPrice: true });
    expect(both[2]).toBe("Missing your appointment without notice is charged the full price of your appointment.");
    expect(both.join(" ")).not.toContain("$40.00");
  });
  it("adds the owner's own words last, and ignores a blank note", () => {
    expect(cancelPolicyLines({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0, note: "  Emergencies are always excused.  " }).at(-1)).toBe("Emergencies are always excused.");
    expect(cancelPolicyLines({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0, note: "   " })).toHaveLength(2);
    expect(cancelPolicyText({ lateHours: 1, lateFeeCents: 0, noShowFeeCents: 0 })).toMatch(/^Please give more than 1 hour's notice/);
  });
  it("says how deposits work when a service takes one", () => {
    const lines = cancelPolicyLines({ lateHours: 24, lateFeeCents: 0, noShowFeeCents: 0, deposits: true });
    expect(lines.join(" ")).toContain("Some services need a deposit when you book online. It comes off the price at your visit. It is refunded to your card if you cancel with more than 24 hours' notice");
    expect(cancelPolicyLines({ lateHours: 24, lateFeeCents: 0, noShowFeeCents: 0 }).join(" ")).not.toContain("deposit");
  });
});
