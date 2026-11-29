import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { COACH_SYSTEM_PROMPT, type AiProvider, type CoachReply, type CoachRequest } from "./provider.js";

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
    const context = `Business: ${req.businessName} (${req.templateName}). Modules on: ${req.modules.join(", ") || "none"}.${req.screen ? ` Current screen: ${req.screen}.` : ""}`;
    const out = await this.client.send(
      new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: `${COACH_SYSTEM_PROMPT}\n\n${context}` }],
        messages: [{ role: "user", content: [{ text: req.message }] }],
        inferenceConfig: { maxTokens: 800 },
      }),
    );
    const text = out.output?.message?.content?.map((c) => ("text" in c ? c.text : "")).join("") ?? "";
    return { text: text || "Sorry, I could not answer that just now.", provider: this.name };
  }
}
