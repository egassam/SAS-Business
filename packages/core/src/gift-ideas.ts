/**
 * The gift certificate helper: from a few words about the occasion ("birthday,
 * loves gardening"), suggest a design, the words at the top and a short message.
 *
 * The words typed here must not name anyone or describe their health; the screen
 * says so, and the API strips identifiers before anything reaches an AI provider.
 * Suggestions never contain names: staff add the recipient on the form.
 *
 * `builtInGiftIdeas` works with no AI at all; `cleanGiftIdeas` checks what an AI
 * returned, so only real designs and words that fit ever reach the form.
 */
import { GIFT_DESIGNS, GIFT_HEADLINE_MAX, giftDesignInfo, seasonalGiftDesign, type GiftDesign } from "./gift-designs.js";

export const GIFT_IDEA_PROMPT_MAX = 200;
export const GIFT_IDEA_MESSAGE_MAX = 300;
export const GIFT_IDEA_COUNT = 3;

export interface GiftIdea {
  design: GiftDesign;
  headline: string;
  message: string;
}

interface Theme {
  keywords: RegExp;
  designs: GiftDesign[];
  headline: string;
  messages: string[];
}

/** Checked in order; the first themes that match lead the suggestions. */
const THEMES: Theme[] = [
  { keywords: /\b(mom|mother|mum|mama)/i, designs: ["mothers", "floral", "lavender"], headline: "Happy Mother's Day", messages: ["For everything you do: a little time that's all yours.", "You take care of everyone. Now it's your turn."] },
  { keywords: /\b(dad|father|papa)/i, designs: ["fathers", "bamboo", "classic"], headline: "Happy Father's Day", messages: ["For the one who keeps us going: time to recharge.", "Put your feet up. You've earned it."] },
  { keywords: /\b(birthday|bday|turning \d+)/i, designs: ["celebrate", "floral", "gold"], headline: "Happy Birthday", messages: ["Happy birthday! Enjoy some well-deserved time to relax.", "Another year, another reason to treat yourself."] },
  { keywords: /\b(christmas|xmas|holiday|hanukkah|stocking)/i, designs: ["holiday", "winter", "gold"], headline: "Happy Holidays", messages: ["Wishing you a calm and cozy holiday season.", "A little peace and quiet, wrapped up just for you."] },
  { keywords: /\b(new year)/i, designs: ["festive", "gold", "modern"], headline: "Happy New Year", messages: ["Start the new year feeling your best.", "Here's to a relaxing start to a great year."] },
  { keywords: /\b(valentine|love|sweetheart|anniversary|wife|husband|partner|girlfriend|boyfriend)/i, designs: ["hearts", "floral", "gold"], headline: "With Love", messages: ["Because you deserve to be pampered.", "A gift of relaxation, with all my love."] },
  { keywords: /\b(easter)/i, designs: ["easter", "spring", "floral"], headline: "Happy Easter", messages: ["Wishing you a bright and happy spring.", "A little something sweet, no chocolate needed."] },
  { keywords: /\b(thanksgiving|grateful|gratitude)/i, designs: ["thanksgiving", "autumn", "classic"], headline: "With Gratitude", messages: ["Thankful for you, today and every day.", "With gratitude for all you do."] },
  { keywords: /\b(thank|appreciat|teacher|nurse|coworker|co-worker|boss|employee|staff|client|volunteer)/i, designs: ["classic", "eucalyptus", "gold"], headline: "Thank You", messages: ["Thank you for all you do. Enjoy some time to recharge.", "A small thank-you for a big difference."] },
  { keywords: /\b(congrat|graduat|promotion|new job|retire)/i, designs: ["celebrate", "gold", "modern"], headline: "Congratulations", messages: ["Congratulations! Time to celebrate and unwind.", "You did it. Now take a well-earned break."] },
  { keywords: /\b(baby|pregnan|new parent|expecting)/i, designs: ["lavender", "floral", "calm"], headline: "Just for You", messages: ["A moment of calm for the busy days ahead.", "Some time just for you, whenever you need it."] },
  { keywords: /\b(garden|flower|plant|bloom)/i, designs: ["spring", "floral", "eucalyptus"], headline: "Just for You", messages: ["Time to bloom: enjoy a little care for yourself.", "As refreshing as a morning in the garden."] },
  { keywords: /\b(beach|ocean|sea|lake|surf|summer|sun)/i, designs: ["summer", "calm", "lotus"], headline: "Soak Up the Summer", messages: ["Relax like you're on vacation, no plane ticket needed.", "Sun, sea and a little time for you."] },
  { keywords: /\b(fall|autumn|cozy|pumpkin)/i, designs: ["autumn", "thanksgiving", "relax"], headline: "Cozy Autumn Wishes", messages: ["Cozy up and enjoy some well-deserved time for you.", "Warm wishes for a relaxing season."] },
  { keywords: /\b(winter|snow|cold|ski)/i, designs: ["winter", "eucalyptus", "relax"], headline: "Warm Winter Wishes", messages: ["Warm up and melt the stress away.", "A cozy escape from the cold."] },
  { keywords: /\b(spring)/i, designs: ["spring", "floral", "easter"], headline: "Happy Spring", messages: ["A fresh start for spring.", "Wishing you a bright and easy season."] },
  { keywords: /\b(yoga|meditat|mindful|zen|peace|spiritual)/i, designs: ["lotus", "bamboo", "calm"], headline: "Peace and Renewal", messages: ["A little more peace, a lot more you.", "Breathe in, breathe out, and enjoy."] },
  { keywords: /\b(stress|busy|tired|overwork|exhaust|burn|unwind|relax)/i, designs: ["lavender", "relax", "calm"], headline: "Time to Unwind", messages: ["You've been working so hard. Time to unwind.", "Leave the stress at the door."] },
  { keywords: /\b(athlet|runner|run|gym|sport|golf|hik|active|workout|fitness)/i, designs: ["bamboo", "eucalyptus", "modern"], headline: "Find Your Balance", messages: ["Recover, recharge and get back out there.", "For the miles you've put in: time to recover."] },
  { keywords: /\b(fancy|luxur|elegant|classy|special|vip)/i, designs: ["gold", "marble", "modern"], headline: "You Deserve This", messages: ["A little luxury, just for you.", "Treat yourself. You deserve it."] },
  { keywords: /\b(modern|minimal|simple|clean|sleek)/i, designs: ["modern", "marble", "classic"], headline: "A Gift for You", messages: ["Simply, a gift for you.", "Enjoy some time that's all yours."] },
  { keywords: /\b(friend|bestie|sister|brother|aunt|uncle|grandma|grandpa|grandmother|grandfather|cousin)/i, designs: ["floral", "celebrate", "relax"], headline: "Just for You", messages: ["Because you're one of my favorite people.", "Thinking of you: enjoy some time to relax."] },
];

const FALLBACK_MESSAGES = ["Enjoy some well-deserved time for yourself.", "A little time to relax, just for you.", "Treat yourself. You deserve it."];

/** Suggestions with no AI: themes from the words typed, then the season's design. `today` is YYYY-MM-DD. */
export function builtInGiftIdeas(prompt: string, today: string): GiftIdea[] {
  const hits = THEMES.filter((t) => t.keywords.test(prompt));
  const seasonal = seasonalGiftDesign(today);
  const out: GiftIdea[] = [];
  const add = (design: GiftDesign, headline: string, message: string) => {
    if (out.length < GIFT_IDEA_COUNT && !out.some((i) => i.design === design)) out.push({ design, headline, message });
  };
  // One idea from each matching theme first, then the rest of their designs.
  for (let round = 0; round < 3; round++) {
    hits.forEach((t, n) => {
      const design = t.designs[round];
      if (design) add(design, round === 0 ? t.headline : giftDesignInfo(design).headline, t.messages[(round + n) % t.messages.length]!);
    });
  }
  const lead = hits[0];
  for (const design of [seasonal, "relax", "classic"] as GiftDesign[]) {
    add(design, lead ? lead.headline : giftDesignInfo(design).headline, lead ? lead.messages[0]! : FALLBACK_MESSAGES[out.length % FALLBACK_MESSAGES.length]!);
  }
  return out;
}

const IDS = new Set<string>(GIFT_DESIGNS.map((d) => d.id));

/** Keeps only well-formed ideas from an AI reply: real designs, words that fit, no duplicates. */
export function cleanGiftIdeas(raw: unknown): GiftIdea[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { ideas?: unknown }).ideas) ? (raw as { ideas: unknown[] }).ideas : [];
  const out: GiftIdea[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { design, headline, message } = item as Record<string, unknown>;
    if (typeof design !== "string" || !IDS.has(design) || out.some((i) => i.design === design)) continue;
    const h = typeof headline === "string" ? headline.trim() : "";
    const m = typeof message === "string" ? message.trim() : "";
    if (h.length > GIFT_HEADLINE_MAX || m.length > GIFT_IDEA_MESSAGE_MAX) continue;
    out.push({ design: design as GiftDesign, headline: h, message: m });
    if (out.length === GIFT_IDEA_COUNT) break;
  }
  return out;
}

/** What the AI is told about the designs it may choose from. */
export function giftDesignMenu(): string {
  return GIFT_DESIGNS.map((d) => `- ${d.id}: ${d.label} (${d.about})`).join("\n");
}
