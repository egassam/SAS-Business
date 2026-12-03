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
   If the publication prints no worked examples, the screen marks the set
   "Look at these more closely", because hand-worked examples only catch copying slips.
4. Run `pnpm app-latest` (updates `apps/site/public/app-latest.json`, which the
   website publishes so computer installs can say an update is ready; a test
   fails if it's out of date). Then run `pnpm --filter @sas/core test`. Every example must match to the cent.
   A mismatch means the tables or the code are wrong: fix them, never the example.
   The one exception: an example that contradicts the publication's own table (a
   misprinted rate, say). Leave it out and say so, with both numbers, in `summary`
   (see NY-2026). Examples for a line other than income tax (SDI, a city tax) set `line`.
   Amounts besides income tax change yearly too: California SDI (EDD, DE 44), New York
   paid family leave (Department of Financial Services rate decision, usually late summer)
   and disability (Workers' Compensation Board), New Jersey UI/WF/SWF, DI and FLI (Department of Labor
   rate information page), and Massachusetts PFML (set by October 1 each year).
   Some state sites (mass.gov) refuse automated downloads: then ask the owner to upload the PDF to
   `docs/sources/` on GitHub (Add file → Upload files) and read it from there.
5. Run the full suite (`pnpm typecheck`, `pnpm test`, `pnpm test:a11y`).
6. Push to a review branch (`tax-updates/<year>-<month>`), never to `foundation`.
   The owner accepts it by saying, in a Claude session: "merge tax update <branch>".
   Then each business approves it in the app.

## A state that doesn't change its tables
Many states keep the same tables for years. When a state's own notice (its
withholding page, a bulletin, or the new year's booklet) says next year's tables
are unchanged, add a carried-forward set: `id` for the new year, `carriedFrom`
set to the earlier set (like `"NC-2026"`), `url` pointing at that notice,
`changes: []`, and the earlier set's examples copied over (they rerun with the
earlier numbers and must still match). Each business approves it like any other.

If a state publishes nothing at all, nothing is added. From December 1, the Tax
tables screen lets the owner or accountant choose to keep using last year's tables
for that state, with a warning to check first. A real set arriving later asks for
approval and replaces that choice.

## Accepting an update ("merge tax update <branch>")
1. Fetch the branch and show the owner, in plain words, what changed: each set
   added or corrected, its source, and its examples (printed or worked by hand).
2. Check every number against the publication yourself. Run the full suite.
3. Merge into `foundation` and push only if the owner says to, and everything passes.
   The website then lists the new tables, and computer installs say an update is ready.
   Hosted (online) copies update on the next deploy.

Never invent a number. If a publication is unclear or missing, say so in the
branch's notes and leave that set out.
