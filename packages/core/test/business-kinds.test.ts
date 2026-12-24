import { describe, expect, it } from "vitest";
import { BUSINESS_KINDS, LEVEL_STARTERS, SERVICE_GROUPS, TEMPLATES, kindsFor, levelNameProblem, levelStartersFor, suggestedServiceGroups } from "../src/index.js";

describe("kinds of business", () => {
  it("every type has kinds, every kind a real type and real service groups", () => {
    expect(new Set(BUSINESS_KINDS.map((k) => k.id)).size).toBe(BUSINESS_KINDS.length);
    expect(new Set(BUSINESS_KINDS.map((k) => k.name)).size).toBe(BUSINESS_KINDS.length);
    for (const t of TEMPLATES) expect(BUSINESS_KINDS.some((k) => k.template === t.id), t.id).toBe(true);
    for (const k of BUSINESS_KINDS) {
      expect(TEMPLATES.some((t) => t.id === k.template), k.id).toBe(true);
      for (const g of k.groups ?? []) expect(SERVICE_GROUPS.some((s) => s.id === g), `${k.id}: ${g}`).toBe(true);
      expect(suggestedServiceGroups(k.template, [], k.id).length, k.id).toBeGreaterThan(0);
    }
  });

  it("search finds a kind by other words, and Something else always stays", () => {
    const found = (s: string) => kindsFor(s).flatMap((g) => g.kinds.map((k) => k.id));
    expect(found("karate")).toEqual(["martial_arts", "other"]);
    expect(found("Piano")).toEqual(["music_lessons", "other"]);
    expect(found("lash ext")).toEqual(["lash_brow", "other"]);
    expect(found("CAFÉ")).toContain("cafe");
    expect(found("zzz")).toEqual(["other"]);
    expect(found(" ").length).toBe(BUSINESS_KINDS.length);
  });

  it("suggests only the kind's own services", () => {
    expect(suggestedServiceGroups("studio", [], "martial_arts").map((g) => g.id)).toEqual(["martial_arts"]);
    expect(suggestedServiceGroups("studio").map((g) => g.id)).toContain("dance");
  });
});

describe("levels", () => {
  it("offers the list that fits the kind first, all with good names", () => {
    expect(levelStartersFor("martial_arts")[0]!.id).toBe("belts");
    expect(levelStartersFor("dance")[0]!.id).toBe("levels");
    for (const s of LEVEL_STARTERS) for (const l of s.levels) expect(levelNameProblem(l)).toBeNull();
    expect(levelNameProblem(" ")).toMatch(/Enter a name/);
    expect(levelNameProblem("x".repeat(41))).toMatch(/40/);
  });
});
