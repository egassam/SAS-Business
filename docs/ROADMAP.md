# Roadmap

## Decisions (owner, November 29, 2026)
- Hosting: **AWS** (BAA accepted in AWS Artifact; no AWS resources yet).
- First module: **Scheduling**.
- Development uses fake data only; nothing on AWS without the owner's approval.

## Phase 0: Foundation (done, branch `foundation`)
- Monorepo: `packages/core`, `apps/api`, `apps/web`.
- Accounts, sessions (15 min idle), lockout, TOTP two-step sign-in (required for health care).
- Businesses from templates, memberships and roles, module on/off.
- Encryption of identifying fields, append-only hash-chained audit log, Activity screen.
- AI coach: built-in guidance now, Bedrock adapter ready; redaction, daily limit, audited.
- Setup wizard, dashboard, modules, account screens; phone tab bar, desktop side bar.
- Tests: 8 core, 25 API, 8 browser (axe WCAG 2.2 AA on phone + desktop, light + dark).

## Phase 1: Scheduling (next)
- Services (length, price), staff and working hours, locations.
- Customers/patients (encrypted), appointments, calendar views (day/week, phone-friendly).
- Online booking page, reminders (no PHI in messages), cancellations and no-shows.
- Staff invitations by email (roles), so teams can join a business.
- AI: suggested schedules and reminders, plain-language help on each screen.

## Later modules
- Point of Sale (Stripe or Square, out of PCI scope), Customer Retention,
  Accounting, Marketing & Ads.
- Larger organizations: multiple locations, departments, SSO.
- Native app store versions from the same code.

## Session log
- 2026-11-29: Foundation built and tested locally; pushed to branch `foundation`.
