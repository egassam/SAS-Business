import { describe, expect, it } from "vitest";
import { contrastRatio } from "../src/brand.js";
import { GIFT_BAND_HEIGHT, GIFT_DESIGNS, GIFT_DESIGN_GROUPS, GIFT_DESIGN_IDS, easterDay, GIFT_HEADLINES, GIFT_HEADLINE_MAX, giftDesignInfo, giftLook, giftWordsProblem, seasonalGiftDesign } from "../src/gift-designs.js";

describe("gift certificate designs", () => {
  it("keeps the words readable on every design, including any brand color", () => {
    for (const id of GIFT_DESIGN_IDS) {
      for (const brand of [null, "#ffff00", "#00ff00", "#111111", "#ff69b4"]) {
        const l = giftLook(id, brand);
        expect(contrastRatio(l.ink, l.panel), `${id} ink`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(l.accent, l.panel), `${id} ${brand} accent`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it("draws the same art every time, inside the bands", () => {
    for (const id of GIFT_DESIGN_IDS) {
      const a = giftLook(id, "#7c3aed");
      expect(a).toEqual(giftLook(id, "#7c3aed"));
      expect(a.top.length).toBeGreaterThan(0);
      expect(a.bottom.length).toBeGreaterThan(0);
      for (const s of [...a.top, ...a.bottom]) {
        expect(s.d).toMatch(/^M/);
        expect(s.fill ?? s.stroke).toMatch(/^#[0-9a-f]{6}$/);
        expect(s.y).toBeGreaterThanOrEqual(-10);
        expect(s.y).toBeLessThanOrEqual(GIFT_BAND_HEIGHT + 10);
      }
    }
  });
  it("uses the business's color for Your colors", () => {
    expect(giftLook("brand", "#7c3aed").background).toBe("#7c3aed");
    expect(giftLook("brand", "not a color").background).toBe("#1d4ed8");
  });
  it("still knows older certificates' designs, and falls back to Classic", () => {
    for (const id of ["classic", "calm", "floral", "celebrate"]) expect(giftDesignInfo(id).id).toBe(id);
    expect(giftDesignInfo("gone").id).toBe("classic");
  });
  it("suggests a design for the time of year", () => {
    expect(seasonalGiftDesign("2026-12-03")).toBe("holiday");
    expect(seasonalGiftDesign("2026-12-31")).toBe("festive");
    expect(seasonalGiftDesign("2027-01-05")).toBe("festive");
    expect(seasonalGiftDesign("2027-01-20")).toBe("winter");
    expect(seasonalGiftDesign("2027-02-10")).toBe("hearts");
    expect(seasonalGiftDesign("2027-02-20")).toBe("winter");
    // Easter 2027 is March 28: three weeks before it, Easter.
    expect(seasonalGiftDesign("2027-03-05")).toBe("spring");
    expect(seasonalGiftDesign("2027-03-20")).toBe("easter");
    expect(seasonalGiftDesign("2027-03-28")).toBe("easter");
    expect(seasonalGiftDesign("2027-04-05")).toBe("spring");
    // Mother's Day 2027 is May 9; Father's Day June 20.
    expect(seasonalGiftDesign("2027-05-01")).toBe("mothers");
    expect(seasonalGiftDesign("2027-05-09")).toBe("mothers");
    expect(seasonalGiftDesign("2027-05-20")).toBe("spring");
    expect(seasonalGiftDesign("2027-06-15")).toBe("fathers");
    expect(seasonalGiftDesign("2027-07-04")).toBe("summer");
    expect(seasonalGiftDesign("2027-10-10")).toBe("autumn");
    // Thanksgiving 2026 is November 26; the holiday design follows it.
    expect(seasonalGiftDesign("2026-11-20")).toBe("thanksgiving");
    expect(seasonalGiftDesign("2026-11-27")).toBe("holiday");
  });
  it("knows Easter", () => {
    expect(easterDay(2026)).toBe("04-05");
    expect(easterDay(2027)).toBe("03-28");
    expect(easterDay(2028)).toBe("04-16");
  });
  it("puts every design in a group, with something to tell the AI helper", () => {
    for (const d of GIFT_DESIGNS) {
      expect(GIFT_DESIGN_GROUPS.map((g) => g.id)).toContain(d.group);
      expect(d.about.length).toBeGreaterThan(5);
      expect(d.headline.length).toBeLessThanOrEqual(GIFT_HEADLINE_MAX);
    }
    expect(new Set(GIFT_DESIGN_IDS).size).toBe(GIFT_DESIGN_IDS.length);
  });
  it("checks the words", () => {
    expect(GIFT_HEADLINES.every((h) => h.length <= GIFT_HEADLINE_MAX)).toBe(true);
    expect(giftWordsProblem({ headline: "Happy Holidays", goodFor: "One 60-minute massage" })).toBeNull();
    expect(giftWordsProblem({ headline: "x".repeat(41) })).toMatch(/40/);
    expect(giftWordsProblem({ goodFor: "x".repeat(81) })).toMatch(/80/);
  });
});
