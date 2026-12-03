import { describe, expect, it } from "vitest";
import { AD_CODE_PATTERN, AD_GOAL_IDS, AD_LIMITS, EMPTY_AD_COPY, adBudget, adCodeBase, adCopyProblem, adIdeas, adLink, adNumbers, adWarnings } from "../src/index.js";

const copy = (o: Partial<typeof EMPTY_AD_COPY>) => ({ ...EMPTY_AD_COPY, ...o });

describe("ads", () => {
  it("starts every goal with wording that fits the platforms and passes its own checks", () => {
    for (const templateId of ["massage", "salon", "restaurant", "unknown"]) {
      for (const goal of AD_GOAL_IDS) {
        const c = adIdeas(goal, templateId, "A Very Long Business Name For Testing Wellness");
        expect(adCopyProblem(c)).toBeNull();
        expect(c.googleHeadlines.length).toBeGreaterThanOrEqual(AD_LIMITS.googleHeadline.min);
        expect(c.googleDescriptions.length).toBeGreaterThanOrEqual(AD_LIMITS.googleDescription.min);
        expect(adWarnings(c)).toEqual([]);
        expect(c.headline.length).toBeLessThanOrEqual(AD_LIMITS.headline.show);
      }
    }
  });

  it("refuses Google headlines over 30 characters and descriptions over 90", () => {
    expect(adCopyProblem(copy({ googleHeadlines: ["a".repeat(31)] }))).toMatch(/headline 1 is 31 characters/);
    expect(adCopyProblem(copy({ googleDescriptions: ["ok", "a".repeat(91)] }))).toMatch(/description 2/);
    expect(adCopyProblem(copy({ googleHeadlines: Array(16).fill("Hi") }))).toMatch(/up to 15/);
  });

  it("warns when an ad says or hints the reader has a health condition", () => {
    for (const t of ["Is your back pain getting worse?", "Are you stressed out?", "Suffering from migraines? We can help.", "Tired of your sciatica?"]) {
      expect(adWarnings(copy({ primaryText: t })).map((w) => w.where)).toEqual(["facebook"]);
    }
    expect(adWarnings(copy({ googleHeadlines: ["Do you have arthritis", "Book Now", "Open Today"], googleDescriptions: ["One", "Two"] }))[0]!.where).toBe("google");
    // Saying what you offer is fine.
    for (const t of ["Massage for back pain relief.", "Deep tissue massage to ease tension.", "Your first massage, special price.", "Book your massage today."]) {
      expect(adWarnings(copy({ primaryText: t }))).toEqual([]);
    }
  });

  it("warns about cures, client quotes, shouting and Google's punctuation", () => {
    expect(adWarnings(copy({ primaryText: "Guaranteed to fix it." }))[0]!.text).toMatch(/cures or guaranteed/);
    expect(adWarnings(copy({ primaryText: '"Best massage of my life" - Maria' }))[0]!.text).toMatch(/written permission/);
    const g = adWarnings(copy({ googleHeadlines: ["Book Now!", "FREE Upgrade", "Open Today"], googleDescriptions: ["One", "Two"] })).map((w) => w.text);
    expect(g.some((t) => /exclamation marks in headlines/.test(t))).toBe(true);
    expect(g.some((t) => /all capitals/.test(t))).toBe(true);
    expect(adWarnings(copy({ primaryText: "Wow!!" }))[0]!.text).toMatch(/one exclamation/);
    expect(adWarnings(copy({ googleHeadlines: ["One"] }))[0]!.text).toMatch(/at least 3 headlines and 2/);
  });

  it("makes codes and links", () => {
    expect(adCodeBase("Holiday Gift Cards — Facebook!")).toBe("holiday-gift-cards-facebook");
    expect(adCodeBase("???")).toBe("ad");
    expect(AD_CODE_PATTERN.test("holiday-gift-cards-k3x9")).toBe(true);
    expect(AD_CODE_PATTERN.test("-bad")).toBe(false);
    expect(AD_CODE_PATTERN.test("Bad")).toBe(false);
    expect(adLink("https://example.com/", "/book/healing-hands", "gift-k3x9")).toBe("https://example.com/book/healing-hands?ad=gift-k3x9");
  });

  it("works out what each booking and new client cost", () => {
    const n = adNumbers({ spendCents: 10000, impressions: 5000, clicks: 80, bookings: 5, newClients: 4, salesCents: 45000 });
    expect(n.costPerClickCents).toBe(125);
    expect(n.costPerBookingCents).toBe(2000);
    expect(n.costPerNewClientCents).toBe(2500);
    expect(n.returnPerDollar).toBe(4.5);
    expect(adNumbers({ spendCents: 0, impressions: 0, clicks: 0, bookings: 2, newClients: 1, salesCents: 100 })).toMatchObject({ costPerBookingCents: null, returnPerDollar: null });
    expect(adBudget(1000, "2026-12-01", "2026-12-07")).toEqual({ days: 7, totalCents: 7000 });
    expect(adBudget(1000, "2026-12-07", "2026-12-01").days).toBeNull();
  });
});
