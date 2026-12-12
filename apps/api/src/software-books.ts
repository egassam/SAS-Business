import { incomeSchedule } from "@sas/core";
import type { Db } from "./db.js";

/**
 * Software subscriptions in the books (owner, 2026-12-12: automatic books; yearly plans spread over
 * 12 months on accrual). Paid invoices are income (before the tax Stripe collected), Stripe's
 * refunds come off on the day they're made, and Stripe's fees are an expense (Bank and card fees).
 */
export interface SoftwareBooks {
  income: Array<{ d: string; c: number }>;
  refunds: Array<{ d: string; c: number }>;
  fees: Array<{ d: string; c: number }>;
  tax: Array<{ d: string; c: number }>;
  /** Paid ahead on the last day of the period (accrual): owed to customers until earned. */
  paidAheadCents: number;
}

export async function softwareBooks(db: Pick<Db, "query">, businessId: string, from: string, to: string, basis: "cash" | "accrual"): Promise<SoftwareBooks> {
  const paid = (
    await db.query<{ paid_on: string; period_start: string | null; period_end: string | null; subtotal_cents: string; tax_cents: string }>(
      `SELECT paid_on::text, period_start::text, period_end::text, subtotal_cents, tax_cents FROM software_invoices
        WHERE business_id = $1 AND status = 'paid' AND paid_on IS NOT NULL AND paid_on <= $3
          AND (paid_on >= $2 OR (period_end IS NOT NULL AND period_end >= $2))`,
      [businessId, from, to],
    )
  ).rows;
  const income: SoftwareBooks["income"] = [];
  const tax: SoftwareBooks["tax"] = [];
  let paidAheadCents = 0;
  for (const p of paid) {
    const sched = incomeSchedule({ paidDate: p.paid_on, periodStart: p.period_start, periodEnd: p.period_end, amountCents: Number(p.subtotal_cents) }, basis);
    for (const s of sched) if (s.d >= from && s.d <= to) income.push(s);
    for (const s of sched) if (s.d > to) paidAheadCents += s.c;
    if (p.paid_on >= from) tax.push({ d: p.paid_on, c: Number(p.tax_cents) });
  }
  const balance = (
    await db.query<{ kind: "fee" | "refund"; d: string; c: string }>(
      "SELECT kind, on_date::text AS d, cents AS c FROM software_balance WHERE business_id = $1 AND on_date BETWEEN $2 AND $3",
      [businessId, from, to],
    )
  ).rows;
  return {
    income,
    refunds: balance.filter((r) => r.kind === "refund").map((r) => ({ d: r.d, c: Number(r.c) })),
    fees: balance.filter((r) => r.kind === "fee").map((r) => ({ d: r.d, c: Number(r.c) })),
    tax,
    paidAheadCents,
  };
}
