import { BedrockRuntimeClient, ConverseCommand, type Message } from "@aws-sdk/client-bedrock-runtime";
import { builtInGiftIdeas, builtInProgram, cleanProgramDraft, programPrompt, captionSystemPrompt, cleanCaptionIdeas, cleanDesignWords, cleanGiftIdeas, designWordsSystemPrompt, guideForPath, guideText } from "@sas/core";
import { builtInPostIdeas } from "./mock.js";
import { COACH_SYSTEM_PROMPT, GIFT_IDEAS_SYSTEM_PROMPT, type AiProvider, type CoachReply, type CoachRequest, type GiftIdeasReply, type GiftIdeasRequest, type PostIdeasReply, type PostIdeasRequest, type ProgramDraftReply, type ProgramDraftRequest } from "./provider.js";

/** The coach's instructions: the rules, then the whole guide to the app (the same every time, so it can be cached). */
export const COACH_SYSTEM = `${COACH_SYSTEM_PROMPT}\n\n# Guide to No SAS Business\n\n${guideText()}`;

/** The Help window shows plain text: take out Markdown marks the model may still add. */
export function plainCoachText(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^(\s*)[*•]\s+/gm, "$1- ")
    .trim();
}

/** The conversation for Claude: earlier turns (oldest first), then this message. It must start with the person. */
export function coachMessages(req: CoachRequest): Message[] {
  const turns = [...(req.history ?? []), { from: "you" as const, text: req.message }];
  const out: Message[] = [];
  for (const t of turns) {
    const role = t.from === "you" ? "user" : "assistant";
    const last = out[out.length - 1];
    if (last?.role === role) last.content!.push({ text: t.text });
    else out.push({ role, content: [{ text: t.text }] });
  }
  while (out.length && out[0]!.role !== "user") out.shift();
  return out;
}

/**
 * Claude through Amazon Bedrock. Use only after the AWS BAA is accepted for the
 * account; Bedrock is a HIPAA-eligible service. Messages are redacted before
 * they get here, and nothing is stored by this provider.
 */
export class BedrockProvider implements AiProvider {
  readonly name = "bedrock";
  private readonly client: BedrockRuntimeClient;

  constructor(region: string, private readonly modelId: string) {
    this.client = new BedrockRuntimeClient({ region });
  }

  async coach(req: CoachRequest): Promise<CoachReply> {
    const here = req.screen ? guideForPath(req.screen) : undefined;
    const context = [
      `Business: ${req.businessName} (${req.templateName}). Modules on: ${req.modules.join(", ") || "none"}.`,
      req.role ? `The person's role: ${req.role}.` : "",
      req.screen ? `They are on the screen ${req.screen}${here ? ` (${here.title})` : ""}.` : "",
    ].filter(Boolean).join(" ");
    const out = await this.client.send(
      new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: COACH_SYSTEM }, { cachePoint: { type: "default" } }, { text: context }],
        messages: coachMessages(req),
        inferenceConfig: { maxTokens: 1000 },
      }),
    );
    const text = out.output?.message?.content?.map((c) => ("text" in c ? c.text : "")).join("") ?? "";
    return { text: plainCoachText(text) || "Sorry, I could not answer that just now.", provider: this.name };
  }

  /** Claude suggests designs and words; anything unusable falls back to the built-in ideas. */
  async giftIdeas(req: GiftIdeasRequest): Promise<GiftIdeasReply> {
    try {
      const out = await this.client.send(
        new ConverseCommand({
          modelId: this.modelId,
          system: [{ text: `${GIFT_IDEAS_SYSTEM_PROMPT}\n\nBusiness type: ${req.templateName}. Today: ${req.today}.` }],
          messages: [{ role: "user", content: [{ text: req.prompt }] }],
          inferenceConfig: { maxTokens: 600 },
        }),
      );
      const text = out.output?.message?.content?.map((c) => ("text" in c ? c.text : "")).join("") ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      const ideas = json ? cleanGiftIdeas(JSON.parse(json)) : [];
      if (ideas.length) return { ideas, provider: this.name };
    } catch {
      // Fall through to the built-in ideas; nothing about the request is logged.
    }
    return { ideas: builtInGiftIdeas(req.prompt, req.today), provider: "built-in" };
  }

  /** Claude writes 3 captions or 3 sets of picture words; anything unusable falls back to the built-in ideas. */
  async postIdeas(req: PostIdeasRequest): Promise<PostIdeasReply> {
    try {
      const system = req.kind === "caption" ? captionSystemPrompt(req.context) : designWordsSystemPrompt(req.context, req.designLabel ?? "");
      const out = await this.client.send(
        new ConverseCommand({
          modelId: this.modelId,
          system: [{ text: system }],
          messages: [{ role: "user", content: [{ text: req.prompt }] }],
          inferenceConfig: { maxTokens: 1500 },
        }),
      );
      const text = out.output?.message?.content?.map((c) => ("text" in c ? c.text : "")).join("") ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      const parsed = json ? JSON.parse(json) : null;
      if (req.kind === "caption") {
        const captions = cleanCaptionIdeas(parsed);
        if (captions.length) return { captions, words: [], provider: this.name };
      } else {
        const words = cleanDesignWords(parsed);
        if (words.length) return { captions: [], words, provider: this.name };
      }
    } catch {
      // Fall through to the built-in ideas; nothing about the request is logged.
    }
    return builtInPostIdeas(req);
  }

  /** Claude drafts a program from the business's exercises; anything unusable falls back to a built-in one. */
  async programDraft(req: ProgramDraftRequest): Promise<ProgramDraftReply> {
    try {
      const out = await this.client.send(
        new ConverseCommand({
          modelId: this.modelId,
          system: [{ text: programPrompt(req.ask, req.exercises) }],
          messages: [{ role: "user", content: [{ text: "Write the program." }] }],
          inferenceConfig: { maxTokens: 4000 },
        }),
      );
      const text = out.output?.message?.content?.map((c) => ("text" in c ? c.text : "")).join("") ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      const program = json ? cleanProgramDraft(JSON.parse(json), req.ask, req.exercises) : null;
      if (program) return { program, provider: this.name };
    } catch {
      // Fall through to the built-in draft.
    }
    return { program: builtInProgram(req.ask, req.exercises), provider: "built-in" };
  }
}
