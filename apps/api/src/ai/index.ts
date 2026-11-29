import type { Config } from "../config.js";
import { BedrockProvider } from "./bedrock.js";
import { MockProvider } from "./mock.js";
import type { AiProvider } from "./provider.js";

export function createAiProvider(config: Config): AiProvider {
  if (config.AI_PROVIDER === "bedrock") {
    if (!config.BEDROCK_MODEL_ID) throw new Error("BEDROCK_MODEL_ID is required when AI_PROVIDER=bedrock");
    return new BedrockProvider(config.AWS_REGION, config.BEDROCK_MODEL_ID);
  }
  return new MockProvider();
}

export type { AiProvider } from "./provider.js";
