import { describe, expect, it } from "vitest";
import { applicationProblem, extraTexts, textParts, textingPriceText, type TextingApplication } from "../src/texting.js";
import { reminderText } from "../src/text-reminders.js";

const ok: TextingApplication = { legalName: "Riley Example", businessType: "sole", ein: "", website: "https://example.com", address1: "1 Main St", address2: "", city: "Manhattan", state: "KS", zip: "66502", firstName: "Riley", lastName: "Example", email: "riley@example.com", phone: "(785) 555-0100" };

describe("texting add-on", () => {
  it("counts texts the way the carriers do", () => {
    expect([1, 160, 161, 306, 307].map((n) => textParts("a".repeat(n)))).toEqual([1, 1, 2, 2, 3]);
    expect(textParts("é".repeat(160))).toBe(1);
    expect(textParts("€".repeat(80))).toBe(1);
    expect(textParts("€".repeat(81))).toBe(2);
    // One curly apostrophe makes it the shorter kind.
    expect(textParts(`’${"a".repeat(69)}`)).toBe(1);
    expect(textParts(`’${"a".repeat(70)}`)).toBe(2);
    expect(textParts(reminderText({ business: "Healing Hands", date: "2026-12-08", minute: 600, phone: "(785) 555-0100" }))).toBe(1);
  });

  it("extra texts and the price in words", () => {
    expect([0, 500, 501, 620].map(extraTexts)).toEqual([0, 0, 1, 120]);
    expect(textingPriceText()).toBe("$25.00 once to set up, then $15.00 a month with 500 texts. Past 500, you choose: 3 cents a text, or stop until next month.");
  });

  it("checks the application, and never takes a tax number from a sole proprietor", () => {
    expect(applicationProblem(ok)).toBeNull();
    expect(applicationProblem({ ...ok, ein: "123-45-6789" })).toMatch(/Never enter a Social Security number/);
    expect(applicationProblem({ ...ok, businessType: "company" })).toMatch(/EIN/);
    expect(applicationProblem({ ...ok, businessType: "company", ein: "12-3456789" })).toBeNull();
    expect(applicationProblem({ ...ok, website: "example" })).toMatch(/website/);
    expect(applicationProblem({ ...ok, zip: "1" })).toMatch(/ZIP/);
    expect(applicationProblem({ ...ok, phone: "555-0100" })).toMatch(/10-digit/);
  });
});
