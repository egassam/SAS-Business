/**
 * Marketing: the design studio's formats, kinds of design, color themes and
 * built-in wording ideas for each type of business. Designs never hold client
 * information (no names, photos or health details without written permission).
 */
import { ensureContrast, readableTextOn } from "./brand.js";

// ---- Formats (sizes) --------------------------------------------------------------------

export const DESIGN_FORMATS = [
  { id: "post", label: "Square post (Instagram, Facebook)", width: 1080, height: 1080, print: false },
  { id: "story", label: "Story or reel cover (tall)", width: 1080, height: 1920, print: false },
  { id: "cover", label: "Facebook or Google cover (wide)", width: 1640, height: 856, print: false },
  { id: "flyer", label: "Flyer (letter size, to print)", width: 1275, height: 1650, print: true },
  { id: "card", label: "Business card (to print, 10 per page)", width: 1050, height: 600, print: true },
] as const;
export type DesignFormat = (typeof DESIGN_FORMATS)[number]["id"];
export const DESIGN_FORMAT_IDS = DESIGN_FORMATS.map((f) => f.id) as DesignFormat[];
export const designFormat = (id: string) => DESIGN_FORMATS.find((f) => f.id === id) ?? DESIGN_FORMATS[0];

// ---- Kinds (what the design is for) ------------------------------------------------------

export const DESIGN_KINDS = [
  { id: "special", label: "Special offer", hint: "A discount or deal for a limited time.", format: "post", icon: "🏷️" },
  { id: "new-client", label: "New customer welcome", hint: "An offer for someone's first visit.", format: "post", icon: "👋" },
  { id: "now-booking", label: "Now booking", hint: "Open times this week, book online.", format: "story", icon: "📅" },
  { id: "grand-opening", label: "Grand opening", hint: "Announce a new business or location.", format: "flyer", icon: "🎉" },
  { id: "gift-certificates", label: "Gift certificates", hint: "Holidays, birthdays, thank-yous.", format: "post", icon: "🎁" },
  { id: "memberships", label: "Memberships", hint: "Join online, with a QR code to your Join page.", format: "post", icon: "🏋️" },
  { id: "referral", label: "Refer a friend", hint: "Reward customers who send friends.", format: "post", icon: "🤝" },
  { id: "holiday-hours", label: "Hours or closing", hint: "Holiday hours, vacation, new hours.", format: "post", icon: "🕘" },
  { id: "tip", label: "Helpful tip", hint: "Share your know-how; builds trust.", format: "post", icon: "💡" },
  { id: "business-card", label: "Business card", hint: "Name, contact and a QR code to book.", format: "card", icon: "🪪" },
] as const;
export type DesignKind = (typeof DESIGN_KINDS)[number]["id"];
export const DESIGN_KIND_IDS = DESIGN_KINDS.map((k) => k.id) as DesignKind[];
export const designKind = (id: string) => DESIGN_KINDS.find((k) => k.id === id) ?? DESIGN_KINDS[0];

// ---- Themes ------------------------------------------------------------------------------

export const DESIGN_THEMES = [
  { id: "brand", label: "Your brand color" },
  { id: "light", label: "Light and clean" },
  { id: "dark", label: "Bold and dark" },
  { id: "warm", label: "Warm and cozy" },
  { id: "fresh", label: "Fresh and calm" },
  { id: "blush", label: "Soft blush" },
  { id: "sage", label: "Sage green" },
  { id: "lavender", label: "Lavender" },
  { id: "sunset", label: "Sunset" },
  { id: "ocean", label: "Deep ocean" },
  { id: "luxe", label: "Black and gold" },
  { id: "custom", label: "Your own color" },
] as const;
export type DesignTheme = (typeof DESIGN_THEMES)[number]["id"];
export const DESIGN_THEME_IDS = DESIGN_THEMES.map((t) => t.id) as DesignTheme[];

export interface ThemeColors {
  background: string;
  text: string;
  muted: string;
  accent: string;
  accentText: string;
  /** Shapes behind the text. */
  shape: string;
  serif: boolean;
}

/** Colors for a theme, with every text color checked for contrast against its background. "custom" uses `customColor`. */
export function themeColors(theme: string, brandColor: string | null, customColor?: string | null): ThemeColors {
  const hex = (v: string | null | undefined) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
  const brand = (theme === "custom" ? hex(customColor) : null) ?? hex(brandColor) ?? "#1d4ed8";
  const make = (background: string, text: string, accent: string, shape: string, serif = false): ThemeColors => {
    const a = ensureContrast(accent, background, 3);
    return { background, text: ensureContrast(text, background), muted: ensureContrast(text === "#ffffff" ? "#e5e7eb" : "#4b5563", background), accent: a, accentText: readableTextOn(a), shape, serif };
  };
  switch (theme) {
    case "light":
      return make("#ffffff", "#111827", brand, "#eef2f7");
    case "dark":
      return make("#0f172a", "#ffffff", ensureContrast(brand, "#0f172a", 3), "#1e293b");
    case "warm":
      return make("#fbf3ea", "#3b2416", "#b45f3c", "#f3e1cf", true);
    case "fresh":
      return make("#eef7f3", "#12332a", "#2f7d63", "#d8ece3", true);
    case "blush":
      return make("#fbeef0", "#3d1f2a", "#b23a5b", "#f5d9df", true);
    case "sage":
      return make("#e9efe6", "#1f3324", "#4f7a55", "#d6e2d1");
    case "lavender":
      return make("#f1ecfa", "#2a1f45", "#6d4bb3", "#e2d8f5", true);
    case "sunset":
      return make("#fff1e6", "#3a1d10", "#c2410c", "#ffd8bf");
    case "ocean":
      return make("#0b3b5b", "#ffffff", "#7fd1e8", "#114b72");
    case "luxe":
      return make("#111111", "#ffffff", "#d4af37", "#1f1f1f", true);
    default: {
      // On the brand color, all text is black or white (whichever reads better); mid-tone colors leave no room for gray.
      const text = readableTextOn(brand);
      return { background: brand, text, muted: text, accent: text, accentText: readableTextOn(text), shape: text === "#ffffff" ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.08)", serif: false };
    }
  }
}

// ---- What a design says -----------------------------------------------------------------

export interface DesignFields {
  headline: string;
  body: string;
  /** A short highlight in a badge, like "20% off" or "$15 off". */
  badge: string;
  /** The call to action, like "Book online". */
  cta: string;
  /** Contact line: phone, website or address. */
  contact: string;
  /** Business cards: the person's name and title. */
  person: string;
  title: string;
  /** Show a QR code to the booking page or website. */
  qr: boolean;
  /** Where the QR code goes (also the web address printed on the design). */
  qrUrl: string;
  /** Print the web address (short form) on the design. */
  address?: boolean;
  /** How the design is laid out (DESIGN_LAYOUTS). */
  layout?: string;
  /** The font style (DESIGN_FONTS). */
  font?: string;
  /** The color for the "custom" theme, like #7c3aed. */
  color?: string;
  /** The photo: "stock:<id>" from the built-in set, or "mine:<uuid>" from the business's photo library. */
  photo?: string | null;
  /** Which part of the photo to keep when it's cropped. */
  photoY?: "top" | "center" | "bottom";
}

// ---- Layouts, fonts and photos (owner, 2026-12-18: "We need to do better with designs") ----------

export const DESIGN_LAYOUTS = [
  { id: "classic", label: "Classic", hint: "Words on color, with soft shapes.", photo: false },
  { id: "centered", label: "Centered", hint: "Words in the middle, with a thin frame.", photo: false },
  { id: "photo", label: "Photo behind words", hint: "A photo fills the picture, darkened so the words stand out.", photo: true },
  { id: "split", label: "Photo and words", hint: "A photo on top (or the side), the words on color.", photo: true },
  { id: "frame", label: "Framed panel", hint: "A photo with the words on a panel in the middle.", photo: true },
] as const;
export type DesignLayout = (typeof DESIGN_LAYOUTS)[number]["id"];
export const DESIGN_LAYOUT_IDS = DESIGN_LAYOUTS.map((l) => l.id) as DesignLayout[];
export const designLayout = (id: string | undefined) => DESIGN_LAYOUTS.find((l) => l.id === id) ?? DESIGN_LAYOUTS[0];

/** Font styles: a headline font and a body font. All are free (SIL Open Font License) and built into the app. */
export const DESIGN_FONTS = [
  { id: "classic", label: "Simple", head: "", headWeight: 800, body: "", bodyWeight: 400 },
  { id: "modern", label: "Modern", head: "Montserrat", headWeight: 800, body: "Montserrat", bodyWeight: 500 },
  { id: "elegant", label: "Elegant", head: "Playfair Display", headWeight: 700, body: "Lato", bodyWeight: 400 },
  { id: "friendly", label: "Friendly", head: "Nunito", headWeight: 800, body: "Nunito", bodyWeight: 500 },
  { id: "bold", label: "Bold", head: "Oswald", headWeight: 600, body: "Lato", bodyWeight: 400 },
  { id: "calm", label: "Calm", head: "Cormorant Garamond", headWeight: 700, body: "Lato", bodyWeight: 400 },
  { id: "script", label: "Handwritten", head: "Dancing Script", headWeight: 700, body: "Lato", bodyWeight: 400 },
] as const;
export type DesignFont = (typeof DESIGN_FONTS)[number]["id"];
export const DESIGN_FONT_IDS = DESIGN_FONTS.map((f) => f.id) as DesignFont[];
export const designFont = (id: string | undefined) => DESIGN_FONTS.find((f) => f.id === id) ?? DESIGN_FONTS[0];

export const STOCK_CATEGORIES = [
  { id: "spa", label: "Massage and spa" },
  { id: "calm", label: "Calm and yoga" },
  { id: "nature", label: "Nature" },
  { id: "fitness", label: "Fitness" },
  { id: "food", label: "Healthy food" },
  { id: "holiday", label: "Gifts and holidays" },
] as const;

/** The built-in free photos (Unsplash License; sources in apps/web/public/stock/SOURCES.md). Files: /stock/<id>.jpg and /stock/<id>-thumb.jpg. */
export const STOCK_PHOTOS: ReadonlyArray<{ id: string; category: (typeof STOCK_CATEGORIES)[number]["id"]; alt: string }> = [
  { id: "hot-stones", category: "spa", alt: "Hot stones and white flowers on a back" },
  { id: "oil-massage", category: "spa", alt: "Massage oil poured into hands over a back" },
  { id: "back-massage", category: "spa", alt: "Hands massaging a back" },
  { id: "hands-massage", category: "spa", alt: "Hands giving a massage on a towel" },
  { id: "facial-massage", category: "spa", alt: "A relaxing face massage" },
  { id: "cucumber-facial", category: "spa", alt: "A facial with cucumber slices" },
  { id: "skincare", category: "spa", alt: "A skincare treatment" },
  { id: "pedicure", category: "spa", alt: "Feet in water with flowers" },
  { id: "spa-towels", category: "spa", alt: "Rolled towel, lotion and tulips" },
  { id: "candles", category: "spa", alt: "Candles, towel and diffuser reeds" },
  { id: "oil-bottle", category: "spa", alt: "An oil bottle in soft shadows" },
  { id: "oil-dropper", category: "spa", alt: "Essential oil dropped into a hand" },
  { id: "bath", category: "spa", alt: "A calm bathroom with a tub" },
  { id: "sauna", category: "spa", alt: "A wooden sauna" },
  { id: "singing-bowl", category: "calm", alt: "A singing bowl and incense" },
  { id: "meditation", category: "calm", alt: "Meditating at sunrise" },
  { id: "yoga-sunset", category: "calm", alt: "A yoga pose at sunset" },
  { id: "beach-yoga", category: "calm", alt: "A yoga class on the beach" },
  { id: "lotus", category: "calm", alt: "A lotus flower in soft light" },
  { id: "forest", category: "nature", alt: "A forest path" },
  { id: "ferns", category: "nature", alt: "Green ferns" },
  { id: "plant", category: "nature", alt: "A small green plant" },
  { id: "tree", category: "nature", alt: "A big tree in a field" },
  { id: "poppies", category: "nature", alt: "Orange flowers and blue sky" },
  { id: "flower-shop", category: "nature", alt: "Flowers outside a shop" },
  { id: "sunrise", category: "nature", alt: "Sunrise over a field" },
  { id: "green-hills", category: "nature", alt: "Green hills and sky" },
  { id: "mountains-dusk", category: "nature", alt: "Mountains at dusk" },
  { id: "above-clouds", category: "nature", alt: "Mountains above the clouds" },
  { id: "gym", category: "fitness", alt: "A bright gym" },
  { id: "dumbbells", category: "fitness", alt: "Rows of dumbbells" },
  { id: "barbell", category: "fitness", alt: "Lifting a barbell" },
  { id: "workout-class", category: "fitness", alt: "A workout class" },
  { id: "core-workout", category: "fitness", alt: "A floor workout" },
  { id: "stretch", category: "fitness", alt: "A stretch on a mat" },
  { id: "salad-bowl", category: "food", alt: "A colorful salad bowl" },
  { id: "healthy-food", category: "food", alt: "Bowls of fresh vegetables" },
  { id: "green-flatlay", category: "food", alt: "Greens and limes on green" },
  { id: "gifts-red", category: "holiday", alt: "Wrapped gifts with red paper" },
  { id: "gifts-gold", category: "holiday", alt: "Gold ribbons on dark gifts" },
  { id: "winter-wreath", category: "holiday", alt: "Winter greens on white" },
];
export const stockPhoto = (id: string) => STOCK_PHOTOS.find((p) => p.id === id) ?? null;

/** A design's photo reference, read: a built-in photo, one of the business's own, or none. */
export function photoRef(v: string | null | undefined): { kind: "stock"; id: string } | { kind: "mine"; id: string } | null {
  const m = /^(stock|mine):([\w-]{1,64})$/.exec(v ?? "");
  if (!m) return null;
  if (m[1] === "stock") return stockPhoto(m[2]!) ? { kind: "stock", id: m[2]! } : null;
  return /^[0-9a-f-]{36}$/i.test(m[2]!) ? { kind: "mine", id: m[2]! } : null;
}

/** A web address as people would type it: no https://, no www., no slash at the end. */
export const shortUrl = (url: string) => url.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/+$/, "");

/** The words under a QR code, from where it goes. */
export function qrLabel(url: string): string {
  if (/\/gift\//.test(url)) return "Scan to buy a gift";
  if (/\/join\//.test(url)) return "Scan to join";
  if (/\/book-class\//.test(url)) return "Scan to book a class";
  if (/\/book\//.test(url)) return "Scan to book";
  return "Scan to visit";
}

export const DESIGN_FIELD_LIMITS: Record<"headline" | "body" | "badge" | "cta" | "contact" | "person" | "title" | "qrUrl", number> = {
  headline: 80,
  body: 240,
  badge: 24,
  cta: 40,
  contact: 120,
  person: 60,
  title: 60,
  qrUrl: 300,
};

/** A problem with the fields, in plain words, or null. */
export function designFieldsProblem(f: DesignFields): string | null {
  if (!f.headline.trim() && !f.person.trim()) return "Add a headline (or, for a business card, a name).";
  const names: Record<string, string> = { headline: "headline", body: "message", badge: "badge", cta: "button", contact: "contact line", person: "name", title: "title", qrUrl: "web address" };
  for (const [k, max] of Object.entries(DESIGN_FIELD_LIMITS)) {
    const v = f[k as keyof typeof DESIGN_FIELD_LIMITS];
    if (v.length > max) return `Keep the ${names[k]} to ${max} characters.`;
  }
  if ((f.qr || f.address) && !/^https?:\/\/\S+$/i.test(f.qrUrl.trim())) return "Enter the web address for the design, starting with https://.";
  if (f.layout !== undefined && !DESIGN_LAYOUT_IDS.includes(f.layout as DesignLayout)) return "Choose a layout.";
  if (f.font !== undefined && !DESIGN_FONT_IDS.includes(f.font as DesignFont)) return "Choose a font style.";
  if (f.color && !/^#[0-9a-f]{6}$/i.test(f.color)) return "Choose a color.";
  if (f.photo && !photoRef(f.photo)) return "Choose the photo again.";
  return null;
}

// ---- Wording ideas (built in, until the AI writer is turned on) ---------------------------

interface Words {
  /** What a customer gets: "massage", "visit", "haircut", "meal". */
  thing: string;
  customer: string;
  appointment: string;
  /** A short feel-good phrase for the business type. */
  benefit: string;
  tip: [string, string][];
}

const WORDS: Record<string, Words> = {
  massage: {
    thing: "massage",
    customer: "client",
    appointment: "appointment",
    benefit: "Relax, recover and feel like yourself again.",
    tip: [
      ["Drink water after your massage", "It helps your muscles recover and keeps that relaxed feeling going longer."],
      ["Sit all day? Try this", "Stand up every hour, roll your shoulders back five times and take three slow breaths."],
      ["Massage isn't just a treat", "Regular sessions can ease tension, help you sleep and lower stress."],
    ],
  },
  medical: {
    thing: "visit",
    customer: "patient",
    appointment: "appointment",
    benefit: "Care that fits your schedule.",
    tip: [
      ["Bring a list to your visit", "Write down questions and the medicines you take, so nothing is missed."],
      ["Don't skip your yearly checkup", "Catching small things early keeps them small."],
    ],
  },
  wellness: {
    thing: "session",
    customer: "client",
    appointment: "session",
    benefit: "Move better, feel stronger.",
    tip: [
      ["Warm up first", "Five minutes of easy movement gets your body ready and helps prevent injury."],
      ["Consistency beats intensity", "Two steady sessions a week do more than one hard one a month."],
    ],
  },
  studio: {
    thing: "lesson",
    customer: "student",
    appointment: "lesson",
    benefit: "Learn, move and have fun.",
    tip: [
      ["Come ten minutes early", "Time to settle in and warm up makes the whole class better."],
      ["Little and often", "Ten minutes of practice at home most days beats one long day."],
    ],
  },
  lessons: {
    thing: "lesson",
    customer: "student",
    appointment: "lesson",
    benefit: "Patient teaching, one step at a time.",
    tip: [
      ["Practice in short bursts", "Fifteen minutes a day does more than two hours on Sunday."],
      ["Bring your questions", "Write down what was hard this week, so the next lesson starts there."],
    ],
  },
  beauty: {
    thing: "appointment",
    customer: "client",
    appointment: "appointment",
    benefit: "Wake up ready.",
    tip: [
      ["Make your lashes last", "Brush them gently each morning and keep oil-based products away."],
      ["Before a wax", "Skip lotions and oils that day, and tell us about any new skin products."],
    ],
  },
  salon: {
    thing: "appointment",
    customer: "client",
    appointment: "appointment",
    benefit: "Look good, feel great.",
    tip: [
      ["Make your color last longer", "Wash with cool water and a color-safe shampoo."],
      ["Book your next trim now", "Every 6 to 8 weeks keeps ends healthy and your style in shape."],
    ],
  },
  restaurant: {
    thing: "meal",
    customer: "guest",
    appointment: "reservation",
    benefit: "Good food, good company.",
    tip: [["Skip the wait", "Reserve your table online in seconds."]],
  },
  retail: {
    thing: "purchase",
    customer: "customer",
    appointment: "visit",
    benefit: "Find something you'll love.",
    tip: [["New arrivals every week", "Follow us so you see them first."]],
  },
};
const GENERIC: Words = {
  thing: "visit",
  customer: "customer",
  appointment: "appointment",
  benefit: "Friendly, reliable and here for you.",
  tip: [["Ask us anything", "We're happy to help you find what's right for you."]],
};

/** The words for a type of business ("massage", "client", ...), for wording elsewhere (ads). */
export function businessWords(templateId: string): { thing: string; customer: string; appointment: string; benefit: string } {
  const w = WORDS[templateId] ?? GENERIC;
  return { thing: w.thing, customer: w.customer, appointment: w.appointment, benefit: w.benefit };
}

export interface DesignIdea {
  headline: string;
  body: string;
  badge: string;
  cta: string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Ready-written wording for a kind of design and type of business. Several options to choose from. */
export function designIdeas(kind: string, templateId: string, business: string): DesignIdea[] {
  const w = WORDS[templateId] ?? GENERIC;
  const T = cap(w.thing);
  const book = w.customer === "guest" ? "Reserve a table" : "Book online";
  switch (kind) {
    case "special":
      return [
        { headline: `${T} special`, body: `Treat yourself this month. ${w.benefit}`, badge: "20% off", cta: book },
        { headline: "This week only", body: `Save on any ${w.thing} booked by Sunday.`, badge: "$15 off", cta: book },
        { headline: "Bring a friend", body: `Book two ${w.thing}s together and both save.`, badge: "2 for 1", cta: "Book together" },
      ];
    case "new-client":
      return [
        { headline: `Welcome, new ${w.customer}s!`, body: `Enjoy a special price on your first ${w.thing} with ${business}.`, badge: "25% off", cta: book },
        { headline: "First time here?", body: `${w.benefit} Enjoy a special price on your first ${w.appointment}.`, badge: "New guest deal", cta: book },
      ];
    case "now-booking":
      return [
        { headline: "Now booking", body: `Open times this week. ${w.benefit}`, badge: "Spots open", cta: book },
        { headline: "Last-minute openings", body: `Grab a ${w.thing} today or tomorrow.`, badge: "Today", cta: book },
      ];
    case "grand-opening":
      return [
        { headline: "Grand opening!", body: `${business} is open. Come say hello. ${w.benefit}`, badge: "Opening week deals", cta: book },
        { headline: "We're open!", body: `Celebrate with us: special prices all week.`, badge: "Now open", cta: "Visit us" },
      ];
    case "gift-certificates":
      return [
        { headline: templateId === "massage" ? "Give the gift of relaxation" : `Give the gift of a great ${w.thing}`, body: `Gift certificates for any amount. Perfect for birthdays and holidays.`, badge: "Gift cards", cta: "Ask us today" },
        { headline: "The easiest gift", body: `Let them choose their own ${w.thing}. Print or email it in minutes.`, badge: "Any amount", cta: "Buy a gift certificate" },
      ];
    case "memberships":
      return [
        { headline: "Become a member", body: `Membership perks every month. Join online in a few minutes.`, badge: "Members save", cta: "Join today" },
        { headline: "Join the club", body: `Monthly and yearly memberships, with family plans. Scan to join.`, badge: "Now open", cta: "Join online" },
      ];
    case "referral":
      return [
        { headline: "Share the love", body: `Send a friend our way. When they book, you both get a thank-you.`, badge: "$10 for you both", cta: "Tell a friend" },
        { headline: "Friends get perks", body: `Refer a friend and get money off your next ${w.thing}.`, badge: "Refer & save", cta: book },
      ];
    case "holiday-hours":
      return [
        { headline: "Holiday hours", body: "We'll be closed Dec 24 to 26. Book now to get in before the holidays!", badge: "Plan ahead", cta: book },
        { headline: "New hours", body: "Now open evenings and Saturdays.", badge: "More times", cta: book },
      ];
    case "tip":
      return w.tip.map(([headline, body]) => ({ headline, body, badge: "Tip", cta: "Follow for more" }));
    case "business-card":
      return [{ headline: business, body: w.benefit, badge: "", cta: book }];
    default:
      return [{ headline: business, body: w.benefit, badge: "", cta: book }];
  }
}

/** Text to paste as the image description when posting (for people who use screen readers). */
export function designAltText(business: string, f: Pick<DesignFields, "headline" | "body" | "badge" | "cta" | "contact" | "person" | "title">): string {
  return [business, f.person && `${f.person}${f.title ? `, ${f.title}` : ""}`, f.headline, f.badge, f.body, f.cta, f.contact]
    .map((s) => (s ?? "").trim())
    .filter((s, i, all) => s && all.indexOf(s) === i)
    .join(". ")
    .replace(/\.\./g, ".")
    .concat(".")
    .replace(/([.!?])\.$/, "$1");
}
