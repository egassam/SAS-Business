import { describe, expect, it } from "vitest";
import { DESIGN_FIELD_LIMITS, POST_IDEA_CAPTION_MAX, builtInCaptionIdeas, builtInDesignWords, captionSystemPrompt, cleanCaptionIdeas, cleanDesignWords, designWordsSystemPrompt, hashtag } from "../src/index.js";

const ctx = { businessName: "Healing Hands Massage", templateName: "Massage therapy", stateName: "Kansas", sellsGifts: true, today: "2027-12-01" };

describe("AI help with posts", () => {
  it("makes hashtags from any words", () => {
    expect(hashtag("Healing Hands Massage")).toBe("#HealingHandsMassage");
    expect(hashtag("café & spa!")).toBe("#CafeSpa");
    expect(hashtag("  ")).toBe("");
  });

  it("built-in captions: the business's name, emojis, a call to book, hashtags, and gift certificates when sold", () => {
    const c = builtInCaptionIdeas("holiday special, 20% off", ctx);
    expect(c).toHaveLength(3);
    for (const x of c) {
      expect(x).toContain("Healing Hands Massage");
      expect(x).toMatch(/[Bb]ook/);
      expect(x).toContain("#HealingHandsMassage");
      expect(x).toContain("#Kansas");
      expect(x).toMatch(/\p{Extended_Pictographic}/u);
      expect(x.length).toBeLessThanOrEqual(POST_IDEA_CAPTION_MAX);
    }
    expect(c.some((x) => /gift certificate/i.test(x))).toBe(true);
    expect(builtInCaptionIdeas("spring", { ...ctx, sellsGifts: false }).some((x) => /gift certificate/i.test(x))).toBe(false);
  });

  it("built-in picture words fit the design studio and pick up a discount", () => {
    const w = builtInDesignWords("winter special, 20% off massages and more and more words to make it long enough to be cut down to size", ctx);
    expect(w).toHaveLength(3);
    for (const x of w) {
      expect(x.headline.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.headline);
      expect(x.badge.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.badge);
      expect(x.body.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.body);
      expect(x.cta.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.cta);
    }
    expect(w[0]!.badge).toBe("20% off");
    expect(w[2]!.badge).toBe("Gift certificates");
  });

  it("keeps only usable AI replies", () => {
    expect(cleanCaptionIdeas({ ideas: [{ caption: " One " }, { caption: "One" }, { caption: "" }, { caption: "x".repeat(POST_IDEA_CAPTION_MAX + 1) }, "Two", { caption: "Three" }, { caption: "Four" }] })).toEqual(["One", "Two", "Three"]);
    expect(cleanCaptionIdeas("nonsense")).toEqual([]);
    expect(
      cleanDesignWords({
        ideas: [
          { headline: "Hi", badge: "20% off", body: "At the spa.", cta: "Book" },
          { headline: "", body: "no headline" },
          { headline: "Too long badge", badge: "x".repeat(DESIGN_FIELD_LIMITS.badge + 1) },
          { headline: "Hi", body: "duplicate" },
          { headline: "Second" },
        ],
      }),
    ).toEqual([
      { headline: "Hi", badge: "20% off", body: "At the spa.", cta: "Book" },
      { headline: "Second", badge: "", body: "", cta: "" },
    ]);
  });

  it("tells the AI the owner's rules", () => {
    const p = captionSystemPrompt(ctx);
    expect(p).toContain("Healing Hands Massage");
    expect(p).toMatch(/hashtags/);
    expect(p).toMatch(/emojis/);
    expect(p).toMatch(/gift certificates/);
    expect(p).toMatch(/Never include anyone's name/);
    expect(captionSystemPrompt({ ...ctx, sellsGifts: false })).not.toMatch(/gift certificates/);
    expect(designWordsSystemPrompt(ctx, "Flyer")).toContain("Flyer");
  });
});
