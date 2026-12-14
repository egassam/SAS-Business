// General ledger storage (Replace QuickBooks, part 1; docs/LEDGER_DESIGN.md). The posting rules are in
// @sas/core ledger.ts; this file keeps the chart of accounts and saves entries. Amounts and ids only in audits.
import { defaultChart, isBalanced, type EntityType, type JournalEntry } from "@sas/core";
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

/** Each account's total debits and credits up to a date, for one basis. Debits and credits always add up the same. */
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
  return rows.map((r) => {
    const net = Number(r.d) - Number(r.c);
    return { id: r.id, code: r.code, name: r.name, type: r.type, debitCents: Math.max(net, 0), creditCents: Math.max(-net, 0) };
  });
}
