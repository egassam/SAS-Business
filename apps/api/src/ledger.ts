// General ledger storage (Replace QuickBooks, part 1; docs/LEDGER_DESIGN.md). The posting rules are in
// @sas/core ledger.ts; this file keeps the chart of accounts and saves entries. Amounts and ids only in audits.
import {
  defaultChart,
  isBalanced,
  ledgerMethod,
  postExpense,
  postRefundParts,
  postSaleParts,
  refundParts,
  saleParts,
  type EntityType,
  type ExpenseCategory,
  type ExpenseMethod,
  type JournalEntry,
  type SaleLineFact,
} from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

type Q = { query: Db["query"] };

export interface LedgerSettings {
  entityType: EntityType;
  booksStart: string | null;
  closedThrough: string | null;
}

export async function ledgerSettings(db: Q, businessId: string): Promise<LedgerSettings> {
  const r = (await db.query("SELECT entity_type, books_start, closed_through FROM ledger_settings WHERE business_id = $1", [businessId])).rows[0];
  return { entityType: (r?.entity_type ?? "sole_owner") as EntityType, booksStart: r?.books_start ?? null, closedThrough: r?.closed_through ?? null };
}

/**
 * Makes sure the business has its chart of accounts: the default chart for its business type, adding any
 * default account it lacks (by key) and never touching accounts it already has (renamed, renumbered or its own).
 */
export async function ensureChart(db: Q, businessId: string, owners: string[] = []): Promise<void> {
  await db.query("INSERT INTO ledger_settings (business_id) VALUES ($1) ON CONFLICT DO NOTHING", [businessId]);
  const { entityType } = await ledgerSettings(db, businessId);
  for (const a of defaultChart(entityType, owners)) {
    // A number already used by the business's own account: leave the default without a number clash by skipping it.
    await db.query(
      `INSERT INTO ledger_accounts (business_id, code, name, type, contra, key, owner_index)
       SELECT $1, $2, $3, $4, $5, $6, $7
       WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE business_id = $1 AND (key = $6 OR code = $2))`,
      [businessId, a.code, a.name, a.type, a.contra ?? false, a.key, a.owner ?? null],
    );
  }
}

/**
 * Saves one entry with its lines (inside the caller's transaction when given a client). An entry for the same
 * source, id and basis already saved is skipped (returns null). Dates on or before the closed date are refused.
 */
export async function saveEntry(
  db: Q,
  crypto: FieldCrypto,
  businessId: string,
  e: JournalEntry,
  meta: { source: string; sourceId?: string | null; memo?: string; userId?: string | null },
): Promise<string | null> {
  if (!isBalanced(e) || e.lines.length < 2) throw new HttpError(400, "The entry must have at least two lines, and debits must equal credits.");
  const { closedThrough } = await ledgerSettings(db, businessId);
  if (closedThrough && e.date <= closedThrough) throw new HttpError(409, `The books are closed through ${closedThrough}.`);
  const keys = [...new Set(e.lines.map((l) => l.account))];
  const accounts = new Map(
    (await db.query<{ id: string; key: string }>("SELECT id, key FROM ledger_accounts WHERE business_id = $1 AND (key = ANY($2) OR id::text = ANY($2))", [businessId, keys])).rows.flatMap((r) => [
      [r.key, r.id],
      [r.id, r.id],
    ]),
  );
  for (const k of keys) if (!accounts.get(k)) throw new HttpError(400, "Unknown account.");
  const ins = await db.query<{ id: string }>(
    `INSERT INTO journal_entries (business_id, entry_date, basis, source, source_id, memo_enc, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
    [businessId, e.date, e.basis, meta.source, meta.sourceId ?? null, meta.memo ? crypto.encrypt(meta.memo) : null, meta.userId ?? null],
  );
  const id = ins.rows[0]?.id;
  if (!id) return null;
  for (const l of e.lines) await db.query("INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES ($1, $2, $3, $4)", [id, accounts.get(l.account), l.debit, l.credit]);
  return id;
}

export interface TrialBalanceRow {
  id: string;
  code: string;
  name: string;
  type: string;
  debitCents: number;
  creditCents: number;
}

/** Each account's balance up to a date, for one basis, as a debit or a credit; accounts at zero are left out. Debits and credits always add up the same. */
export async function trialBalance(db: Q, businessId: string, through: string, basis: "cash" | "accrual"): Promise<TrialBalanceRow[]> {
  const rows = (
    await db.query(
      `SELECT a.id, a.code, a.name, a.type, COALESCE(SUM(l.debit_cents), 0)::bigint AS d, COALESCE(SUM(l.credit_cents), 0)::bigint AS c
         FROM ledger_accounts a
         JOIN journal_lines l ON l.account_id = a.id
         JOIN journal_entries e ON e.id = l.entry_id
        WHERE a.business_id = $1 AND e.entry_date <= $2 AND e.basis IN ('both', $3)
        GROUP BY a.id ORDER BY a.code`,
      [businessId, through, basis],
    )
  ).rows;
  return rows.filter((r) => Number(r.d) !== Number(r.c)).map((r) => {
    const net = Number(r.d) - Number(r.c);
    return { id: r.id, code: r.code, name: r.name, type: r.type, debitCents: Math.max(net, 0), creditCents: Math.max(-net, 0) };
  });
}

/**
 * Undoes an entry with an opposite entry on the same date (so each period's numbers stay right), and marks it
 * reversed. Refused when that date is closed.
 */
export async function reverseEntry(db: Q, businessId: string, entryId: string, userId?: string | null): Promise<string> {
  const e = (await db.query("SELECT entry_date, basis FROM journal_entries WHERE id = $1 AND business_id = $2 AND reversed_by IS NULL", [entryId, businessId])).rows[0];
  if (!e) throw new HttpError(404, "not_found");
  const { closedThrough } = await ledgerSettings(db, businessId);
  if (closedThrough && e.entry_date <= closedThrough) throw new HttpError(409, `The books are closed through ${closedThrough}.`);
  const id = (
    await db.query<{ id: string }>("INSERT INTO journal_entries (business_id, entry_date, basis, source, source_id, created_by) VALUES ($1, $2, $3, 'reversal', $4, $5) RETURNING id", [businessId, e.entry_date, e.basis, entryId, userId ?? null])
  ).rows[0]!.id;
  await db.query("INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) SELECT $1, account_id, credit_cents, debit_cents FROM journal_lines WHERE entry_id = $2", [id, entryId]);
  await db.query("UPDATE journal_entries SET reversed_by = $2 WHERE id = $1", [entryId, id]);
  return id;
}

/** Refuses a change to anything dated on or before the closed date. */
export async function assertOpen(db: Q, businessId: string, ...dates: Array<string | null | undefined>): Promise<void> {
  const { closedThrough } = await ledgerSettings(db, businessId);
  for (const d of dates) if (closedThrough && d && d <= closedThrough) throw new HttpError(409, `The books are closed through ${closedThrough}.`);
}

/**
 * Brings the books in line with one expense: posts it, or (if it changed or was removed) reverses the old entry
 * and posts the new one. Running it again changes nothing.
 */
export async function syncExpense(db: Q, crypto: FieldCrypto, businessId: string, expenseId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const x = (await db.query("SELECT expense_date, category, amount_cents, method, deleted_at FROM expenses WHERE id = $1 AND business_id = $2", [expenseId, businessId])).rows[0];
  const { entityType } = await ledgerSettings(db, businessId);
  const want = x && !x.deleted_at && Number(x.amount_cents) > 0 ? postExpense(x.expense_date, x.category as ExpenseCategory, Number(x.amount_cents), x.method as ExpenseMethod, entityType) : null;
  await syncSource(db, crypto, businessId, "expense", expenseId, want, userId);
}

/**
 * Makes the books hold exactly `want` for one thing recorded (or nothing, when null): leaves a matching entry
 * alone, otherwise reverses the current one and posts the new one.
 */
async function syncSource(db: Q, crypto: FieldCrypto, businessId: string, source: string, sourceId: string, want: JournalEntry | null, userId?: string | null): Promise<void> {
  const current = (
    await db.query<{ id: string }>("SELECT id FROM journal_entries WHERE business_id = $1 AND source = $2 AND source_id = $3 AND reversed_by IS NULL", [businessId, source, sourceId])
  ).rows[0];
  if (current) {
    if (want && (await sameEntry(db, current.id, want))) return;
    await reverseEntry(db, businessId, current.id, userId);
  }
  if (want) await saveEntry(db, crypto, businessId, want, { source, sourceId, userId });
}

/**
 * Brings the books in line with one sale and its refunds (run in the same transaction as the change): the sale
 * on its sale date, each refund on its refund date ("sale_refund", id "<sale id>:<refund id>"). A refund that was
 * undone, or a sale that was removed, is reversed. Running it again changes nothing.
 */
export async function syncSale(db: Q, crypto: FieldCrypto, businessId: string, saleId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const s = (await db.query("SELECT sale_date, tax_cents, tip_cents, total_cents, order_discount_cents FROM sales WHERE id = $1 AND business_id = $2", [saleId, businessId])).rows[0];
  const refundsNow = new Map<string, JournalEntry>();
  let saleEntry: JournalEntry | null = null;
  if (s) {
    const lines = (await db.query("SELECT kind, unit_cents, quantity, discount_cents, taxable FROM sale_lines WHERE sale_id = $1 ORDER BY position", [saleId])).rows.map(
      (l): SaleLineFact => ({ kind: l.kind, name: "", unitCents: l.unit_cents, quantity: l.quantity, discountCents: l.discount_cents, taxable: l.taxable }),
    );
    const parts = saleParts({ id: saleId, date: s.sale_date, taxCents: s.tax_cents, tipCents: s.tip_cents, totalCents: s.total_cents, orderDiscountCents: s.order_discount_cents, lines });
    const payments = (await db.query("SELECT method, amount_cents FROM sale_payments WHERE sale_id = $1", [saleId])).rows.map((p) => ({ method: ledgerMethod(p.method), cents: Number(p.amount_cents) }));
    if (s.total_cents > 0 || payments.length) saleEntry = postSaleParts(s.sale_date, parts, s.total_cents, payments);
    for (const r of (await db.query("SELECT id, method, amount_cents, refund_date FROM sale_refunds WHERE sale_id = $1", [saleId])).rows) {
      refundsNow.set(`${saleId}:${r.id}`, postRefundParts(r.refund_date, parts, refundParts(parts, s.total_cents, r.amount_cents), ledgerMethod(r.method)));
    }
  }
  await syncSource(db, crypto, businessId, "sale", saleId, saleEntry, userId);
  const posted = (
    await db.query<{ source_id: string }>("SELECT source_id FROM journal_entries WHERE business_id = $1 AND source = 'sale_refund' AND source_id LIKE $2 AND reversed_by IS NULL", [businessId, `${saleId}:%`])
  ).rows.map((r) => r.source_id);
  for (const id of new Set([...posted, ...refundsNow.keys()])) await syncSource(db, crypto, businessId, "sale_refund", id, refundsNow.get(id) ?? null, userId);
}

async function sameEntry(db: Q, entryId: string, want: JournalEntry): Promise<boolean> {
  const e = (await db.query("SELECT entry_date FROM journal_entries WHERE id = $1", [entryId])).rows[0];
  if (e?.entry_date !== want.date) return false;
  const have = (await db.query("SELECT a.key, l.debit_cents, l.credit_cents FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1", [entryId])).rows;
  const norm = (rows: Array<{ k: string; d: number; c: number }>) => rows.map((r) => `${r.k}:${r.d}:${r.c}`).sort().join("|");
  return norm(have.map((r) => ({ k: r.key, d: Number(r.debit_cents), c: Number(r.credit_cents) }))) === norm(want.lines.map((l) => ({ k: l.account, d: l.debit, c: l.credit })));
}
