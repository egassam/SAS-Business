import { describe, expect, it } from "vitest";
import { contrastRatio } from "../src/brand.js";
import { DESIGN_FIELD_LIMITS, DESIGN_KIND_IDS, DESIGN_THEME_IDS, STOCK_CATEGORIES, STOCK_PHOTOS, designAltText, designFieldsProblem, designFont, designIdeas, designLayout, photoRef, qrLabel, shortUrl, themeColors, type DesignFields } from "../src/marketing.js";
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

describe("layouts, fonts, photos and the address on a design (owner, 2026-12-18)", () => {
  it("keeps text readable in your own color, whatever color is picked", () => {
    for (const color of ["#7c3aed", "#fde047", "#ffffff", "#000000", "#22c55e", "#ff8800"]) {
      const c = themeColors("custom", null, color);
      expect(c.background).toBe(color);
      expect(contrastRatio(c.text, c.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accentText, c.accent)).toBeGreaterThanOrEqual(4.5);
    }
    // A bad color falls back to the brand color.
    expect(themeColors("custom", "#123456", "red").background).toBe("#123456");
  });
  it("reads photo references and refuses anything else", () => {
    expect(photoRef("stock:hot-stones")).toEqual({ kind: "stock", id: "hot-stones" });
    expect(photoRef("stock:not-a-photo")).toBeNull();
    expect(photoRef("mine:0b6c3a4e-5d1f-4c2a-9a3b-1e2f3a4b5c6d")).toEqual({ kind: "mine", id: "0b6c3a4e-5d1f-4c2a-9a3b-1e2f3a4b5c6d" });
    expect(photoRef("mine:../../etc")).toBeNull();
    expect(photoRef("https://example.com/x.jpg")).toBeNull();
    expect(photoRef(null)).toBeNull();
    for (const p of STOCK_PHOTOS) expect(STOCK_CATEGORIES.some((c) => c.id === p.category), p.id).toBe(true);
    expect(new Set(STOCK_PHOTOS.map((p) => p.id)).size).toBe(STOCK_PHOTOS.length);
  });
  it("checks layout, font, color, photo and the web address", () => {
    expect(designFieldsProblem(fields({ layout: "photo", font: "elegant", photo: "stock:lotus", color: "#7c3aed" }))).toBeNull();
    expect(designFieldsProblem(fields({ layout: "sideways" }))).toBe("Choose a layout.");
    expect(designFieldsProblem(fields({ font: "comic" }))).toBe("Choose a font style.");
    expect(designFieldsProblem(fields({ color: "purple" }))).toBe("Choose a color.");
    expect(designFieldsProblem(fields({ photo: "stock:nope" }))).toBe("Choose the photo again.");
    expect(designFieldsProblem(fields({ address: true, qrUrl: "" }))).toBe("Enter the web address for the design, starting with https://.");
    expect(designFieldsProblem(fields({ address: true, qrUrl: "https://app.example/gift/bcs" }))).toBeNull();
    // Older designs without the new fields still pass.
    expect(designFieldsProblem(fields())).toBeNull();
    expect(designLayout(undefined).id).toBe("classic");
    expect(designFont("nope").id).toBe("classic");
  });
  it("prints web addresses short and labels the QR code by where it goes", () => {
    expect(shortUrl("https://www.app.nosasbusiness.com/gift/bcs-wellness/")).toBe("app.nosasbusiness.com/gift/bcs-wellness");
    expect(qrLabel("https://a.example/gift/x")).toBe("Scan to buy a gift");
    expect(qrLabel("https://a.example/book/x")).toBe("Scan to book");
    expect(qrLabel("https://a.example/book-class/x")).toBe("Scan to book a class");
    expect(qrLabel("https://a.example/join/x")).toBe("Scan to join");
    expect(qrLabel("https://example.com")).toBe("Scan to visit");
  });
});

describe("built-in photo files", () => {
  it("has a photo and a thumbnail for every built-in photo, and no extras", async () => {
    const { readdirSync } = await import("node:fs");
    const files = readdirSync(new URL("../../../apps/web/public/stock/", import.meta.url)).filter((f) => f.endsWith(".jpg")).sort();
    const want = STOCK_PHOTOS.flatMap((p) => [`${p.id}.jpg`, `${p.id}-thumb.jpg`]).sort();
    expect(files).toEqual(want);
  });
});
