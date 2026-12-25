// General ledger storage (Replace QuickBooks, part 1; docs/LEDGER_DESIGN.md). The posting rules are in
// @sas/core ledger.ts; this file keeps the chart of accounts and saves entries. Amounts and ids only in audits.
import { syncAsset, syncLoan } from "./assets.js";
import {
  balanceSheet,
  billEntries,
  defaultChart,
  defaultTaxLine,
  giftEntries,
  ownerMoneyEntry,
  partnershipCloseEntry,
  taxFormFor,
  taxLineReport,
  type AccountType,
  type BalanceSheet,
  invoiceEntries,
  isBalanced,
  packageEntries,
  postCreditEntry,
  postGiftRefundCash,
  ledgerMethod,
  postLaterPaid, postLaterWrittenOff,
  postExpense,
  postRefundParts,
  postSaleParts,
  refundParts,
  saleParts,
  softwareBalanceEntry,
  softwareInvoiceEntries,
  claimPaymentEntry,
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
    // Two things filling in the chart at once (a sale and a job) skip what the other just added.
    await db.query(
      `INSERT INTO ledger_accounts (business_id, code, name, type, contra, key, owner_index)
       SELECT $1, $2, $3, $4, $5, $6, $7
       WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE business_id = $1 AND (key = $6 OR code = $2))
       ON CONFLICT DO NOTHING`,
      [businessId, a.code, a.name, a.type, a.contra ?? false, a.key, a.owner ?? null],
    );
  }
}

/**
 * Saves one entry with its lines (inside the caller's transaction when given a client). An entry for the same
 * source, id and basis already saved is skipped (returns null). Dates on or before the closed date are refused.
 */
export async function saveEntry(...args: Parameters<typeof insertEntry>): Promise<string | null> {
  const id = await insertEntry(...args);
  if (id) await syncOpenings(args[0], args[2], args[3].date);
  return id;
}

async function insertEntry(
  db: Q,
  crypto: FieldCrypto | null,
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
    [businessId, e.date, e.basis, meta.source, meta.sourceId ?? null, meta.memo ? encryptMemo(crypto, meta.memo) : null, meta.userId ?? null],
  );
  const id = ins.rows[0]?.id;
  if (!id) return null;
  for (const l of e.lines) await db.query("INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) VALUES ($1, $2, $3, $4)", [id, accounts.get(l.account), l.debit, l.credit]);
  return id;
}

function encryptMemo(crypto: FieldCrypto | null, memo: string): string {
  if (!crypto) throw new Error("A memo needs encryption.");
  return crypto.encrypt(memo);
}

/**
 * Puts one account credit entry in the books (entries are never changed, so once is enough; posting it again
 * does nothing). Run in the same transaction that adds it.
 */
export async function syncCredit(db: Q, businessId: string, entryId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const x = (await db.query("SELECT entry_date, kind, amount_cents, method FROM client_credit_entries WHERE id = $1 AND business_id = $2", [entryId, businessId])).rows[0];
  if (!x) return;
  const e = postCreditEntry(x.entry_date, x.kind, Number(x.amount_cents), x.method ? ledgerMethod(x.method) : null);
  if (e) await saveEntry(db, null, businessId, e, { source: "credit", sourceId: entryId, userId });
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
  const r = await insertReversal(db, businessId, entryId, userId);
  await syncOpenings(db, businessId, r.date);
  return r.id;
}

async function insertReversal(db: Q, businessId: string, entryId: string, userId?: string | null): Promise<{ id: string; date: string }> {
  const e = (await db.query("SELECT entry_date, basis FROM journal_entries WHERE id = $1 AND business_id = $2 AND reversed_by IS NULL", [entryId, businessId])).rows[0];
  if (!e) throw new HttpError(404, "not_found");
  const { closedThrough } = await ledgerSettings(db, businessId);
  if (closedThrough && e.entry_date <= closedThrough) throw new HttpError(409, `The books are closed through ${closedThrough}.`);
  const id = (
    await db.query<{ id: string }>("INSERT INTO journal_entries (business_id, entry_date, basis, source, source_id, created_by) VALUES ($1, $2, $3, 'reversal', $4, $5) RETURNING id", [businessId, e.entry_date, e.basis, entryId, userId ?? null])
  ).rows[0]!.id;
  await db.query("INSERT INTO journal_lines (entry_id, account_id, debit_cents, credit_cents) SELECT $1, account_id, credit_cents, debit_cents FROM journal_lines WHERE entry_id = $2", [id, entryId]);
  await db.query("UPDATE journal_entries SET reversed_by = $2 WHERE id = $1", [entryId, id]);
  return { id, date: e.entry_date };
}

/** The entry that takes out what the app had in the opening accounts before the books start. */
export const OPENING_CLEAR = "opening_clear";

/**
 * Opening balances say what an account really held when the books start, so whatever the app had recorded in that
 * account before then is taken out, on the start date (earlier days and profit stay as they were). An earlier entry
 * the bank only shows on or after the start (a check cashed later) wasn't in the opening balance, so it still counts.
 * Kept in step: called after anything dated `changed` is posted or undone, or (with no date) after a line is matched.
 */
export async function syncOpenings(db: Q, businessId: string, changed?: string): Promise<void> {
  const s = (await db.query("SELECT opening_date, closed_through FROM ledger_settings WHERE business_id = $1", [businessId])).rows[0];
  const date: string | null = s?.opening_date ?? null;
  if (date && changed && changed >= date) return;
  // Closed since then: left as it was closed (matching a bank line must still work).
  if (date && s.closed_through && date <= s.closed_through) return;
  const want = new Map<string, JournalEntry>();
  if (date) {
    const accounts = (await db.query<{ id: string }>("SELECT account_id AS id FROM opening_balances WHERE business_id = $1", [businessId])).rows.map((r) => r.id);
    for (const basis of ["cash", "accrual"] as const) {
      const nets = await netsBefore(db, businessId, date, basis, accounts);
      const lines = [...nets].map(([account, net]) => ({ account, debit: Math.max(-net, 0), credit: Math.max(net, 0) }));
      const total = [...nets.values()].reduce((t, n) => t + n, 0);
      if (total) lines.push({ account: "opening_equity", debit: Math.max(total, 0), credit: Math.max(-total, 0) });
      if (lines.length) want.set(basis, { date, basis, lines });
    }
  }
  await syncSet(db, null, businessId, OPENING_CLEAR, "typed", want);
}

/** Debits less credits in each account before a day, leaving out entries the bank shows only on or after it, and accounts at zero. */
export async function netsBefore(db: Q, businessId: string, date: string, basis: "cash" | "accrual", accounts: string[]): Promise<Map<string, number>> {
  const rows = (
    await db.query<{ id: string; n: string }>(
      `SELECT l.account_id AS id, SUM(l.debit_cents - l.credit_cents)::bigint AS n
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         LEFT JOIN journal_entries o ON e.source = 'reversal' AND o.id::text = e.source_id
        WHERE e.business_id = $1 AND e.entry_date < $2 AND e.basis IN ('both', $3) AND l.account_id = ANY($4::uuid[])
          AND COALESCE(o.source, e.source) NOT IN ('opening', '${OPENING_CLEAR}')
          AND NOT EXISTS (SELECT 1 FROM bank_lines bl WHERE bl.account_id = l.account_id AND bl.status = 'matched' AND bl.entry_id = e.id AND bl.line_date >= $2)
        GROUP BY l.account_id ORDER BY l.account_id`,
      [businessId, date, basis, accounts],
    )
  ).rows;
  return new Map(rows.map((r) => [r.id, Number(r.n)] as const).filter(([, n]) => n !== 0));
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
export async function syncExpense(db: Q, crypto: FieldCrypto | null, businessId: string, expenseId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const x = (await db.query("SELECT expense_date, category, amount_cents, method, deleted_at, left_out_at, ledger_account_id FROM expenses WHERE id = $1 AND business_id = $2", [expenseId, businessId])).rows[0];
  const { entityType } = await ledgerSettings(db, businessId);
  let want = x && !x.deleted_at && !x.left_out_at && Number(x.amount_cents) > 0 ? postExpense(x.expense_date, x.category as ExpenseCategory, Number(x.amount_cents), x.method as ExpenseMethod, entityType) : null;
  // Sorted from a bank or card line: paid from that account.
  if (want && x.ledger_account_id) want = { ...want, lines: want.lines.map((l) => (l.credit > 0 ? { ...l, account: x.ledger_account_id } : l)) };
  await syncSource(db, crypto, businessId, "expense", expenseId, want, userId);
}

/**
 * Makes the books hold exactly `want` for one thing recorded (or nothing, when null): leaves a matching entry
 * alone, otherwise reverses the current one and posts the new one.
 */
export async function syncSource(db: Q, crypto: FieldCrypto | null, businessId: string, source: string, sourceId: string, want: JournalEntry | null, userId?: string | null): Promise<void> {
  const dates: string[] = [];
  const current = (
    await db.query<{ id: string }>("SELECT id FROM journal_entries WHERE business_id = $1 AND source = $2 AND source_id = $3 AND reversed_by IS NULL", [businessId, source, sourceId])
  ).rows[0];
  if (current) {
    if (want && (await sameEntry(db, current.id, want))) return;
    dates.push((await insertReversal(db, businessId, current.id, userId)).date);
  }
  if (want) {
    await insertEntry(db, crypto, businessId, want, { source, sourceId, userId });
    dates.push(want.date);
  }
  if (dates.length && source !== OPENING_CLEAR) await syncOpenings(db, businessId, dates.sort()[0]);
}

/**
 * Brings the books in line with one sale and its refunds (run in the same transaction as the change): the sale
 * on its sale date, each refund on its refund date ("sale_refund", id "<sale id>:<refund id>"). A refund that was
 * undone, or a sale that was removed, is reversed. Running it again changes nothing.
 */
export async function syncSale(db: Q, crypto: FieldCrypto, businessId: string, saleId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const s = (await db.query("SELECT sale_date, tax_cents, tip_cents, total_cents, order_discount_cents FROM sales WHERE id = $1 AND business_id = $2 AND left_out_at IS NULL", [saleId, businessId])).rows[0];
  // A sale left out (it's in the business's other books) has no entries here.
  const refundsNow = new Map<string, JournalEntry>();
  let saleEntry: JournalEntry | null = null;
  if (s) {
    const lines = (await db.query("SELECT kind, unit_cents, quantity, discount_cents, taxable FROM sale_lines WHERE sale_id = $1 ORDER BY position", [saleId])).rows.map(
      (l): SaleLineFact => ({ kind: l.kind, name: "", unitCents: l.unit_cents, quantity: l.quantity, discountCents: l.discount_cents, taxable: l.taxable }),
    );
    const parts = saleParts({ id: saleId, date: s.sale_date, taxCents: s.tax_cents, tipCents: s.tip_cents, totalCents: s.total_cents, orderDiscountCents: s.order_discount_cents, lines });
    // A card to charge later isn't money in yet: the sale leaves it as money the client owes.
    const payments = (await db.query("SELECT method, amount_cents FROM sale_payments WHERE sale_id = $1 AND method <> 'later'", [saleId])).rows.map((p) => ({ method: ledgerMethod(p.method), cents: Number(p.amount_cents) }));
    if (s.total_cents > 0 || payments.length) saleEntry = postSaleParts(s.sale_date, parts, s.total_cents, payments);
    for (const r of (await db.query("SELECT id, method, amount_cents, refund_date FROM sale_refunds WHERE sale_id = $1", [saleId])).rows) {
      const rp = refundParts(parts, s.total_cents, r.amount_cents);
      refundsNow.set(`${saleId}:${r.id}`, postRefundParts(r.refund_date, parts, rp, ledgerMethod(r.method), s.total_cents));
      // Cash basis counted the gift certificates as income the day they were sold: their share comes off income.
      const giftBack = postGiftRefundCash(r.refund_date, parts, s.total_cents, rp);
      if (giftBack) refundsNow.set(`${saleId}:${r.id}:gift`, giftBack);
    }
  }
  await syncSource(db, crypto, businessId, "sale", saleId, saleEntry, userId);
  // The card to charge later, once paid (or written off).
  for (const l of (await db.query("SELECT id, status, amount_cents, fee_cents, paid_method, paid_date, written_off_on FROM later_charges WHERE sale_id = $1", [saleId])).rows) {
    const want = !s
      ? null
      : l.status === "paid"
        ? postLaterPaid(l.paid_date, Number(l.amount_cents), Number(l.fee_cents), ledgerMethod(l.paid_method))
        : l.status === "written_off"
          ? postLaterWrittenOff(l.written_off_on, Number(l.amount_cents))
          : null;
    await syncSource(db, crypto, businessId, "later_charge", l.id, want, userId);
  }
  const posted = (
    await db.query<{ source_id: string }>("SELECT source_id FROM journal_entries WHERE business_id = $1 AND source = 'sale_refund' AND source_id LIKE $2 AND reversed_by IS NULL", [businessId, `${saleId}:%`])
  ).rows.map((r) => r.source_id);
  for (const id of new Set([...posted, ...refundsNow.keys()])) await syncSource(db, crypto, businessId, "sale_refund", id, refundsNow.get(id) ?? null, userId);
  // Gift certificates and packages sold or used on this sale.
  for (const r of (
    await db.query<{ id: string }>("SELECT id FROM gift_certificates WHERE sale_id = $1 UNION SELECT gift_id FROM gift_redemptions WHERE sale_id = $1", [saleId])
  ).rows) await syncGift(db, crypto, businessId, r.id, userId);
  for (const r of (
    await db.query<{ id: string }>("SELECT id FROM client_packages WHERE sale_id = $1 UNION SELECT client_package_id FROM package_redemptions WHERE sale_id = $1", [saleId])
  ).rows) await syncPackage(db, crypto, businessId, r.id, userId);
}

/** Keeps a set of entries for one thing (ids "<prefix>:<key>") exactly as wanted: new ones posted, changed ones reposted, gone ones reversed. */
export async function syncSet(db: Q, crypto: FieldCrypto | null, businessId: string, source: string, prefix: string, want: Map<string, JournalEntry>, userId?: string | null): Promise<void> {
  const posted = (
    await db.query<{ source_id: string }>("SELECT source_id FROM journal_entries WHERE business_id = $1 AND source = $2 AND source_id LIKE $3 AND reversed_by IS NULL", [businessId, source, `${prefix}:%`])
  ).rows.map((r) => r.source_id);
  const wanted = new Map([...want].map(([k, e]) => [`${prefix}:${k}`, e]));
  for (const id of new Set([...posted, ...wanted.keys()])) await syncSource(db, crypto, businessId, source, id, wanted.get(id) ?? null, userId);
}

/** Business's own today, for gift certificates counted as income once they expire. */
async function businessToday(db: Q, businessId: string): Promise<string> {
  return (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS d FROM businesses WHERE id = $1", [businessId])).rows[0]?.d ?? new Date().toISOString().slice(0, 10);
}

/** Brings the books in line with one gift certificate (removed: its entries are reversed). */
export async function syncGift(db: Q, crypto: FieldCrypto, businessId: string, giftId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const g = (
    await db.query("SELECT created_date, expires_on, initial_cents, voided_date, void_refund_cents, void_method, voided_by_order_refund, opening FROM gift_certificates WHERE id = $1 AND business_id = $2", [giftId, businessId])
  ).rows[0];
  let want = new Map<string, JournalEntry>();
  if (g) {
    const uses = (await db.query("SELECT id, redeemed_date, amount_cents FROM gift_redemptions WHERE gift_id = $1", [giftId])).rows.map((u) => ({ id: u.id as string, date: u.redeemed_date as string, cents: Number(u.amount_cents) }));
    want = giftEntries(
      {
        createdDate: g.created_date, expiresOn: g.expires_on ?? null, initialCents: Number(g.initial_cents), voidedDate: g.voided_date ?? null, voidRefundCents: Number(g.void_refund_cents ?? 0),
        voidMethod: g.void_method ? ledgerMethod(g.void_method) : null, voidedByOrderRefund: !!g.voided_by_order_refund, opening: !!g.opening,
      },
      uses,
      await businessToday(db, businessId),
    );
  }
  await syncSet(db, crypto, businessId, "gift", giftId, want, userId);
}

/** Brings the books in line with one package (refunds, corrections, kept when closed). */
export async function syncPackage(db: Q, crypto: FieldCrypto, businessId: string, packageId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const p = (await db.query("SELECT created_date, price_cents, source, closed_date, kept_cents FROM client_packages WHERE id = $1 AND business_id = $2", [packageId, businessId])).rows[0];
  let want = new Map<string, JournalEntry>();
  if (p) {
    const corrections = (
      await db.query("SELECT id, corrected_date, value_left_after - value_left_before AS delta FROM package_corrections WHERE client_package_id = $1", [packageId])
    ).rows.map((c) => ({ id: c.id as string, date: c.corrected_date as string, deltaCents: Number(c.delta) }));
    const refunds = (await db.query("SELECT id, refund_date, amount_cents, method FROM package_refunds WHERE client_package_id = $1", [packageId])).rows.map((r) => ({
      id: r.id as string, date: r.refund_date as string, cents: Number(r.amount_cents), method: ledgerMethod(r.method),
    }));
    want = packageEntries({ createdDate: p.created_date, priceCents: Number(p.price_cents), opening: p.source === "opening", closedDate: p.closed_date ?? null, keptCents: Number(p.kept_cents) }, corrections, refunds);
  }
  await syncSet(db, crypto, businessId, "package", packageId, want, userId);
}

/** Brings the books in line with one invoice and its payments (drafts post nothing; removed payments are reversed). */
export async function syncInvoice(db: Q, crypto: FieldCrypto, businessId: string, invoiceId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const i = (
    await db.query(
      `SELECT number, invoice_date, voided_date, subtotal_cents, tax_cents, total_cents, opening,
              COALESCE((SELECT SUM(amount_cents) FROM invoice_lines l WHERE l.invoice_id = i.id AND l.visit_outcome_id IS NOT NULL), 0)::bigint AS fee_cents
         FROM invoices i WHERE id = $1 AND business_id = $2`,
      [invoiceId, businessId],
    )
  ).rows[0];
  let want = new Map<string, JournalEntry>();
  if (i) {
    const payments = (await db.query("SELECT id, paid_date, amount_cents, fee_cents, method FROM invoice_payments WHERE invoice_id = $1 AND removed_at IS NULL", [invoiceId])).rows.map((p) => ({
      id: p.id as string, date: p.paid_date as string, cents: Number(p.amount_cents), feeCents: Number(p.fee_cents ?? 0), method: ledgerMethod(p.method),
    }));
    want = invoiceEntries(
      {
        number: i.number ?? null, invoiceDate: i.invoice_date, voidedDate: i.voided_date ?? null, subtotalCents: Number(i.subtotal_cents), taxCents: Number(i.tax_cents), totalCents: Number(i.total_cents),
        feeCents: Math.min(Number(i.fee_cents), Number(i.subtotal_cents)), opening: !!i.opening,
      },
      payments,
    );
  }
  await syncSet(db, crypto, businessId, "invoice", invoiceId, want, userId);
}

/** Brings the books in line with one answer from an insurance company on a claim (removed: its entry is reversed). */
export async function syncClaimAnswer(db: Q, businessId: string, answerId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const a = (await db.query("SELECT answer_date, paid_cents FROM claim_answers WHERE id = $1 AND business_id = $2 AND removed_at IS NULL", [answerId, businessId])).rows[0];
  await syncSource(db, null, businessId, "claim", answerId, a ? claimPaymentEntry(a.answer_date, Number(a.paid_cents)) : null, userId);
}

/** Brings the books in line with a software company's subscriptions read from its Stripe account (after each read). */
export async function syncSoftwareBooks(db: Q, businessId: string): Promise<void> {
  await ensureChart(db, businessId);
  const want = new Map<string, JournalEntry>();
  const invoices = (
    await db.query("SELECT stripe_id, paid_on::text, period_start::text, period_end::text, subtotal_cents, tax_cents FROM software_invoices WHERE business_id = $1 AND status = 'paid' AND paid_on IS NOT NULL", [businessId])
  ).rows;
  for (const i of invoices) {
    for (const [k, e] of softwareInvoiceEntries({ paidOn: i.paid_on, periodStart: i.period_start, periodEnd: i.period_end, subtotalCents: Number(i.subtotal_cents), taxCents: Number(i.tax_cents) })) want.set(`inv:${i.stripe_id}:${k}`, e);
  }
  for (const b of (await db.query("SELECT stripe_id, kind, on_date::text AS d, cents FROM software_balance WHERE business_id = $1", [businessId])).rows) {
    const e = softwareBalanceEntry(b.kind, b.d, Number(b.cents));
    if (e) want.set(`${b.kind}:${b.stripe_id}`, e);
  }
  await syncSet(db, null, businessId, "software", businessId, want);
}

/**
 * Gift certificates that expired since the books last looked (accrual basis counts what's unused as income the
 * day after they expire). Run by the background jobs; returns how many were brought up to date.
 */
export async function syncExpiredGifts(db: Db, crypto: FieldCrypto, limit = 200): Promise<number> {
  const due = (
    await db.query<{ id: string; business_id: string }>(
      `SELECT g.id, g.business_id FROM gift_certificates g JOIN businesses b ON b.id = g.business_id
        WHERE b.closed_at IS NULL AND g.expires_on IS NOT NULL AND g.expires_on < to_char(now() AT TIME ZONE b.timezone, 'YYYY-MM-DD')
          AND (g.voided_date IS NULL OR g.voided_date > g.expires_on)
          AND g.initial_cents <> COALESCE((SELECT SUM(r.amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id AND r.redeemed_date <= g.expires_on), 0)
          AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.business_id = g.business_id AND e.source = 'gift' AND e.source_id = g.id::text || ':accrual:count')
          AND NOT EXISTS (SELECT 1 FROM ledger_settings s WHERE s.business_id = g.business_id AND s.closed_through >= g.expires_on)
        LIMIT $1`,
      [limit],
    )
  ).rows;
  let n = 0;
  for (const g of due) {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await syncGift(c, crypto, g.business_id, g.id);
      await c.query("COMMIT");
      n++;
    } catch {
      await c.query("ROLLBACK").catch(() => {});
    } finally {
      c.release();
    }
  }
  return n;
}

async function sameEntry(db: Q, entryId: string, want: JournalEntry): Promise<boolean> {
  const e = (await db.query("SELECT entry_date FROM journal_entries WHERE id = $1", [entryId])).rows[0];
  if (e?.entry_date !== want.date) return false;
  const have = (await db.query("SELECT a.id, a.key, l.debit_cents, l.credit_cents FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1", [entryId])).rows;
  // Lines name an account by key or by id: compare by id when the wanted line uses one.
  const ids = new Set(want.lines.map((l) => l.account));
  const norm = (rows: Array<{ k: string; d: number; c: number }>) => rows.map((r) => `${r.k}:${r.d}:${r.c}`).sort().join("|");
  return norm(have.map((r) => ({ k: ids.has(r.id) ? r.id : r.key, d: Number(r.debit_cents), c: Number(r.credit_cents) }))) === norm(want.lines.map((l) => ({ k: l.account, d: l.debit, c: l.credit })));
}

/**
 * Puts everything a business has recorded into its books (sales and refunds, expenses, gift certificates,
 * packages, account credit, invoices, software subscriptions). Each thing in its own transaction; safe to run
 * again (what's already right is left alone). Things dated in closed books are skipped. Returns how many failed.
 */
export async function syncBusinessBooks(db: Db, crypto: FieldCrypto, businessId: string): Promise<number> {
  await ensureChart(db, businessId);
  const ids = async (sql: string) => (await db.query<{ id: string }>(sql, [businessId])).rows.map((r) => r.id);
  const jobs: Array<[(c: Q, id: string) => Promise<void>, string[]]> = [
    [(c, id) => syncSale(c, crypto, businessId, id), await ids("SELECT id FROM sales WHERE business_id = $1 ORDER BY sale_date")],
    [(c, id) => syncExpense(c, crypto, businessId, id), await ids("SELECT id FROM expenses WHERE business_id = $1 AND deleted_at IS NULL")],
    [(c, id) => syncGift(c, crypto, businessId, id), await ids("SELECT id FROM gift_certificates WHERE business_id = $1")],
    [(c, id) => syncPackage(c, crypto, businessId, id), await ids("SELECT id FROM client_packages WHERE business_id = $1")],
    [(c, id) => syncCredit(c, businessId, id), await ids("SELECT id FROM client_credit_entries WHERE business_id = $1")],
    [(c, id) => syncInvoice(c, crypto, businessId, id), await ids("SELECT id FROM invoices WHERE business_id = $1 AND number IS NOT NULL")],
    [(c, id) => syncOwnerMoney(c, crypto, businessId, id), await ids("SELECT id FROM owner_money WHERE business_id = $1")],
    [(c, id) => syncBill(c, crypto, businessId, id), await ids("SELECT id FROM bills WHERE business_id = $1")],
    [(c, id) => syncAsset(c, crypto, businessId, id), await ids("SELECT id FROM fixed_assets WHERE business_id = $1")],
    [(c, id) => syncLoan(c, crypto, businessId, id), await ids("SELECT id FROM loans WHERE business_id = $1")],
    [(c, id) => syncClaimAnswer(c, businessId, id), await ids("SELECT id FROM claim_answers WHERE business_id = $1 AND removed_at IS NULL AND paid_cents <> 0")],
    [(c) => syncYearClose(c, businessId), [businessId]],
    [(c) => syncSoftwareBooks(c, businessId), (await db.query("SELECT 1 FROM software_invoices WHERE business_id = $1 UNION SELECT 1 FROM software_balance WHERE business_id = $1 LIMIT 1", [businessId])).rowCount ? [businessId] : []],
  ];
  let failed = 0;
  for (const [run, list] of jobs) {
    for (const id of list) {
      const c = await db.connect();
      try {
        await c.query("BEGIN");
        await run(c, id);
        await c.query("COMMIT");
      } catch {
        await c.query("ROLLBACK").catch(() => {});
        failed++;
      } finally {
        c.release();
      }
    }
  }
  return failed;
}

/** The background job: brings one business at a time whose books haven't been filled in yet up to date. */
export async function backfillDueBusinesses(db: Db, crypto: FieldCrypto, limit = 1): Promise<{ done: number; failed: number }> {
  const due = (
    await db.query<{ id: string }>(
      `SELECT b.id FROM businesses b LEFT JOIN ledger_settings s ON s.business_id = b.id
        WHERE b.closed_at IS NULL AND s.backfilled_at IS NULL ORDER BY b.created_at LIMIT $1`,
      [limit],
    )
  ).rows;
  let failed = 0;
  for (const b of due) {
    failed += await syncBusinessBooks(db, crypto, b.id).catch(() => 1);
    await db.query("UPDATE ledger_settings SET backfilled_at = now() WHERE business_id = $1", [b.id]);
  }
  return { done: due.length, failed };
}

/** Income, expenses, sales tax and tips in the books for a period and basis, to compare with the reports. */
export async function booksTotals(db: Q, businessId: string, from: string, to: string, basis: "cash" | "accrual"): Promise<{ income: number; expenses: number; tax: number; tips: number }> {
  const rows = (
    await db.query<{ type: string; key: string | null; d: string; c: string }>(
      `SELECT a.type, a.key, COALESCE(SUM(l.debit_cents), 0)::bigint AS d, COALESCE(SUM(l.credit_cents), 0)::bigint AS c
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
         LEFT JOIN journal_entries o ON e.source = 'reversal' AND o.id::text = e.source_id
        WHERE e.business_id = $1 AND e.entry_date BETWEEN $2 AND $3 AND e.basis IN ('both', $4)
          -- Opening balances (and what they replace) aren't money earned, spent or collected in the period.
          AND COALESCE(o.source, e.source) NOT IN ('opening', 'qb_opening', '${OPENING_CLEAR}')
        GROUP BY a.type, a.key`,
      [businessId, from, to, basis],
    )
  ).rows;
  const net = (r: { d: string; c: string }) => Number(r.c) - Number(r.d);
  return {
    income: rows.filter((r) => r.type === "income" || r.type === "other_income").reduce((t, r) => t + net(r), 0),
    expenses: rows.filter((r) => r.type === "expense" || r.type === "other_expense").reduce((t, r) => t - net(r), 0),
    tax: rows.filter((r) => r.key === "sales_tax").reduce((t, r) => t + net(r), 0),
    tips: rows.filter((r) => r.key === "tips_owed").reduce((t, r) => t + net(r), 0),
  };
}

// ---- Part 2: owners, owner money, the partnership year-end close, balance sheet, tax lines --------------

export interface BusinessOwner {
  idx: number;
  name: string;
  shareBps: number;
}

/** The business's owners (partners or shareholders) with their shares; names are decrypted. */
export async function businessOwners(db: Q, crypto: FieldCrypto, businessId: string): Promise<BusinessOwner[]> {
  return (await db.query("SELECT idx, name_enc, share_bps FROM business_owners WHERE business_id = $1 ORDER BY idx", [businessId])).rows.map((r) => ({
    idx: r.idx,
    name: crypto.decrypt(r.name_enc),
    shareBps: r.share_bps,
  }));
}

/** Puts one owner money record in the books (removed: its entry is reversed). Run in the same transaction. */
export async function syncOwnerMoney(db: Q, crypto: FieldCrypto, businessId: string, id: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const m = (await db.query("SELECT owner_idx, kind, money_date, amount_cents, account_id FROM owner_money WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [id, businessId])).rows[0];
  const { entityType } = await ledgerSettings(db, businessId);
  const want = m ? ownerMoneyEntry(entityType, { date: m.money_date, kind: m.kind, cents: Number(m.amount_cents), owner: m.owner_idx, moneyAccount: m.account_id }) : null;
  await syncSource(db, crypto, businessId, "owner_money", id, want, userId);
}

/**
 * Partnerships: each finished year's profit moves into the partners' capital by share, and draws close into
 * capital, on both bases (dated December 31). Kept in step like everything else: a change to an earlier year
 * reposts its close. Nothing is posted until the partners and their shares are set in Books settings.
 */
export async function syncYearClose(db: Q, businessId: string, userId?: string | null): Promise<void> {
  const { entityType } = await ledgerSettings(db, businessId);
  const want = new Map<string, JournalEntry>();
  const shares = (await db.query<{ share_bps: number }>("SELECT share_bps FROM business_owners WHERE business_id = $1 ORDER BY idx", [businessId])).rows.map((r) => r.share_bps);
  if (entityType === "partnership" && shares.length) {
    await ensureChart(db, businessId, shares.map((_, i) => `Partner ${i + 1}`));
    const thisYear = Number((await businessToday(db, businessId)).slice(0, 4));
    const first = (await db.query<{ y: string | null }>("SELECT min(entry_date) AS y FROM journal_entries WHERE business_id = $1 AND source <> 'year_close'", [businessId])).rows[0]?.y;
    for (let year = first ? Number(first.slice(0, 4)) : thisYear; year < thisYear; year++) {
      for (const basis of ["cash", "accrual"] as const) {
        const rows = (
          await db.query<{ type: string; key: string | null; n: string }>(
            `SELECT a.type, a.key, SUM(l.credit_cents - l.debit_cents)::bigint AS n
               FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN ledger_accounts a ON a.id = l.account_id
              WHERE e.business_id = $1 AND e.entry_date BETWEEN $2 AND $3 AND e.basis IN ('both', $4) AND e.source <> 'year_close'
              GROUP BY a.type, a.key`,
            [businessId, `${year}-01-01`, `${year}-12-31`, basis],
          )
        ).rows;
        const profit = rows.filter((r) => ["income", "other_income", "expense", "other_expense"].includes(r.type)).reduce((t, r) => t + Number(r.n), 0);
        const draws = shares.map((_, i) => -Number(rows.find((r) => r.key === `draws_${i}`)?.n ?? 0));
        const e = partnershipCloseEntry(year, basis, profit, shares, draws);
        if (e) want.set(`${year}:${basis}`, e);
      }
    }
  }
  await syncSet(db, null, businessId, "year_close", businessId, want, userId);
}

/** Each account's debits less credits through a date, for one basis. */
async function netsThrough(db: Q, businessId: string, through: string, basis: "cash" | "accrual", from?: string) {
  return (
    await db.query<{ id: string; code: string; name: string; type: AccountType; contra: boolean; key: string | null; tax_line: string | null; d: string; c: string }>(
      `SELECT a.id, a.code, a.name, a.type, a.contra, a.key, a.tax_line, COALESCE(SUM(l.debit_cents), 0)::bigint AS d, COALESCE(SUM(l.credit_cents), 0)::bigint AS c
         FROM ledger_accounts a
         JOIN journal_lines l ON l.account_id = a.id
         JOIN journal_entries e ON e.id = l.entry_id
        WHERE a.business_id = $1 AND e.entry_date <= $2 AND e.entry_date >= $4 AND e.basis IN ('both', $3)
        GROUP BY a.id ORDER BY a.code`,
      [businessId, through, basis, from ?? "0000-01-01"],
    )
  ).rows;
}

const PL_TYPES = ["income", "other_income", "expense", "other_expense"];

/** The balance sheet on a date: this year's profit on its own line, earlier years' added to Retained earnings. */
export async function balanceSheetOn(db: Q, businessId: string, date: string, basis: "cash" | "accrual"): Promise<BalanceSheet> {
  const rows = await netsThrough(db, businessId, date, basis);
  const yearStart = `${date.slice(0, 4)}-01-01`;
  const thisYear = await netsThrough(db, businessId, date, basis, yearStart);
  const profit = (list: typeof rows) => list.filter((r) => PL_TYPES.includes(r.type)).reduce((t, r) => t + Number(r.c) - Number(r.d), 0);
  const thisYearProfit = profit(thisYear);
  const earlier = profit(rows) - thisYearProfit;
  return balanceSheet(
    rows.filter((r) => !PL_TYPES.includes(r.type)).map((r) => ({ code: r.code, name: r.name, type: r.type, key: r.key, netCents: Number(r.d) - Number(r.c) })),
    earlier,
    thisYearProfit,
  );
}

/** Profit and loss by tax line for the business's return, for a period and basis. */
export async function taxLinesFor(db: Q, businessId: string, from: string, to: string, basis: "cash" | "accrual") {
  const { entityType } = await ledgerSettings(db, businessId);
  const form = taxFormFor(entityType);
  const rows = await netsThrough(db, businessId, to, basis, from);
  return {
    form,
    ...taxLineReport(
      form,
      rows.map((r) => ({ code: r.code, name: r.name, type: r.type, contra: r.contra, taxLine: r.tax_line ?? defaultTaxLine(form, r), debitCents: Number(r.d), creditCents: Number(r.c) })),
    ),
  };
}

// ---- Part 4: bills -------------------------------------------------------------------------------

/**
 * Brings the books in line with one bill and its payments (source "bill", ids "<bill id>:<key>"): accrual counts
 * the bill on its date as owed, cash counts each payment as the expense. A removed bill or payment is reversed.
 */
export async function syncBill(db: Q, crypto: FieldCrypto | null, businessId: string, billId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const b = (await db.query("SELECT bill_date, opening_date, deleted_at FROM bills WHERE id = $1 AND business_id = $2", [billId, businessId])).rows[0];
  let want = new Map<string, JournalEntry>();
  if (b && !b.deleted_at) {
    const lines = (await db.query("SELECT category, amount_cents FROM bill_lines WHERE bill_id = $1 ORDER BY position", [billId])).rows.map((l) => ({ category: l.category, cents: Number(l.amount_cents) }));
    const pays = (await db.query("SELECT id, pay_date, amount_cents, account_id FROM bill_payments WHERE bill_id = $1 AND deleted_at IS NULL", [billId])).rows.map((p) => ({ id: p.id, date: p.pay_date, cents: Number(p.amount_cents), account: p.account_id }));
    want = billEntries({ date: b.bill_date, lines, opening: b.opening_date }, pays);
  }
  await syncSet(db, crypto, businessId, "bill", billId, want, userId);
}
