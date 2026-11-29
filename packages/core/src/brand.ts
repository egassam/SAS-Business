/**
 * Business branding with accessibility guaranteed. Owners pick any brand color;
 * these helpers derive versions that keep WCAG AA contrast (4.5:1 for text) on
 * light and dark backgrounds, so custom branding can never make the app unreadable.
 */
export const SAS_BRAND_COLOR = "#1d4ed8";
/** The hardest backgrounds a brand color sits on: the shaded panels (--surface-2) in each theme. */
export const LIGHT_BG = "#e9edf3";
export const DARK_BG = "#1c2740";
export const MIN_TEXT_CONTRAST = 4.5;

type Rgb = [number, number, number];

export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function toRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("")}`;
}

export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes the color toward black (on light backgrounds) or white (on dark) until it reaches the target contrast. */
export function ensureContrast(color: string, background: string, target = MIN_TEXT_CONTRAST): string {
  if (contrastRatio(color, background) >= target) return color.toLowerCase();
  const towards: Rgb = luminance(background) > 0.5 ? [0, 0, 0] : [255, 255, 255];
  const base = toRgb(color);
  for (let step = 1; step <= 100; step++) {
    const t = step / 100;
    const mixed = toHex(base.map((c, i) => c + (towards[i]! - c) * t) as Rgb);
    if (contrastRatio(mixed, background) >= target) return mixed;
  }
  return toHex(towards);
}

/** Black or white, whichever reads better on the given fill. */
export function readableTextOn(fill: string): string {
  return contrastRatio(fill, "#ffffff") >= contrastRatio(fill, "#000000") ? "#ffffff" : "#000000";
}

export interface BrandPalette {
  light: { primary: string; onPrimary: string };
  dark: { primary: string; onPrimary: string };
  adjusted: boolean;
}

export function brandPalette(color: string = SAS_BRAND_COLOR): BrandPalette {
  const source = isHexColor(color) ? color.toLowerCase() : SAS_BRAND_COLOR;
  const light = ensureContrast(source, LIGHT_BG);
  const dark = ensureContrast(source, DARK_BG);
  return {
    light: { primary: light, onPrimary: readableTextOn(light) },
    dark: { primary: dark, onPrimary: readableTextOn(dark) },
    adjusted: light !== source,
  };
}
