import type { BrandPalette } from "../lib/api";

/**
 * Applies a business's brand colors to the whole app. The palette comes from
 * the server already adjusted for WCAG AA contrast in light and dark mode.
 */
export function BrandTheme({ palette }: { palette: BrandPalette | null | undefined }) {
  if (!palette) return null;
  const vars = (p: { primary: string; onPrimary: string }) =>
    `--primary:${p.primary};--primary-hover:${p.primary};--primary-text:${p.onPrimary};`;
  const css =
    `:root{${vars(palette.light)}}` +
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${vars(palette.dark)}}}` +
    `:root[data-theme="dark"]{${vars(palette.dark)}}`;
  return <style>{css}</style>;
}
