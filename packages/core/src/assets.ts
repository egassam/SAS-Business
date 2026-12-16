// Replace QuickBooks, part 5 (owner's answers 2026-12-16): fixed assets with depreciation (straight-line by
// default; MACRS, Section 179 and bonus as options, "check with your accountant"), posted every month; selling or
// throwing out an asset; loans with a payment schedule, each payment split into interest and principal.
// Pure functions; amounts are whole cents, dates "YYYY-MM-DD", months "YYYY-MM". Tax years are calendar years.
import type { JournalEntry } from "./ledger.js";
import { addMonths } from "./memberships.js";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Splits `cents` into `n` parts as evenly as possible, the extra cents going to the first parts. */
function even(cents: number, n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(cents / n);
  const extra = cents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

// ---- Assets ------------------------------------------------------------------------------------

export const ASSET_CATEGORIES = [
  { id: "equipment", label: "Equipment", account: "equipment", lifeYears: 7, macrs: "7" },
  { id: "furniture", label: "Furniture", account: "furniture", lifeYears: 7, macrs: "7" },
  { id: "computers", label: "Computers", account: "computers", lifeYears: 5, macrs: "5" },
  { id: "vehicles", label: "Vehicles", account: "vehicles", lifeYears: 5, macrs: "5" },
  { id: "buildings", label: "Buildings and improvements", account: "buildings", lifeYears: 39, macrs: "39" },
] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number]["id"];
export const ASSET_CATEGORY_IDS = ASSET_CATEGORIES.map((c) => c.id) as AssetCategory[];

export const DEPRECIATION_METHODS = [
  { id: "straight_line", label: "Straight-line", hint: "The cost, less what it will be worth at the end, spread evenly over its useful life." },
  { id: "macrs", label: "MACRS (IRS tables)", hint: "The tax method most businesses use: faster in the early years. Check with your accountant." },
  { id: "section_179", label: "Section 179: the whole cost now", hint: "Write off the whole cost the month it's put to use. Limits apply; check with your accountant." },
  { id: "bonus", label: "Bonus depreciation, then MACRS", hint: "A percentage of the cost now, the rest by MACRS. Check with your accountant." },
] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number]["id"];
export const DEPRECIATION_METHOD_IDS = DEPRECIATION_METHODS.map((m) => m.id) as DepreciationMethod[];

export const MACRS_CLASSES = ["3", "5", "7", "10", "15", "20", "27.5", "39"] as const;
export type MacrsClass = (typeof MACRS_CLASSES)[number];
export const MACRS_CLASS_LABELS: Record<MacrsClass, string> = {
  "3": "3-year",
  "5": "5-year (computers, cars and light trucks)",
  "7": "7-year (equipment and furniture)",
  "10": "10-year",
  "15": "15-year (land improvements)",
  "20": "20-year",
  "27.5": "27.5-year (rental housing)",
  "39": "39-year (business buildings)",
};

/** IRS Publication 946, Table A-1: GDS, half-year convention, percent of the cost each tax year. */
const HALF_YEAR: Record<"3" | "5" | "7" | "10" | "15" | "20", number[]> = {
  "3": [33.33, 44.45, 14.81, 7.41],
  "5": [20.0, 32.0, 19.2, 11.52, 11.52, 5.76],
  "7": [14.29, 24.49, 17.49, 12.49, 8.93, 8.92, 8.93, 4.46],
  "10": [10.0, 18.0, 14.4, 11.52, 9.22, 7.37, 6.55, 6.55, 6.56, 6.55, 3.28],
  "15": [5.0, 9.5, 8.55, 7.7, 6.93, 6.23, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91, 2.95],
  "20": [3.75, 7.219, 6.677, 6.177, 5.713, 5.285, 4.888, 4.522, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 2.231],
};

/** MACRS amounts by tax year (the first is the year it's put to use), adding up to `basis` exactly. */
export function macrsYears(basis: number, cls: MacrsClass, inServiceMonth: number): number[] {
  let pcts: number[];
  if (cls === "27.5" || cls === "39") {
    // Straight-line, mid-month convention.
    const life = Number(cls);
    const first = (12.5 - inServiceMonth) / 12 / life;
    pcts = [first];
    let left = 1 - first;
    while (left > 1e-9) {
      const p = Math.min(1 / life, left);
      pcts.push(p);
      left -= p;
    }
    pcts = pcts.map((p) => p * 100);
  } else pcts = HALF_YEAR[cls];
  const out = pcts.map((p) => Math.round((basis * p) / 100));
  out[out.length - 1] = basis - sum(out.slice(0, -1));
  return out;
}

export interface AssetFact {
  category: AssetCategory;
  inServiceDate: string;
  costCents: number;
  salvageCents: number;
  method: DepreciationMethod;
  /** Straight-line: the useful life in months. */
  lifeMonths: number;
  macrsClass: MacrsClass;
  /** Bonus depreciation: the percent taken at once, in basis points (10000 = 100%). */
  bonusBps: number;
}

/** Each month's depreciation ("YYYY-MM" to cents), adding up to the cost (less salvage for straight-line). */
export function depreciationSchedule(a: AssetFact): Array<{ month: string; cents: number }> {
  const start = a.inServiceDate.slice(0, 7);
  const month = (i: number) => addMonths(`${start}-01`, i).slice(0, 7);
  const startMonth = Number(start.slice(5, 7));
  const startYear = Number(start.slice(0, 4));
  if (a.method === "section_179") return a.costCents > 0 ? [{ month: start, cents: a.costCents }] : [];
  if (a.method === "straight_line") {
    const base = Math.max(0, a.costCents - a.salvageCents);
    return even(base, Math.max(1, a.lifeMonths)).map((cents, i) => ({ month: month(i), cents }));
  }
  const bonus = a.method === "bonus" ? Math.round((a.costCents * a.bonusBps) / 10000) : 0;
  const years = macrsYears(a.costCents - bonus, a.macrsClass, startMonth);
  const out = new Map<string, number>();
  if (bonus) out.set(start, bonus);
  years.forEach((cents, y) => {
    const year = startYear + y;
    const fromMonth = y === 0 ? startMonth : 1;
    even(cents, 13 - fromMonth).forEach((c, i) => {
      const m = `${year}-${String(fromMonth + i).padStart(2, "0")}`;
      out.set(m, (out.get(m) ?? 0) + c);
    });
  });
  return [...out].map(([m, cents]) => ({ month: m, cents })).filter((r) => r.cents !== 0);
}

/** The last day of a month ("YYYY-MM"). */
export const lastOfMonth = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Depreciation taken through a date (months whose last day is on or before it), and the book value then. */
export function assetValueOn(a: AssetFact, date: string, disposedDate?: string | null): { accumulatedCents: number; bookCents: number } {
  const accumulated = sum(
    depreciationSchedule(a)
      .filter((r) => lastOfMonth(r.month) <= date && (!disposedDate || r.month < disposedDate.slice(0, 7)))
      .map((r) => r.cents),
  );
  return { accumulatedCents: accumulated, bookCents: a.costCents - accumulated };
}

/** Depreciation by tax year, for the asset's page. */
export function depreciationByYear(a: AssetFact, disposedDate?: string | null): Array<{ year: number; cents: number }> {
  const out = new Map<number, number>();
  for (const r of depreciationSchedule(a)) {
    if (disposedDate && r.month >= disposedDate.slice(0, 7)) continue;
    const y = Number(r.month.slice(0, 4));
    out.set(y, (out.get(y) ?? 0) + r.cents);
  }
  return [...out].map(([year, cents]) => ({ year, cents }));
}

/**
 * The books for one asset (keys "buy", "dep:YYYY-MM", "sell"): bought on its date (unless it was already in the
 * opening balances), depreciated at each month's end through `through`, and sold or thrown out on its date with
 * the gain or loss. Depreciation stops the month it's sold.
 */
export function assetEntries(
  a: AssetFact & { paidFrom: string | null; disposal: { date: string; proceedsCents: number; account: string | null } | null },
  through: string,
  keepMonth: (month: string) => boolean = () => true,
): Map<string, JournalEntry> {
  const account = ASSET_CATEGORIES.find((c) => c.id === a.category)!.account;
  const out = new Map<string, JournalEntry>();
  if (a.paidFrom)
    out.set("buy", { date: a.inServiceDate, basis: "both", lines: [{ account, debit: a.costCents, credit: 0 }, { account: a.paidFrom, debit: 0, credit: a.costCents }] });
  const sold = a.disposal?.date ?? null;
  for (const r of depreciationSchedule(a)) {
    const end = lastOfMonth(r.month);
    if (end > through || (sold && r.month >= sold.slice(0, 7)) || !keepMonth(r.month)) continue;
    out.set(`dep:${r.month}`, { date: end, basis: "both", lines: [{ account: "depreciation", debit: r.cents, credit: 0 }, { account: "accumulated_depreciation", debit: 0, credit: r.cents }] });
  }
  if (a.disposal) {
    const accumulated = sum(depreciationSchedule(a).filter((r) => r.month < a.disposal!.date.slice(0, 7)).map((r) => r.cents));
    const gain = a.disposal.proceedsCents - (a.costCents - accumulated);
    const lines = [
      ...(a.disposal.proceedsCents > 0 && a.disposal.account ? [{ account: a.disposal.account, debit: a.disposal.proceedsCents, credit: 0 }] : []),
      ...(accumulated ? [{ account: "accumulated_depreciation", debit: accumulated, credit: 0 }] : []),
      { account, debit: 0, credit: a.costCents },
      ...(gain > 0 ? [{ account: "gain_on_sale", debit: 0, credit: gain }] : gain < 0 ? [{ account: "loss_on_sale", debit: -gain, credit: 0 }] : []),
    ];
    out.set("sell", { date: a.disposal.date, basis: "both", lines });
  }
  return out;
}

/** The gain (or loss, below zero) on selling an asset. */
export function disposalGain(a: AssetFact, date: string, proceedsCents: number): number {
  const accumulated = sum(depreciationSchedule(a).filter((r) => r.month < date.slice(0, 7)).map((r) => r.cents));
  return proceedsCents - (a.costCents - accumulated);
}

// ---- Loans -------------------------------------------------------------------------------------

export interface LoanTerms {
  principalCents: number;
  /** Yearly interest rate in basis points (725 = 7.25%). */
  rateBps: number;
  termMonths: number;
  firstPaymentDate: string;
}

/** The monthly payment that pays the loan off over its term (to the cent, rounded up). */
export function loanPayment(t: Omit<LoanTerms, "firstPaymentDate">): number {
  if (t.termMonths <= 0) return t.principalCents;
  const r = t.rateBps / 10000 / 12;
  if (r === 0) return Math.ceil(t.principalCents / t.termMonths);
  return Math.ceil((t.principalCents * r) / (1 - Math.pow(1 + r, -t.termMonths)));
}

/** One month's interest on a balance. */
export const monthInterest = (balanceCents: number, rateBps: number): number => Math.round((balanceCents * rateBps) / 120000);

export interface ScheduleRow {
  n: number;
  date: string;
  paymentCents: number;
  interestCents: number;
  principalCents: number;
  balanceCents: number;
}

/** The full payment schedule; the last payment is whatever is left. */
export function loanSchedule(t: LoanTerms, paymentCents = loanPayment(t)): ScheduleRow[] {
  const out: ScheduleRow[] = [];
  let balance = t.principalCents;
  for (let n = 1; balance > 0 && n <= 1200; n++) {
    const interest = monthInterest(balance, t.rateBps);
    const pay = Math.min(paymentCents, balance + interest);
    const principal = pay - interest;
    if (principal <= 0) break; // the payment doesn't cover the interest
    balance -= principal;
    out.push({ n, date: addMonths(t.firstPaymentDate, n - 1), paymentCents: pay, interestCents: interest, principalCents: principal, balanceCents: balance });
  }
  return out;
}

export interface LoanPaymentFact {
  id: string;
  date: string;
  cents: number;
  /** Extra payments go all to principal. */
  extra: boolean;
}

/**
 * Splits payments, in date order, into interest (a month's interest on what's still owed) and principal. Refuses
 * (returns an error) when a payment is more than what's owed plus its interest.
 */
export function splitLoanPayments(principalCents: number, rateBps: number, payments: LoanPaymentFact[]): { rows: Array<LoanPaymentFact & { interestCents: number; principalCents: number; balanceCents: number }>; error: string | null } {
  let balance = principalCents;
  const rows: Array<LoanPaymentFact & { interestCents: number; principalCents: number; balanceCents: number }> = [];
  // Date order; payments on the same day stay in the order given (the order they were entered).
  const sorted = [...payments].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const p of sorted) {
    const interest = p.extra ? 0 : Math.min(p.cents, monthInterest(balance, rateBps));
    const principal = p.cents - interest;
    if (principal > balance) return { rows, error: `That's more than the ${(balance / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })} still owed${interest ? " plus this month's interest" : ""}.` };
    balance -= principal;
    rows.push({ ...p, interestCents: interest, principalCents: principal, balanceCents: balance });
  }
  return { rows, error: null };
}

/** The books for one loan (keys "in" and "pay:<id>"): money received into an account, and each payment split. */
export function loanEntries(
  loan: { date: string; principalCents: number; receivedInto: string | null; account: string },
  payments: Array<{ id: string; date: string; principalCents: number; interestCents: number; account: string }>,
): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  if (loan.receivedInto && loan.principalCents > 0)
    out.set("in", { date: loan.date, basis: "both", lines: [{ account: loan.receivedInto, debit: loan.principalCents, credit: 0 }, { account: loan.account, debit: 0, credit: loan.principalCents }] });
  for (const p of payments) {
    const lines = [
      ...(p.principalCents ? [{ account: loan.account, debit: p.principalCents, credit: 0 }] : []),
      ...(p.interestCents ? [{ account: "interest", debit: p.interestCents, credit: 0 }] : []),
      { account: p.account, debit: 0, credit: p.principalCents + p.interestCents },
    ];
    if (lines.length >= 2) out.set(`pay:${p.id}`, { date: p.date, basis: "both", lines });
  }
  return out;
}
