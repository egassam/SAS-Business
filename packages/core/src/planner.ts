/**
 * The post planner: what to post where, and when. Ready-written ideas for each
 * month (holidays and a steady weekly rhythm) in the business's own words. Facebook and
 * Instagram posts can go out straight from the planner; others are copied and pasted. No customer details.
 */

export const POST_CHANNELS = [
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "tiktok", label: "TikTok" },
  { id: "google", label: "Google Business" },
] as const;
export type PostChannel = (typeof POST_CHANNELS)[number]["id"];
export const POST_CHANNEL_IDS = POST_CHANNELS.map((c) => c.id) as PostChannel[];

export const POST_STATUSES = [
  { id: "idea", label: "Idea" },
  { id: "planned", label: "Planned" },
  { id: "posted", label: "Posted" },
] as const;
export type PostStatus = (typeof POST_STATUSES)[number]["id"];
export const POST_STATUS_IDS = POST_STATUSES.map((s) => s.id) as PostStatus[];

export const POST_LIMITS = { caption: 2200, notes: 500 } as const; // Instagram allows 2,200 characters

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday

/** The nth weekday of a month (n = -1 for the last one). */
function nthWeekday(y: number, m: number, wd: number, n: number): number {
  if (n > 0) {
    const first = weekday(y, m, 1);
    return 1 + ((wd - first + 7) % 7) + (n - 1) * 7;
  }
  const last = daysIn(y, m);
  return last - ((weekday(y, m, last) - wd + 7) % 7);
}

export interface Holiday {
  date: string;
  name: string;
  /** What a post that day is about. */
  theme: "gift" | "thanks" | "rest" | "new-year" | "love" | "local" | "fun";
}

/** Days worth a post in a month (United States). */
export function holidaysIn(y: number, m: number): Holiday[] {
  const h: Holiday[] = [];
  const add = (d: number, name: string, theme: Holiday["theme"]) => h.push({ date: ymd(y, m, d), name, theme });
  if (m === 1) add(1, "New Year's Day", "new-year");
  if (m === 2) add(14, "Valentine's Day", "love");
  if (m === 5) {
    add(nthWeekday(y, 5, 0, 2), "Mother's Day", "gift");
    add(nthWeekday(y, 5, 1, -1), "Memorial Day", "rest");
  }
  if (m === 6) add(nthWeekday(y, 6, 0, 3), "Father's Day", "gift");
  if (m === 7) add(4, "Independence Day", "rest");
  if (m === 9) add(nthWeekday(y, 9, 1, 1), "Labor Day", "rest");
  if (m === 10) add(31, "Halloween", "fun");
  if (m === 11) {
    const thanksgiving = nthWeekday(y, 11, 4, 4);
    add(thanksgiving, "Thanksgiving", "thanks");
    add(thanksgiving + 1, "Black Friday", "gift");
    add(thanksgiving + 2, "Small Business Saturday", "local");
  }
  if (m === 12) {
    add(24, "Christmas Eve", "gift");
    add(31, "New Year's Eve", "new-year");
  }
  return h.sort((a, b) => a.date.localeCompare(b.date));
}

export interface PostIdea {
  date: string;
  caption: string;
  channels: PostChannel[];
  /** A design studio kind that fits (to make a picture for it). */
  designKind: string;
}

const WORDS: Record<string, { thing: string; tag: string; tips: string[] }> = {
  massage: {
    thing: "massage",
    tag: "#massage #selfcare #wellness",
    tips: [
      "Drink water after a massage. It helps your muscles recover and keeps that relaxed feeling going.",
      "Sit at a desk all day? Every hour, stand up, roll your shoulders back five times and take three slow breaths.",
      "Regular massage isn't just a treat. It can ease tension, help you sleep and lower stress.",
      "Tell your therapist about any sore spots or pressure you like. A good massage is a conversation.",
      "A warm shower before bed relaxes tight muscles and helps you sleep.",
    ],
  },
  medical: {
    thing: "visit",
    tag: "#health #wellness",
    tips: ["Bring a list of questions and medicines to your visit so nothing is missed.", "Don't skip your yearly checkup. Catching small things early keeps them small."],
  },
  wellness: {
    thing: "session",
    tag: "#wellness #fitness",
    tips: ["Warm up for five minutes before you work out. Your body will thank you.", "Two steady sessions a week do more than one hard one a month."],
  },
  studio: {
    thing: "lesson",
    tag: "#studio #classes #community",
    tips: ["Come ten minutes early. Time to settle in and warm up makes the whole class better.", "Little and often wins: ten minutes of practice at home most days beats one long day."],
  },
  lessons: {
    thing: "lesson",
    tag: "#learning #lessons",
    tips: ["Practice in short bursts. Fifteen minutes a day does more than two hours on Sunday.", "Write down what was hard this week, so the next lesson starts there."],
  },
  beauty: {
    thing: "appointment",
    tag: "#lashes #brows #waxing",
    tips: ["Make your lashes last: brush them gently each morning and keep oil-based products away.", "Before a wax, skip lotions and oils that day."],
  },
  salon: {
    thing: "appointment",
    tag: "#salon #hair #beauty",
    tips: ["Make your color last: wash with cool water and a color-safe shampoo.", "A trim every 6 to 8 weeks keeps ends healthy and your style in shape."],
  },
};
const GENERIC = { thing: "visit", tag: "#smallbusiness #shoplocal", tips: ["Ask us anything. We're happy to help you find what's right for you."] };

/**
 * Post ideas for a month: one for each holiday, plus a steady rhythm of a helpful tip
 * on Tuesdays, open spots on Thursdays and a weekend special on Saturdays (skipped on
 * a day that already has a holiday post). Captions end with hashtags.
 */
export function monthIdeas(y: number, m: number, templateId: string, business: string): PostIdea[] {
  const w = WORDS[templateId] ?? GENERIC;
  const T = w.thing.charAt(0).toUpperCase() + w.thing.slice(1);
  const ideas: PostIdea[] = [];
  const both: PostChannel[] = ["instagram", "facebook"];
  for (const h of holidaysIn(y, m)) {
    const caption = {
      gift: `${h.name} is coming! A ${business} gift certificate is the gift everyone wants. Any amount, printed or emailed in minutes.`,
      thanks: `Happy ${h.name}! We're thankful for every one of you who trusts ${business}. 🙏`,
      rest: `Happy ${h.name}! Take some time to rest and recharge. We'll be here when you're ready for your next ${w.thing}.`,
      "new-year": `${h.name === "New Year's Eve" ? "Here's to a new year" : "Happy New Year"}! Make taking care of yourself a habit this year. Book your first ${w.thing} of the year.`,
      love: `Happy ${h.name}! Treat someone you love (or yourself) to a ${w.thing}. Gift certificates available.`,
      local: `It's ${h.name}! Thank you for supporting a local business. Every booking and gift certificate keeps us going. 💙`,
      fun: `Happy ${h.name}! 🎃 No tricks here, just a treat: book this week and feel your best.`,
    }[h.theme];
    ideas.push({ date: h.date, caption: `${caption}\n\n${w.tag}`, channels: both, designKind: h.theme === "gift" || h.theme === "love" ? "gift-certificates" : "special" });
  }
  const taken = new Set(ideas.map((i) => i.date));
  let tip = (m - 1) % w.tips.length;
  for (let d = 1; d <= daysIn(y, m); d++) {
    const date = ymd(y, m, d);
    if (taken.has(date)) continue;
    const wd = weekday(y, m, d);
    if (wd === 2) {
      ideas.push({ date, caption: `Tip Tuesday 💡 ${w.tips[tip % w.tips.length]}\n\n${w.tag} #tiptuesday`, channels: both, designKind: "tip" });
      tip++;
    } else if (wd === 4) {
      ideas.push({ date, caption: `A few spots are still open this week. Book your ${w.thing} with ${business} before they're gone!\n\n${w.tag}`, channels: [...both, "google"], designKind: "now-booking" });
    } else if (wd === 6 && d <= 7) {
      ideas.push({ date, caption: `${T} special this month: mention this post when you book and save. Ask us for details!\n\n${w.tag}`, channels: both, designKind: "special" });
    }
  }
  return ideas.sort((a, b) => a.date.localeCompare(b.date));
}

/** A problem with a post, in plain words, or null. */
export function postProblem(p: { date: string; caption: string; channels: string[]; notes: string }): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return "Choose the date.";
  if (!p.caption.trim()) return "Write the caption (what the post says).";
  if (p.caption.length > POST_LIMITS.caption) return `Keep the caption to ${POST_LIMITS.caption.toLocaleString("en-US")} characters (Instagram's limit).`;
  if (p.notes.length > POST_LIMITS.notes) return `Keep notes to ${POST_LIMITS.notes} characters.`;
  if (!p.channels.length) return "Choose where it goes (for example Instagram).";
  return null;
}

// ---- Quick links in captions (owner, 2026-12-17) ---------------------------------------------------

/** The business's own public pages a post can link to, with the line put before the link. */
export const POST_LINKS = [
  { id: "booking", label: "Booking page", line: "Book online:" },
  { id: "gift", label: "Gift certificates", line: "Gift certificates:" },
  { id: "classes", label: "Group classes", line: "Book a class:" },
  { id: "join", label: "Memberships", line: "Become a member:" },
] as const;
export type PostLinkId = (typeof POST_LINKS)[number]["id"];

const LINK_RE = /https?:\/\/[^\s<>"]+/g;
/** A link's end without the punctuation that usually follows it in a sentence. */
const trimLink = (u: string) => u.replace(/[.,!?;:)\]'"]+$/, "");

/** Each web address in a caption, once, in order. */
export function captionLinks(caption: string): string[] {
  return [...new Set((caption.match(LINK_RE) ?? []).map(trimLink).filter((u) => u.length > 8))];
}

/** Splits a caption into text and links, for showing links that can be opened. */
export function captionParts(caption: string): Array<{ text: string; link?: true }> {
  const out: Array<{ text: string; link?: true }> = [];
  let at = 0;
  for (const m of caption.matchAll(LINK_RE)) {
    const url = trimLink(m[0]);
    if (url.length <= 8) continue;
    if (m.index > at) out.push({ text: caption.slice(at, m.index) });
    out.push({ text: url, link: true });
    at = m.index + url.length;
  }
  if (at < caption.length) out.push({ text: caption.slice(at) });
  return out;
}

/** Instagram doesn't open links in captions: each web address becomes "link in bio". */
export function instagramCaption(caption: string): string {
  return captionParts(caption)
    .map((p) => (p.link ? "link in bio" : p.text))
    .join("");
}

/** Adds a line (such as "Book online: https://...") at the cursor, on a line of its own. Returns the text and where the cursor goes. */
export function addCaptionLine(caption: string, start: number, end: number, line: string): { caption: string; cursor: number } {
  const s = Math.max(0, Math.min(start, caption.length));
  const e = Math.max(s, Math.min(end, caption.length));
  const before = caption.slice(0, s);
  const after = caption.slice(e);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const tail = after === "" || after.startsWith("\n") ? "" : "\n";
  const text = `${before}${lead}${line}${tail}${after}`;
  return { caption: text, cursor: before.length + lead.length + line.length };
}
