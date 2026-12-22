import { builtInCaptionIdeas, builtInDesignWords, builtInGiftIdeas, builtInProgram, guideForPath, searchGuide } from "@sas/core";
import type { AiProvider, CoachReply, CoachRequest, GiftIdeasReply, GiftIdeasRequest, PostIdeasReply, PostIdeasRequest, ProgramDraftReply, ProgramDraftRequest } from "./provider.js";

/**
 * Built-in guidance used in development and whenever no BAA-covered AI provider
 * is configured. Makes no network calls: it answers from the guide to the app
 * (packages/core/src/app-guide.ts), by the words in the question, then the screen.
 */
export class MockProvider implements AiProvider {
  readonly name = "built-in";

  async coach(req: CoachRequest): Promise<CoachReply> {
    const found = searchGuide(req.message, req.screen);
    if (found.length) {
      return { text: found.map((s) => `${s.title}\n${s.text}`).join("\n\n"), provider: this.name };
    }
    const here = req.screen ? guideForPath(req.screen) : undefined;
    const text = `I can help ${req.businessName} with how to use No SAS Business, fixing problems, and running the business${here ? `, including this screen (${here.title})` : ""}. Try asking "How do I set up appointment reminders?", "Why can't clients see open times?" or "How do I sell a package?"`;
    return { text, provider: this.name };
  }

  async giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply> {
    return { ideas: builtInGiftIdeas(req.prompt, req.today), provider: this.name };
  }

  async postIdeas(req: PostIdeasRequest): Promise<PostIdeasReply> {
    return builtInPostIdeas(req, this.name);
  }

  async programDraft(req: ProgramDraftRequest): Promise<ProgramDraftReply> {
    return { program: builtInProgram(req.ask, req.exercises), provider: this.name };
  }
}

/** The built-in ideas for a post request (no AI). */
export function builtInPostIdeas(req: PostIdeasRequest, provider = "built-in"): PostIdeasReply {
  return req.kind === "caption"
    ? { captions: builtInCaptionIdeas(req.prompt, req.context), words: [], provider }
    : { captions: [], words: builtInDesignWords(req.prompt, req.context), provider };
}
