import { describe, expect, it } from "vitest";
import { EMPTY_CLAIM, EMPTY_PERSON, EMPTY_POLICY, claimOpenCents, claimProblems, claimSheets, claimStatusFrom, cms1500Text, formatDiagnosis, isDiagnosisCode, isNpi, type ClaimLine, type FullClaim } from "../src/index.js";

// Fake people, a fake insurer, made-up procedure codes.
const line = (o: Partial<ClaimLine> = {}): ClaimLine => ({ date: "2027-01-05", place: "11", code: "ZZ001", modifiers: ["AA"], pointers: "AB", chargeCents: 12550, units: 2, providerId: "p1", ...o });
const fake = (o: Partial<FullClaim> = {}): FullClaim => ({
  number: "1001",
  payer: { name: "Fake Health Plan", kind: "group", address: "PO Box 1", city: "Topeka", state: "KS", zip: "66601" },
  patient: { ...EMPTY_PERSON, lastName: "O'Rivera", firstName: "Jamie", dob: "1990-02-03", sex: "F", address: "1 Main St.", city: "Manhattan", state: "KS", zip: "66502", phone: "(785) 555-0100" },
  policy: { ...EMPTY_POLICY, memberId: "ABC-123", group: "G9" },
  other: null,
  claim: { ...EMPTY_CLAIM, diagnoses: ["M54.50", "m62838"], lines: [line()], signatureOnFile: true },
  practice: { name: "Fake Hands LLC", address: "2 Oak Ave\nManhattan, KS 66502", phone: "785-555-0111", taxId: "12-3456789", npi: "1234567893", providers: { p1: { name: "Casey Therapist", npi: "1234567893" } } },
  paidCents: 0,
  date: "2027-01-10",
  ...o,
});
const today = "2027-01-10";

describe("insurance claims", () => {
  it("checks codes and NPIs", () => {
    expect(["M54.50", "m5450", "U07.1", "Z00"].every(isDiagnosisCode)).toBe(true);
    expect(["54.50", "M5", "M54.50000"].some(isDiagnosisCode)).toBe(false);
    expect(formatDiagnosis("m62838")).toBe("M62.838");
    expect(isNpi("1234567893")).toBe(true);
    expect(isNpi("1234567890")).toBe(false);
  });

  it("finds what would get a claim sent back, before it's sent", () => {
    expect(claimProblems(fake(), today)).toEqual([]);
    const f = fake();
    const texts = claimProblems({ ...f, patient: { ...f.patient, dob: "" }, claim: { ...f.claim, diagnoses: ["M54.50"], signatureOnFile: false, auto: true, lines: [line({ pointers: "B", date: "2027-02-01" }), line({ code: "12", pointers: "A", providerId: "x" })] } }, today).map((p) => p.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        "Add the client's date of birth.", "Service 1: diagnosis B isn't on this claim.", "Service 1: the date is in the future.", "Service 2: the procedure code is 5 letters or digits.",
        "Service 2: choose who did it.", "Choose the state where the auto accident happened.", "Add the date of the accident or injury.",
      ]),
    );
    expect(texts.some((t) => t.startsWith("Have the client sign"))).toBe(true);
    // Twice on a day and an old date are only worth a look.
    const look = claimProblems({ ...f, claim: { ...f.claim, lines: [line({ date: "2026-09-01" }), line({ date: "2026-09-01" })] } }, today);
    expect(look.every((p) => p.kind === "check")).toBe(true);
    expect(look.map((p) => p.text).join(" ")).toMatch(/more than 90 days ago.*same date and code/);
  });

  it("puts each thing in its place on the form, six services to a sheet", () => {
    const at = (f: FullClaim, l: number, c: number) => cms1500Text(f).find((x) => x.line === l && x.col === c)?.text;
    const f = fake();
    expect(at(f, 8, 31)).toBe("X");
    expect(at(f, 8, 50)).toBe("ABC123");
    expect(at(f, 10, 1)).toBe("O RIVERA, JAMIE");
    expect([31, 34, 37, 47].map((c) => at(f, 10, c))).toEqual(["02", "03", "1990", "X"]);
    expect([3, 16].map((c) => at(f, 38, c))).toEqual(["M5450", "M62838"]);
    expect([1, 4, 7, 19, 25, 33, 45, 50, 59, 68].map((c) => at(f, 44, c))).toEqual(["01", "05", "27", "11", "ZZ001", "AA", "AB", "  125 50", "  2", "1234567893"]);
    expect([1, 19, 23, 38, 52].map((c) => at(f, 56, c))).toEqual(["123456789", "X", "1001", "X", "  125 50"]);
    expect([58, 59, 60].map((l) => at(f, l, 50))).toEqual(["FAKE HANDS LLC", "2 OAK AVE", "MANHATTAN KS 66502"]);
    // Nothing overlaps, and everything is on the page.
    const rows = cms1500Text(f);
    rows.forEach((r, i) => {
      const next = rows[i + 1];
      if (next?.line === r.line) expect(r.col + r.text.length, `line ${r.line}`).toBeLessThanOrEqual(next.col);
      expect(r.col + r.text.length).toBeLessThanOrEqual(80);
    });
    const many = claimSheets(fake({ paidCents: 500, claim: { ...f.claim, lines: Array.from({ length: 8 }, () => line()) } }));
    expect(many.map((s) => [s.claim.lines.length, s.paidCents])).toEqual([[6, 500], [2, 0]]);
  });

  it("follows what the insurer answers", () => {
    const a = (o: object) => ({ paidCents: 0, adjustmentCents: 0, clientCents: 0, denied: false, ...o });
    expect(claimStatusFrom(10000, [])).toBe("sent");
    expect(claimStatusFrom(10000, [a({ denied: true })])).toBe("denied");
    expect(claimStatusFrom(10000, [a({ denied: true }), a({ paidCents: 6000 })])).toBe("partly_paid");
    const all = [a({ paidCents: 6000, adjustmentCents: 2000, clientCents: 2000 })];
    expect([claimStatusFrom(10000, all), claimOpenCents(10000, all)]).toEqual(["paid", 0]);
  });
});
