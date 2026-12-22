// Replace QuickBooks, part 2 (owner's answers 2026-12-16): tax lines for each account, owner money in and out,
// the partnership year-end split, and the balance sheet. Pure functions; all amounts whole cents.
import { EXPENSE_CATEGORIES } from "./accounting.js";
import { debitNormal, type AccountType, type EntityType, type JournalEntry } from "./ledger.js";

// ---- Tax lines ------------------------------------------------------------------------------

export type TaxForm = "schedule_c" | "1065" | "1120s" | "1120";
export const TAX_FORM_LABELS: Record<TaxForm, string> = {
  schedule_c: "Schedule C (Form 1040)",
  "1065": "Form 1065 (partnership)",
  "1120s": "Form 1120-S (S corporation)",
  "1120": "Form 1120 (C corporation)",
};
/** The return a business files, from its business type (a single-member LLC files Schedule C unless it chose to be taxed as a corporation; then pick that type). */
export const taxFormFor = (entity: EntityType): TaxForm => (entity === "partnership" ? "1065" : entity === "s_corp" ? "1120s" : entity === "c_corp" ? "1120" : "schedule_c");

export interface TaxLine {
  id: string;
  /** "Line 8: Advertising". */
  label: string;
  /** Income lines add, deduction lines subtract, for the profit at the bottom. */
  side: "income" | "deduction";
}

const l = (id: string, label: string, side: TaxLine["side"] = "deduction"): TaxLine => ({ id, label: `Line ${id}: ${label}`, side });

/** Each return's income and deduction lines (2025-2026 forms; the line numbers have been the same for years). */
export const TAX_LINES: Record<TaxForm, TaxLine[]> = {
  schedule_c: [
    l("1", "Gross receipts or sales", "income"),
    l("2", "Returns and allowances", "income"),
    l("6", "Other income", "income"),
    l("8", "Advertising"),
    l("9", "Car and truck expenses"),
    l("10", "Commissions and fees"),
    l("11", "Contract labor"),
    l("13", "Depreciation"),
    l("14", "Employee benefit programs"),
    l("15", "Insurance (other than health)"),
    l("16b", "Interest (other)"),
    l("17", "Legal and professional services"),
    l("18", "Office expense"),
    l("19", "Pension and profit-sharing plans"),
    l("20a", "Rent: vehicles, machinery and equipment"),
    l("20b", "Rent: other business property"),
    l("21", "Repairs and maintenance"),
    l("22", "Supplies"),
    l("23", "Taxes and licenses"),
    l("24a", "Travel"),
    l("24b", "Deductible meals"),
    l("25", "Utilities"),
    l("26", "Wages"),
    l("27a", "Other expenses"),
  ],
  "1065": [
    l("1a", "Gross receipts or sales", "income"),
    l("1b", "Returns and allowances", "income"),
    l("7", "Other income", "income"),
    l("9", "Salaries and wages"),
    l("10", "Guaranteed payments to partners"),
    l("11", "Repairs and maintenance"),
    l("12", "Bad debts"),
    l("13", "Rent"),
    l("14", "Taxes and licenses"),
    l("15", "Interest"),
    l("16a", "Depreciation"),
    l("18", "Retirement plans"),
    l("19", "Employee benefit programs"),
    l("21", "Other deductions"),
  ],
  "1120s": [
    l("1a", "Gross receipts or sales", "income"),
    l("1b", "Returns and allowances", "income"),
    l("5", "Other income", "income"),
    l("7", "Compensation of officers"),
    l("8", "Salaries and wages"),
    l("9", "Repairs and maintenance"),
    l("10", "Bad debts"),
    l("11", "Rents"),
    l("12", "Taxes and licenses"),
    l("13", "Interest"),
    l("14", "Depreciation"),
    l("16", "Advertising"),
    l("17", "Pension and profit-sharing plans"),
    l("18", "Employee benefit programs"),
    l("20", "Other deductions"),
  ],
  "1120": [
    l("1a", "Gross receipts or sales", "income"),
    l("1b", "Returns and allowances", "income"),
    l("10", "Other income", "income"),
    l("12", "Compensation of officers"),
    l("13", "Salaries and wages"),
    l("14", "Repairs and maintenance"),
    l("15", "Bad debts"),
    l("16", "Rents"),
    l("17", "Taxes and licenses"),
    l("18", "Interest"),
    l("20", "Depreciation"),
    l("22", "Advertising"),
    l("23", "Pension and profit-sharing plans"),
    l("24", "Employee benefit programs"),
    l("26", "Other deductions"),
  ],
};

export const taxLineLabel = (form: TaxForm, id: string | null): string => TAX_LINES[form].find((t) => t.id === id)?.label ?? "Not on the return";
export const isTaxLine = (form: TaxForm, id: string): boolean => TAX_LINES[form].some((t) => t.id === id);

/** Where an expense category goes on each return. Health insurance for the owner is not a business expense on Schedule C (it goes on Schedule 1): "check with your accountant". */
const EXPENSE_LINES: Record<string, Record<TaxForm, string>> = {
  rent: { schedule_c: "20b", "1065": "13", "1120s": "11", "1120": "16" },
  supplies: { schedule_c: "22", "1065": "21", "1120s": "20", "1120": "26" },
  laundry: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
  advertising: { schedule_c: "8", "1065": "21", "1120s": "16", "1120": "22" },
  insurance: { schedule_c: "15", "1065": "21", "1120s": "20", "1120": "26" },
  licenses: { schedule_c: "23", "1065": "14", "1120s": "12", "1120": "17" },
  education: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
  software: { schedule_c: "18", "1065": "21", "1120s": "20", "1120": "26" },
  utilities: { schedule_c: "25", "1065": "21", "1120s": "20", "1120": "26" },
  equipment: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
  repairs: { schedule_c: "21", "1065": "11", "1120s": "9", "1120": "14" },
  bank_fees: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
  travel: { schedule_c: "24a", "1065": "21", "1120s": "20", "1120": "26" },
  meals: { schedule_c: "24b", "1065": "21", "1120s": "20", "1120": "26" },
  contract_labor: { schedule_c: "11", "1065": "21", "1120s": "20", "1120": "26" },
  wages: { schedule_c: "26", "1065": "9", "1120s": "8", "1120": "13" },
  taxes: { schedule_c: "23", "1065": "14", "1120s": "12", "1120": "17" },
  other: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
};
const KEY_LINES: Record<string, Record<TaxForm, string>> = {
  discounts: { schedule_c: "2", "1065": "1b", "1120s": "1b", "1120": "1b" },
  refunds: { schedule_c: "2", "1065": "1b", "1120s": "1b", "1120": "1b" },
  interest_earned: { schedule_c: "6", "1065": "7", "1120s": "5", "1120": "10" },
  payment_fees: { schedule_c: "10", "1065": "21", "1120s": "20", "1120": "26" },
  mileage: { schedule_c: "9", "1065": "21", "1120s": "20", "1120": "26" },
  depreciation: { schedule_c: "13", "1065": "16a", "1120s": "14", "1120": "20" },
  wages: { schedule_c: "26", "1065": "9", "1120s": "8", "1120": "13" },
  payroll_taxes: { schedule_c: "23", "1065": "14", "1120s": "12", "1120": "17" },
  interest: { schedule_c: "16b", "1065": "15", "1120s": "13", "1120": "18" },
  bad_debts: { schedule_c: "27a", "1065": "12", "1120s": "10", "1120": "15" },
  other_expense: { schedule_c: "27a", "1065": "21", "1120s": "20", "1120": "26" },
};
for (const c of EXPENSE_CATEGORIES) if (!EXPENSE_LINES[c.id]) throw new Error(`No tax line for expense category ${c.id}`);

/** The tax line the app picks for an account (the owner or bookkeeper can change it). Balance sheet accounts have none. */
export function defaultTaxLine(form: TaxForm, account: { key: string | null; type: AccountType }): string | null {
  const k = account.key ?? "";
  if (KEY_LINES[k]) return KEY_LINES[k]![form];
  if (k.startsWith("expense_")) return EXPENSE_LINES[k.slice(8)]?.[form] ?? null;
  const first = (side: TaxLine["side"], last = false) => {
    const list = TAX_LINES[form].filter((t) => t.side === side);
    return (last ? list[list.length - 1] : list[0])!.id;
  };
  switch (account.type) {
    case "income":
      return first("income");
    case "other_income":
      return first("income", true);
    case "expense":
    case "other_expense":
      return first("deduction", true);
    default:
      return null;
  }
}

/** Profit and loss by tax line: each line's total (income lines as income, deductions as costs), with its accounts. */
export function taxLineReport(
  form: TaxForm,
  accounts: Array<{ code: string; name: string; type: AccountType; contra: boolean; taxLine: string | null; debitCents: number; creditCents: number }>,
): { lines: Array<TaxLine & { cents: number; accounts: Array<{ code: string; name: string; cents: number }> }>; incomeCents: number; deductionCents: number; profitCents: number; notOnReturn: Array<{ code: string; name: string; cents: number }> } {
  const lines = TAX_LINES[form].map((t) => ({ ...t, cents: 0, accounts: [] as Array<{ code: string; name: string; cents: number }> }));
  const notOnReturn: Array<{ code: string; name: string; cents: number }> = [];
  for (const a of accounts) {
    if (!["income", "expense", "other_income", "other_expense"].includes(a.type)) continue;
    const line = lines.find((x) => x.id === a.taxLine);
    // Income lines count credits; deduction lines count debits.
    const cents = (line ? line.side === "income" : a.type === "income" || a.type === "other_income") ? a.creditCents - a.debitCents : a.debitCents - a.creditCents;
    if (cents === 0) continue;
    if (!line) {
      notOnReturn.push({ code: a.code, name: a.name, cents });
      continue;
    }
    line.cents += cents;
    line.accounts.push({ code: a.code, name: a.name, cents });
  }
  const incomeCents = lines.filter((x) => x.side === "income").reduce((t, x) => t + x.cents, 0);
  const deductionCents = lines.filter((x) => x.side === "deduction").reduce((t, x) => t + x.cents, 0);
  return { lines, incomeCents, deductionCents, profitCents: incomeCents - deductionCents, notOnReturn };
}

// ---- Owners and owner money ---------------------------------------------------------------

/** Business types with several owners and shares: partnership (partners), S and C corporations (shareholders). */
export const hasOwnerList = (entity: EntityType): boolean => entity === "partnership" || entity === "s_corp" || entity === "c_corp";
export const ownerWord = (entity: EntityType): string => (entity === "partnership" ? "partner" : entity === "s_corp" || entity === "c_corp" ? "shareholder" : "owner");

/** The equity accounts owner money goes to: money put in, and money taken out. */
export function ownerMoneyKeys(entity: EntityType, owner = 0): { in: string; out: string } {
  switch (entity) {
    case "partnership":
      return { in: `capital_${owner}`, out: `draws_${owner}` };
    case "s_corp":
      return { in: "paid_in_capital", out: "distributions" };
    case "c_corp":
      return { in: "paid_in_capital", out: "dividends" };
    default:
      return { in: "owner_investment", out: "owner_draws" };
  }
}

/** What taking money out is called, by business type. */
export const ownerMoneyOutWord = (entity: EntityType): string => (entity === "s_corp" ? "distribution" : entity === "c_corp" ? "dividend" : "draw");

/** One owner money record as an entry: money in debits the money account; money out credits it. */
export function ownerMoneyEntry(entity: EntityType, m: { date: string; kind: "in" | "out"; cents: number; owner: number; moneyAccount: string }): JournalEntry {
  const keys = ownerMoneyKeys(entity, m.owner);
  return m.kind === "in"
    ? { date: m.date, basis: "both", lines: [{ account: m.moneyAccount, debit: m.cents, credit: 0 }, { account: keys.in, debit: 0, credit: m.cents }] }
    : { date: m.date, basis: "both", lines: [{ account: keys.out, debit: m.cents, credit: 0 }, { account: m.moneyAccount, debit: 0, credit: m.cents }] };
}

/** Shares in basis points add up to 100% (10,000). */
export const sharesOk = (shares: number[]): boolean => shares.length > 0 && shares.every((s) => Number.isInteger(s) && s >= 0 && s <= 10000) && shares.reduce((a, b) => a + b, 0) === 10000;

/** Splits cents by shares; leftover cents from rounding go to the largest shares first, so the parts always add up. */
export function splitByShares(cents: number, shares: number[]): number[] {
  const sign = cents < 0 ? -1 : 1;
  const abs = Math.abs(cents);
  const parts = shares.map((s) => Math.floor((abs * s) / 10000));
  let left = abs - parts.reduce((a, b) => a + b, 0);
  const order = shares.map((s, i) => i).sort((a, b) => shares[b]! - shares[a]! || a - b);
  for (let i = 0; left > 0; i = (i + 1) % order.length, left--) parts[order[i]!]!++;
  return parts.map((p) => p * sign);
}

/**
 * The partnership year-end close for one year and basis, dated December 31: that year's profit (or loss) moves
 * from Retained earnings into each partner's capital by share, and each partner's draws are closed into their
 * capital. Retained earnings then holds nothing for the year (the balance sheet adds each year's profit to it).
 */
export function partnershipCloseEntry(year: number, basis: "cash" | "accrual", profitCents: number, shares: number[], drawsCents: number[]): JournalEntry | null {
  const lines: JournalEntry["lines"] = [];
  const add = (account: string, cents: number) => {
    if (cents > 0) lines.push({ account, debit: cents, credit: 0 });
    else if (cents < 0) lines.push({ account, debit: 0, credit: -cents });
  };
  add("retained_earnings", profitCents);
  splitByShares(profitCents, shares).forEach((c, i) => add(`capital_${i}`, -c));
  drawsCents.forEach((d, i) => {
    add(`capital_${i}`, d);
    add(`draws_${i}`, -d);
  });
  if (!lines.length) return null;
  // Merge lines on the same account.
  const merged = new Map<string, number>();
  for (const x of lines) merged.set(x.account, (merged.get(x.account) ?? 0) + x.debit - x.credit);
  const out = [...merged].filter(([, n]) => n !== 0).map(([account, n]) => ({ account, debit: Math.max(n, 0), credit: Math.max(-n, 0) }));
  return out.length >= 2 ? { date: `${year}-12-31`, basis, lines: out } : null;
}

// ---- Balance sheet -------------------------------------------------------------------------

export interface BalanceAccount {
  code: string;
  name: string;
  type: AccountType;
  /** The app's key ("retained_earnings" gets earlier years' profit added). */
  key: string | null;
  /** Debits less credits through the date. */
  netCents: number;
}

export interface BalanceSheet {
  assets: Array<{ code: string; name: string; cents: number }>;
  liabilities: Array<{ code: string; name: string; cents: number }>;
  equity: Array<{ code: string; name: string; cents: number }>;
  assetsCents: number;
  liabilitiesCents: number;
  equityCents: number;
}

/**
 * Balances as people read them (positive when normal: money held, money owed, the owners' share; contra accounts
 * such as draws and depreciation show as minus). Equity adds the profit of earlier years to Retained earnings and
 * shows this year's profit on its own line, as accountants do (income and expense accounts are never closed by hand).
 */
export function balanceSheet(accounts: BalanceAccount[], earlierYearsProfitCents: number, thisYearProfitCents: number): BalanceSheet {
  const shown = (a: BalanceAccount) => (debitNormal(a.type, false) ? a.netCents : -a.netCents) + (a.key === "retained_earnings" ? earlierYearsProfitCents : 0);
  const pick = (type: AccountType) => accounts.filter((a) => a.type === type).map((a) => ({ code: a.code, name: a.name, cents: shown(a) })).filter((a) => a.cents !== 0);
  const assets = pick("asset");
  const liabilities = pick("liability");
  const equity = pick("equity");
  if (!accounts.some((a) => a.key === "retained_earnings") && earlierYearsProfitCents !== 0) equity.push({ code: "", name: "Retained earnings", cents: earlierYearsProfitCents });
  if (thisYearProfitCents !== 0) equity.push({ code: "", name: "Profit this year", cents: thisYearProfitCents });
  const sum = (x: Array<{ cents: number }>) => x.reduce((t, a) => t + a.cents, 0);
  return { assets, liabilities, equity, assetsCents: sum(assets), liabilitiesCents: sum(liabilities), equityCents: sum(equity) };
}
