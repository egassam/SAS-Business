/**
 * Light or dark, chosen on each phone or computer (owner, 2026-12-11: each person sets it for
 * themselves; it covers the customer pages opened on that device too). "auto" follows the device.
 * Stored in this browser only, never on the server.
 */
export type ThemeChoice = "auto" | "light" | "dark";

const KEY = "sas.theme";

export function getTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** Sets data-theme on <html>, which styles.css and BrandTheme read. */
export function applyTheme(choice: ThemeChoice = getTheme()) {
  const root = document.documentElement;
  if (choice === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Private browsing can refuse storage; the choice still applies until the page reloads.
  }
  applyTheme(choice);
}
