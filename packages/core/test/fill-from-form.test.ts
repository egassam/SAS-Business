import { describe, expect, it } from "vitest";
import { EMPTY_SOAP, MAX_MARKS, addMarks, clientWords, fillFromForm, formIsNewSince, hasMarks, readyToSign, startFromLastNote, stillCopied, validateSoap, type BodyMark, type SoapContent } from "../src/soap.js";

const form = { reason: "Sore back", painAreas: "", painMarks: [{ region: "lower_back", kind: "pain", x: 165, y: 83 }] as BodyMark[] };

describe("a note filled in from the client's form (owner, 2026-12-22)", () => {
  it("puts the marks on the map and the words in Subjective, or nothing when there is nothing", () => {
    const c = fillFromForm(EMPTY_SOAP, form, "2026-12-22")!;
    expect(c.marks).toEqual(form.painMarks);
    expect(c.subjective).toBe("From the client's form, December 22, 2026:\nWhat brings them in: Sore back");
    expect(validateSoap(c)).toBeNull();
    expect(clientWords({ reason: " ", painAreas: "" }, "2026-12-22")).toBe("");
    expect(fillFromForm(EMPTY_SOAP, { reason: "", painAreas: "" }, "2026-12-22")).toBeNull();
  });

  it("needs the provider's own words before signing", () => {
    const c = fillFromForm(EMPTY_SOAP, form, "2026-12-22")!;
    expect(readyToSign(c)).toMatch(/only the client's own words/);
    expect(readyToSign({ ...c, subjective: `${c.subjective}\nSays it eased today.` })).toBeNull();
    expect(readyToSign({ ...c, objective: "Tight." })).toBeNull();
    expect(readyToSign(EMPTY_SOAP)).toMatch(/at least one section/);
  });

  it("start from last visit keeps the new marks and words, adds last visit's, and doubles nothing", () => {
    const last: SoapContent = { ...EMPTY_SOAP, subjective: "Neck tight.", marks: [{ region: "neck_front", kind: "tension" }, { ...form.painMarks[0]! }] };
    const today = fillFromForm(EMPTY_SOAP, form, "2026-12-22")!;
    const c = startFromLastNote(last, today);
    expect(c.marks).toEqual(last.marks);
    expect(c.subjective).toBe(`${today.subjective}\n\nNeck tight.`);
    expect(stillCopied(c)).toEqual(["Subjective"]);
    expect(stillCopied(startFromLastNote({ ...last, subjective: "" }, today))).toEqual([]);
  });

  it("adds marks up to the limit", () => {
    const many = Array.from({ length: MAX_MARKS }, (_, i): BodyMark => ({ region: "lower_back", kind: "pain", x: i, y: 1 }));
    expect(addMarks(many, form.painMarks)).toHaveLength(MAX_MARKS);
    expect(hasMarks(many, form.painMarks)).toBe(false);
    expect(hasMarks(many, many.slice(3, 5))).toBe(true);
  });

  it("knows a new form from an old one", () => {
    const at = (s: string) => new Date(s);
    const f = { signedDate: "2026-12-22", signedAt: at("2026-12-22T15:00:00Z") };
    expect(formIsNewSince(f, { visitDate: "2026-12-21", createdAt: at("2026-12-23T01:00:00Z") })).toBe(true); // written late, for the day before
    expect(formIsNewSince(f, { visitDate: "2026-12-22", createdAt: at("2026-12-22T16:00:00Z") })).toBe(false);
    expect(formIsNewSince(f, { visitDate: "2026-12-22", createdAt: at("2026-12-22T14:00:00Z") })).toBe(true);
    expect(formIsNewSince(f, { visitDate: "2026-12-29", createdAt: at("2026-12-20T14:00:00Z") })).toBe(false);
    expect(formIsNewSince(f, { visitDate: null, createdAt: at("2026-12-22T14:00:00Z") })).toBe(true);
  });
});
