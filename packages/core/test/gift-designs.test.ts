import { describe, expect, it } from "vitest";
import { contrastRatio } from "../src/brand.js";
import { GIFT_BAND_HEIGHT, GIFT_DESIGN_IDS, GIFT_HEADLINES, GIFT_HEADLINE_MAX, giftDesignInfo, giftLook, giftWordsProblem, seasonalGiftDesign } from "../src/gift-designs.js";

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
    expect(seasonalGiftDesign("2027-05-01")).toBe("floral");
    expect(seasonalGiftDesign("2027-07-04")).toBe("relax");
  });
  it("checks the words", () => {
    expect(GIFT_HEADLINES.every((h) => h.length <= GIFT_HEADLINE_MAX)).toBe(true);
    expect(giftWordsProblem({ headline: "Happy Holidays", goodFor: "One 60-minute massage" })).toBeNull();
    expect(giftWordsProblem({ headline: "x".repeat(41) })).toMatch(/40/);
    expect(giftWordsProblem({ goodFor: "x".repeat(81) })).toMatch(/80/);
  });
});
