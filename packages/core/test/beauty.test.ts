import { describe, expect, it } from "vitest";
import { EMPTY_BEAUTY_INTAKE, beautyFlags, beautyIntakeProblems, cleanBeautyIntake, looksLikeBeauty, looksLikePatchTest, patchTestStatus, patchTestUntil } from "../src/index.js";

const today = "2026-12-24";
const ok = { ...EMPTY_BEAUTY_INTAKE, reactedBefore: false, patchTest: false };

describe("the beauty form", () => {
  it("asks for yes or no, and for details where they matter", () => {
    expect(Object.keys(beautyIntakeProblems(EMPTY_BEAUTY_INTAKE, today))).toEqual(["reactedBefore", "patchTest"]);
    expect(beautyIntakeProblems(ok, today)).toEqual({});
    expect(Object.keys(beautyIntakeProblems({ ...ok, allergies: ["other"], reactedBefore: true, patchTest: true }, today))).toEqual(["allergyDetails", "reactionDetails", "patchTestDate", "patchTestReacted"]);
    expect(beautyIntakeProblems({ ...ok, patchTest: true, patchTestReacted: false, patchTestDate: "2026-12-25" }, today)).toHaveProperty("patchTestDate");
    expect(beautyIntakeProblems({ ...ok, allergies: ["nonsense"] }, today)).toHaveProperty("allergies");
  });
  it("says what to check, and drops answers that no longer apply", () => {
    const f = { ...ok, allergies: ["latex", "adhesive"], conditions: ["contacts", "pregnant"], medicines: ["isotretinoin"], reactedBefore: true, reactionDetails: "Swelling" };
    expect(beautyFlags(f)).toEqual(["Allergy: lash glue or adhesives", "Allergy: latex", "Pregnant", "Isotretinoin (Accutane) in the last 6 months", "Reacted to a beauty service before"]);
    expect(cleanBeautyIntake({ ...f, reactedBefore: false, patchTestDate: "2026-01-01" })).toMatchObject({ allergies: ["adhesive", "latex"], reactionDetails: "", patchTestDate: "", patchTestReacted: null });
  });
});

describe("patch tests", () => {
  it("count for the business's months, to the end of short months", () => {
    expect(patchTestUntil("2026-08-31", 6)).toBe("2027-02-28");
    expect(patchTestStatus(null, 6, today)).toBe("missing");
    expect(patchTestStatus({ date: "2026-06-24", reacted: false }, 6, today)).toBe("ok");
    expect(patchTestStatus({ date: "2026-06-23", reacted: false }, 6, today)).toBe("old");
    expect(patchTestStatus({ date: today, reacted: true }, 6, today)).toBe("reacted");
  });
  it("services are guessed by name", () => {
    expect(["Classic lash set", "Brow tint", "Henna brows", "Brow wax", "Express spray tan"].map((n) => [looksLikeBeauty(n, null), looksLikePatchTest(n)])).toEqual([[true, true], [true, true], [true, true], [true, false], [true, false]]);
    expect(looksLikeBeauty("60-minute massage", null)).toBe(false);
    expect(looksLikePatchTest("Lash patch test")).toBe(false);
  });
});
