import type { PoolClient } from "pg";
import { formatCents } from "@sas/core";
import { HttpError } from "./auth.js";

type Q = Pick<PoolClient, "query">;

/**
 * Locks a client's account credit for the rest of the transaction, so two payments
 * can never both spend the same credit, and returns the balance.
 */
export async function lockCredit(q: Q, clientId: string): Promise<number> {
  await q.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`credit:${clientId}`]);
  const r = await q.query<{ b: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS b FROM client_credit_entries WHERE client_id = $1", [clientId]);
  return Number(r.rows[0]!.b);
}

/** Spends account credit (inside a transaction): refuses more than the client has. */
export async function useCredit(
  q: Q,
  v: { businessId: string; clientId: string; amountCents: number; date: string; userId: string | null; saleId?: string; invoicePaymentId?: string },
): Promise<void> {
  const balance = await lockCredit(q, v.clientId);
  if (v.amountCents > balance) {
    throw new HttpError(400, "not_enough_credit", balance > 0 ? `Only ${formatCents(balance)} of account credit is available.` : "This client has no account credit.");
  }
  await q.query(
    "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, sale_id, invoice_payment_id, created_by) VALUES ($1,$2,$3,'used',$4,$5,$6,$7)",
    [v.businessId, v.clientId, v.date, -v.amountCents, v.saleId ?? null, v.invoicePaymentId ?? null, v.userId],
  );
}

/** Puts credit back on account (a refund to credit, or an invoice payment taken off). */
export async function returnCredit(
  q: Q,
  v: { businessId: string; clientId: string; amountCents: number; date: string; userId: string; saleId?: string; invoicePaymentId?: string },
): Promise<void> {
  await lockCredit(q, v.clientId);
  await q.query(
    "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, sale_id, invoice_payment_id, created_by) VALUES ($1,$2,$3,'returned',$4,$5,$6,$7)",
    [v.businessId, v.clientId, v.date, v.amountCents, v.saleId ?? null, v.invoicePaymentId ?? null, v.userId],
  );
}
