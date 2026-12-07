import { describe, expect, it } from "vitest";
import { EMPTY_PAGE, mapLink, openingHours, pageProblem } from "../src/business-page.js";

describe("business page", () => {
  it("checks links and email", () => {
    expect(pageProblem(EMPTY_PAGE)).toBeNull();
    expect(pageProblem({ ...EMPTY_PAGE, instagram: "@healinghands" })).toBe("Enter the Instagram link as a full web address, starting with https://.");
    expect(pageProblem({ ...EMPTY_PAGE, website: "javascript:alert(1)" })).toMatch(/website link/);
    expect(pageProblem({ ...EMPTY_PAGE, email: "hello" })).toMatch(/email address/);
    expect(pageProblem({ ...EMPTY_PAGE, instagram: "https://instagram.com/healinghands", email: "hello@example.com" })).toBeNull();
  });
  it("works out opening hours from the team's working hours, Monday first", () => {
    const h = openingHours([
      { weekday: 1, startMinute: 9 * 60, endMinute: 17 * 60 },
      { weekday: 1, startMinute: 12 * 60, endMinute: 19 * 60 + 30 },
      { weekday: 6, startMinute: 10 * 60, endMinute: 14 * 60 },
    ]);
    expect(h[0]).toEqual({ day: "Monday", text: "9 AM to 7:30 PM" });
    expect(h[1]).toEqual({ day: "Tuesday", text: "Closed" });
    expect(h[5]).toEqual({ day: "Saturday", text: "10 AM to 2 PM" });
    expect(h[6]).toEqual({ day: "Sunday", text: "Closed" });
    expect(openingHours([{ weekday: 2, startMinute: 0, endMinute: 12 * 60 }])[1]!.text).toBe("12 AM to 12 PM");
    // A lunch break shows; another person working through it fills the gap.
    const split = [
      { weekday: 1 as const, startMinute: 9 * 60 + 15, endMinute: 11 * 60 + 30 },
      { weekday: 1 as const, startMinute: 14 * 60, endMinute: 18 * 60 },
    ];
    expect(openingHours(split)[0]!.text).toBe("9:15 AM to 11:30 AM, 2 PM to 6 PM");
    expect(openingHours([...split, { weekday: 1 as const, startMinute: 11 * 60, endMinute: 14 * 60 }])[0]!.text).toBe("9:15 AM to 6 PM");
  });
  it("links an address to a map", () => {
    expect(mapLink("12 Elm St,\n Springfield, IL")).toBe("https://www.google.com/maps/search/?api=1&query=12%20Elm%20St%2C%20Springfield%2C%20IL");
  });
});
