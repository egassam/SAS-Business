import { GIFT_HEADLINE_MAX, GIFT_IDEA_COUNT, giftDesignMenu, type GiftIdea } from "@sas/core";

export interface CoachRequest {
  /** Already redacted by the caller. */
  message: string;
  businessName: string;
  templateName: string;
  modules: string[];
  screen?: string;
}

export interface CoachReply {
  text: string;
  provider: string;
}

export interface GiftIdeasRequest {
  /** A few words about the occasion. Already redacted by the caller; never names or health details. */
  prompt: string;
  /** The business's date, YYYY-MM-DD, so suggestions suit the season. */
  today: string;
  templateName: string;
}

export interface GiftIdeasReply {
  ideas: GiftIdea[];
  provider: string;
}

export interface AiProvider {
  readonly name: string;
  coach(req: CoachRequest): Promise<CoachReply>;
  giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply>;
}

export const GIFT_IDEAS_SYSTEM_PROMPT = `You help a small business design a gift certificate. From a few words about
the occasion, suggest ${GIFT_IDEA_COUNT} different looks. Reply with JSON only, no other text:
{"ideas":[{"design":"<one id from the list>","headline":"<words at the top, at most ${GIFT_HEADLINE_MAX} characters>","message":"<a warm one or two sentence message, at most 160 characters>"}]}
Use each design at most once. Never include names, health conditions or anything
about the person's body or treatment, even if the request mentions them. Keep the
tone warm and simple. Designs:
${giftDesignMenu()}`;

export const COACH_SYSTEM_PROMPT = `You are the No SAS Business coach. You help small and large business owners learn
to run and organize their business using No SAS Business. Be practical, encouraging
and short: plain language, numbered steps when there are steps. You never ask for
or repeat health information, patient or customer identifiers, card numbers or
passwords. If a message seems to contain someone's health information, say you
cannot use it here and answer the general question instead. You are not a lawyer,
accountant or doctor: for legal, tax or medical decisions, suggest a professional.`;
