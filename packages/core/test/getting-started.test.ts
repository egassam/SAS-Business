import { describe, expect, it } from "vitest";
import { MENU_EXTRAS, MENU_EXTRA_IDS, OWNER_TODOS, SETUP_STEPS, SETUP_STEP_IDS, TEMPLATES, defaultMenuOff, hiddenByMenuOff, setupStepsFor } from "../src/index.js";

describe("menu parts", () => {
  it("covers every part once and starts off by business type", () => {
    expect(MENU_EXTRAS.map((e) => e.id)).toEqual([...MENU_EXTRA_IDS]);
    const off = Object.fromEntries(TEMPLATES.map((t) => [t.id, defaultMenuOff(t)]));
    // Insurance billing starts off for everyone.
    expect(off.wellness).toEqual(["insurance"]);
    expect(off.other).toEqual(["insurance"]);
    expect(off.massage).toEqual(["memberships", "classes", "check_in", "workouts", "insurance"]);
    expect(off.retail).toContain("intake");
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
