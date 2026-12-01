# Joining the SAS Business team

Start here if you are new to the project, whether you are a person or a Claude session.

## 1. Read these first (about 30 minutes)

1. [`docs/ROADMAP.md`](ROADMAP.md): read **"Where we are now"** at the top, then **Decisions (owner)**. The decisions are the owner's rules, and they win over your own preferences.
2. [`CLAUDE.md`](../CLAUDE.md): the non-negotiables (HIPAA, accessibility, phone first, fake data only).
3. [`docs/HIPAA.md`](HIPAA.md): how health information is protected, plus the rules every feature must follow.
4. [`docs/ARCHITECTURE.md`](ARCHITECTURE.md): how the code is laid out and the security model.
5. [`docs/ACCESSIBILITY.md`](ACCESSIBILITY.md): the WCAG 2.2 AA standard and how it is tested.

The **Session log** at the bottom of the roadmap explains why each feature works the way it does. Search it before you change existing behavior: most choices were the owner's.

## 2. Ground rules

- **Fake data only.** Never put real client, patient or business data in your computer, in tests, in screenshots, in issues or pull requests, or in an AI tool. The owner's real data lives only on the owner's own computer. Developers do not need it and do not get it.
- **No PHI anywhere it could leak.** That means logs, URLs, error messages, analytics, email or text bodies, and AI prompts.
- **Encrypt and audit.** Any field that can hold health information or identify a client is encrypted with `FieldCrypto` (`apps/api/src/crypto.ts`). Every read or change of it writes an audit event (`recordAudit`) that holds ids only.
- **Narrowest access.** Each route uses `requireMembership` with the smallest permission it needs. Client records also go through `apps/api/src/client-access.ts`, because each provider sees only their own clients unless the client agreed to share.
- **Accessible on every screen.** Every new screen gets a Playwright + axe test in `apps/web/e2e`, on phone and desktop, in light and dark.
- **Phone first.** Design for a phone, then widen for desktop.
- **Nothing on AWS without the owner's approval.**
- **Vendors.** Only vendors with a signed BAA may receive health information. Ask before adding any outside service.

## 3. Set up your computer

You need Node 22+, pnpm 10, PostgreSQL 16 and Git.

```bash
git clone https://github.com/egassam/sas-business.git
cd sas-business
pnpm install
cp apps/api/.env.example apps/api/.env   # then set DATA_KEY (the file shows the command)
createdb sas_business
set -a; . apps/api/.env; set +a          # the API reads its settings from the environment
pnpm --filter @sas/api dev               # API on http://localhost:3001
pnpm --filter @sas/web dev               # app on http://localhost:5173
```

Database migrations are in `apps/api/migrations` (numbered `NNN_name.sql`) and run when the API starts. To test the owner's experience, run the Docker version instead (see [`docs/LOCAL_INSTALL.md`](LOCAL_INSTALL.md)).

## 4. Where things are

| Path | What it is |
| --- | --- |
| `packages/core` | Shared rules with no database: roles and permissions, business templates, specialties, the repeating-appointment engine, intake questions, PHI redaction |
| `apps/api/src` | API server (Fastify + PostgreSQL). `routes/` has one file per module; `crypto.ts`, `audit.ts`, `auth.ts` and `client-access.ts` are the security core |
| `apps/api/migrations` | Database changes, in order. Never edit one that has shipped: add a new one |
| `apps/web` | Web app (React + Vite), installable on phones |
| `apps/web/e2e` | Browser tests with accessibility checks |
| `scripts/`, `*.bat`, `*.command` | Owner's local install: start, update, back up (Windows and Mac) |
| `docs/` | Everything in step 1 |

## 5. How work flows

- **Branches.** `foundation` is the main branch. The owner's **Update** file downloads it, so whatever lands there reaches the owner's practice. Do your work on your own branch.
- **One module at a time.** Finish it completely (API, screens, tests, docs) before you start the next.
- **Before every push**, all three must pass:
  ```bash
  pnpm typecheck
  pnpm test        # core + API tests (needs PostgreSQL on localhost:5432)
  pnpm test:a11y   # browser tests: axe WCAG 2.2 AA, phone + desktop, light + dark
  ```
- **Getting work onto `foundation`.** It goes there only after those checks pass. The current rule (owner, 2026-11-30) is that finished, tested work is pushed straight to `foundation`. If you are new, ask the owner whether to push directly or open a pull request for review.
- **At the end of each session or piece of work**, update `docs/ROADMAP.md`:
  - refresh "Where we are now" and "Next" if they changed;
  - add a dated line to the Session log covering what was built and why (quote the owner's request), the tests and their counts, and anything left unfinished or untested.
  - If the work touches health information, add or update its section in `docs/HIPAA.md`.

## 6. Who decides

The owner decides scope, priorities, wording shown to clients, prices, vendors and anything on AWS. When something is unclear, ask. Write the answer into **Decisions (owner)** in the roadmap so the next person doesn't have to ask again.
