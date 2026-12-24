// Makes No-SAS-Business-BAA.pdf from the wording the app shows (packages/core/src/hipaa-agreement.ts).
// Run from the project folder: npx tsx docs/legal/build-hipaa-agreement.mjs
import { createRequire } from "node:module";
import { hipaaAgreement } from "../../packages/core/src/hipaa-agreement.ts";
const { chromium } = createRequire(import.meta.url)("playwright");
const doc = hipaaAgreement({ company: "(No SAS Business's legal name, filled in by the app)", address: "(No SAS Business's mailing address, filled in by the app)" }, "(the customer's legal name, entered when they sign)", "info@bcswellnessmhk.com");
const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>No SAS Business: Business Associate Agreement</title><style>
body { font: 11pt/1.48 "Liberation Serif", serif; color: #111; margin: 0; } h1 { font: bold 19pt "Liberation Sans", sans-serif; margin: 0 0 4pt; }
h2 { font: bold 12pt "Liberation Sans", sans-serif; margin: 15pt 0 4pt; break-after: avoid; } p { margin: 5pt 0; } li { margin: 4pt 0; } ol { padding-left: 22pt; margin: 4pt 0; list-style: lower-alpha; }
</style></head><body><h1>Business Associate Agreement</h1><p>${esc(doc.intro)}</p>
${doc.sections.map((s, i) => `<h2>${i + 1}. ${esc(s.title)}</h2>${s.text ? `<p>${esc(s.text)}</p>` : ""}${s.points ? `<ol>${s.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}`).join("\n")}
<h2>Signatures</h2><p>Signed electronically in the app: each side's name, title and business, with the date and time.</p></body></html>`;
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(html);
await page.pdf({ path: "docs/legal/No-SAS-Business-BAA.pdf", format: "Letter", margin: { top: "0.85in", bottom: "0.9in", left: "0.95in", right: "0.95in" }, tagged: true });
await browser.close();
