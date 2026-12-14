import { describe, expect, it } from "vitest";
import {
  EMPTY_SOAP,
  SOAP_TEMPLATES,
  cleanCustomQuestions,
  customAnswerProblems,
  customAnswerRecords,
  customAnswerText,
  customQuestionsProblem,
  drawingProblem,
  readyToSign,
  signatureProblems,
  soapTemplateFor,
  validateSoap,
  type CustomQuestion,
} from "../src/index.js";

const q = (o: Partial<CustomQuestion>): CustomQuestion => ({ id: "abcd1234", kind: "short", label: "Question?", options: [], required: false, ...o });

describe("custom intake questions", () => {
  it("checks the owner's list", () => {
    expect(customQuestionsProblem([q({})])).toBeNull();
    expect(customQuestionsProblem([q({ label: " " })])).toMatch(/write the question/);
    expect(customQuestionsProblem([q({ kind: "one", options: ["Yes"] })])).toMatch(/at least 2 choices/);
    expect(customQuestionsProblem([q({ kind: "many", options: ["A", "a"] })])).toMatch(/different/);
    expect(customQuestionsProblem([q({}), q({})])).toMatch(/could not be saved/);
    expect(customQuestionsProblem([q({ id: "bad id" })])).toMatch(/could not be saved/);
    expect(cleanCustomQuestions([q({ kind: "yes_no", options: ["x"], label: " Pets? " })])[0]).toEqual(q({ kind: "yes_no", label: "Pets?" }));
    expect(cleanCustomQuestions([q({ kind: "one", options: [" A ", "", "B"] })])[0]!.options).toEqual(["A", "B"]);
  });

  it("checks answers and keeps the wording with them", () => {
    const qs = [
      q({ id: "yesno001", kind: "yes_no", label: "Any pets?", required: true }),
      q({ id: "pick0001", kind: "one", label: "How did you hear of us?", options: ["Friend", "Online"] }),
      q({ id: "many0001", kind: "many", label: "Goals", options: ["Relax", "Pain", "Sport"], required: true }),
      q({ id: "long0001", kind: "long", label: "Anything else?" }),
    ];
    expect(customAnswerProblems(qs, {})).toEqual({ yesno001: "Choose yes or no.", many0001: "Choose an answer." });
    expect(customAnswerProblems(qs, { yesno001: false, pick0001: "TV", many0001: ["Pain"] })).toEqual({ pick0001: "Choose from the list." });
    const recs = customAnswerRecords(qs, { yesno001: false, pick0001: "Friend", many0001: ["Sport", "Relax"], long0001: "  " });
    expect(recs).toEqual([
      { question: "Any pets?", kind: "yes_no", answer: false },
      { question: "How did you hear of us?", kind: "one", answer: "Friend" },
      { question: "Goals", kind: "many", answer: ["Relax", "Sport"] },
      { question: "Anything else?", kind: "long", answer: null },
    ]);
    expect(recs.map(customAnswerText)).toEqual(["No", "Friend", "Relax, Sport", "No answer"]);
  });
});

describe("drawn signatures", () => {
  const drawing = "M10 50 L20 40 L30 60 L40 40 L50 60 L60 45";
  it("needs real strokes, numbers only", () => {
    expect(drawingProblem(drawing)).toBeNull();
    expect(drawingProblem("")).toMatch(/Draw your signature/);
    expect(drawingProblem("M10 10 L11 11")).toMatch(/Draw your signature/);
    expect(drawingProblem(`${drawing}<script>`)).toMatch(/could not be read/);
  });
  it("still asks for the typed name, to say who signed", () => {
    expect(signatureProblems({ name: "", signer: "client", relationship: "", method: "drawn", drawing })).toEqual({ name: "Type your full name under your signature." });
    expect(signatureProblems({ name: "Pat Lee", signer: "client", relationship: "", method: "drawn" }).drawing).toMatch(/Draw/);
    expect(signatureProblems({ name: "Pat Lee", signer: "client", relationship: "" })).toEqual({});
  });
});

describe("SOAP templates", () => {
  it("picks the provider's specialty, massage for anyone else", () => {
    expect(soapTemplateFor("chiropractic")).toBe("chiropractic");
    expect(soapTemplateFor("physical_therapy")).toBe("physical_therapy");
    expect(soapTemplateFor("acupuncture")).toBe("acupuncture");
    expect(soapTemplateFor("massage")).toBe("massage");
    expect(soapTemplateFor(null)).toBe("massage");
    expect(soapTemplateFor("hair_stylist")).toBe("massage");
  });
  it("checks each template's own fields", () => {
    const chiro = { ...EMPTY_SOAP, template: "chiropractic" as const };
    expect(validateSoap({ ...chiro, extra: { segments: ["C5", "L4"], rom: "Rotation left 60°" } })).toBeNull();
    expect(validateSoap({ ...chiro, extra: { segments: ["Z9"] } })).toMatch(/choose from the list/);
    expect(validateSoap({ ...chiro, extra: { tongue: "Pale" } })).toBe("Unknown note field.");
    expect(validateSoap({ ...EMPTY_SOAP, template: "acupuncture", extra: { tongue: "x".repeat(301) } })).toMatch(/too long/);
    expect(validateSoap({ ...EMPTY_SOAP, template: "nope" as never })).toBe("Unknown note type.");
    expect(readyToSign({ ...EMPTY_SOAP, template: "acupuncture", extra: { points: "LI4" } })).toBeNull();
    expect(SOAP_TEMPLATES.massage.fields).toEqual([]);
  });
});
