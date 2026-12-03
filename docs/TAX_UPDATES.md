# Payroll tax table updates

How new tax tables get into the app. Each business (its owner or accountant)
approves every version before payroll uses it (Payroll → Tax tables), so a
missing or wrong update stops payroll with a plain message, never a guess.

## When
- **Federal:** IRS Publication 15-T for the next year, usually in December.
  Needed before the first January pay date.
- **States:** most publish in November or December. Some change mid-year
  (Utah: June 1, 2026; Georgia: May 11, 2026). Check monthly.
- A scheduled task drafts updates (see "Drafting" below). Weekly in November
  through January, monthly the rest of the year.

## Where each set comes from
The `url` of each set in `packages/core/src/payroll-tax-tables.ts` is the
official publication. Check each one, and each state's withholding page, for a
newer version. Use only the government's own site (irs.gov, the state's
revenue department). Never a payroll vendor, blog or summary site.

## Drafting a new or corrected set
1. Download the publication (`curl -sSL -o x.pdf URL`, then `pdftotext -layout`).
   Make sure it's for the right year and effective date.
2. Add the year's numbers next to the old ones, keyed by year or date:
   federal in `FEDERAL_YEARS` (`payroll.ts`), states in `payroll-state-tax.ts`.
   If the formula's shape changed, change the code, keeping the old year working.
3. Add a set to `TAX_TABLE_SETS` (`payroll-tax-tables.ts`) with `id` like
   `NC-2027` and `revision: 1`, or raise the `revision` of an existing set to fix it.
   Fill in `source`, `url`, `summary`, `changes` (what changed from the year
   before, in plain words), and `examples`. Copy **every** worked example
   printed in the publication (`official: true`). Where it has none, work a few
   by hand from its tables (`official: false`) and show the working in a test.
4. Run `pnpm --filter @sas/core test`. Every example must match to the cent.
   A mismatch means the tables or the code are wrong: fix them, never the example.
5. Run the full suite (`pnpm typecheck`, `pnpm test`, `pnpm test:a11y`).
6. Push to a review branch (`tax-updates/<year>`), never to `foundation`.
   The owner reviews and merges. Then each business approves it in the app.

Never invent a number. If a publication is unclear or missing, say so in the
branch's notes and leave that set out.
