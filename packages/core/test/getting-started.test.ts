import { describe, expect, it } from "vitest";
import { MENU_EXTRAS, MODULE_IDS, MODULE_KIND, PART_KINDS, MENU_EXTRA_IDS, OWNER_TODOS, SETUP_STEPS, SETUP_STEP_IDS, TEMPLATES, defaultMenuOff, hiddenByMenuOff, setupStepsFor } from "../src/index.js";

describe("menu parts", () => {
  it("covers every part once and starts off by business type", () => {
    expect(MENU_EXTRAS.map((e) => e.id)).toEqual([...MENU_EXTRA_IDS]);
    const off = Object.fromEntries(TEMPLATES.map((t) => [t.id, defaultMenuOff(t)]));
    // Insurance billing starts off for everyone; the other health parts only outside health care, the gym parts outside gyms.
    const health = ["intake", "soap", "statements"];
    const gym = ["memberships", "classes", "check_in", "workouts", "training"];
    const own = [...gym, "levels", "lessons", "beauty", "job_addresses", "estimates"];
    expect(off.wellness).toEqual(["levels", "lessons", "beauty", "job_addresses", "estimates", "insurance"]);
    expect(off.massage).toEqual([...own, "insurance"]);
    expect(off.medical).toEqual([...own, "insurance"]);
    expect(off.other).toEqual(["levels", "lessons", "beauty", "job_addresses", "estimates", ...health, "insurance"]);
    for (const id of ["salon", "restaurant", "retail", "software"]) expect(off[id], id).toEqual([...own, ...health, "insurance"]);
    expect(off.services).toEqual([...own.filter((p) => p !== "job_addresses" && p !== "estimates"), ...health, "insurance"]);
    expect(off.beauty).toEqual([...gym, "levels", "lessons", "job_addresses", "estimates", ...health, "insurance"]);
    expect(off.lessons).toEqual([...gym, "levels", "beauty", "job_addresses", "estimates", ...health, "insurance"]);
    expect(off.studio).toEqual(["workouts", "training", "lessons", "beauty", "job_addresses", "estimates", ...health, "insurance"]);
    // Every tool and part has a kind of business, and every kind has something.
    expect(Object.keys(MODULE_KIND).sort()).toEqual([...MODULE_IDS].sort());
    const kinds = new Set([...Object.values(MODULE_KIND), ...MENU_EXTRAS.map((e) => e.kind)]);
    expect([...kinds].sort()).toEqual(PART_KINDS.map((k) => k.id).sort());
    // The software tool starts on only for a software company.
    expect(TEMPLATES.filter((t) => t.defaultModules.includes("software")).map((t) => t.id)).toEqual(["software"]);
    // Email is where confirmations and reminders are set up: never off to begin with.
    for (const list of Object.values(off)) expect(list).not.toContain("email");
    expect(hiddenByMenuOff("/memberships", ["memberships"])).toBe(true);
    expect(hiddenByMenuOff("/services", [...MENU_EXTRA_IDS])).toBe(false);
  });
});

describe("checklists", () => {
  it("shows the steps for the tools that are on", () => {
    expect(SETUP_STEPS.map((s) => s.id)).toEqual([...SETUP_STEP_IDS]);
    expect(setupStepsFor(["software", "accounting"]).map((s) => s.id)).toEqual(["clients", "team"]);
    expect(setupStepsFor(["pos"]).map((s) => s.id)).toEqual(["services", "cards", "clients", "team"]);
  });
  it("lists the owner's outside steps once each, with secure or in-app links", () => {
    expect(new Set(OWNER_TODOS.map((t) => t.id)).size).toBe(OWNER_TODOS.length);
    for (const l of OWNER_TODOS.flatMap((t) => t.links)) expect(l.url).toMatch(/^(https:\/\/|\/)/);
  });
});
