import { describe, expect, it } from "vitest";
import { MODULES, TEMPLATES, can, getTemplate, isModuleId, redactPhi, ROLES, ROLE_PERMISSIONS } from "../src/index.js";

describe("templates", () => {
  it("only reference real modules and have unique ids", () => {
    const ids = new Set<string>();
    for (const t of TEMPLATES) {
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
      for (const m of t.defaultModules) expect(isModuleId(m)).toBe(true);
    }
  });
  it("uses patient vocabulary for medical", () => {
    expect(getTemplate("medical")?.vocabulary.customer).toBe("patient");
    expect(getTemplate("medical")?.healthcare).toBe(true);
  });
  it("every module has a name", () => {
    for (const m of Object.values(MODULES)) expect(m.name.length).toBeGreaterThan(0);
  });
});

describe("roles", () => {
  it("owner can do everything any other role can", () => {
    for (const r of ROLES) {
      for (const p of ROLE_PERMISSIONS[r]) expect(can("owner", p)).toBe(true);
    }
  });
  it("bookkeeper cannot read PHI", () => {
    expect(can("bookkeeper", "phi:read")).toBe(false);
  });
  it("staff cannot read the audit log or manage members", () => {
    expect(can("staff", "audit:read")).toBe(false);
    expect(can("staff", "members:manage")).toBe(false);
  });
});

describe("redactPhi", () => {
  it("removes common identifiers", () => {
    const input =
      "Jane's email is jane@example.com, phone (555) 123-4567, SSN 123-45-6789, DOB 04/12/1980, MRN: A12345, lives at 42 Oak Street 66502.";
    const { text, redactions } = redactPhi(input);
    expect(text).not.toContain("jane@example.com");
    expect(text).not.toContain("123-4567");
    expect(text).not.toContain("123-45-6789");
    expect(text).not.toContain("04/12/1980");
    expect(text).not.toContain("A12345");
    expect(text).not.toContain("42 Oak Street");
    expect(text).not.toContain("66502");
    expect(redactions).toBeGreaterThanOrEqual(7);
  });
  it("leaves ordinary business questions alone", () => {
    const q = "How do I set up appointment reminders for my salon?";
    expect(redactPhi(q)).toEqual({ text: q, redactions: 0 });
  });
});
