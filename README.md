# No Sass Business, powered by SAS Business

**No Sass Business** is the app's name; **SAS Business** is the company behind it.
One app to run any business, from one person to a large company: marketing and
advertising, scheduling, point of sale, customer retention and accounting, with
an AI coach throughout. Built to be HIPAA compliant and accessible (WCAG 2.2 AA),
and to work as well on a phone as on a desktop.

> **Status: test phase.** Scheduling, online booking, reminders, intake forms,
> SOAP notes, point of sale, accounting and team features are built and tested,
> running in the owner's practice on a local install. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for where we are and what is next.
>
> **New to the project?** Read [docs/ONBOARDING.md](docs/ONBOARDING.md).
>
> **Use fake data only** until the production checklist in
> [docs/HIPAA.md](docs/HIPAA.md) is complete, including signed BAAs.

## Project layout

| Path | What it is |
| --- | --- |
| `packages/core` | Shared rules: modules, business templates, roles and permissions, PHI redaction |
| `apps/api` | API server (Node, Fastify, PostgreSQL) |
| `apps/web` | Web app (React, Vite), installable on phones |
| `docs/` | Architecture, HIPAA, accessibility and roadmap |

## Try it in your business (no programming)

See **[docs/LOCAL_INSTALL.md](docs/LOCAL_INSTALL.md)**: install Docker Desktop, double-click the start file, done.

## Run it for development

Needs Node 22+, pnpm 10 and PostgreSQL 16.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # then set DATA_KEY (command in the file)
createdb sas_business
pnpm --filter @sas/api dev                # API on http://localhost:3001
pnpm --filter @sas/web dev                # app on http://localhost:5173
```

The API loads `apps/api/.env` only if you export it (for example `set -a; . apps/api/.env; set +a`).

## Tests

```bash
pnpm typecheck
pnpm test        # core + API tests (API tests need PostgreSQL on localhost:5432)
pnpm test:a11y   # browser tests: WCAG 2.2 AA checks (axe) on phone and desktop, light and dark
```

## Documentation

- [Onboarding: start here](docs/ONBOARDING.md)
- [Architecture](docs/ARCHITECTURE.md)
- [HIPAA safeguards and go-live checklist](docs/HIPAA.md)
- [Accessibility](docs/ACCESSIBILITY.md)
- [Roadmap](docs/ROADMAP.md)
- [Run it on your own computer](docs/LOCAL_INSTALL.md)
