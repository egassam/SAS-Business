import { describe, expect, it } from "vitest";
import { SERVICE_GROUPS, SPECIALTIES, TEMPLATES, suggestedServiceGroups } from "../src/index.js";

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

  it("every business type gets suggestions of its own, and the rest are more ideas", () => {
    for (const t of TEMPLATES) {
      const { yours, more } = suggestedServiceGroups(t.id);
      expect(yours.length, t.id).toBeGreaterThan(0);
      expect(yours.length + more.length).toBe(SERVICE_GROUPS.length);
    }
    expect(suggestedServiceGroups("massage").yours.map((g) => g.id)).toEqual(["massage"]);
    expect(suggestedServiceGroups("unknown").yours.map((g) => g.id)).toEqual(["general"]);
  });

  it("adds the team's specialties after the business type, once each", () => {
    const { yours } = suggestedServiceGroups("massage", ["chiropractic", "massage", "other", "chiropractic"]);
    expect(yours.map((g) => g.id)).toEqual(["massage", "chiropractic"]);
  });
});
