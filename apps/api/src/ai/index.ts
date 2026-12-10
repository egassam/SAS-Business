import type { Config } from "../config.js";
import { BedrockProvider } from "./bedrock.js";
import { FallbackProvider } from "./fallback.js";
import { MockProvider } from "./mock.js";
import type { AiProvider } from "./provider.js";

export function createAiProvider(config: Config): AiProvider {
  if (config.AI_PROVIDER === "bedrock") {
    if (!config.BEDROCK_MODEL_ID) throw new Error("BEDROCK_MODEL_ID is required when AI_PROVIDER=bedrock");
    return new FallbackProvider(new BedrockProvider(config.AWS_REGION, config.BEDROCK_MODEL_ID), new MockProvider());
  }
  return new MockProvider();
}

export type { AiProvider } from "./provider.js";
