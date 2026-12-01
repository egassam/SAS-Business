import { describe, expect, it } from "vitest";
import { SPECIALTIES, getSpecialty } from "../src/specialties.js";

describe("specialties", () => {
  it("have unique ids and service names, with sensible lengths", () => {
    expect(new Set(SPECIALTIES.map((s) => s.id)).size).toBe(SPECIALTIES.length);
    for (const s of SPECIALTIES) {
      expect(new Set(s.services.map((x) => x.name)).size).toBe(s.services.length);
      for (const x of s.services) expect(x.duration).toBeGreaterThanOrEqual(5);
    }
  });
  it("include the owner's examples", () => {
    for (const id of ["massage", "chiropractic", "physical_therapy", "personal_training", "hair_stylist"]) expect(getSpecialty(id)).toBeTruthy();
    expect(getSpecialty("chiropractic")).toMatchObject({ healthcare: true, soapNotes: true });
    expect(getSpecialty("hair_stylist")).toMatchObject({ healthcare: false, soapNotes: false });
  });
});
