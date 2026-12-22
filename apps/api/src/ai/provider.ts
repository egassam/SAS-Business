import type { AskExercise, Program, ProgramAsk } from "@sas/core";
import { GIFT_HEADLINE_MAX, GIFT_IDEA_COUNT, giftDesignMenu, type DesignWords, type GiftIdea, type PostWriterContext, type PostWriterKind } from "@sas/core";

export interface CoachTurn {
  from: "you" | "coach";
  /** Already redacted by the caller. */
  text: string;
}

export interface CoachRequest {
  /** Already redacted by the caller. */
  message: string;
  /** Earlier turns of this conversation, oldest first (already redacted). */
  history?: CoachTurn[];
  businessName: string;
  templateName: string;
  modules: string[];
  /** The screen's address, like /schedule or /clients/:clientId (never an id). */
  screen?: string;
  /** The person's role, so steps match what they can see. */
  role?: string;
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

export interface PostIdeasRequest {
  kind: PostWriterKind;
  /** A few words about the post. Already redacted by the caller; never names or health details. */
  prompt: string;
  context: PostWriterContext;
  /** For the design studio: what's being made, like "Instagram post" or "Flyer". */
  designLabel?: string;
}

/** Captions for "caption", picture words for "design". */
export interface PostIdeasReply {
  captions: string[];
  words: DesignWords[];
  provider: string;
}

/** Choices from lists and the business's exercise names. Nothing about a client, and nothing typed. */
export interface ProgramDraftRequest {
  ask: ProgramAsk;
  exercises: AskExercise[];
}
export interface ProgramDraftReply {
  program: Program;
  provider: string;
}

export interface AiProvider {
  readonly name: string;
  coach(req: CoachRequest): Promise<CoachReply>;
  giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply>;
  postIdeas(req: PostIdeasRequest): Promise<PostIdeasReply>;
  programDraft(req: ProgramDraftRequest): Promise<ProgramDraftReply>;
}

export const GIFT_IDEAS_SYSTEM_PROMPT = `You help a small business design a gift certificate. From a few words about
the occasion, suggest ${GIFT_IDEA_COUNT} different looks. Reply with JSON only, no other text:
{"ideas":[{"design":"<one id from the list>","headline":"<words at the top, at most ${GIFT_HEADLINE_MAX} characters>","message":"<a warm one or two sentence message, at most 160 characters>"}]}
Use each design at most once. Never include names, health conditions or anything
about the person's body or treatment, even if the request mentions them. Keep the
tone warm and simple. Designs:
${giftDesignMenu()}`;

/**
 * The coach (owner, 2026-12-10): helps with how to use the app, fixing problems, and running the business.
 * The guide to the app is added after this, so steps name the real screens and buttons.
 */
export const COACH_SYSTEM_PROMPT = `You are the No SAS Business coach, built into the No SAS Business app (scheduling,
clients, checkout, packages, gift certificates, invoices, accounting, marketing and team tools for small
health, wellness and service businesses). You help with three things:
1. How to use the app: say exactly where to go and what to tap, using the screen and button names in the guide below.
2. Fixing problems: explain what an error message means and what to try, step by step, most likely fix first.
3. Running the business: practical advice on pricing, scheduling, keeping clients, marketing and bookkeeping habits.

Rules:
- Be practical, warm and short: plain language, numbered steps when there are steps, no jargon.
- Write plain text only: no Markdown (no #, ** or tables). Use "1." for steps and "-" for lists.
- Only describe features that are in the guide. If the app can't do something, say so plainly and suggest the
  closest thing it can do, or a workaround. Never invent screens, buttons or settings.
- If the person's role may not see a screen, say who can (usually the owner).
- If you aren't sure, say so and suggest emailing info@bcswellnessmhk.com with the screen and any error code.
- Never ask for or repeat health information, client or patient names or details, card numbers, passwords or
  codes. If a message seems to contain someone's health information, say you can't use it here and answer the
  general question instead.
- You can't see or change the person's data; you explain how they do it.
- You are not a lawyer, accountant or doctor: for legal, tax or medical decisions, suggest a professional.`;