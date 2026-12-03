/**
 * Gift certificate designs. Each design is a background color, a decorated band
 * along the top and bottom (simple vector shapes), and a light center panel that
 * holds the words, so the text always has strong contrast. The same shapes are
 * drawn on screen (SVG), on paper and in the emailed PDF, so the certificate looks
 * the same everywhere.
 */
import { SAS_BRAND_COLOR, ensureContrast, isHexColor, readableTextOn } from "./brand.js";

/** One shape in a band (the band is 400 by 70). `d` is an SVG path drawn around 0,0, then scaled, turned and moved. */
export interface GiftShape {
  d: string;
  x: number;
  y: number;
  /** Scale (default 1). */
  s?: number;
  /** Turn, in degrees. */
  r?: number;
  fill?: string;
  stroke?: string;
  /** Line width, before scaling. */
  w?: number;
  /** Opacity, 0 to 1. */
  o?: number;
}

export const GIFT_BAND_WIDTH = 400;
export const GIFT_BAND_HEIGHT = 70;

export interface GiftLook {
  id: GiftDesign;
  label: string;
  /** Around the panel and behind the bands. */
  background: string;
  /** The center panel, where all the words are. */
  panel: string;
  /** Words on the panel. */
  ink: string;
  /** The amount, the words at the top and "Gift certificate" (4.5:1 or more on the panel). */
  accent: string;
  top: GiftShape[];
  bottom: GiftShape[];
}

export const GIFT_DESIGNS = [
  { id: "holiday", label: "Holiday", season: true, accent: "#b91c1c", headline: "Happy Holidays" },
  { id: "winter", label: "Winter", season: true, accent: "#1e40af", headline: "Warm Winter Wishes" },
  { id: "festive", label: "New Year", season: true, accent: "#854d0e", headline: "Happy New Year" },
  { id: "hearts", label: "Hearts", season: true, accent: "#be123c", headline: "With Love" },
  { id: "relax", label: "Relax", season: false, accent: "#3f6212", headline: "Time to Relax" },
  { id: "calm", label: "Calm", season: false, accent: "#0f766e", headline: "A Gift of Calm" },
  { id: "floral", label: "Floral", season: false, accent: "#be185d", headline: "Just for You" },
  { id: "celebrate", label: "Celebrate", season: false, accent: "#b45309", headline: "Happy Birthday" },
  { id: "classic", label: "Classic", season: false, accent: "#1d4ed8", headline: "A Gift for You" },
  { id: "brand", label: "Your colors", season: false, accent: SAS_BRAND_COLOR, headline: "A Gift for You" },
] as const;
export type GiftDesign = (typeof GIFT_DESIGNS)[number]["id"];
export const GIFT_DESIGN_IDS = GIFT_DESIGNS.map((d) => d.id) as GiftDesign[];

/** Words for the top of the certificate; anyone can type their own instead. */
export const GIFT_HEADLINES = [
  "Happy Holidays",
  "Merry Christmas",
  "Season's Greetings",
  "Happy Hanukkah",
  "Warm Winter Wishes",
  "Happy New Year",
  "With Love",
  "Happy Valentine's Day",
  "Happy Mother's Day",
  "Happy Father's Day",
  "Happy Birthday",
  "Congratulations",
  "Thank You",
  "Just for You",
  "Time to Relax",
  "A Gift of Calm",
  "A Gift for You",
] as const;

export const GIFT_HEADLINE_MAX = 40;
export const GIFT_GOOD_FOR_MAX = 80;

export const giftDesignInfo = (id: string) => GIFT_DESIGNS.find((d) => d.id === id) ?? GIFT_DESIGNS.find((d) => d.id === "classic")!;

/** The design that suits the time of year (YYYY-MM-DD), chosen first when selling. */
export function seasonalGiftDesign(date: string): GiftDesign {
  const md = date.slice(5, 10);
  if (md >= "11-15" && md <= "12-26") return "holiday";
  if (md >= "12-27" || md <= "01-10") return "festive";
  if (md >= "01-11" && md <= "02-14") return md >= "02-01" ? "hearts" : "winter";
  if (md >= "04-20" && md <= "05-14") return "floral";
  return "relax";
}

// ---- Shapes -----------------------------------------------------------------------------

const circle = (r: number) => `M${-r} 0a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const ellipse = (rx: number, ry: number) => `M${-rx} 0a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
function star(outer: number, inner: number, points = 5): string {
  const parts: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 ? inner : outer;
    const a = (Math.PI * i) / points - Math.PI / 2;
    parts.push(`${i ? "L" : "M"}${(rad * Math.cos(a)).toFixed(2)} ${(rad * Math.sin(a)).toFixed(2)}`);
  }
  return `${parts.join("")}Z`;
}
const SNOWFLAKE = "M0-10V10M-8.66-5L8.66 5M-8.66 5L8.66-5M-3-8L0-5.5L3-8M-3 8L0 5.5L3 8M-8.4-1.2L-6.1 0L-8.4 1.2M8.4-1.2L6.1 0L8.4 1.2";
const HEART = "M0 7C-9 1-11-4-7.5-7.5C-4.8-10-1.2-8.6 0-5.6C1.2-8.6 4.8-10 7.5-7.5C11-4 9 1 0 7Z";
const LEAF = "M0-10C6-5 6 5 0 10C-6 5-6-5 0-10Z";
const NEEDLE = "M0-9C1.4-4 1.4 4 0 9C-1.4 4-1.4-4 0-9Z";
const DIAMOND = "M0-6L6 0L0 6L-6 0Z";
const CONFETTI = "M-4-1.6H4V1.6H-4Z";

/** Same numbers every time for a design, so the art never changes between screen, paper and PDF. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

/** The same band moved along, for art that has a right way up (stones resting on the ground). */
const shift = (shapes: GiftShape[], by: number): GiftShape[] => shapes.map((p) => ({ ...p, x: (p.x + by) % GIFT_BAND_WIDTH }));

/** The bottom band: the top band turned upside down and shifted, so the two ends differ a little. */
const flip = (shapes: GiftShape[], shift = 17): GiftShape[] =>
  shapes.map((p) => ({ ...p, x: (p.x + shift) % GIFT_BAND_WIDTH, y: GIFT_BAND_HEIGHT - p.y, r: p.r ? -p.r : p.r }));

function holidayBand(ornaments = true): GiftShape[] {
  const rnd = random(11);
  const out: GiftShape[] = [];
  const greens = ["#15803d", "#22c55e", "#166534", "#4ade80"];
  // A pine garland that dips between hanging points.
  for (let x = -6; x <= 406; x += 5) {
    const y = 16 + 7 * Math.sin((x / 400) * Math.PI * 4) ** 2;
    out.push({ d: NEEDLE, x, y: y - 4, r: -50 + rnd() * 20, s: 0.9, fill: greens[Math.floor(rnd() * 4)]! });
    out.push({ d: NEEDLE, x: x + 2, y: y + 4, r: 50 - rnd() * 20, s: 0.9, fill: greens[Math.floor(rnd() * 4)]! });
  }
  if (!ornaments) {
    // Berries along the garland instead of hanging ornaments (which would hang upside down at the bottom).
    for (let i = 0; i < 18; i++) out.push({ d: circle(3), x: 12 + i * 22.5, y: 18 + 7 * Math.sin(((12 + i * 22.5) / 400) * Math.PI * 4) ** 2, fill: i % 3 ? "#dc2626" : "#facc15" });
    return out;
  }
  const colors = ["#dc2626", "#facc15", "#ffffff", "#dc2626"];
  for (let i = 0; i < 9; i++) {
    const x = 22 + i * 45;
    const drop = 36 + (i % 3) * 8;
    out.push({ d: `M0 0V${drop - 22}`, x, y: 20, stroke: "#fde68a", w: 1 });
    out.push({ d: circle(6), x, y: drop + 4, fill: colors[i % 4]! });
    out.push({ d: "M-2-1H2V2H-2Z", x, y: drop - 3, fill: "#fde68a" });
  }
  return out;
}

function snowBand(seed: number, colors: string[], density = 16): GiftShape[] {
  const rnd = random(seed);
  const out: GiftShape[] = [];
  for (let i = 0; i < density; i++) {
    const x = (i + rnd() * 0.8) * (GIFT_BAND_WIDTH / density);
    out.push({ d: SNOWFLAKE, x, y: 12 + rnd() * 44, s: 0.6 + rnd() * 0.8, r: rnd() * 30, stroke: colors[i % colors.length]!, w: 1.6, o: 0.7 + rnd() * 0.3 });
  }
  for (let i = 0; i < 26; i++) out.push({ d: circle(1.4), x: rnd() * 400, y: 6 + rnd() * 58, fill: colors[0]!, o: 0.6 });
  return out;
}

function starBand(): GiftShape[] {
  const rnd = random(23);
  const out: GiftShape[] = [];
  const golds = ["#facc15", "#fde68a", "#eab308"];
  for (let i = 0; i < 14; i++) out.push({ d: star(8, 3.4), x: (i + rnd() * 0.7) * 29, y: 14 + rnd() * 42, s: 0.5 + rnd() * 0.9, r: rnd() * 40, fill: golds[i % 3]! });
  for (let i = 0; i < 40; i++) out.push({ d: circle(1.2), x: rnd() * 400, y: 4 + rnd() * 62, fill: "#fde68a", o: 0.5 + rnd() * 0.5 });
  return out;
}

function heartBand(): GiftShape[] {
  const rnd = random(5);
  const colors = ["#e11d48", "#fb7185", "#be123c", "#fda4af"];
  return Array.from({ length: 15 }, (_, i) => ({ d: HEART, x: (i + 0.2 + rnd() * 0.6) * 27, y: 16 + rnd() * 38, s: 0.6 + rnd() * 0.7, r: -20 + rnd() * 40, fill: colors[i % 4]! }));
}

function relaxBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const stones = ["#78716c", "#a8a29e", "#57534e", "#d6d3d1"];
  // Little stacks of smooth stones with leaves between them.
  for (let i = 0; i < 6; i++) {
    const x = 30 + i * 68;
    const base = 58;
    [16, 12, 8].forEach((rx, k) => out.push({ d: ellipse(rx, 5.5 - k * 0.8), x, y: base - k * 10, fill: stones[(i + k) % 4]! }));
    out.push({ d: LEAF, x: x + 30, y: 30, r: 35, fill: "#65a30d" });
    out.push({ d: LEAF, x: x + 38, y: 38, r: 80, s: 0.8, fill: "#84cc16" });
    out.push({ d: "M0 0C4 8 6 14 6 24", x: x + 33, y: 24, stroke: "#4d7c0f", w: 1.2 });
  }
  return out;
}

function waveBand(): GiftShape[] {
  const line = (y: number, amp: number) => {
    let d = `M-20 ${y}`;
    for (let x = -20; x < 420; x += 40) d += `Q${x + 10} ${y - amp} ${x + 20} ${y}T${x + 40} ${y}`;
    return d;
  };
  return [
    { d: line(20, 8), x: 0, y: 0, stroke: "#99f6e4", w: 3 },
    { d: line(35, 10), x: 0, y: 0, stroke: "#5eead4", w: 3, o: 0.9 },
    { d: line(50, 8), x: 0, y: 0, stroke: "#ccfbf1", w: 2.5, o: 0.8 },
  ];
}

function flowerBand(): GiftShape[] {
  const rnd = random(31);
  const out: GiftShape[] = [];
  const petals = ["#ec4899", "#f9a8d4", "#db2777"];
  for (let i = 0; i < 9; i++) {
    const x = 20 + i * 46 + rnd() * 8;
    const y = 22 + rnd() * 26;
    const s = 0.8 + rnd() * 0.5;
    out.push({ d: LEAF, x: x + 12 * s, y: y + 8 * s, r: 60, s: 0.8 * s, fill: "#16a34a" });
    out.push({ d: LEAF, x: x - 12 * s, y: y + 8 * s, r: -60, s: 0.8 * s, fill: "#22c55e" });
    for (let k = 0; k < 5; k++) {
      const a = (k * 2 * Math.PI) / 5;
      out.push({ d: circle(5), x: x + 6 * s * Math.cos(a), y: y + 6 * s * Math.sin(a), s, fill: petals[i % 3]! });
    }
    out.push({ d: circle(3.6), x, y, s, fill: "#facc15" });
  }
  return out;
}

function confettiBand(): GiftShape[] {
  const rnd = random(7);
  const colors = ["#f59e0b", "#ef4444", "#3b82f6", "#10b981", "#a855f7", "#ec4899"];
  return Array.from({ length: 46 }, (_, i) => ({
    d: i % 3 === 0 ? circle(2.6) : i % 3 === 1 ? CONFETTI : star(4, 1.8),
    x: rnd() * 400,
    y: 6 + rnd() * 58,
    r: rnd() * 180,
    s: 0.9 + rnd() * 0.6,
    fill: colors[i % colors.length]!,
  }));
}

function classicBand(gold: string): GiftShape[] {
  const out: GiftShape[] = [
    { d: "M0 18H400", x: 0, y: 0, stroke: gold, w: 1.5 },
    { d: "M0 52H400", x: 0, y: 0, stroke: gold, w: 1.5 },
  ];
  for (let x = 10; x < 400; x += 26) out.push({ d: DIAMOND, x, y: 35, fill: gold, s: x % 52 === 10 ? 1.2 : 0.7 });
  return out;
}

function brandBand(on: string): GiftShape[] {
  const rnd = random(3);
  const out: GiftShape[] = [];
  for (let x = 8; x < 400; x += 16) for (let y = 10; y < 70; y += 16) out.push({ d: circle(2 + rnd() * 2.5), x: x + ((y / 16) % 2) * 8, y, fill: on, o: 0.25 + rnd() * 0.35 });
  return out;
}

/** Everything needed to draw a design. `brandColor` is the business's color (for "Your colors"). */
export function giftLook(id: string, brandColor?: string | null): GiftLook {
  const info = giftDesignInfo(id);
  const base = { id: info.id, label: info.label, ink: "#111827", accent: info.accent };
  switch (info.id) {
    case "holiday": {
      return { ...base, background: "#14532d", panel: "#fffbeb", top: holidayBand(), bottom: flip(holidayBand(false), 22) };
    }
    case "winter": {
      const top = snowBand(17, ["#ffffff", "#bfdbfe", "#dbeafe"]);
      return { ...base, background: "#1e3a8a", panel: "#ffffff", top, bottom: flip(snowBand(29, ["#ffffff", "#bfdbfe", "#dbeafe"])) };
    }
    case "festive":
      return { ...base, background: "#111827", panel: "#fffbeb", top: starBand(), bottom: flip(starBand(), 40) };
    case "hearts":
      return { ...base, background: "#ffe4e6", panel: "#ffffff", top: heartBand(), bottom: flip(heartBand(), 13) };
    case "relax": {
      const top = relaxBand();
      return { ...base, background: "#ecfccb", panel: "#ffffff", top, bottom: shift(top, 34) };
    }
    case "calm":
      return { ...base, background: "#0f766e", panel: "#ffffff", top: waveBand(), bottom: flip(waveBand(), 20) };
    case "floral":
      return { ...base, background: "#fce7f3", panel: "#ffffff", top: flowerBand(), bottom: flip(flowerBand(), 23) };
    case "celebrate":
      return { ...base, background: "#fef3c7", panel: "#ffffff", top: confettiBand(), bottom: flip(confettiBand(), 50) };
    case "brand": {
      const color = brandColor && isHexColor(brandColor) ? brandColor.toLowerCase() : SAS_BRAND_COLOR;
      const top = brandBand(readableTextOn(color));
      return { ...base, background: color, panel: "#ffffff", accent: ensureContrast(color, "#ffffff"), top, bottom: flip(top, 8) };
    }
    default:
      return { ...base, background: "#1e3a8a", panel: "#ffffff", top: classicBand("#fbbf24"), bottom: classicBand("#fbbf24") };
  }
}

/** Checks a typed headline and "good for" line. */
export function giftWordsProblem(w: { headline?: string; goodFor?: string }): string | null {
  if ((w.headline ?? "").trim().length > GIFT_HEADLINE_MAX) return `Keep the words at the top to ${GIFT_HEADLINE_MAX} characters.`;
  if ((w.goodFor ?? "").trim().length > GIFT_GOOD_FOR_MAX) return `Keep "Good for" to ${GIFT_GOOD_FOR_MAX} characters.`;
  return null;
}
