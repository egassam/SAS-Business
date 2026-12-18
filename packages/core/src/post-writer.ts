/**
 * AI help with posts (owner, 2026-12-18: "Let's get AI help in the post"). From a few words
 * ("holiday special, 20% off massages") it suggests 3 different ideas to pick from:
 * - a caption for the post planner, or
 * - the words on a picture in the design studio (headline, badge, message, button).
 *
 * Owner's answers: captions have a few hashtags, a couple of emojis, a line asking people to
 * book, and the business's name; when the business sells gift certificates, one idea mentions them.
 *
 * The words typed must not name anyone or describe their health; the screen says so, and the
 * API strips identifiers before anything reaches the AI. `builtInCaptionIdeas` and
 * `builtInDesignWords` work with no AI at all; the `clean...` functions check what an AI
 * returned, so only words that fit ever reach the form.
 */
import { DESIGN_FIELD_LIMITS } from "./marketing.js";
import { POST_LIMITS } from "./planner.js";

export const POST_IDEA_PROMPT_MAX = 200;
export const POST_IDEA_COUNT = 3;
/** Long enough for a good post, well under Instagram's 2,200 so links still fit. */
export const POST_IDEA_CAPTION_MAX = 900;

export type PostWriterKind = "caption" | "design";

export interface DesignWords {
  headline: string;
  badge: string;
  body: string;
  cta: string;
}

/** What the AI (and the built-in ideas) know about the business. Nothing about clients. */
export interface PostWriterContext {
  businessName: string;
  /** The kind of business, like "Massage therapy". */
  templateName: string;
  /** The state's name, like Kansas, for a local hashtag (empty when not set). */
  stateName: string;
  /** Gift certificates are on (the point of sale tool). */
  sellsGifts: boolean;
  /** The business's date, YYYY-MM-DD. */
  today: string;
}

/** A hashtag from any words: letters and digits only, each word capitalized. */
export function hashtag(words: string): string {
  const tag = words
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return tag ? `#${tag}` : "";
}

function hashtags(ctx: PostWriterContext): string {
  const kind = ctx.templateName.split(/[,/(]| and | or /)[0]!.trim();
  return [hashtag(ctx.businessName), hashtag(kind), ctx.stateName ? hashtag(ctx.stateName) : "", "#ShopLocal"].filter(Boolean).join(" ");
}

/** The words typed, tidied for a sentence: "holiday special, 20% off massages" stays as typed, first letter capitalized. */
function topic(prompt: string): string {
  const t = prompt.trim().replace(/\s+/g, " ").replace(/[.!]+$/, "");
  return t ? t[0]!.toUpperCase() + t.slice(1) : "Something new";
}

/** Captions with no AI, from the words typed and the business. */
export function builtInCaptionIdeas(prompt: string, ctx: PostWriterContext): string[] {
  const about = topic(prompt);
  const tags = hashtags(ctx);
  const gift = ctx.sellsGifts ? `\n\n🎁 Gift certificates are available too, the perfect present for someone you love.` : "";
  return [
    `✨ ${about} at ${ctx.businessName}! ✨\n\nWe'd love to see you. Spots fill up fast, so book online today or give us a call.\n\n${tags}`,
    `${about} 🙌\n\nTreat yourself to some time that's all yours at ${ctx.businessName}. Book your visit today!${gift}\n\n${tags}`,
    `Looking for a reason to take a break? Here it is: ${about.toLowerCase()} 😊\n\nAt ${ctx.businessName} we're here to help you feel your best. Book now while times are open.\n\n${tags}`,
  ].map((c) => c.slice(0, POST_IDEA_CAPTION_MAX));
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Words for a picture with no AI. */
export function builtInDesignWords(prompt: string, ctx: PostWriterContext): DesignWords[] {
  const about = topic(prompt);
  const percent = prompt.match(/\d+\s?%\s*off/i)?.[0] ?? prompt.match(/\$\d+\s*off/i)?.[0] ?? "";
  const L = DESIGN_FIELD_LIMITS;
  const ideas: DesignWords[] = [
    { headline: about, badge: percent || "Book now", body: `Treat yourself at ${ctx.businessName}. Spots fill up fast.`, cta: "Book online today" },
    { headline: `Time for you`, badge: percent || "Limited time", body: `${about} at ${ctx.businessName}.`, cta: "Book your visit" },
    ctx.sellsGifts
      ? { headline: "Give the gift of relaxation", badge: "Gift certificates", body: `${about}. Gift certificates available at ${ctx.businessName}.`, cta: "Ask about gift certificates" }
      : { headline: `${ctx.businessName}`, badge: percent || "New", body: `${about}. We'd love to see you.`, cta: "Call or book online" },
  ];
  return ideas.map((i) => ({ headline: clip(i.headline, L.headline), badge: clip(i.badge, L.badge), body: clip(i.body, L.body), cta: clip(i.cta, L.cta) }));
}

const listOf = (raw: unknown): unknown[] =>
  Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { ideas?: unknown }).ideas) ? (raw as { ideas: unknown[] }).ideas : [];

/** Keeps only usable captions from an AI reply: text that fits, no duplicates. */
export function cleanCaptionIdeas(raw: unknown): string[] {
  const out: string[] = [];
  for (const item of listOf(raw)) {
    const text = typeof item === "string" ? item : item && typeof item === "object" ? (item as { caption?: unknown }).caption : undefined;
    if (typeof text !== "string") continue;
    const c = text.trim();
    if (!c || c.length > POST_IDEA_CAPTION_MAX || c.length > POST_LIMITS.caption || out.includes(c)) continue;
    out.push(c);
    if (out.length === POST_IDEA_COUNT) break;
  }
  return out;
}

/** Keeps only usable picture words from an AI reply: a headline, and every field within the design studio's limits. */
export function cleanDesignWords(raw: unknown): DesignWords[] {
  const out: DesignWords[] = [];
  const L = DESIGN_FIELD_LIMITS;
  for (const item of listOf(raw)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
    const w = { headline: s("headline"), badge: s("badge"), body: s("body"), cta: s("cta") };
    if (!w.headline || w.headline.length > L.headline || w.badge.length > L.badge || w.body.length > L.body || w.cta.length > L.cta) continue;
    if (out.some((o) => o.headline === w.headline)) continue;
    out.push(w);
    if (out.length === POST_IDEA_COUNT) break;
  }
  return out;
}

const RULES = `Never include anyone's name except the business's, and never mention health conditions, diagnoses,
injuries or anything about a person's body or treatment, even if the request mentions them. Make no medical
claims or promises of results. Don't invent prices, discounts, dates or offers the request doesn't give.`;

/** The AI's instructions for captions. */
export function captionSystemPrompt(ctx: PostWriterContext): string {
  return `You write social media posts (Facebook, Instagram, TikTok) for a small business. From a few words, write
${POST_IDEA_COUNT} different captions, each a different style (for example: excited, warm and personal, short and punchy).
Each caption: mentions the business by name, uses a couple of emojis (not more than 4), ends with a line asking
people to book (don't write a link; the owner adds it), then a blank line and 3 to 5 hashtags fitted to the business
and its area. At most ${POST_IDEA_CAPTION_MAX} characters each. ${ctx.sellsGifts ? "The business sells gift certificates: make one of the captions mention them." : ""}
${RULES}
Reply with JSON only, no other text: {"ideas":[{"caption":"..."}]}

Business: ${ctx.businessName}. Kind of business: ${ctx.templateName}.${ctx.stateName ? ` State: ${ctx.stateName}.` : ""} Today: ${ctx.today}.`;
}

/** The AI's instructions for the words on a picture. */
export function designWordsSystemPrompt(ctx: PostWriterContext, designLabel: string): string {
  const L = DESIGN_FIELD_LIMITS;
  return `You write the words on a picture for a small business's ${designLabel || "social post"}. From a few words, suggest
${POST_IDEA_COUNT} different sets of words, each a different style. Each set has: a headline (at most ${L.headline} characters, short and
catchy), a badge (a short highlight like "20% off", at most ${L.badge} characters, or empty), a message (one or two
sentences, at most ${L.body} characters, mentioning the business by name) and a button (what to do next, like "Book online",
at most ${L.cta} characters). An emoji is fine in the message, not in the headline. ${ctx.sellsGifts ? "The business sells gift certificates: make one set mention them." : ""}
${RULES}
Reply with JSON only, no other text: {"ideas":[{"headline":"...","badge":"...","body":"...","cta":"..."}]}

Business: ${ctx.businessName}. Kind of business: ${ctx.templateName}.${ctx.stateName ? ` State: ${ctx.stateName}.` : ""} Today: ${ctx.today}.`;
}
