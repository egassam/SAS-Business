import { describe, expect, it } from "vitest";
import { EMPTY_SOAP, startFromLastNote, stillCopied, validateSoap, writtenParts, type SoapContent } from "../src/soap.js";

const last: SoapContent = {
  ...EMPTY_SOAP,
  subjective: "Neck tight from desk work.",
  objective: "",
  assessment: "Upper trap tension.",
  plan: "Every 3 weeks; stretches.",
  areas: ["neck_front"],
  pressure: "Firm",
  techniques: ["Swedish"],
  painBefore: 6,
  painAfter: 2,
  marks: [{ region: "neck_front", kind: "tension", note: "left side" }],
  strokes: [[[10, 10], [20, 20]]],
};

describe("start from the last visit's note", () => {
  it("copies the written parts, areas, techniques, pressure and map, but keeps today's pain numbers", () => {
    const today = { ...EMPTY_SOAP, painBefore: 4 };
    const c = startFromLastNote(last, today);
    expect(c).toMatchObject({ subjective: last.subjective, plan: last.plan, areas: ["neck_front"], pressure: "Firm", techniques: ["Swedish"], painBefore: 4, painAfter: null });
    expect(c.marks).toEqual(last.marks);
    expect(c.strokes).toEqual(last.strokes);
    expect(c.marks).not.toBe(last.marks); // a copy, not the same list
    expect(validateSoap(c)).toBeNull();
  });

  it("flags only written parts with text, until changed", () => {
    const c = startFromLastNote(last, EMPTY_SOAP);
    expect(c.copied).toEqual(["subjective", "assessment", "plan"]);
    expect(stillCopied(c)).toEqual(["Subjective", "Assessment", "Plan"]);
    expect(validateSoap({ ...c, copied: ["nope"] })).toMatch(/Unknown copied part/);
    expect(startFromLastNote({ ...EMPTY_SOAP }, EMPTY_SOAP).copied).toBeUndefined();
  });

  it("includes a specialty's own text fields, not its tick boxes", () => {
    const parts = writtenParts("chiropractic").map((p) => p.key);
    expect(parts.slice(0, 4)).toEqual(["subjective", "objective", "assessment", "plan"]);
    expect(parts.every((k) => !k.startsWith("extra.") || k.length > 6)).toBe(true);
    const chiro = { ...EMPTY_SOAP, template: "chiropractic" as const };
    const field = parts.find((k) => k.startsWith("extra."));
    if (field) {
      const c = startFromLastNote({ ...chiro, extra: { [field.slice(6)]: "C5 left" } }, chiro);
      expect(c.copied).toEqual([field]);
      expect(validateSoap(c)).toBeNull();
    }
  });
});
