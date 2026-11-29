import { describe, expect, it } from "vitest";
import { DARK_BG, LIGHT_BG, brandPalette, contrastRatio, ensureContrast, readableTextOn } from "../src/brand.js";

describe("brand colors", () => {
  it("computes known contrast ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });

  it("keeps colors that already pass", () => {
    expect(ensureContrast("#1d4ed8", "#ffffff")).toBe("#1d4ed8");
  });

  const samples = ["#ffeb3b", "#f8bbd0", "#00e5ff", "#7fff00", "#ffffff", "#000000", "#ff5722", "#9c27b0", "#a3c1ad"];
  it.each(samples)("makes %s readable on light and dark backgrounds", (color) => {
    const p = brandPalette(color);
    expect(contrastRatio(p.light.primary, LIGHT_BG)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.dark.primary, DARK_BG)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.light.onPrimary, p.light.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.dark.onPrimary, p.dark.primary)).toBeGreaterThanOrEqual(4.5);
  });

  it("reports when a color had to be adjusted", () => {
    expect(brandPalette("#ffeb3b").adjusted).toBe(true);
    expect(brandPalette("#1d4ed8").adjusted).toBe(false);
  });

  it("falls back to the SAS color for invalid input", () => {
    expect(brandPalette("red").light.primary).toBe("#1d4ed8");
  });

  it("picks readable text on a fill", () => {
    expect(readableTextOn("#ffff00")).toBe("#000000");
    expect(readableTextOn("#1d4ed8")).toBe("#ffffff");
  });
});
