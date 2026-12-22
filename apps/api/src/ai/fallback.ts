import type { AiProvider, CoachReply, CoachRequest, GiftIdeasReply, GiftIdeasRequest, PostIdeasReply, PostIdeasRequest, ProgramDraftReply, ProgramDraftRequest } from "./provider.js";

/**
 * Uses the real AI, and the built-in guide when it can't answer (an AWS outage, a model not turned on), so Help
 * never shows an error. Only the error's name is logged: never the question.
 */
export class FallbackProvider implements AiProvider {
  constructor(
    private readonly main: AiProvider,
    private readonly backup: AiProvider,
    private readonly log: (msg: string) => void = (msg) => console.warn(msg),
  ) {}
  get name() {
    return this.main.name;
  }
  async coach(req: CoachRequest): Promise<CoachReply> {
    try {
      return await this.main.coach(req);
    } catch (e) {
      this.log(`AI coach fell back to the built-in guide: ${errorName(e)}`);
      return this.backup.coach(req);
    }
  }
  async giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply> {
    try {
      return await this.main.giftIdeas(req);
    } catch (e) {
      this.log(`AI gift ideas fell back to built-in ideas: ${errorName(e)}`);
      return this.backup.giftIdeas(req);
    }
  }
  async postIdeas(req: PostIdeasRequest): Promise<PostIdeasReply> {
    try {
      return await this.main.postIdeas(req);
    } catch (e) {
      this.log(`AI post ideas fell back to built-in ideas: ${errorName(e)}`);
      return this.backup.postIdeas(req);
    }
  }
  async programDraft(req: ProgramDraftRequest): Promise<ProgramDraftReply> {
    try {
      return await this.main.programDraft(req);
    } catch (e) {
      this.log(`AI program draft fell back to a built-in one: ${errorName(e)}`);
      return this.backup.programDraft(req);
    }
  }
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : "unknown error";
}
