import { describe, expect, it } from "vitest";
import { hipaaAgreement, hipaaAgreementText } from "../src/index.js";

describe("the HIPAA agreement", () => {
  const doc = hipaaAgreement({ company: "Fake Software Co", address: "1 Fake St\nTestville, KS" }, "Fake Clinic LLC", "info@example.com");
  const text = hipaaAgreementText(doc);
  it("names both sides and holds what the attorney and owner settled", () => {
    expect(doc.intro).toMatch(/Fake Software Co .*Fake Clinic LLC/);
    expect(text).toContain("no later than 60 calendar days");
    expect(text).toContain("Kansas law governs");
    expect(text).toContain("only in the District Court of Riley County, Kansas");
    expect(text).toContain("limited to the total amount Customer has paid for its subscription");
    expect(text).toContain("not meant for substance use disorder treatment records");
    expect(text).toContain("info@example.com and 1 Fake St, Testville, KS.");
  });
  it("has nothing left to fill in", () => expect(text).not.toMatch(/[[\]]|undefined|DRAFT/));
});
