import { describe, expect, it } from "vitest";
import { FallbackProvider } from "../src/ai/fallback.js";
import { MockProvider } from "../src/ai/mock.js";
import type { AiProvider } from "../src/ai/provider.js";

const broken: AiProvider = {
  name: "bedrock",
  coach: async () => {
    throw Object.assign(new Error("not available"), { name: "AccessDeniedException" });
  },
  giftIdeas: async () => {
    throw new Error("down");
  },
  postIdeas: async () => {
    throw new Error("down");
  },
  programDraft: async () => {
    throw new Error("down");
  },
};

describe("AI fallback", () => {
  it("answers from the guide when the AI fails, logging only the error name", async () => {
    const logs: string[] = [];
    const ai = new FallbackProvider(broken, new MockProvider(), (m) => logs.push(m));
    const reply = await ai.coach({ message: "How do I set up reminders?", businessName: "Test", templateName: "Salon", modules: [] });
    expect(reply.provider).toBe("built-in");
    expect(reply.text).toMatch(/reminders/i);
    expect(logs).toEqual(["AI coach fell back to the built-in guide: AccessDeniedException"]);
    const gifts = await ai.giftIdeas({ prompt: "birthday", today: "2027-03-01", templateName: "Salon" });
    expect(gifts.ideas.length).toBeGreaterThan(0);
    const context = { businessName: "Test Spa", templateName: "Salon", stateName: "Kansas", sellsGifts: true, today: "2027-03-01" };
    const posts = await ai.postIdeas({ kind: "caption", prompt: "spring special", context });
    expect(posts.provider).toBe("built-in");
    expect(posts.captions).toHaveLength(3);
    const words = await ai.postIdeas({ kind: "design", prompt: "spring special", context });
    expect(words.words).toHaveLength(3);
    const program = await ai.programDraft({ ask: { goal: "general", level: "new", days: 2, minutes: 30 }, exercises: [{ id: "x", name: "Leg press", equipment: "", measure: "weight_reps", areas: ["thighs"] }] });
    expect(program.program.days).toHaveLength(2);
    expect(logs).toContain("AI post ideas fell back to built-in ideas: Error");
  });
});

describe("coach replies as plain text", () => {
  it("takes out Markdown marks", async () => {
    const { plainCoachText } = await import("../src/ai/bedrock.js");
    expect(plainCoachText("# Selling a package\n\n1. Tap **New sale**.\n* Add the __package__.")).toBe("Selling a package\n\n1. Tap New sale.\n- Add the package.");
  });
});
