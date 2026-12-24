import { describe, expect, it } from "vitest";
import { APP_GUIDE, guideForPath, guideText, searchGuide } from "../src/index.js";

describe("app guide for the coach", () => {
  it("has unique sections with text", () => {
    const ids = APP_GUIDE.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of APP_GUIDE) expect(s.text.length).toBeGreaterThan(40);
  });
  it("finds the section for a screen", () => {
    expect(guideForPath("/schedule")?.id).toBe("schedule");
    expect(guideForPath("/clients/:id")?.id).toBe("clients");
  });
  it("answers by keyword, then falls back to the screen", () => {
    expect(searchGuide("How do I set up reminders?", "/")[0]?.id).toBe("email");
    expect(searchGuide("qwertyuiop", "/schedule")[0]?.id).toBe("schedule");
    expect(searchGuide("How do I sell a package?", "/schedule")[0]?.id).toBe("packages");
    expect(searchGuide("How do I sell a gift certificate?", "/")[0]?.id).toBe("gifts");
    expect(searchGuide("How do I refund a sale?", "/")[0]?.id).toBe("checkout");
    expect(searchGuide("Can I send text message reminders?", "/")[0]?.id).toBe("email");
    expect(searchGuide("Can I submit insurance claims?", "/")[0]?.id).toBe("insurance");
    expect(searchGuide("Can I send electronic claims through a clearinghouse?", "/", 2).map((s) => s.id)).toContain("not-yet");
    expect(searchGuide("How do I freeze a gym membership?", "/")[0]?.id).toBe("memberships");
    expect(searchGuide("How do I bill a client once a month instead of at each visit?", "/")[0]?.id).toBe("invoices");
    expect(searchGuide("How do members open the door with their phone?", "/")[0]?.id).toBe("check-in");
    expect(searchGuide("How do I scan a member's card to check in?", "/")[0]?.id).toBe("check-in");
    expect(guideForPath("/memberships/:id")?.id).toBe("memberships");
    expect(searchGuide("How do members join online and pay automatically?", "/")[0]?.id).toBe("memberships");
    expect(guideForPath("/memberships/join-link")?.id).toBe("memberships");
    expect(searchGuide("What is my MRR and churn for my software subscribers?", "/")[0]?.id).toBe("software");
    expect(guideForPath("/software")?.id).toBe("software");
    expect(searchGuide("How do I mark a missed piano lesson as a make-up?", "/")[0]?.id).toBe("lessons");
    expect(searchGuide("How long does a lash patch test last?", "/")[0]?.id).toBe("beauty");
    expect(searchGuide("Where do I put the gate code for a client?", "/")[0]?.id).toBe("addresses");
    expect(searchGuide("How do I set a karate student's belt?", "/")[0]?.id).toBe("levels");
  });
  it("puts every section into the text the AI gets", () => {
    const text = guideText();
    for (const s of APP_GUIDE) expect(text).toContain(s.title);
  });
});
