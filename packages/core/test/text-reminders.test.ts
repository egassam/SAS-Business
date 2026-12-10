import { describe, expect, it } from "vitest";
import { reminderText, textDate, usPhoneE164 } from "../src/index.js";

describe("text reminders", () => {
  it("reads US numbers however they're typed", () => {
    expect(usPhoneE164("(785) 555-0100")).toBe("+17855550100");
    expect(usPhoneE164("1-785-555-0100")).toBe("+17855550100");
    expect(usPhoneE164("+1 785.555.0100")).toBe("+17855550100");
    expect(usPhoneE164("555-0100")).toBeNull();
    expect(usPhoneE164("(085) 555-0100")).toBeNull();
    expect(usPhoneE164("")).toBeNull();
    expect(usPhoneE164(null)).toBeNull();
  });
  it("writes the date short", () => {
    expect(textDate("2026-12-11")).toBe("Fri, Dec 11");
  });
  it("starts with the business, has no client details, and says how to stop", () => {
    const t = reminderText({ business: "BCS Wellness", date: "2026-12-11", minute: 600, phone: "(785) 555-0100", phoneVia: "text" });
    expect(t).toBe("BCS Wellness: Reminder of your appointment Fri, Dec 11 at 10:00 AM. To change it, text (785) 555-0100. Reply STOP to opt out.");
    const l = reminderText({ business: "BCS Wellness", date: "2026-12-11", minute: 600, changeLink: "https://app.example.com/visit#abc" });
    expect(l).toContain("Change or cancel: https://app.example.com/visit#abc");
    expect(reminderText({ business: "BCS Wellness", date: "2026-12-11", minute: 600 })).toBe("BCS Wellness: Reminder of your appointment Fri, Dec 11 at 10:00 AM. Reply STOP to opt out.");
  });
});
