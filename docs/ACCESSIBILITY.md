# Accessibility

Target: **WCAG 2.2 level AA** on phones and desktops, in light and dark mode.

## Built in

- Semantic landmarks (header, nav, main), one `h1` per screen, skip link first.
- Every input has a visible label; hints and errors are tied to it with
  `aria-describedby`, errors set `aria-invalid` and are announced (`role="alert"`).
- Focus moves to the new screen's content on navigation; visible 3px focus ring.
- Touch targets: 32px for buttons and chips (owner, 2026-12-02: buttons took too much space); 44px for full-width main actions (Sign in, Complete sale), menus and form fields; 24px minimum for checkboxes and radios (WCAG 2.2 AA asks for 24px).
- Colors meet 4.5:1 for text and 3:1 for controls in both themes; never color alone.
- Text uses rem and works at 200% zoom with no horizontal scrolling (320px wide).
- Honors reduced motion, dark mode and Windows High Contrast (forced colors).
- Timeouts: two-minute warning before automatic logoff, with "Stay signed in".
- AI coach replies go to a polite live region (`role="log"`).
- Phone: bottom tab bar within thumb reach; desktop: side bar.

## How it is tested

`pnpm test:a11y` runs Playwright with axe-core (tags wcag2a, wcag2aa, wcag21a,
wcag21aa, wcag22aa) on every screen of the main journey, on a Pixel 7 profile and
a 1280px desktop, in light and dark. It also checks keyboard skip-link behavior,
error announcements, 200% text and horizontal scrolling.

Three test files run side by side (about 7 minutes instead of 12). Each test makes
its own business with random emails and web addresses (`uid()` in `e2e/helpers.ts`),
so tests never share an account. `E2E_WORKERS=1 pnpm test:a11y` runs one at a time,
which helps when chasing a failure.

Automated tools catch roughly a third to a half of issues. Before launch: manual
testing with VoiceOver (iPhone, Mac), TalkBack (Android) and NVDA (Windows), plus
testing with disabled users.
