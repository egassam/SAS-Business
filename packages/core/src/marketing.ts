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

/** Colors for a theme, with every text color checked for contrast against its background. */
export function themeColors(theme: string, brandColor: string | null): ThemeColors {
  const brand = brandColor && /^#[0-9a-f]{6}$/i.test(brandColor) ? brandColor.toLowerCase() : "#1d4ed8";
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
  /** Where the QR code goes. */
  qrUrl: string;
}

export const DESIGN_FIELD_LIMITS: Record<Exclude<keyof DesignFields, "qr">, number> = {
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
  const names: Record<string, string> = { headline: "headline", body: "message", badge: "badge", cta: "button", contact: "contact line", person: "name", title: "title", qrUrl: "QR code link" };
  for (const [k, max] of Object.entries(DESIGN_FIELD_LIMITS)) {
    const v = f[k as keyof typeof DESIGN_FIELD_LIMITS];
    if (v.length > max) return `Keep the ${names[k]} to ${max} characters.`;
  }
  if (f.qr && !/^https?:\/\/\S+$/i.test(f.qrUrl.trim())) return "Enter the web address for the QR code, starting with https://.";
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
