import { describe, expect, it } from "vitest";
import { CAMPAIGN_LIMITS, campaignProblem, campaignStarters, firstName, personalize } from "../src/campaigns.js";

const f = (x: Partial<{ subject: string; body: string; buttonText: string; buttonUrl: string }> = {}) => ({ subject: "Hi", body: "Hello {first name}", buttonText: "", buttonUrl: "", ...x });

describe("campaigns", () => {
  it("fills in the first name and the business", () => {
    expect(personalize("Hi {first name}, from {business}", { name: "Jamie Rivera", business: "Healing Hands" })).toBe("Hi Jamie, from Healing Hands");
    expect(personalize("Hi {First Name}!", { name: "  ", business: "X" })).toBe("Hi there!");
    expect(firstName("Lakeside Senior Center")).toBe("Lakeside");
  });
  it("has starters that pass the checks once filled in", () => {
    for (const s of campaignStarters("Healing Hands", "massage")) {
      const problem = campaignProblem({ ...s, buttonUrl: "https://nosasbusiness.com/book/healing" });
      if (s.id === "new") expect(problem).toMatch(/Replace \[tell them/);
      else expect(problem, s.id).toBeNull();
      expect(s.subject.length).toBeLessThanOrEqual(CAMPAIGN_LIMITS.subject);
    }
  });
  it("explains what is wrong", () => {
    expect(campaignProblem(f({ subject: "" }))).toBe("Add a subject line.");
    expect(campaignProblem(f({ body: " " }))).toBe("Write the message.");
    expect(campaignProblem(f({ buttonText: "Book", buttonUrl: "" }))).toMatch(/web address the button goes to/);
    expect(campaignProblem(f({ buttonText: "Book", buttonUrl: "javascript:alert(1)" }))).toMatch(/web address/);
    expect(campaignProblem(f({ body: "Hi {firstname} {last name}" }))).toMatch(/Only \{first name\} and \{business\}/);
    expect(campaignProblem(f())).toBeNull();
  });
});
