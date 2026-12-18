// The design studio's fonts (free, SIL Open Font License), built into the app. Only the Latin letters are
// included, and the browser downloads each file only when a design uses that font.
import "@fontsource/montserrat/latin-500.css";
import "@fontsource/montserrat/latin-700.css";
import "@fontsource/montserrat/latin-800.css";
import "@fontsource/playfair-display/latin-700.css";
import "@fontsource/lato/latin-400.css";
import "@fontsource/lato/latin-700.css";
import "@fontsource/nunito/latin-500.css";
import "@fontsource/nunito/latin-700.css";
import "@fontsource/nunito/latin-800.css";
import "@fontsource/oswald/latin-600.css";
import "@fontsource/cormorant-garamond/latin-700.css";
import "@fontsource/dancing-script/latin-700.css";
import { designFont } from "@sas/core";

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const SERIF = 'Georgia, "Times New Roman", serif';

/** The canvas font strings for a font style: headline, body and small bold text (name, badge, button). */
export function fontSet(id: string | undefined, serifHeadline: boolean) {
  const f = designFont(id);
  if (!f.head) {
    return {
      head: (size: number) => `800 ${size}px ${serifHeadline ? SERIF : SANS}`,
      body: (size: number, weight = 400) => `${weight} ${size}px ${SANS}`,
      bold: (size: number, weight = 700) => `${weight} ${size}px ${SANS}`,
    };
  }
  const fam = (name: string, fallback: string) => `"${name}", ${fallback}`;
  const headFallback = /Playfair|Cormorant/.test(f.head) ? SERIF : SANS;
  return {
    head: (size: number) => `${f.headWeight} ${size}px ${fam(f.head, headFallback)}`,
    // Only the weights loaded above exist: body text uses the style's own weight.
    body: (size: number, _weight?: number) => `${f.bodyWeight} ${size}px ${fam(f.body, SANS)}`,
    bold: (size: number) => `700 ${size}px ${fam(f.body, SANS)}`,
  };
}

/** Waits until the font style's files are loaded, so the canvas draws with them (not a stand-in). */
export async function ensureFont(id: string | undefined): Promise<void> {
  const f = designFont(id);
  if (!f.head || typeof document === "undefined" || !document.fonts) return;
  await Promise.all([
    document.fonts.load(`${f.headWeight} 40px "${f.head}"`),
    document.fonts.load(`${f.bodyWeight} 40px "${f.body}"`),
    document.fonts.load(`700 40px "${f.body}"`),
  ]).catch(() => undefined);
}
