import type { AccountType, EntityType } from "@sas/core";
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
  accounts: (id: string) => api<{ settings: BooksSettings; accounts: LedgerAccount[]; status: BooksStatus }>(`${b(id)}/accounts`),
  saveSettings: (id: string, body: BooksSettings) => api(`${b(id)}/settings`, { method: "PUT", body }),
  addAccount: (id: string, body: { code: string; name: string; type: AccountType }) => api<{ id: string }>(`${b(id)}/accounts`, { body }),
  changeAccount: (id: string, accountId: string, body: { code?: string; name?: string; hidden?: boolean }) => api(`${b(id)}/accounts/${accountId}`, { method: "PATCH", body }),
  trialBalance: (id: string, through: string, basis: Basis) => api<{ rows: TrialRow[]; debitCents: number; creditCents: number }>(`${b(id)}/trial-balance?through=${through}&basis=${basis}`),
  journal: (id: string, from: string, to: string, basis: Basis) => api<{ rows: JournalRow[]; more: boolean }>(`${b(id)}/entries?from=${from}&to=${to}&basis=${basis}`),
  ledger: (id: string, accountId: string, from: string, to: string, basis: Basis) =>
    api<{ account: { id: string; code: string; name: string }; openingCents: number; rows: LedgerRow[] }>(`${b(id)}/entries?from=${from}&to=${to}&basis=${basis}&accountId=${accountId}`),
  addEntry: (id: string, body: { date: string; memo: string; lines: Array<{ accountId: string; debitCents: number; creditCents: number }> }) => api<{ id: string }>(`${b(id)}/entries`, { body }),
  reverse: (id: string, entryId: string) => api<{ id: string }>(`${b(id)}/entries/${entryId}/reverse`, { body: {} }),
  opening: (id: string, body: { date: string; lines: Array<{ accountId: string; cents: number }> }) => api<{ id: string }>(`${b(id)}/opening`, { body }),
  check: (id: string, from: string, to: string) => api<BooksCheck>(`${b(id)}/check?from=${from}&to=${to}`),
};

/** What made an entry, in plain words. */
export const SOURCE_LABELS: Record<string, string> = {
  manual: "Typed entry",
  opening: "Opening balances",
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
};
export const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? "Entry";
