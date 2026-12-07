import { describe, expect, it } from "vitest";
import { GIFT_HEADLINE_MAX } from "../src/gift-designs.js";
import { GIFT_IDEA_MESSAGE_MAX, builtInGiftIdeas, cleanGiftIdeas, giftDesignMenu } from "../src/gift-ideas.js";

describe("gift helper", () => {
  it("suggests three different designs that fit the words", () => {
    const ideas = builtInGiftIdeas("birthday, she loves gardening", "2027-07-04");
    expect(ideas).toHaveLength(3);
    expect(new Set(ideas.map((i) => i.design)).size).toBe(3);
    expect(ideas[0]!.design).toBe("celebrate");
    expect(ideas[0]!.headline).toBe("Happy Birthday");
    expect(ideas.map((i) => i.design)).toContain("spring");
  });
  it("knows Mother's Day, Father's Day and stress", () => {
    expect(builtInGiftIdeas("for my mom", "2027-03-01")[0]!.design).toBe("mothers");
    expect(builtInGiftIdeas("dad who golfs", "2027-03-01")[0]!.design).toBe("fathers");
    expect(builtInGiftIdeas("coworker who is so stressed", "2027-03-01").map((i) => i.design)).toContain("lavender");
  });
  it("falls back to the season's design when nothing matches", () => {
    const ideas = builtInGiftIdeas("something nice", "2026-12-07");
    expect(ideas[0]!.design).toBe("holiday");
    expect(ideas).toHaveLength(3);
  });
  it("keeps every suggestion within the limits", () => {
    for (const p of ["birthday", "mom", "luxury", "beach yoga", "thank you nurse", ""]) {
      for (const i of builtInGiftIdeas(p, "2027-05-01")) {
        expect(i.headline.length).toBeLessThanOrEqual(GIFT_HEADLINE_MAX);
        expect(i.message.length).toBeLessThanOrEqual(GIFT_IDEA_MESSAGE_MAX);
      }
    }
  });
  it("keeps only good ideas from an AI reply", () => {
    const ideas = cleanGiftIdeas({
      ideas: [
        { design: "lotus", headline: "Peace and Renewal", message: "Breathe." },
        { design: "lotus", headline: "Again", message: "dupe" },
        { design: "made-up", headline: "x", message: "y" },
        { design: "gold", headline: "x".repeat(41), message: "too long" },
        { design: "marble", headline: " A Gift for You ", message: " Enjoy. " },
        "nonsense",
      ],
    });
    expect(ideas).toEqual([
      { design: "lotus", headline: "Peace and Renewal", message: "Breathe." },
      { design: "marble", headline: "A Gift for You", message: "Enjoy." },
    ]);
    expect(cleanGiftIdeas("not json")).toEqual([]);
  });
  it("describes every design for the AI", () => {
    expect(giftDesignMenu()).toMatch(/- lotus: Lotus/);
  });
});
