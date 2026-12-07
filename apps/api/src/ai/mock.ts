import { builtInGiftIdeas } from "@sas/core";
import type { AiProvider, CoachReply, CoachRequest, GiftIdeasReply, GiftIdeasRequest } from "./provider.js";

/**
 * Built-in guidance used in development and whenever no BAA-covered AI provider
 * is configured. Makes no network calls.
 */
const TOPICS: Array<{ keywords: RegExp; reply: (r: CoachRequest) => string }> = [
  {
    keywords: /\b(schedul|appointment|booking|calendar|reminder)/i,
    reply: () =>
      "To get scheduling ready:\n1. Add your services with how long each takes.\n2. Set each staff member's working hours.\n3. Turn on reminders (a day before works well).\n4. Share your booking link once you are happy with the times.",
  },
  {
    keywords: /\b(market|advertis|social|ads?|promot|website)/i,
    reply: (r) =>
      `A simple start for ${r.businessName}:\n1. Fill in your business profile: hours, services, photos.\n2. Ask your best ${"customers"} for reviews.\n3. Post once a week about something real: a tip, a before-and-after, a team member.\n4. Try one small ad with a clear offer and measure bookings, not likes.`,
  },
  {
    keywords: /\b(hipaa|privacy|patient data|health information|compliance)/i,
    reply: () =>
      "HIPAA basics in No SAS Business:\n1. Turn on two-step sign-in for everyone.\n2. Give each person the lowest role that lets them do their job.\n3. Never put health details in texts, emails or AI messages.\n4. Review the activity log regularly.\nAlso sign a Business Associate Agreement with every vendor that sees health information, and talk to a compliance professional about your policies.",
  },
  {
    keywords: /\b(staff|team|employee|role|permission|invite)/i,
    reply: () =>
      "Roles decide what each person sees:\n- Owner and Admin: everything, including settings and the activity log.\n- Manager: daily work and reports.\n- Staff: their schedule and checkout.\n- Bookkeeper: money only, never health information.\nStart everyone on the lowest role that works.",
  },
  {
    keywords: /\b(account|bookkeep|invoice|expense|tax|profit)/i,
    reply: () =>
      "To keep your books tidy:\n1. Keep business and personal money in separate accounts.\n2. Record every expense with a receipt photo the same day.\n3. Send invoices right after the work is done.\n4. Look at profit and loss once a month.\nFor tax decisions, check with an accountant.",
  },
];

export class MockProvider implements AiProvider {
  readonly name = "built-in";

  async coach(req: CoachRequest): Promise<CoachReply> {
    const topic = TOPICS.find((t) => t.keywords.test(req.message));
    const text = topic
      ? topic.reply(req)
      : `I can help ${req.businessName} with setup, scheduling, marketing, staff roles, privacy and money. Try asking "How do I set up appointment reminders?" or "What should I post this week?"`;
    return { text, provider: this.name };
  }

  async giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply> {
    return { ideas: builtInGiftIdeas(req.prompt, req.today), provider: this.name };
  }
}
