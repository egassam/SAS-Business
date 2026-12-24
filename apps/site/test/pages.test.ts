import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TEMPLATES } from "../../../packages/core/src/templates.js";
import { files, kindsOf, nameOf } from "../scripts/build-pages.js";
import { BUSINESS_PAGES } from "../src/business-pages.js";
import { BUSINESS_TYPES } from "../src/early-list.js";

const root = new URL("../public/", import.meta.url);

describe("business type pages", () => {
  it("every business type in the app has a page and is a choice on the early list", () => {
    const types = TEMPLATES.filter((t) => t.id !== "other");
    expect(BUSINESS_PAGES.map((p) => p.template)).toEqual(types.map((t) => t.id));
    expect([...BUSINESS_TYPES]).toEqual([...types.map((t) => t.name), "Something else"]);
  });
  it("the pages on the site are the ones the builder makes (run: pnpm --filter @sas/site pages)", () => {
    for (const [path, text] of Object.entries(files())) expect(readFileSync(new URL(path, root), "utf8") === text, path).toBe(true);
  });
  it("each has its kinds, its own words and pictures that exist", () => {
    const made = files();
    for (const p of BUSINESS_PAGES) {
      const html = made[`for/${p.slug}.html`]!;
      for (const k of kindsOf(p)) expect(html).toContain(k);
      expect(html).toContain(`<option selected>${nameOf(p)}</option>`);
      for (const s of p.shots) expect(existsSync(new URL(`screens/${s.file}.webp`, root)), s.file).toBe(true);
      expect(made["index.html"]).toContain(`href="/for/${p.slug}"`);
    }
  });
});
