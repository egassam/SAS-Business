import type { ExpenseCategory, ExpenseMethod, AccountType, BalanceSheet, EntityType, TaxForm, TaxLine } from "@sas/core";
import { api } from "./api";

export interface LedgerAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  contra: boolean;
  /** Set on the app's own accounts: they can be renamed, not renumbered or hidden. */
  key: string | null;
  hidden: boolean;
  /** Its line on the business's tax return (the one chosen, or the app's); null for balance sheet accounts. */
  taxLine: string | null;
  taxLineChosen: boolean;
}

export interface Owner {
  idx: number;
  name: string;
  shareBps: number;
}

export interface OwnerMoney {
  id: string;
  owner: number;
  ownerName: string | null;
  kind: "in" | "out";
  date: string;
  amountCents: number;
  account: string;
  memo: string | null;
}

export interface TaxLineReport {
  form: TaxForm;
  from: string;
  to: string;
  basis: Basis;
  lines: Array<TaxLine & { cents: number; accounts: Array<{ code: string; name: string; cents: number }> }>;
  incomeCents: number;
  deductionCents: number;
  profitCents: number;
  notOnReturn: Array<{ code: string; name: string; cents: number }>;
}

export interface BooksSettings {
  entityType: EntityType;
  booksStart: string | null;
  closedThrough: string | null;
}

export interface BooksStatus {
  filledIn: boolean;
  checkedOn: string | null;
  checkOk: boolean | null;
}

export type Basis = "cash" | "accrual";

export interface TrialRow {
  id: string;
  code: string;
  name: string;
  type: string;
  debitCents: number;
  creditCents: number;
}

export interface JournalRow {
  id: string;
  date: string;
  basis: "both" | Basis;
  source: string;
  manual: boolean;
  reversed: boolean;
  memo: string | null;
  lines: Array<{ code: string; name: string; debitCents: number; creditCents: number }>;
}

export interface LedgerRow {
  entryId: string;
  date: string;
  source: string;
  memo: string | null;
  debitCents: number;
  creditCents: number;
  balanceCents: number;
}

export interface BooksCheck {
  from: string;
  to: string;
  basis: Basis;
  rows: Array<{ label: string; books: number; reports: number }>;
  ok: boolean;
}

const b = (id: string) => `/api/businesses/${id}/ledger`;

export const books = {
  accounts: (id: string) => api<{ settings: BooksSettings; taxForm: TaxForm; accounts: LedgerAccount[]; status: BooksStatus }>(`${b(id)}/accounts`),
  owners: (id: string) => api<{ entityType: EntityType; owners: Owner[] }>(`${b(id)}/owners`),
  saveOwners: (id: string, owners: Array<{ name: string; shareBps: number }>) => api(`${b(id)}/owners`, { method: "PUT", body: { owners } }),
  ownerMoney: (id: string, from: string, to: string) => api<{ rows: OwnerMoney[]; inCents: number; outCents: number }>(`${b(id)}/owner-money?from=${from}&to=${to}`),
  addOwnerMoney: (id: string, body: { date: string; kind: "in" | "out"; amountCents: number; owner: number; accountId: string; memo: string }) => api<{ id: string }>(`${b(id)}/owner-money`, { body }),
  removeOwnerMoney: (id: string, moneyId: string) => api(`${b(id)}/owner-money/${moneyId}`, { method: "DELETE" }),
  balanceSheet: (id: string, date: string, basis: Basis, compare?: string) =>
    api<{ date: string; sheet: BalanceSheet; compare: { date: string; sheet: BalanceSheet } | null }>(`${b(id)}/balance-sheet?date=${date}&basis=${basis}${compare ? `&compare=${compare}` : ""}`),
  taxLines: (id: string, from: string, to: string, basis: Basis) => api<TaxLineReport>(`${b(id)}/tax-lines?from=${from}&to=${to}&basis=${basis}`),
  saveSettings: (id: string, body: BooksSettings) => api(`${b(id)}/settings`, { method: "PUT", body }),
  addAccount: (id: string, body: { code: string; name: string; type: AccountType }) => api<{ id: string }>(`${b(id)}/accounts`, { body }),
  changeAccount: (id: string, accountId: string, body: { code?: string; name?: string; hidden?: boolean; taxLine?: string | null }) => api(`${b(id)}/accounts/${accountId}`, { method: "PATCH", body }),
  trialBalance: (id: string, through: string, basis: Basis) => api<{ rows: TrialRow[]; debitCents: number; creditCents: number }>(`${b(id)}/trial-balance?through=${through}&basis=${basis}`),
  journal: (id: string, from: string, to: string, basis: Basis) => api<{ rows: JournalRow[]; more: boolean }>(`${b(id)}/entries?from=${from}&to=${to}&basis=${basis}`),
  ledger: (id: string, accountId: string, from: string, to: string, basis: Basis) =>
    api<{ account: { id: string; code: string; name: string }; openingCents: number; rows: LedgerRow[] }>(`${b(id)}/entries?from=${from}&to=${to}&basis=${basis}&accountId=${accountId}`),
  addEntry: (id: string, body: { date: string; memo: string; lines: Array<{ accountId: string; debitCents: number; creditCents: number }> }) => api<{ id: string }>(`${b(id)}/entries`, { body }),
  reverse: (id: string, entryId: string) => api<{ id: string }>(`${b(id)}/entries/${entryId}/reverse`, { body: {} }),
  leftOutSales: (id: string, from: string, to: string) => api<{ sales: LeftOutSale[]; expenses: LeftOutExpense[] }>(`/api/businesses/${id}/left-out-sales?from=${from}&to=${to}`),
  leaveOut: (id: string, kind: "sale" | "expense", leaveOut: boolean, ids: string[]) => api<{ changed: number }>(`/api/businesses/${id}/left-out-sales`, { body: { kind, leaveOut, ids } }),
  openingNow: (id: string, date: string) => api<OpeningNow>(`${b(id)}/opening?date=${date}`),
  opening: (id: string, body: { date: string; lines: Array<{ accountId: string; cents: number }> }) => api<{ id: string | null }>(`${b(id)}/opening`, { body }),
  check: (id: string, from: string, to: string) => api<BooksCheck>(`${b(id)}/check?from=${from}&to=${to}`),
};

export interface LeftOutSale {
  id: string;
  receiptNumber: number;
  date: string;
  totalCents: number;
  refundedCents: number;
  methods: string[];
  /** Why it stays in the books, or null when it can be left out. */
  keep: "package" | "gift" | "credit" | "deposit" | "later" | "reconciled" | null;
  leftOut: boolean;
}

export interface LeftOutExpense {
  id: string;
  date: string;
  category: ExpenseCategory;
  amountCents: number;
  method: ExpenseMethod;
  vendor: string;
  keep: "reconciled" | null;
  leftOut: boolean;
}

export interface OpeningNow {
  saved: { date: string; lines: Array<{ accountId: string; cents: number }> } | null;
  /** What the app had in each account before the date; `ask` when it's money people can look up on a statement. */
  before: Array<{ accountId: string; cents: number; ask: boolean }>;
}

/** What made an entry, in plain words. */
export const SOURCE_LABELS: Record<string, string> = {
  manual: "Typed entry",
  opening: "Opening balances",
  qb_opening: "Opening balances from QuickBooks",
  opening_clear: "Replaced by opening balances",
  reversal: "Undo of an entry",
  sale: "Sale",
  sale_refund: "Refund",
  expense: "Expense",
  gift: "Gift certificate",
  package: "Package",
  credit: "Account credit",
  invoice: "Invoice",
  software: "Software subscription",
  ads: "Ad spend",
  payroll: "Payroll",
  owner_money: "Owner money",
  year_close: "Year-end split to partners",
  bank_line: "Bank line",
  stripe_payout: "Stripe payout",
  bill: "Bill",
  asset: "Asset",
  loan: "Loan",
  claim: "Insurance payment",
};
export const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? "Entry";
