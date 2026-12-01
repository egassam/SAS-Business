import { describe, expect, it } from "vitest";
import { SERVICE_GROUPS, SPECIALTIES, TEMPLATES, suggestedServiceGroups, teamSpecialtyChoices } from "../src/index.js";

describe("suggested services", () => {
  it("every group has distinct names and bookable lengths", () => {
    expect(new Set(SERVICE_GROUPS.map((g) => g.id)).size).toBe(SERVICE_GROUPS.length);
    for (const g of SERVICE_GROUPS) {
      expect(g.services.length).toBeGreaterThan(0);
      const names = g.services.map((s) => s.name.toLowerCase());
      expect(new Set(names).size, g.id).toBe(names.length);
      for (const s of g.services) {
        expect(s.duration, s.name).toBeGreaterThanOrEqual(5);
        expect(s.duration, s.name).toBeLessThanOrEqual(720);
        expect(s.name.length).toBeLessThanOrEqual(120);
      }
    }
  });

  it("specialty groups include the services a specialty brings in one click", () => {
    for (const sp of SPECIALTIES.filter((x) => x.services.length)) {
      const g = SERVICE_GROUPS.find((x) => x.id === sp.id)!;
      expect(g.specialty).toBe(sp.id);
      for (const s of sp.services) expect(g.services).toContainEqual(s);
    }
  });

  it("every business type gets only its own suggestions", () => {
    for (const t of TEMPLATES) expect(suggestedServiceGroups(t.id).length, t.id).toBeGreaterThan(0);
    expect(suggestedServiceGroups("massage").map((g) => g.id)).toEqual(["massage"]);
    expect(suggestedServiceGroups("salon").map((g) => g.id)).toEqual(["hair_stylist", "esthetician", "nail_tech"]);
    expect(suggestedServiceGroups("unknown").map((g) => g.id)).toEqual(["general"]);
  });

  it("other kinds appear only once someone of that kind is on the team", () => {
    expect(suggestedServiceGroups("massage", ["massage"]).map((g) => g.id)).toEqual(["massage"]);
    expect(suggestedServiceGroups("massage", ["chiropractic", "massage", "other", "chiropractic"]).map((g) => g.id)).toEqual(["massage", "chiropractic"]);
  });

  it("who-does-it choices are the team's specialties plus any already in use", () => {
    expect(teamSpecialtyChoices(["massage"]).map((x) => x.id)).toEqual(["massage"]);
    expect(teamSpecialtyChoices(["massage"], ["hair_stylist", null]).map((x) => x.id)).toEqual(["massage", "hair_stylist"]);
  });
});
