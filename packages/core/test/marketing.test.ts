import { describe, expect, it } from "vitest";
import { contrastRatio } from "../src/brand.js";
import { DESIGN_FIELD_LIMITS, DESIGN_KIND_IDS, DESIGN_THEME_IDS, designAltText, designFieldsProblem, designIdeas, themeColors, type DesignFields } from "../src/marketing.js";
import { TEMPLATES } from "../src/templates.js";

const fields = (f: Partial<DesignFields> = {}): DesignFields => ({ headline: "Massage special", body: "", badge: "", cta: "", contact: "", person: "", title: "", qr: false, qrUrl: "", ...f });

describe("design themes", () => {
  it("keeps text readable on every theme, whatever the brand color", () => {
    for (const brand of [null, "#1d4ed8", "#fde047", "#ffffff", "#000000", "#e11d48", "#22c55e", "#a855f7"]) {
      for (const theme of DESIGN_THEME_IDS) {
        const c = themeColors(theme, brand);
        expect(contrastRatio(c.text, c.background), `${theme} ${brand} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(c.muted, c.background), `${theme} ${brand} muted`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(c.accentText, c.accent), `${theme} ${brand} button`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("wording ideas", () => {
  it("has ideas for every kind of design and business, within the field limits", () => {
    for (const t of TEMPLATES) {
      for (const kind of DESIGN_KIND_IDS) {
        const ideas = designIdeas(kind, t.id, "Healing Hands Massage");
        expect(ideas.length, `${kind} ${t.id}`).toBeGreaterThan(0);
        for (const i of ideas) {
          expect(i.headline.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.headline);
          expect(i.body.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.body);
          expect(i.badge.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.badge);
          expect(i.cta.length).toBeLessThanOrEqual(DESIGN_FIELD_LIMITS.cta);
        }
      }
    }
  });
  it("uses the business's words", () => {
    expect(designIdeas("special", "massage", "X")[0]!.headline).toBe("Massage special");
    expect(designIdeas("special", "salon", "X")[0]!.headline).toBe("Appointment special");
    expect(designIdeas("now-booking", "restaurant", "X")[0]!.cta).toBe("Reserve a table");
  });
});

describe("design fields", () => {
  it("explains what is wrong", () => {
    expect(designFieldsProblem(fields())).toBeNull();
    expect(designFieldsProblem(fields({ headline: "" }))).toMatch(/Add a headline/);
    expect(designFieldsProblem(fields({ headline: "", person: "Casey" }))).toBeNull();
    expect(designFieldsProblem(fields({ badge: "x".repeat(25) }))).toBe("Keep the badge to 24 characters.");
    expect(designFieldsProblem(fields({ qr: true, qrUrl: "book here" }))).toMatch(/starting with https/);
    expect(designFieldsProblem(fields({ qr: true, qrUrl: "https://nosasbusiness.com/book/healing" }))).toBeNull();
  });
  it("writes the image description to paste when posting", () => {
    expect(designAltText("Healing Hands", { headline: "Massage special", body: "Treat yourself.", badge: "20% off", cta: "Book online", contact: "(555) 010-0000", person: "", title: "" })).toBe(
      "Healing Hands. Massage special. 20% off. Treat yourself. Book online. (555) 010-0000.",
    );
  });
});
