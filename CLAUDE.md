# SAS Business: instructions for Claude sessions

Read `docs/ROADMAP.md` (current state and next step) and `docs/HIPAA.md` before changing code.

## Non-negotiables
- **HIPAA everywhere.** Any table or field that can hold health information or a
  customer identifier is encrypted with `FieldCrypto` (`apps/api/src/crypto.ts`).
  Every read or change of such data writes an audit event (`recordAudit`), with
  ids only and never PHI in metadata. Access goes through `requireMembership` with
  the narrowest permission. No PHI in logs, URLs, error messages, analytics,
  emails/SMS bodies or AI prompts (`redactPhi` is a safety net, not the plan).
  Only vendors with a signed BAA may receive PHI.
- **Accessibility: WCAG 2.2 AA.** Every new screen gets a Playwright + axe check
  in `apps/web/e2e`, on phone and desktop, light and dark. Labels on every
  input, errors announced, 24px+ targets (buttons 32px; full-width main actions, menus and form fields 44px, owner 2026-12-02), keyboard reachable,
  no horizontal scroll at 320px or 200% text.
- **Phone first.** Design for a phone, then widen for desktop.
- **Fake data only** in development and tests.

## Working rules
- One module at a time; finish it (API, UI, tests, docs) before the next.
- Run `pnpm typecheck`, `pnpm test` and `pnpm test:a11y` before pushing.
- Update `docs/ROADMAP.md` at the end of each session: what was done, tests run, what is next.
- Nothing is created on AWS without the owner's approval.
