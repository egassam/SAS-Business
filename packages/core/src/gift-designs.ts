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

export type GiftDesignGroup = "holiday" | "season" | "spa" | "elegant" | "everyday";

/** Groups in the order the design picker shows them. */
export const GIFT_DESIGN_GROUPS: Array<{ id: GiftDesignGroup; label: string }> = [
  { id: "holiday", label: "Holidays" },
  { id: "season", label: "Seasons" },
  { id: "spa", label: "Spa and wellness" },
  { id: "elegant", label: "Elegant" },
  { id: "everyday", label: "All year" },
];

export const GIFT_DESIGNS = [
  { id: "holiday", label: "Holiday", group: "holiday", accent: "#b91c1c", headline: "Happy Holidays", about: "pine garland and ornaments, deep green" },
  { id: "festive", label: "New Year", group: "holiday", accent: "#854d0e", headline: "Happy New Year", about: "gold stars on black" },
  { id: "hearts", label: "Hearts", group: "holiday", accent: "#be123c", headline: "With Love", about: "pink and red hearts, for Valentine's Day or anyone you love" },
  { id: "easter", label: "Easter", group: "holiday", accent: "#7e22ce", headline: "Happy Easter", about: "pastel eggs in the grass" },
  { id: "mothers", label: "Mother's Day", group: "holiday", accent: "#a21caf", headline: "Happy Mother's Day", about: "tulips in pink and purple" },
  { id: "fathers", label: "Father's Day", group: "holiday", accent: "#1e40af", headline: "Happy Father's Day", about: "navy with neckties" },
  { id: "thanksgiving", label: "Thanksgiving", group: "holiday", accent: "#9a3412", headline: "With Gratitude", about: "pumpkins and wheat in harvest colors" },
  { id: "winter", label: "Winter", group: "season", accent: "#1e40af", headline: "Warm Winter Wishes", about: "snowflakes on deep blue" },
  { id: "spring", label: "Spring", group: "season", accent: "#047857", headline: "Happy Spring", about: "cherry blossom branches" },
  { id: "summer", label: "Summer", group: "season", accent: "#0369a1", headline: "Soak Up the Summer", about: "sunshine and ocean waves" },
  { id: "autumn", label: "Autumn", group: "season", accent: "#9a3412", headline: "Cozy Autumn Wishes", about: "falling leaves in orange and red" },
  { id: "relax", label: "Relax", group: "spa", accent: "#3f6212", headline: "Time to Relax", about: "stacked hot stones and leaves" },
  { id: "calm", label: "Calm", group: "spa", accent: "#0f766e", headline: "A Gift of Calm", about: "soft waves on teal" },
  { id: "lavender", label: "Lavender", group: "spa", accent: "#6d28d9", headline: "Time to Unwind", about: "lavender sprigs, soft purple" },
  { id: "bamboo", label: "Bamboo", group: "spa", accent: "#3f6212", headline: "Find Your Balance", about: "bamboo stalks on dark green" },
  { id: "eucalyptus", label: "Eucalyptus", group: "spa", accent: "#3f6b4a", headline: "Breathe Easy", about: "eucalyptus sprigs in sage green" },
  { id: "lotus", label: "Lotus", group: "spa", accent: "#0e7490", headline: "Peace and Renewal", about: "pink lotus flowers on water" },
  { id: "gold", label: "Black and Gold", group: "elegant", accent: "#854d0e", headline: "A Gift for You", about: "gold art deco fans on black" },
  { id: "marble", label: "Marble", group: "elegant", accent: "#44403c", headline: "A Gift for You", about: "white marble with gray veins and a gold line" },
  { id: "modern", label: "Modern", group: "elegant", accent: "#334155", headline: "A Gift for You", about: "simple lines and circles on dark slate" },
  { id: "floral", label: "Floral", group: "everyday", accent: "#be185d", headline: "Just for You", about: "pink flowers" },
  { id: "celebrate", label: "Celebrate", group: "everyday", accent: "#b45309", headline: "Happy Birthday", about: "bright confetti, for birthdays and celebrations" },
  { id: "classic", label: "Classic", group: "everyday", accent: "#1d4ed8", headline: "A Gift for You", about: "navy with a gold border" },
  { id: "brand", label: "Your colors", group: "everyday", accent: SAS_BRAND_COLOR, headline: "A Gift for You", about: "the business's own brand color" },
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
  "Happy Easter",
  "Happy Spring",
  "Happy Thanksgiving",
  "With Gratitude",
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
  "Time to Unwind",
  "Breathe Easy",
  "Find Your Balance",
  "Peace and Renewal",
  "You Deserve This",
  "A Gift for You",
] as const;

export const GIFT_HEADLINE_MAX = 40;
export const GIFT_GOOD_FOR_MAX = 80;

export const giftDesignInfo = (id: string) => GIFT_DESIGNS.find((d) => d.id === id) ?? GIFT_DESIGNS.find((d) => d.id === "classic")!;

/** Easter Sunday (Gregorian) for a year, as MM-DD. */
export function easterDay(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The nth weekday (0 = Sunday) of a month, as MM-DD. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** MM-DD a number of days before another MM-DD in the same year. */
function daysBefore(year: number, md: string, days: number): string {
  const t = new Date(Date.UTC(year, Number(md.slice(0, 2)) - 1, Number(md.slice(3, 5)) - days));
  return `${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

/** The design that suits the time of year (YYYY-MM-DD), chosen first when selling. */
export function seasonalGiftDesign(date: string): GiftDesign {
  const year = Number(date.slice(0, 4));
  const md = date.slice(5, 10);
  const easter = easterDay(year);
  const mothers = nthWeekday(year, 5, 0, 2);
  const fathers = nthWeekday(year, 6, 0, 3);
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  if (md >= "12-27" || md <= "01-10") return "festive";
  if (md > thanksgiving) return "holiday";
  if (md >= "11-01") return "thanksgiving";
  if (md >= "09-01") return "autumn";
  if (md >= daysBefore(year, easter, 21) && md <= easter) return "easter";
  if (md >= "02-01" && md <= "02-14") return "hearts";
  if (md < "03-01") return "winter";
  if (md >= "04-20" && md <= mothers) return "mothers";
  if (md >= "06-01" && md <= fathers) return "fathers";
  if (md > fathers) return "summer";
  return "spring";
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
const shift = (shapes: GiftShape[], by: number): GiftShape[] =>
  // Art drawn across the whole band (placed at 0,0) stays put; the rest moves along.
  shapes.map((p) => (p.x === 0 && p.y === 0 ? p : { ...p, x: (p.x + by) % GIFT_BAND_WIDTH }));

/** The bottom band: the top band turned upside down and shifted, so the two ends differ a little. */
const flip = (shapes: GiftShape[], shift = 17): GiftShape[] =>
  shapes.map((p) => ({ ...p, x: (p.x + shift) % GIFT_BAND_WIDTH, y: GIFT_BAND_HEIGHT - p.y, r: p.r ? -p.r : p.r }));

/**
 * The bottom band as the top band given a half turn, so art drawn across the whole
 * band (lines, waves, branches) lands inside it too, unlike `flip`.
 */
const turn = (shapes: GiftShape[]): GiftShape[] =>
  shapes.map((p) => ({ ...p, x: GIFT_BAND_WIDTH - p.x, y: GIFT_BAND_HEIGHT - p.y, r: ((p.r ?? 0) + 180) % 360 }));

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

// ---- Seasons ----

function blossomBand(): GiftShape[] {
  const rnd = random(41);
  const out: GiftShape[] = [];
  // Two long branches with blossoms along them.
  out.push({ d: "M-10 14C60 30 120 6 200 20S330 38 410 16", x: 0, y: 0, stroke: "#78350f", w: 2.2 });
  out.push({ d: "M60 22C80 34 96 40 110 50M250 26C268 40 280 46 300 52", x: 0, y: 0, stroke: "#92400e", w: 1.4 });
  const petals = ["#f9a8d4", "#fbcfe8", "#f472b6", "#ffffff"];
  for (let i = 0; i < 16; i++) {
    const x = 10 + i * 25 + rnd() * 8;
    const y = 12 + rnd() * 40;
    const s = 0.6 + rnd() * 0.5;
    for (let k = 0; k < 5; k++) {
      const a = (k * 2 * Math.PI) / 5 + rnd() * 0.3;
      out.push({ d: ellipse(4, 3), x: x + 4.5 * s * Math.cos(a), y: y + 4.5 * s * Math.sin(a), s, r: (a * 180) / Math.PI, fill: petals[i % 4]! });
    }
    out.push({ d: circle(1.8), x, y, s, fill: "#be185d" });
  }
  return out;
}

function summerBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const sun = (x: number, y: number) => {
    for (let k = 0; k < 12; k++) out.push({ d: "M0-13V-18", x, y, r: k * 30, stroke: "#f59e0b", w: 2 });
    out.push({ d: circle(10), x, y, fill: "#facc15" });
  };
  sun(40, 24);
  sun(250, 22);
  const wave = (y: number, amp: number) => {
    let d = `M-20 ${y}`;
    for (let x = -20; x < 420; x += 30) d += `Q${x + 7.5} ${y - amp} ${x + 15} ${y}T${x + 30} ${y}`;
    return d;
  };
  out.push({ d: wave(48, 6), x: 0, y: 0, stroke: "#0284c7", w: 3 });
  out.push({ d: wave(58, 5), x: 0, y: 0, stroke: "#38bdf8", w: 2.5 });
  for (const [x, y] of [[120, 20], [150, 30], [340, 18], [370, 28]] as const) out.push({ d: "M-6 0Q-3-4 0 0Q3-4 6 0", x, y, stroke: "#0369a1", w: 1.4 });
  return out;
}

const MAPLE = "M0-10L2.4-4.6L7.6-6.2L5.6-1.2L10 1.4L4.6 2.6L5.4 7.4L0 4.8L-5.4 7.4L-4.6 2.6L-10 1.4L-5.6-1.2L-7.6-6.2L-2.4-4.6Z";

function leafBand(seed: number): GiftShape[] {
  const rnd = random(seed);
  const colors = ["#ea580c", "#f59e0b", "#dc2626", "#b45309", "#facc15"];
  return Array.from({ length: 18 }, (_, i) => ({
    d: i % 3 === 0 ? LEAF : MAPLE,
    x: (i + 0.2 + rnd() * 0.6) * 22.5,
    y: 12 + rnd() * 46,
    s: 0.7 + rnd() * 0.6,
    r: rnd() * 360,
    fill: colors[i % colors.length]!,
  }));
}

// ---- Holidays ----

function eggBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const shells = ["#c4b5fd", "#f9a8d4", "#fde68a", "#a7f3d0", "#bae6fd"];
  const bands = ["#7c3aed", "#db2777", "#d97706", "#059669", "#0284c7"];
  for (let i = 0; i < 10; i++) {
    const x = 22 + i * 40;
    const y = 40 + (i % 2) * 6;
    const r = -14 + (i % 3) * 14;
    out.push({ d: "M0-14C8-14 10 2 10 6C10 12 5 15 0 15C-5 15-10 12-10 6C-10 2-8-14 0-14Z", x, y, r, fill: shells[i % 5]! });
    out.push({ d: "M-9 2L-6-1L-3 2L0-1L3 2L6-1L9 2", x, y, r, stroke: bands[i % 5]!, w: 1.6 });
    out.push({ d: circle(1.4), x, y: y + 8, r, fill: bands[(i + 2) % 5]! });
  }
  for (let x = 0; x <= 400; x += 6) out.push({ d: "M0 0L2-10L4 0Z", x, y: 64, fill: x % 12 ? "#22c55e" : "#16a34a" });
  return out;
}

function tulipBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const heads = ["#ec4899", "#a855f7", "#f472b6", "#c084fc"];
  for (let i = 0; i < 12; i++) {
    const x = 18 + i * 33;
    const top = 18 + (i % 3) * 6;
    out.push({ d: `M0 0C2 ${(62 - top) / 2} -2 ${(62 - top) / 2} 0 ${62 - top}`, x, y: top, stroke: "#15803d", w: 1.8 });
    out.push({ d: LEAF, x: x + 5, y: 52, r: 30, s: 0.9, fill: "#22c55e" });
    out.push({ d: "M-7-6L-3.5-1L0-7L3.5-1L7-6L7 3C7 8 3 10 0 10C-3 10-7 8-7 3Z", x, y: top - 4, fill: heads[i % 4]! });
  }
  return out;
}

function tieBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const colors = ["#60a5fa", "#fbbf24", "#f87171", "#e2e8f0"];
  out.push({ d: "M0 8H400M0 62H400", x: 0, y: 0, stroke: "#94a3b8", w: 1 });
  for (let i = 0; i < 10; i++) {
    const x = 20 + i * 40;
    const c = colors[i % 4]!;
    out.push({ d: "M-4-2L4-2L3 4L-3 4Z", x, y: 18, fill: c });
    out.push({ d: "M-3 4L3 4L7 30L0 38L-7 30Z", x, y: 18, fill: c });
    out.push({ d: "M-5 14L5 10M-6 22L6 18M-7 30L7 26", x, y: 18, stroke: "#1e293b", w: 1, o: 0.5 });
  }
  return out;
}

function harvestBand(): GiftShape[] {
  const out: GiftShape[] = [];
  for (let i = 0; i < 7; i++) {
    const x = 28 + i * 58;
    const s = 0.8 + (i % 3) * 0.15;
    const oranges = ["#ea580c", "#f97316", "#c2410c"];
    out.push({ d: ellipse(9, 11), x: x - 7 * s, y: 50, s, fill: oranges[i % 3]! });
    out.push({ d: ellipse(9, 11), x: x + 7 * s, y: 50, s, fill: oranges[(i + 1) % 3]! });
    out.push({ d: ellipse(8, 12), x, y: 50, s, fill: "#fb923c" });
    out.push({ d: "M0 0C1-4 3-6 5-7", x, y: 50 - 11 * s, stroke: "#365314", w: 2.4 });
    // Wheat stalks between the pumpkins.
    const wx = x + 29;
    out.push({ d: "M0 0V-40", x: wx, y: 62, stroke: "#a16207", w: 1.2 });
    for (let k = 0; k < 5; k++) {
      out.push({ d: ellipse(2, 4.5), x: wx - 3, y: 30 - k * 5, r: -30, fill: "#ca8a04" });
      out.push({ d: ellipse(2, 4.5), x: wx + 3, y: 30 - k * 5, r: 30, fill: "#eab308" });
    }
  }
  return out;
}

// ---- Spa and wellness ----

function lavenderBand(): GiftShape[] {
  const rnd = random(53);
  const out: GiftShape[] = [];
  const buds = ["#8b5cf6", "#a78bfa", "#7c3aed", "#c4b5fd"];
  for (let i = 0; i < 16; i++) {
    const x = 10 + i * 25 + rnd() * 6;
    const top = 8 + rnd() * 14;
    const lean = -6 + rnd() * 12;
    out.push({ d: `M0 0Q${lean / 2} ${(64 - top) / 2} ${lean} ${64 - top}`, x, y: top, stroke: "#65a30d", w: 1.4 });
    for (let k = 0; k < 6; k++) {
      const t = k / 10;
      out.push({ d: ellipse(2.2, 3.4), x: x - 2.2 + lean * t * t, y: top + k * 4.2, r: -25, fill: buds[(i + k) % 4]! });
      out.push({ d: ellipse(2.2, 3.4), x: x + 2.2 + lean * t * t, y: top + k * 4.2 + 2, r: 25, fill: buds[(i + k + 1) % 4]! });
    }
  }
  return out;
}

function bambooBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const greens = ["#a3e635", "#bef264", "#84cc16"];
  for (let i = 0; i < 9; i++) {
    const x = 18 + i * 46;
    const c = greens[i % 3]!;
    out.push({ d: "M-4-6H4V76H-4Z", x, y: 0, fill: c });
    for (let y = 8 + (i % 2) * 10; y < 70; y += 22) out.push({ d: "M-5 0H5", x, y, stroke: "#3f6212", w: 2 });
    out.push({ d: LEAF, x: x + 12, y: 20 + (i % 3) * 12, r: 65, s: 1.1, fill: "#65a30d" });
    out.push({ d: LEAF, x: x + 18, y: 26 + (i % 3) * 12, r: 100, s: 0.9, fill: "#4d7c0f" });
  }
  return out;
}

function eucalyptusBand(): GiftShape[] {
  const out: GiftShape[] = [];
  const leaves = ["#7c9a82", "#5f7f66", "#a3bfa8", "#8fae95"];
  for (let i = 0; i < 4; i++) {
    const x0 = -10 + i * 105;
    out.push({ d: "M0 0C30-14 60 10 100 -6", x: x0, y: 36, stroke: "#6b7d6f", w: 1.6 });
    for (let k = 0; k < 7; k++) {
      const t = k / 6;
      const x = x0 + 100 * t;
      const y = 36 + 3 * Math.sin(t * Math.PI * 2) - 6 * t;
      out.push({ d: circle(6.5 - k * 0.4), x, y: y - 9, fill: leaves[(i + k) % 4]! });
      out.push({ d: circle(6.2 - k * 0.4), x: x + 6, y: y + 9, fill: leaves[(i + k + 2) % 4]! });
    }
  }
  return out;
}

function lotusBand(): GiftShape[] {
  const out: GiftShape[] = [];
  for (const y of [56, 64]) out.push({ d: `M-10 ${y}Q40 ${y - 4} 90 ${y}T190 ${y}T290 ${y}T410 ${y}`, x: 0, y: 0, stroke: "#67e8f9", w: 1.6, o: 0.8 });
  const pinks = ["#f9a8d4", "#f472b6", "#fbcfe8"];
  for (let i = 0; i < 6; i++) {
    const x = 34 + i * 68;
    const y = 46;
    out.push({ d: ellipse(16, 4), x: x + 22, y: 56, fill: "#22c55e", o: 0.9 });
    [-70, -35, 35, 70].forEach((r, k) => out.push({ d: LEAF, x: x + Math.sin((r * Math.PI) / 180) * 7, y: y - 6, r, s: 1.1, fill: pinks[k % 3]! }));
    out.push({ d: LEAF, x, y: y - 9, s: 1.3, fill: "#ec4899" });
  }
  return out;
}

// ---- Elegant ----

function decoBand(gold: string): GiftShape[] {
  const out: GiftShape[] = [{ d: "M0 62H400M0 66H400", x: 0, y: 0, stroke: gold, w: 1 }];
  for (let i = 0; i < 8; i++) {
    const x = 25 + i * 50;
    for (let k = 0; k < 7; k++) {
      const a = ((-90 + (k - 3) * 22) * Math.PI) / 180;
      out.push({ d: `M0 0L${(38 * Math.cos(a)).toFixed(2)} ${(38 * Math.sin(a)).toFixed(2)}`, x, y: 60, stroke: gold, w: 1.1 });
    }
    out.push({ d: "M-22 0A22 22 0 0 1 22 0", x, y: 60, stroke: gold, w: 1.4 });
    out.push({ d: DIAMOND, x, y: 14, s: 0.6, fill: gold });
  }
  return out;
}

function marbleBand(): GiftShape[] {
  const rnd = random(61);
  const out: GiftShape[] = [];
  const grays = ["#a8a29e", "#d6d3d1", "#78716c"];
  for (let i = 0; i < 9; i++) {
    let y = 4 + rnd() * 62;
    let d = `M-10 ${y.toFixed(1)}`;
    for (let x = 30; x <= 420; x += 40) {
      y = Math.min(66, Math.max(4, y + (rnd() - 0.5) * 30));
      d += `Q${x - 20} ${(y + (rnd() - 0.5) * 20).toFixed(1)} ${x} ${y.toFixed(1)}`;
    }
    out.push({ d, x: 0, y: 0, stroke: grays[i % 3]!, w: 0.6 + rnd() * 1.4, o: 0.5 + rnd() * 0.4 });
  }
  out.push({ d: "M0 66H400", x: 0, y: 0, stroke: "#b45309", w: 1.5 });
  return out;
}

function modernBand(): GiftShape[] {
  const out: GiftShape[] = [];
  for (let i = 0; i < 5; i++) out.push({ d: `M0 ${12 + i * 11}H400`, x: 0, y: 0, stroke: "#334155", w: 1 });
  [
    [40, 34, 18, "#f472b6"],
    [120, 30, 10, "#94a3b8"],
    [210, 38, 22, "#38bdf8"],
    [300, 28, 12, "#f472b6"],
    [370, 40, 16, "#94a3b8"],
  ].forEach(([x, y, r, c]) => out.push({ d: circle(r as number), x: x as number, y: y as number, stroke: c as string, w: 2 }));
  out.push({ d: "M70 60L160 10M250 62L330 8", x: 0, y: 0, stroke: "#e2e8f0", w: 1.4 });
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
      return { ...base, background: "#0f766e", panel: "#ffffff", top: waveBand(), bottom: turn(waveBand()) };
    case "floral":
      return { ...base, background: "#fce7f3", panel: "#ffffff", top: flowerBand(), bottom: flip(flowerBand(), 23) };
    case "celebrate":
      return { ...base, background: "#fef3c7", panel: "#ffffff", top: confettiBand(), bottom: flip(confettiBand(), 50) };
    case "spring":
      return { ...base, background: "#ecfdf5", panel: "#ffffff", top: blossomBand(), bottom: turn(blossomBand()) };
    case "summer": {
      const top = summerBand();
      return { ...base, background: "#e0f2fe", panel: "#ffffff", top, bottom: shift(top, 90) };
    }
    case "autumn":
      return { ...base, background: "#7c2d12", panel: "#fffbeb", top: leafBand(43), bottom: leafBand(47) };
    case "easter": {
      const top = eggBand();
      return { ...base, background: "#fef9c3", panel: "#ffffff", top, bottom: shift(top, 20) };
    }
    case "mothers": {
      const top = tulipBand();
      return { ...base, background: "#fdf4ff", panel: "#ffffff", top, bottom: shift(top, 16) };
    }
    case "fathers": {
      const top = tieBand();
      return { ...base, background: "#1e293b", panel: "#ffffff", top, bottom: shift(top, 20) };
    }
    case "thanksgiving": {
      const top = harvestBand();
      return { ...base, background: "#fff7ed", panel: "#ffffff", top, bottom: shift(top, 29) };
    }
    case "lavender": {
      const top = lavenderBand();
      return { ...base, background: "#f5f3ff", panel: "#ffffff", top, bottom: shift(top, 12) };
    }
    case "bamboo": {
      const top = bambooBand();
      return { ...base, background: "#365314", panel: "#ffffff", top, bottom: shift(top, 23) };
    }
    case "eucalyptus":
      return { ...base, background: "#e8f0ea", panel: "#ffffff", top: eucalyptusBand(), bottom: flip(eucalyptusBand(), 50) };
    case "lotus": {
      const top = lotusBand();
      return { ...base, background: "#164e63", panel: "#ffffff", top, bottom: shift(top, 34) };
    }
    case "gold": {
      const top = decoBand("#d4a017");
      return { ...base, background: "#0a0a0a", panel: "#fffbeb", top, bottom: turn(top) };
    }
    case "marble":
      return { ...base, background: "#f5f5f4", panel: "#ffffff", top: marbleBand(), bottom: turn(marbleBand()) };
    case "modern":
      return { ...base, background: "#0f172a", panel: "#ffffff", top: modernBand(), bottom: turn(modernBand()) };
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
