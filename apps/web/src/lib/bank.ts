import type { DifferenceHint, SortAction, Statement, StatementLine } from "@sas/core";
import { api } from "./api";

export interface BankAccount {
  id: string;
  code: string;
  name: string;
  type: "asset" | "liability";
  key: string | null;
  openCount: number;
  lineCount: number;
  reconciledThrough: string | null;
  booksCents: number;
}

export interface BankLine {
  id: string;
  date: string;
  amountCents: number;
  description: string;
  status: "open" | "matched" | "sorted" | "ignored";
  sortKind: SortAction["kind"] | null;
  category: string | null;
  matched: { entryId: string; date: string; source: string } | null;
  reconciled: boolean;
  byRule: boolean;
  /** Why it was matched or sorted; null on lines from before this was kept. */
  how: "match" | "transfer" | "rule" | "hand" | null;
  ruleWords: string | null;
  /** The other account of a transfer. */
  otherAccount: string | null;
  /** An open line that looks like the other side of a line in another of the business's accounts. */
  suggestedTransfer: { accountId: string; account: string; date: string } | null;
  ruleText: string;
}

export interface Candidate {
  entryId: string;
  date: string;
  cents: number;
  source: string;
  sameAmount: boolean;
}

export interface ReconcileView {
  date: string;
  endingCents: number;
  openCount: number;
  clearedCents: number;
  differenceCents: number;
  booksCents: number;
  uncleared: Array<{ entryId: string; date: string; cents: number; source: string }>;
  lineCount: number;
  lastReconciled: string | null;
  hints: Array<DifferenceHint & { description?: string }>;
}

export interface Reconciliation {
  id: string;
  date: string;
  endingCents: number;
  lineCount: number;
  undone: boolean;
  canUndo: boolean;
}

export interface ReconciliationReport {
  id: string;
  account: { id: string; code: string; name: string; type: "asset" | "liability" };
  date: string;
  endingCents: number;
  clearedCents: number;
  booksCents: number;
  uncleared: ReconcileView["uncleared"];
  lines: Array<{ date: string; amountCents: number; description: string; how: string | null }>;
  createdAt: string;
  undone: boolean;
}

export interface BankRuleRow {
  id: string;
  text: string;
  direction: "in" | "out" | "any";
  action: SortAction;
}

const b = (id: string) => `/api/businesses/${id}/bank`;

export const bank = {
  overview: (id: string) => api<{ accounts: BankAccount[]; rules: number; payouts: { connected: boolean; readAt: string | null; error: string | null; accountId: string | null } }>(b(id)),
  lines: (id: string, accountId: string, show: "open" | "all") => api<{ lines: BankLine[] }>(`${b(id)}/lines?accountId=${accountId}&show=${show}`),
  candidates: (id: string, lineId: string) => api<{ candidates: Candidate[] }>(`${b(id)}/lines/${lineId}/candidates`),
  importLines: (id: string, accountId: string, lines: StatementLine[]) =>
    api<{ added: number; duplicates: number; before: number; matched: number; sorted: number; transfers: number }>(`${b(id)}/import`, { body: { accountId, lines } }),
  sort: (id: string, lineId: string, action: SortAction, rule: { text: string; direction: "in" | "out" | "any" } | null) =>
    api<{ ruleId: string | null; alsoSorted: number }>(`${b(id)}/lines/${lineId}/sort`, { body: { action, rule } }),
  match: (id: string, lineId: string, entryId: string) => api(`${b(id)}/lines/${lineId}/match`, { body: { entryId } }),
  undo: (id: string, lineId: string) => api(`${b(id)}/lines/${lineId}/undo`, { body: {} }),
  rules: (id: string) => api<{ rules: BankRuleRow[] }>(`${b(id)}/rules`),
  removeRule: (id: string, ruleId: string) => api(`${b(id)}/rules/${ruleId}`, { method: "DELETE" }),
  reconcileView: (id: string, accountId: string, date: string, endingCents: number) => api<ReconcileView>(`${b(id)}/reconcile?accountId=${accountId}&date=${date}&endingCents=${endingCents}`),
  reconcile: (id: string, accountId: string, date: string, endingCents: number) => api<{ id: string }>(`${b(id)}/reconcile`, { body: { accountId, date, endingCents } }),
  reconciliations: (id: string, accountId: string) => api<{ reconciliations: Reconciliation[] }>(`${b(id)}/reconciliations?accountId=${accountId}`),
  report: (id: string, rid: string) => api<ReconciliationReport>(`${b(id)}/reconciliations/${rid}`),
  undoReconcile: (id: string, rid: string) => api(`${b(id)}/reconciliations/${rid}/undo`, { body: {} }),
  payoutAccount: (id: string, accountId: string) => api(`${b(id)}/payouts`, { method: "PUT", body: { accountId } }),
  readPayouts: (id: string) => api<{ payouts: number; posted: number }>(`${b(id)}/payouts/sync`, { body: {} }),
};

/**
 * A statement found by the one-button import, handed to the Bank screen in memory (never stored or put in a
 * URL), so bank and card files are brought in once, on the Bank screen.
 */
let handoff: { name: string; statement: Statement } | null = null;
export const handBankFile = (name: string, statement: Statement) => void (handoff = { name, statement });
export function takeBankFile(): { name: string; statement: Statement } | null {
  const h = handoff;
  handoff = null;
  return h;
}
