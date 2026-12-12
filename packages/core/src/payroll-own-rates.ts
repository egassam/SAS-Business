/**
 * The business's own tax rates (owner, 2026-12-12: "a mix"). Federal income tax,
 * Social Security and Medicare are always worked out by the app. For state and
 * local taxes, the business (its owner or accountant) can type its own rates:
 *
 * - A state income tax rate: a percentage of each paycheck. It replaces
 *   everything the app works out for that state (income tax and the state's
 *   other amounts, like disability or city tax), and makes payroll possible in a
 *   state the app doesn't calculate yet.
 * - Other rates in a state (a city's wage tax, a paid leave premium): a named
 *   percentage, taken from everyone who works in the state or only from people
 *   the business picks, with an optional yearly wage limit. These are added on
 *   top of whatever else is withheld for the state.
 *
 * The business is responsible for these numbers; the app only multiplies.
 */
import type { StateDeduction, StateTaxInput, StateTaxResult, StateW4 } from "./payroll-state-tax.js";
import { stateDateProblem, stateW4Problem, stateWithholding } from "./payroll-state-tax.js";
import { payrollState } from "./payroll-states.js";

export const OWN_RATE_KINDS = ["income", "other"] as const;
export type OwnRateKind = (typeof OWN_RATE_KINDS)[number];

export interface OwnTaxRate {
  id: string;
  state: string;
  kind: OwnRateKind;
  /** What it's called on the paycheck. For an income rate: "<State> income tax". */
  label: string;
  /** Parts per million of pay: 1% = 10,000. Four decimals of a percent, enough for any published rate. */
  ratePpm: number;
  /** Only pay up to this much a year is taxed (0: no limit). */
  wageBaseCents: number;
  /** Other rates: taken from everyone who works in the state (true), or only people picked on their payroll page. Income rates apply to everyone. */
  everyone: boolean;
}

/** The most rates a business can have. */
export const OWN_RATES_MAX = 200;
/** The highest rate accepted (20%): higher is almost certainly a typing mistake. */
export const OWN_RATE_MAX_PPM = 200_000;

/** "3.75%" from parts per million. */
export const ownRateText = (ppm: number) => `${(ppm / 10_000).toLocaleString("en-US", { maximumFractionDigits: 4 })}%`;

/** Parts per million from a typed percentage ("3.75", "3.75%", "0.5"), or null. At most four decimals. */
export function parsePercentPpm(input: string): number | null {
  const t = input.trim().replace(/%$/, "").trim();
  if (!/^\d{1,2}(\.\d{1,4})?$|^\.\d{1,4}$/.test(t)) return null;
  return Math.round(Number(t) * 10_000);
}

export const ownIncomeLabel = (state: string) => `${payrollState(state)?.name ?? state} income tax`;

/** The business's own income tax rate for a state, if it entered one. */
export const ownIncomeRate = (state: string, rates: readonly OwnTaxRate[]) => rates.find((r) => r.state === state && r.kind === "income") ?? null;

/** Rates the business can pick per person in a state (other rates not taken from everyone). */
export const pickableRates = (state: string, rates: readonly OwnTaxRate[]) => rates.filter((r) => r.state === state && r.kind === "other" && !r.everyone);

/** Payroll can run for employees in this state: the app calculates it, or the business entered its own income tax rate. */
export const stateReadyFor = (state: string, rates: readonly OwnTaxRate[]) => payrollState(state)?.status === "ready" || !!ownIncomeRate(state, rates);

/** States whose tax tables the business must approve: those where its own income rate doesn't replace the app's numbers. */
export const statesNeedingTables = (states: readonly string[], rates: readonly OwnTaxRate[]) => states.filter((s) => !ownIncomeRate(s, rates));

/** Why this rate can't be saved, or null. `others`: the business's other rates (not this one). */
export function ownRateProblem(r: Omit<OwnTaxRate, "id">, others: readonly OwnTaxRate[]): string | null {
  if (!payrollState(r.state)) return "Choose a state.";
  if (!OWN_RATE_KINDS.includes(r.kind)) return "Choose what kind of rate this is.";
  if (!Number.isInteger(r.ratePpm) || r.ratePpm < 0 || r.ratePpm > OWN_RATE_MAX_PPM) return "Enter the rate as a percentage from 0 to 20, like 3.75.";
  if (!Number.isInteger(r.wageBaseCents) || r.wageBaseCents < 0) return "Enter the yearly wage limit in dollars, or leave it empty for no limit.";
  if (r.kind === "income" && ownIncomeRate(r.state, others)) return `There's already an income tax rate for ${payrollState(r.state)!.name}. Change that one instead.`;
  if (r.kind === "other") {
    const label = r.label.trim();
    if (!label) return "Enter what it's called, like \"Philadelphia wage tax\". It's shown on pay stubs.";
    if (label.length > 60) return "Keep the name to 60 characters.";
    if (others.some((o) => o.state === r.state && o.kind === "other" && o.label.trim().toLowerCase() === label.toLowerCase())) return `There's already a rate called "${label}" in ${payrollState(r.state)!.name}.`;
  }
  if (others.length >= OWN_RATES_MAX) return `A business can have up to ${OWN_RATES_MAX} rates.`;
  return null;
}

/** A problem with a person's picks of the business's rates, or null. */
export function ownPicksProblem(state: string, w: StateW4, rates: readonly OwnTaxRate[]): string | null {
  const pickable = new Set(pickableRates(state, rates).map((r) => r.id));
  if ((w.ownTaxes ?? []).some((id) => !pickable.has(id))) return "One of the rates picked isn't one of your rates for their state any more. Reload the page and pick again.";
  if ((w.ownExtraCents ?? 0) < 0) return "Amounts can't be negative.";
  return null;
}

/** Checks a person's state details: the state form (unless the business's own rate replaces it) and their picks. */
export function stateDetailsProblem(state: string, w: StateW4, rates: readonly OwnTaxRate[]): string | null {
  return (ownIncomeRate(state, rates) ? null : stateW4Problem(state, w)) ?? ownPicksProblem(state, w, rates);
}

/** Why payroll can't run in this state on this pay date, or null. The business's own income rate has no dates. */
export function ownStateDateProblem(state: string, payDate: string, rates: readonly OwnTaxRate[], numbersYear?: number): string | null {
  return ownIncomeRate(state, rates) ? null : stateDateProblem(state, payDate, numbersYear);
}

const taxOn = (r: OwnTaxRate, wagesCents: number, ytdWagesCents: number) => {
  const taxable = r.wageBaseCents ? Math.max(0, Math.min(wagesCents, r.wageBaseCents - ytdWagesCents)) : wagesCents;
  return Math.round((taxable * r.ratePpm) / 1_000_000);
};

/**
 * State and local withholding for one paycheck with the business's own rates:
 * its income rate (if any) replaces the app's calculation for the state; its
 * other rates for the state are added. Null: the state isn't ready (no app
 * calculation and no own income rate).
 */
export function withholdingWithOwnRates(i: StateTaxInput, rates: readonly OwnTaxRate[]): StateTaxResult | null {
  const income = ownIncomeRate(i.code, rates);
  let base: StateTaxResult | null;
  if (income) {
    const w = i.stateW4;
    base = { cents: w.ownExempt ? 0 : taxOn(income, i.wagesCents, i.ytdWagesCents ?? 0) + Math.max(0, w.ownExtraCents ?? 0), deductions: [] };
  } else {
    base = stateWithholding(i);
  }
  if (base === null || base.problem !== undefined) return base;
  const picked = new Set(i.stateW4.ownTaxes ?? []);
  const extra: StateDeduction[] = rates
    .filter((r) => r.state === i.code && r.kind === "other" && (r.everyone || picked.has(r.id)))
    .map((r) => ({ label: r.label, cents: taxOn(r, i.wagesCents, i.ytdWagesCents ?? 0) }));
  return { cents: base.cents, deductions: [...(base.deductions ?? []), ...extra] };
}

/** What the app does for a state, in a sentence, for the rates screen. */
export function appCalculates(state: string): string {
  const s = payrollState(state);
  if (!s) return "";
  if (s.status !== "ready") return `The app doesn't calculate ${s.name} yet, so payroll there needs your own rate.`;
  return `The app calculates ${s.name}: ${s.note}`;
}
