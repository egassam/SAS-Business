import { describe, expect, it } from "vitest";
import { PHONE_VIA, PHONE_VIA_LABELS, ReachBy, phoneHref, phoneVerb, reachBy } from "../src/index.js";

describe("how clients reach the business by phone", () => {
  it("says call, text, or call or text", () => {
    expect(PHONE_VIA).toEqual(["call", "text", "both"]);
    expect(PHONE_VIA_LABELS.text).toBe("Text only");
    expect(phoneVerb("text")).toBe("text");
    expect(phoneVerb("both")).toBe("call or text");
    expect(phoneVerb(undefined)).toBe("call"); // as before the setting
    expect(reachBy("text", "(785) 341-2331")).toBe("text (785) 341-2331");
    expect(ReachBy("both", "(785) 341-2331")).toBe("Call or text (785) 341-2331");
    expect(ReachBy(null, "555-0100")).toBe("Call 555-0100");
  });
  it("links a text-only number to a text message", () => {
    expect(phoneHref("text", "(785) 341-2331")).toBe("sms:7853412331");
    expect(phoneHref("call", "+1 785 341 2331")).toBe("tel:+17853412331");
  });
});
