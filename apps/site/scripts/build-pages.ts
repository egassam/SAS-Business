/**
 * Makes the website's business type pages (public/for/*.html), the lists of them on the home page, the early list's
 * choices and the sitemap, from src/business-pages.ts and the app's own list of kinds. Run: pnpm --filter @sas/site pages
 * The made files are committed; test/pages.test.ts fails when they're out of date.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { BUSINESS_KINDS } from "../../../packages/core/src/business-kinds.js";
import { TEMPLATES } from "../../../packages/core/src/templates.js";
import { BUSINESS_PAGES, type BusinessPage } from "../src/business-pages.js";
import { BUSINESS_TYPES } from "../src/early-list.js";

const root = new URL("../public/", import.meta.url);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const nameOf = (p: BusinessPage) => TEMPLATES.find((t) => t.id === p.template)!.name;
export const kindsOf = (p: BusinessPage) => BUSINESS_KINDS.filter((k) => k.template === p.template).map((k) => k.name);
const url = (p: BusinessPage) => `/for/${p.slug}`;

const options = (chosen?: string) => ["<option value=\"\">Choose one</option>", ...BUSINESS_TYPES.map((t) => `<option${t === chosen ? " selected" : ""}>${esc(t)}</option>`)].map((o) => `              ${o}`).join("\n");

const home = readFileSync(new URL("index.html", root), "utf8");
const between = (html: string, mark: string) => {
  const [a, b] = [html.indexOf(`<!-- ${mark} -->`), html.indexOf(`<!-- /${mark} -->`)];
  if (a < 0 || b < 0) throw new Error(`index.html has no ${mark} marks`);
  return { a: a + `<!-- ${mark} -->`.length, b };
};
const put = (html: string, mark: string, text: string) => {
  const { a, b } = between(html, mark);
  return `${html.slice(0, a)}\n${text}\n${html.slice(b)}`;
};
const get = (html: string, mark: string) => {
  const { a, b } = between(html, mark);
  return html.slice(a, b).trim();
};

/** Every type, with the kinds under it, so people find themselves by name. */
const typeList = (skip?: BusinessPage) => BUSINESS_PAGES.filter((p) => p !== skip)
  .map((p) => `          <li>\n            <h3><a href="${url(p)}">${esc(nameOf(p))}</a></h3>\n            <p>${esc(kindsOf(p).filter((k) => k !== nameOf(p)).join(", ") || p.lead)}</p>\n          </li>`)
  .join("\n");

export const homePage = (html: string) => put(put(html, "types", typeList()), "options", options());

export function page(p: BusinessPage): string {
  const name = nameOf(p);
  const title = `${p.title.replace(/^For /, "App for ")}: No SAS Business`;
  const shots = p.shots.map((s, i) => `          <figure>\n            <img src="/screens/${s.file}.webp" width="412" height="760" alt="${esc(s.alt)}"${i ? ' loading="lazy"' : ""}>\n            <figcaption>${esc(s.caption)}</figcaption>\n          </figure>`).join("\n");
  const form = get(homePage(home), "form").replace(/<!-- \/?options -->\n?/g, "").replace(options(), options(name));
  return `<!doctype html>
<!-- Made by apps/site/scripts/build-pages.ts from src/business-pages.ts. Change it there. -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(p.lead)} ${esc(p.intro)}">
  <meta name="theme-color" content="#0b1530">
  <link rel="icon" href="/mark.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="No SAS Business">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(p.lead)}">
  <meta property="og:image" content="https://nosasbusiness.com/share.jpg">
  <meta property="og:image:alt" content="No SAS Business. All business. No SAS.">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="canonical" href="https://nosasbusiness.com${url(p)}">
  <meta property="og:url" content="https://nosasbusiness.com${url(p)}">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <a class="skip" href="#main">Skip to main content</a>
  ${get(home, "header")}
  <main id="main">
    <div class="hero">
      <div class="wrap type-hero">
        <div>
          <p class="crumb"><a href="/#types">All business types</a></p>
          <h1>${esc(p.title)}</h1>
          <p class="lead">${esc(p.lead)}</p>
          <p>${esc(p.intro)}</p>
${kindsOf(p).length > 1 ? `          <ul class="kinds" aria-label="Who it's for">\n${kindsOf(p).map((k) => `            <li>${esc(k)}</li>`).join("\n")}\n          </ul>\n` : ""}          <div class="hero-actions">
            <a class="btn btn-big" href="#early-list">Join the early list</a>
          </div>
        </div>
        <div class="shots">
${shots}
        </div>
      </div>
    </div>
    <section aria-labelledby="does-h">
      <div class="wrap">
        <h2 id="does-h">What it does for you</h2>
        <ul class="features">
${p.features.map((f) => `          <li><h3>${esc(f.name)}</h3><p>${esc(f.text)}</p></li>`).join("\n")}
        </ul>${p.note ? `\n        <p class="note"><b>Good to know:</b> ${esc(p.note)}</p>` : ""}
      </div>
    </section>
    <section class="alt" aria-labelledby="every-h">
      <div class="wrap">
        <h2 id="every-h">And the rest of the app</h2>
        <p class="intro">Turn on what you use and hide the rest. The app starts with the usual tools for your kind of business, and you can mix in any of the others.</p>
        <ul class="kinds">
          <li><a href="/#features">Everything it does</a></li>
          <li><a href="/#types">All business types</a></li>
          <li><a href="/#privacy-h">How it keeps things private</a></li>
        </ul>
      </div>
    </section>
    ${form}
  </main>
  ${get(home, "footer")}
  <script src="/site.js" defer></script>
</body>
</html>
`;
}

const DATE = "2026-12-24";
export const sitemap = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[["/", DATE], ...BUSINESS_PAGES.map((p) => [url(p), DATE]), ["/privacy", "2026-12-02"]].map(([u, d]) => `  <url><loc>https://nosasbusiness.com${u}</loc><lastmod>${d}</lastmod></url>`).join("\n")}
</urlset>
`;

/** Every made file, by its path in public/. */
export const files = (): Record<string, string> => ({
  "index.html": homePage(home),
  "sitemap.xml": sitemap(),
  ...Object.fromEntries(BUSINESS_PAGES.map((p) => [`for/${p.slug}.html`, page(p)])),
});

export const write = () => {
  for (const [path, text] of Object.entries(files())) writeFileSync(new URL(path, root), text);
};
if (process.argv[2] === "write") write();
