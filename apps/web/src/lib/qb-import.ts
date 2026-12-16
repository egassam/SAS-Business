import type { AccountType } from "@sas/core";
import { api } from "./api";

/** One QuickBooks import (Replace QuickBooks part 6): what it brought in, and whether it can be undone. */
export interface QbImport {
  id: string;
  asOf: string;
  opening: boolean;
  createdAt: string;
  undone: boolean;
  accounts: number;
  vendors: number;
  bills: number;
  invoices: number;
  payments: number;
}

const b = (id: string) => `/api/businesses/${id}/qb-imports`;

export const qbImport = {
  list: (id: string) => api<{ imports: QbImport[] }>(b(id)),
  start: (id: string, asOf: string) => api<{ id: string }>(b(id), { body: { asOf } }),
  accounts: (id: string, importId: string, body: { withBalances: boolean; accounts: Array<{ name: string; number: string; accountId: string | null; type?: AccountType; cents: number }> }) =>
    api<{ added: number; matched: number; posted: boolean; foldedCents: number; receivableCents: number; payableCents: number }>(`${b(id)}/${importId}/accounts`, { body }),
  vendors: (id: string, importId: string, vendors: Array<{ name: string; email: string; phone: string; address: string; is1099: boolean; tin: string }>) =>
    api<{ added: number; skipped: number }>(`${b(id)}/${importId}/vendors`, { body: { vendors } }),
  bills: (id: string, importId: string, bills: Array<{ vendor: string; number: string; date: string; dueDate: string; cents: number }>) =>
    api<{ added: number; skipped: number; vendorsAdded: number; totalCents: number }>(`${b(id)}/${importId}/bills`, { body: { bills } }),
  invoices: (id: string, importId: string, invoices: Array<{ clientId: string; number: string; dueDate: string; cents: number }>) =>
    api<{ added: number; skipped: number; totalCents: number }>(`${b(id)}/${importId}/invoices`, { body: { invoices } }),
  undo: (id: string, importId: string) => api<{ invoices: number; bills: number; vendors: number; accounts: number; opening: boolean }>(`${b(id)}/${importId}/undo`, { body: {} }),
};
