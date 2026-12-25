// Replace QuickBooks, part 3 (owner's answers 2026-12-16): bank and card lines, matching them to the books,
// sorting the rest (with rules), reconciling, and Stripe payouts read from the business's own Stripe account.
// Descriptions are encrypted; audits carry ids and counts only.
import { EXPENSE_CATEGORY_IDS, actionFits, autoMatch, differenceHints, findTransfers, lineKeys, ruleFor, type BankRule, type BookLine, type DifferenceHint, type JournalEntry, type SortAction, type StatementLine, type TransferLine } from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { addLoanPayment, removeLoanPayment } from "./assets.js";
import { addBillPayment, removeBillPayment } from "./bills.js";
import { assertOpen, ensureChart, ledgerSettings, syncExpense, syncOpenings, syncOwnerMoney, syncSource } from "./ledger.js";
import { localDate } from "./software-sync.js";
import { StripeError, type StripeApi } from "./stripe.js";

type Q = { query: Db["query"] };

/** Accounts that can have a statement: bank, savings, cash, cards, loans (assets and liabilities, not contra). */
export async function bankAccount(db: Q, businessId: string, accountId: string): Promise<{ id: string; code: string; name: string; type: "asset" | "liability"; key: string | null }> {
  const a = (await db.query("SELECT id, code, name, type, key, contra FROM ledger_accounts WHERE id = $1 AND business_id = $2", [accountId, businessId])).rows[0];
  if (!a || !["asset", "liability"].includes(a.type) || a.contra) throw new HttpError(400, "Choose a bank or card account.");
  if (["card_clearing", "receivable"].includes(a.key ?? "")) throw new HttpError(400, "Choose a bank or card account.");
  return a;
}

/** The newest reconciled date on an account (lines on or before it are locked). */
export async function reconciledThrough(db: Q, accountId: string): Promise<string | null> {
  return (await db.query("SELECT max(statement_date) AS d FROM bank_reconciliations WHERE account_id = $1 AND undone_at IS NULL", [accountId])).rows[0]?.d ?? null;
}

/** Each line's entry in the books now (a matched entry that was redone follows its replacement; a sorted line follows what it made). */
const CURRENT_ENTRY_SQL = `
  CASE
    WHEN bl.status = 'matched' THEN COALESCE(
      (SELECT e.id FROM journal_entries e WHERE e.id = bl.entry_id AND e.reversed_by IS NULL),
      (SELECT n.id FROM journal_entries o JOIN journal_entries n ON n.business_id = o.business_id AND n.source = o.source AND n.source_id = o.source_id AND n.basis = o.basis AND n.reversed_by IS NULL
        WHERE o.id = bl.entry_id AND o.source_id IS NOT NULL ORDER BY n.created_at DESC LIMIT 1))
    WHEN bl.sort_kind = 'expense' THEN (SELECT e.id FROM journal_entries e WHERE e.business_id = bl.business_id AND e.source = 'expense' AND e.source_id = bl.expense_id::text AND e.reversed_by IS NULL LIMIT 1)
    WHEN bl.sort_kind = 'owner' THEN (SELECT e.id FROM journal_entries e WHERE e.business_id = bl.business_id AND e.source = 'owner_money' AND e.source_id = bl.owner_money_id::text AND e.reversed_by IS NULL LIMIT 1)
    WHEN bl.sort_kind = 'bill' THEN (SELECT e.id FROM bill_payments bp JOIN journal_entries e ON e.business_id = bl.business_id AND e.source = 'bill' AND e.source_id = bp.bill_id::text || ':cash:pay:' || bp.id::text AND e.reversed_by IS NULL
      WHERE bp.id = bl.bill_payment_id AND bp.deleted_at IS NULL LIMIT 1)
    WHEN bl.sort_kind = 'loan' THEN (SELECT e.id FROM loan_payments lp JOIN journal_entries e ON e.business_id = bl.business_id AND e.source = 'loan' AND e.source_id = lp.loan_id::text || ':pay:' || lp.id::text AND e.reversed_by IS NULL
      WHERE lp.id = bl.loan_payment_id AND lp.deleted_at IS NULL LIMIT 1)
    WHEN bl.sort_kind IN ('income', 'transfer', 'card_deposit') THEN (SELECT e.id FROM journal_entries e WHERE e.business_id = bl.business_id AND e.source = 'bank_line' AND e.source_id = bl.id::text AND e.reversed_by IS NULL LIMIT 1)
  END`;

/** The line's sale or expense was left out of the books here (it's in the business's other books). */
const LEFT_OUT_SQL = `(
  EXISTS (SELECT 1 FROM expenses x WHERE x.id = bl.expense_id AND x.left_out_at IS NOT NULL AND x.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM journal_entries e JOIN expenses x ON e.source = 'expense' AND x.id::text = e.source_id WHERE e.id = bl.entry_id AND x.left_out_at IS NOT NULL AND x.deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM journal_entries e JOIN sales s ON e.source IN ('sale', 'sale_refund') AND s.id::text = split_part(e.source_id, ':', 1) WHERE e.id = bl.entry_id AND s.left_out_at IS NOT NULL))`;

/**
 * Keeps lines in step with the books: a matched entry that was redone (a sale changed) follows the new one; a line
 * whose entry or expense is gone (deleted elsewhere) is open again, unless it's reconciled.
 */
export async function refreshLines(db: Q, accountId: string): Promise<void> {
  const rows = (
    await db.query<{ id: string; status: string; entry_id: string | null; cur: string | null; reconciliation_id: string | null; left_out: boolean }>(
      `SELECT bl.id, bl.status, bl.entry_id, bl.reconciliation_id, ${LEFT_OUT_SQL} AS left_out, ${CURRENT_ENTRY_SQL} AS cur FROM bank_lines bl WHERE bl.account_id = $1 AND bl.status IN ('matched', 'sorted')`,
      [accountId],
    )
  ).rows;
  let moved = false;
  for (const r of rows) {
    // Its sale or expense is in the business's other books: the line is done, and opening it again would let a rule enter it twice.
    if (!r.cur && r.left_out) continue;
    moved ||= r.status === "matched" && r.cur !== r.entry_id && (!!r.cur || !r.reconciliation_id);
    if (r.cur && r.status === "matched" && r.cur !== r.entry_id) await db.query("UPDATE bank_lines SET entry_id = $2 WHERE id = $1", [r.id, r.cur]);
    else if (!r.cur && !r.reconciliation_id) {
      await db.query("UPDATE bank_lines SET status = 'open', entry_id = NULL, sort_kind = NULL, expense_id = NULL, owner_money_id = NULL, bill_payment_id = NULL, loan_payment_id = NULL, rule_id = NULL, how = NULL WHERE id = $1", [r.id]);
    }
  }
  if (moved) await syncOpenings(db, (await db.query("SELECT business_id FROM ledger_accounts WHERE id = $1", [accountId])).rows[0].business_id);
}

/** Entries on the account that no line points to yet: what a line can match. Cash-basis view (money moving). */
export async function bookCandidates(db: Q, businessId: string, accountId: string, from?: string, to?: string): Promise<Array<BookLine & { source: string }>> {
  return (
    await db.query<{ id: string; entry_date: string; source: string; net: string }>(
      `WITH linked AS (SELECT ${CURRENT_ENTRY_SQL} AS id FROM bank_lines bl WHERE bl.account_id = $2 AND bl.status IN ('matched', 'sorted'))
       SELECT e.id, e.entry_date, e.source, SUM(l.debit_cents - l.credit_cents)::bigint AS net
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id AND l.account_id = $2
        WHERE e.business_id = $1 AND e.reversed_by IS NULL AND e.source NOT IN ('reversal', 'opening', 'opening_clear', 'qb_opening', 'year_close') AND e.basis IN ('both', 'cash')
          AND ($3::text IS NULL OR e.entry_date >= $3) AND ($4::text IS NULL OR e.entry_date <= $4)
          AND e.id NOT IN (SELECT id FROM linked WHERE id IS NOT NULL)
        GROUP BY e.id, e.entry_date, e.source
       HAVING SUM(l.debit_cents - l.credit_cents) <> 0
        ORDER BY e.entry_date`,
      [businessId, accountId, from ?? null, to ?? null],
    )
  ).rows.map((r) => ({ entryId: r.id, date: r.entry_date, netCents: Number(r.net), source: r.source }));
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * Open lines on an account matched to entries already in the books (same amount, within 10 days). Returns how many.
 * Lines someone undid are left alone. With `entryId`, only that entry is matched (the other side of a transfer).
 */
export async function matchOpenLines(db: Q, businessId: string, accountId: string, entryId: string | null = null): Promise<number> {
  const open = (await db.query<{ id: string; line_date: string; amount_cents: string }>("SELECT id, line_date, amount_cents FROM bank_lines WHERE account_id = $1 AND status = 'open' AND ($2 OR NOT auto_off) ORDER BY line_date, created_at", [accountId, !!entryId])).rows;
  if (!open.length) return 0;
  const books = (await bookCandidates(db, businessId, accountId, addDays(open[0]!.line_date, -15), addDays(open[open.length - 1]!.line_date, 15))).filter((b) => !entryId || b.entryId === entryId);
  const pairs = autoMatch(open.map((l) => ({ date: l.line_date, amountCents: Number(l.amount_cents) })), books);
  for (const [i, e] of pairs) await db.query("UPDATE bank_lines SET status = 'matched', entry_id = $2, how = $3 WHERE id = $1", [open[i]!.id, e, entryId ? "transfer" : "match"]);
  if (pairs.size) await syncOpenings(db, businessId);
  return pairs.size;
}

export async function loadRules(db: Q, crypto: FieldCrypto, businessId: string): Promise<BankRule[]> {
  return (await db.query("SELECT id, text_enc, direction, action FROM bank_rules WHERE business_id = $1 ORDER BY created_at", [businessId])).rows.map((r) => ({
    id: r.id,
    text: crypto.decrypt(r.text_enc),
    direction: r.direction,
    action: r.action as SortAction,
  }));
}

/** Open lines a rule fits are sorted by it (lines in closed books, or that someone undid, are left; a rule just made does those too). Returns how many. */
export async function applyRules(db: Q, crypto: FieldCrypto, businessId: string, accountId: string, userId: string | null, newRuleId: string | null = null): Promise<number> {
  const rules = await loadRules(db, crypto, businessId);
  if (!rules.length) return 0;
  const open = (await db.query("SELECT id, description_enc, amount_cents, auto_off FROM bank_lines WHERE account_id = $1 AND status = 'open'", [accountId])).rows;
  let n = 0;
  for (const l of open) {
    const amountCents = Number(l.amount_cents);
    const rule = ruleFor({ description: crypto.decrypt(l.description_enc), amountCents }, rules);
    if (!rule || !actionFits(rule.action, amountCents) || (l.auto_off && rule.id !== newRuleId)) continue;
    try {
      await db.query("SAVEPOINT rule_line");
      await sortLine(db, crypto, businessId, l.id, rule.action, userId, rule.id);
      await db.query("RELEASE SAVEPOINT rule_line");
      n++;
    } catch {
      // A rule that no longer fits (an account was hidden, the date is in closed books): the line stays open.
      await db.query("ROLLBACK TO SAVEPOINT rule_line");
    }
  }
  return n;
}

/**
 * Brings statement lines into an account (run in a transaction): lines already brought in are skipped, as are
 * lines before the books start, in closed books, or on or before the last reconciliation. Then lines are matched
 * to the books, and rules sort what's left.
 */
export async function importLines(db: Q, crypto: FieldCrypto, businessId: string, accountId: string, lines: StatementLine[], userId: string | null) {
  await ensureChart(db, businessId);
  await bankAccount(db, businessId, accountId);
  const { booksStart, closedThrough } = await ledgerSettings(db, businessId);
  const locked = await reconciledThrough(db, accountId);
  const keys = lineKeys(lines);
  const imp = (await db.query<{ id: string }>("INSERT INTO bank_imports (business_id, account_id, created_by) VALUES ($1, $2, $3) RETURNING id", [businessId, accountId, userId])).rows[0]!.id;
  let added = 0;
  let duplicates = 0;
  let before = 0;
  for (const [i, l] of lines.entries()) {
    if ((booksStart && l.date < booksStart) || (closedThrough && l.date <= closedThrough) || (locked && l.date <= locked)) {
      before++;
      continue;
    }
    const r = await db.query(
      `INSERT INTO bank_lines (business_id, account_id, import_id, line_date, amount_cents, description_enc, line_key) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (account_id, line_key) DO NOTHING RETURNING id`,
      [businessId, accountId, imp, l.date, l.amountCents, crypto.encrypt(l.description.slice(0, 300) || "(no description)"), crypto.lookup(keys[i]!)],
    );
    if (r.rowCount) added++;
    else duplicates++;
  }
  await db.query("UPDATE bank_imports SET line_count = $2, skipped = $3 WHERE id = $1", [imp, added, duplicates + before]);
  await refreshLines(db, accountId);
  const matched = await matchOpenLines(db, businessId, accountId);
  const sorted = await applyRules(db, crypto, businessId, accountId, userId);
  const transfers = await sortTransfers(db, crypto, businessId, userId);
  return { importId: imp, added, duplicates, before, matched, sorted, transfers };
}

/** Open lines in two of the business's own accounts that look like one transfer (review idea 16). */
export async function openTransfers(db: Q, crypto: FieldCrypto, businessId: string) {
  const rows = (
    await db.query<{ id: string; account_id: string; line_date: string; amount_cents: string; description_enc: string; auto_off: boolean; type: string; key: string | null }>(
      // Only lines whose opposite amount is open in another account, so most descriptions are never opened. Loan
      // payments are split into interest and principal, so the loans account is never a transfer.
      `SELECT bl.id, bl.account_id, bl.line_date, bl.amount_cents, bl.description_enc, bl.auto_off, a.type, a.key
         FROM bank_lines bl JOIN ledger_accounts a ON a.id = bl.account_id
        WHERE bl.business_id = $1 AND bl.status = 'open' AND a.key IS DISTINCT FROM 'loans'
          AND EXISTS (SELECT 1 FROM bank_lines o JOIN ledger_accounts oa ON oa.id = o.account_id
                       WHERE o.business_id = $1 AND o.status = 'open' AND o.account_id <> bl.account_id AND o.amount_cents = -bl.amount_cents AND oa.key IS DISTINCT FROM 'loans')`,
      [businessId],
    )
  ).rows;
  const off = new Set(rows.filter((r) => r.auto_off).map((r) => r.id));
  const lines: TransferLine[] = rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    kind: r.type === "asset" ? "bank" : r.key === "credit_card" ? "card" : "debt",
    date: r.line_date,
    amountCents: Number(r.amount_cents),
    description: crypto.decrypt(r.description_enc),
  }));
  return findTransfers(lines).map((t) => ({ ...t, sure: t.sure && !off.has(t.out.id) && !off.has(t.in.id) }));
}

/** Transfers the descriptions make plain are put in the books, once, on the day the money left. Returns how many. */
async function sortTransfers(db: Q, crypto: FieldCrypto, businessId: string, userId: string | null): Promise<number> {
  let n = 0;
  for (const t of await openTransfers(db, crypto, businessId)) {
    if (!t.sure) continue;
    try {
      await db.query("SAVEPOINT transfer_line");
      await sortLine(db, crypto, businessId, t.out.id, { kind: "transfer", accountId: t.in.accountId }, userId, null, "transfer");
      await db.query("RELEASE SAVEPOINT transfer_line");
      n++;
    } catch {
      // Closed books, for example: both lines stay open.
      await db.query("ROLLBACK TO SAVEPOINT transfer_line");
    }
  }
  return n;
}

interface LineRow {
  how: string | null;
  id: string;
  account_id: string;
  line_date: string;
  amount_cents: string;
  description_enc: string;
  status: string;
  sort_kind: string | null;
  expense_id: string | null;
  owner_money_id: string | null;
  bill_payment_id: string | null;
  loan_payment_id: string | null;
  reconciliation_id: string | null;
}

async function lineFor(db: Q, businessId: string, lineId: string): Promise<LineRow> {
  const l = (await db.query<LineRow>("SELECT * FROM bank_lines WHERE id = $1 AND business_id = $2", [lineId, businessId])).rows[0];
  if (!l) throw new HttpError(404, "not_found");
  if (l.reconciliation_id) throw new HttpError(409, "This line is reconciled. Undo the reconciliation to change it.");
  return l;
}

/** Owner money, an expense, income, a transfer or ignore, for one open line (run in a transaction). */
export async function sortLine(db: Q, crypto: FieldCrypto, businessId: string, lineId: string, action: SortAction, userId: string | null, ruleId: string | null = null, how: "transfer" | "rule" | "hand" = ruleId ? "rule" : "hand"): Promise<void> {
  const l = await lineFor(db, businessId, lineId);
  if (l.status !== "open") throw new HttpError(409, "This line is already sorted or matched.");
  const amount = Number(l.amount_cents);
  if (!actionFits(action, amount)) throw new HttpError(400, action.kind === "card_deposit" ? "A card deposit is money in." : action.kind === "expense" ? "An expense is money out. Choose income or a transfer for money in." : "Income is money in. Choose an expense or a transfer for money out.");
  const acct = await bankAccount(db, businessId, l.account_id);
  if (action.kind !== "ignore") await assertOpen(db, businessId, l.line_date);
  const set = { expenseId: null as string | null, ownerMoneyId: null as string | null, billPaymentId: null as string | null, loanPaymentId: null as string | null };
  if (action.kind === "expense") {
    if (!(EXPENSE_CATEGORY_IDS as string[]).includes(action.category)) throw new HttpError(400, "Choose a category.");
    const method = acct.type === "liability" ? "card" : acct.key === "cash" ? "cash" : "bank";
    set.expenseId = (
      await db.query<{ id: string }>(
        "INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, vendor_enc, created_by, ledger_account_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        [businessId, l.line_date, action.category, -amount, method, l.description_enc ? crypto.encrypt(crypto.decrypt(l.description_enc).slice(0, 200)) : null, userId, l.account_id],
      )
    ).rows[0]!.id;
    await syncExpense(db, crypto, businessId, set.expenseId, userId);
  } else if (action.kind === "income" || action.kind === "transfer") {
    const other = (await db.query("SELECT id, type, contra, key FROM ledger_accounts WHERE id = $1 AND business_id = $2", [action.accountId, businessId])).rows[0];
    const ok =
      other &&
      other.id !== l.account_id &&
      (action.kind === "income" ? ["income", "other_income"].includes(other.type) && !other.contra : ["asset", "liability"].includes(other.type) && !other.contra);
    if (!ok) throw new HttpError(400, action.kind === "income" ? "Choose an income account." : "Choose the other account.");
    const e: JournalEntry = {
      date: l.line_date,
      basis: "both",
      lines: [
        { account: l.account_id, debit: Math.max(amount, 0), credit: Math.max(-amount, 0) },
        { account: other.id, debit: Math.max(-amount, 0), credit: Math.max(amount, 0) },
      ],
    };
    await syncSource(db, crypto, businessId, "bank_line", l.id, e, userId);
  } else if (action.kind === "card_deposit") {
    // A card machine that isn't Stripe: the sales are in the books already, waiting in Card payments on the way.
    if (acct.type !== "asset") throw new HttpError(400, "A card deposit goes into a bank account.");
    if (ruleId && action.feeCents) throw new HttpError(400, "A rule can't take out card fees: they're different each time.");
    const e: JournalEntry = {
      date: l.line_date,
      basis: "both",
      lines: [
        { account: l.account_id, debit: amount, credit: 0 },
        ...(action.feeCents ? [{ account: "payment_fees", debit: action.feeCents, credit: 0 }] : []),
        { account: "card_clearing", debit: 0, credit: amount + action.feeCents },
      ],
    };
    await syncSource(db, crypto, businessId, "bank_line", l.id, e, userId);
  } else if (action.kind === "bill") {
    if (ruleId) throw new HttpError(400, "A rule can't pay bills: each bill is different.");
    set.billPaymentId = await addBillPayment(db, crypto, businessId, action.billId, { date: l.line_date, cents: -amount, accountId: l.account_id }, userId);
  } else if (action.kind === "loan") {
    if (ruleId) throw new HttpError(400, "A rule can't make loan payments: choose the loan each time.");
    set.loanPaymentId = await addLoanPayment(db, crypto, businessId, action.loanId, { date: l.line_date, cents: -amount, accountId: l.account_id, extra: false }, userId);
  } else if (action.kind === "owner") {
    const { entityType } = await ledgerSettings(db, businessId);
    const owners = Number((await db.query("SELECT count(*) FROM business_owners WHERE business_id = $1", [businessId])).rows[0].count);
    if (action.owner < 0 || (action.owner > 0 && action.owner >= (entityType === "partnership" ? Math.max(owners, 2) : owners))) throw new HttpError(400, "Choose the owner.");
    set.ownerMoneyId = (
      await db.query<{ id: string }>(
        "INSERT INTO owner_money (business_id, owner_idx, kind, money_date, amount_cents, account_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
        [businessId, action.owner, amount > 0 ? "in" : "out", l.line_date, Math.abs(amount), l.account_id, userId],
      )
    ).rows[0]!.id;
    await syncOwnerMoney(db, crypto, businessId, set.ownerMoneyId, userId);
  }
  await db.query("UPDATE bank_lines SET status = $2, sort_kind = $3, expense_id = $4, owner_money_id = $5, rule_id = $6, bill_payment_id = $7, loan_payment_id = $8, entry_id = NULL, how = $9, auto_off = false WHERE id = $1", [
    l.id,
    action.kind === "ignore" ? "ignored" : "sorted",
    action.kind,
    set.expenseId,
    set.ownerMoneyId,
    ruleId,
    set.billPaymentId,
    set.loanPaymentId,
    how,
  ]);
  if (action.kind === "transfer") {
    // The other account's own line for the same money is matched to it, so it's never counted twice.
    const entry = (await db.query<{ id: string }>("SELECT id FROM journal_entries WHERE business_id = $1 AND source = 'bank_line' AND source_id = $2 AND reversed_by IS NULL", [businessId, l.id])).rows[0];
    if (entry) await matchOpenLines(db, businessId, action.accountId, entry.id);
  }
}

/** Matches an open line to an entry already in the books (same amount). */
export async function matchLine(db: Q, businessId: string, lineId: string, entryId: string): Promise<void> {
  const l = await lineFor(db, businessId, lineId);
  if (l.status !== "open") throw new HttpError(409, "This line is already sorted or matched.");
  const hit = (await bookCandidates(db, businessId, l.account_id)).find((b) => b.entryId === entryId);
  if (!hit) throw new HttpError(400, "That entry is already matched, or isn't on this account.");
  if (hit.netCents !== Number(l.amount_cents)) throw new HttpError(400, "The amounts don't agree. Choose an entry with the same amount, or sort the line instead.");
  await db.query("UPDATE bank_lines SET status = 'matched', entry_id = $2, how = 'hand', auto_off = false WHERE id = $1", [l.id, entryId]);
  await syncOpenings(db, businessId);
}

/** Back to open: what sorting made is taken away (the expense or owner money removed, the entry reversed). */
export async function undoLine(db: Q, crypto: FieldCrypto, businessId: string, lineId: string, userId: string | null): Promise<void> {
  const l = await lineFor(db, businessId, lineId);
  if (l.status === "open") return;
  if (l.status === "sorted") await assertOpen(db, businessId, l.line_date);
  if (l.sort_kind === "expense" && l.expense_id) {
    await db.query("UPDATE expenses SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [l.expense_id]);
    await syncExpense(db, crypto, businessId, l.expense_id, userId);
  } else if (l.sort_kind === "owner" && l.owner_money_id) {
    await db.query("UPDATE owner_money SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [l.owner_money_id]);
    await syncOwnerMoney(db, crypto, businessId, l.owner_money_id, userId);
  } else if (l.sort_kind === "income" || l.sort_kind === "transfer" || l.sort_kind === "card_deposit") {
    await syncSource(db, crypto, businessId, "bank_line", l.id, null, userId);
  } else if (l.sort_kind === "bill" && l.bill_payment_id) {
    await removeBillPayment(db, crypto, businessId, l.bill_payment_id, userId).catch((e) => {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    });
  } else if (l.sort_kind === "loan" && l.loan_payment_id) {
    await removeLoanPayment(db, crypto, businessId, l.loan_payment_id, userId).catch((e) => {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    });
  }
  await db.query("UPDATE bank_lines SET status = 'open', entry_id = NULL, sort_kind = NULL, expense_id = NULL, owner_money_id = NULL, bill_payment_id = NULL, loan_payment_id = NULL, rule_id = NULL, how = NULL, auto_off = $2 WHERE id = $1", [
    l.id,
    // What the app did by itself isn't done again: it's only suggested from now on.
    l.how !== "hand",
  ]);
  if (l.status === "matched") await syncOpenings(db, businessId);
}

// ---- Reconciling ------------------------------------------------------------------------------

export interface ReconcileView {
  date: string;
  endingCents: number;
  /** Lines up to the date still to match or sort (must be none to reconcile). */
  openCount: number;
  /** Opening balance plus every line up to the date that's in the books. */
  clearedCents: number;
  differenceCents: number;
  /** The account's balance in the books on the date (cash view). */
  booksCents: number;
  /** In the books on or before the date, but not yet on a statement. */
  uncleared: Array<{ entryId: string; date: string; cents: number; source: string }>;
  lineCount: number;
  lastReconciled: string | null;
  /** When the difference isn't zero: what could explain it. */
  hints: Array<DifferenceHint & { description?: string }>;
}

export async function reconcileView(db: Q, crypto: FieldCrypto, businessId: string, accountId: string, date: string, endingCents: number): Promise<ReconcileView> {
  await refreshLines(db, accountId);
  const lastReconciled = await reconciledThrough(db, accountId);
  // With a typed opening balance, bank lines and entries from before it are already in it.
  const start: string =
    (await db.query("SELECT s.opening_date AS d FROM opening_balances o JOIN ledger_settings s ON s.business_id = o.business_id WHERE o.account_id = $1 AND s.opening_date <= $2", [accountId, date])).rows[0]?.d ?? "";
  const counts = (
    await db.query(
      "SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status <> 'open')::int AS done FROM bank_lines WHERE account_id = $1 AND line_date <= $2 AND line_date >= $3",
      [accountId, date, start],
    )
  ).rows[0];
  const linkedRows = (
    await db.query<{ id: string }>(`SELECT DISTINCT cur AS id FROM (SELECT ${CURRENT_ENTRY_SQL} AS cur FROM bank_lines bl WHERE bl.account_id = $1 AND bl.line_date <= $2 AND bl.line_date >= $3 AND bl.status IN ('matched', 'sorted')) x WHERE cur IS NOT NULL`, [accountId, date, start])
  ).rows.map((r) => r.id);
  const net = async (where: string, params: unknown[]) =>
    Number((await db.query(`SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)::bigint AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = $1 AND ${where}`, [accountId, ...params])).rows[0].n);
  const cleared =
    (linkedRows.length ? await net("e.id = ANY($2::uuid[])", [linkedRows]) : 0) +
    (await net("(e.source = 'opening' OR (e.source = 'qb_opening' AND $3 = '')) AND e.reversed_by IS NULL AND e.entry_date <= $2", [date, start]));
  const booksCents = await net("e.business_id = $2 AND e.basis IN ('both', 'cash') AND e.entry_date <= $3", [businessId, date]);
  const uncleared = (await bookCandidates(db, businessId, accountId, start || undefined, date)).map((b) => ({ entryId: b.entryId, date: b.date, cents: b.netCents, source: b.source }));
  let hints: ReconcileView["hints"] = [];
  if (!counts.open && endingCents !== cleared) {
    const lines = (
      await db.query("SELECT id, line_date, amount_cents, description_enc, status FROM bank_lines WHERE account_id = $1 AND line_date <= $2 AND line_date >= $3 AND reconciliation_id IS NULL ORDER BY line_date DESC LIMIT 5000", [accountId, date, start])
    ).rows.map((r) => ({ id: r.id as string, date: r.line_date as string, amountCents: Number(r.amount_cents), description: crypto.decrypt(r.description_enc), ignored: r.status === "ignored" }));
    const byId = new Map(lines.map((l) => [l.id, l.description]));
    hints = differenceHints({ endingCents, clearedCents: cleared, first: !lastReconciled, lines }).map((h) => ("lineId" in h ? { ...h, description: byId.get(h.lineId)! } : h));
  }
  return {
    hints,
    date,
    endingCents,
    openCount: counts.open,
    clearedCents: cleared,
    differenceCents: endingCents - cleared,
    booksCents,
    uncleared,
    lineCount: counts.done,
    lastReconciled,
  };
}

/** Saves a reconciliation when everything up to the date is sorted and the difference is zero; the lines are then locked. */
export async function reconcile(db: Q, crypto: FieldCrypto, businessId: string, accountId: string, date: string, endingCents: number, userId: string | null): Promise<string> {
  const v = await reconcileView(db, crypto, businessId, accountId, date, endingCents);
  if (v.lastReconciled && date <= v.lastReconciled) throw new HttpError(409, `This account is already reconciled through ${v.lastReconciled}. Choose a later statement date.`);
  if (v.openCount) throw new HttpError(409, `${v.openCount} ${v.openCount === 1 ? "line" : "lines"} up to the statement date still need matching or sorting.`);
  if (v.differenceCents !== 0) throw new HttpError(409, "The difference isn't zero yet. Check the ending balance and the lines.");
  const id = (
    await db.query<{ id: string }>(
      "INSERT INTO bank_reconciliations (business_id, account_id, statement_date, ending_cents, cleared_cents, books_cents, uncleared, line_count, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
      [businessId, accountId, date, endingCents, v.clearedCents, v.booksCents, JSON.stringify(v.uncleared), v.lineCount, userId],
    )
  ).rows[0]!.id;
  await db.query("UPDATE bank_lines SET reconciliation_id = $2 WHERE account_id = $1 AND line_date <= $3 AND reconciliation_id IS NULL AND status <> 'open'", [accountId, id, date]);
  return id;
}

/** Undoes the newest reconciliation on an account (owner, bookkeeper): its lines can be changed again. */
export async function undoReconcile(db: Q, businessId: string, reconciliationId: string, userId: string | null): Promise<void> {
  const r = (await db.query("SELECT account_id, statement_date FROM bank_reconciliations WHERE id = $1 AND business_id = $2 AND undone_at IS NULL", [reconciliationId, businessId])).rows[0];
  if (!r) throw new HttpError(404, "not_found");
  if ((await reconciledThrough(db, r.account_id)) !== r.statement_date) throw new HttpError(409, "Undo the newest reconciliation first.");
  await db.query("UPDATE bank_reconciliations SET undone_at = now(), undone_by = $2 WHERE id = $1", [reconciliationId, userId]);
  await db.query("UPDATE bank_lines SET reconciliation_id = NULL WHERE reconciliation_id = $1", [reconciliationId]);
}

// ---- Stripe payouts ---------------------------------------------------------------------------

export const PAYOUTS_EVERY_MS = 6 * 60 * 60 * 1000;
const FIRST_READ_DAYS = 400;
const LOOKBACK_DAYS = 30;
const MAX_PAGES = 200;

interface StripePayout { id: string; amount: number; arrival_date: number; status: string; created: number }
interface StripeTxn { id: string; type: string; amount: number; fee: number; reporting_category?: string }

export class PayoutSyncError extends Error {}

async function listAll<T extends { id: string }>(stripe: StripeApi, secret: string, path: string, params: Record<string, string>): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ limit: "100", ...params });
    if (after) q.set("starting_after", after);
    const res = await stripe.request<{ data: T[]; has_more: boolean }>(secret, "GET", `${path}?${q.toString()}`);
    out.push(...res.data);
    if (!res.has_more || !res.data.length) break;
    after = res.data[res.data.length - 1]!.id;
  }
  return out;
}

/**
 * Reads one business's Stripe payouts. Each paid payout goes in the books on the day it reaches the bank: the bank
 * gets the payout, Stripe's fees on the card payments in it are an expense (fees the books already have from the
 * software module are left out), and "Card payments on the way" goes down by both. Then bank lines are matched.
 */
export async function syncPayouts(db: Db, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<{ payouts: number; posted: number }> {
  const b = (
    await db.query<{ stripe_secret_enc: string | null; timezone: string; read_at: string | null; payout_account_id: string | null }>(
      "SELECT b.stripe_secret_enc, b.timezone, s.payouts_read_at AS read_at, s.payout_account_id FROM businesses b LEFT JOIN ledger_settings s ON s.business_id = b.id WHERE b.id = $1",
      [businessId],
    )
  ).rows[0];
  if (!b?.stripe_secret_enc) throw new PayoutSyncError("Connect your Stripe account first.");
  const secret = crypto.decrypt(b.stripe_secret_enc);
  const since = Math.floor(Date.now() / 1000) - (b.read_at ? LOOKBACK_DAYS : FIRST_READ_DAYS) * 86400;
  let payouts: StripePayout[];
  try {
    payouts = await listAll<StripePayout>(stripe, secret, "/v1/payouts", { "created[gte]": String(since) });
  } catch (err) {
    throw stripeProblem(err);
  }
  const known = new Map(
    (await db.query("SELECT stripe_id, status, fee_cents FROM stripe_payouts WHERE business_id = $1", [businessId])).rows.map((r) => [r.stripe_id as string, { status: r.status as string, fee: Number(r.fee_cents) }]),
  );
  for (const p of payouts) {
    let fee = known.get(p.id)?.fee ?? 0;
    if (p.status === "paid" && known.get(p.id)?.status !== "paid") {
      let txns: StripeTxn[];
      try {
        txns = await listAll<StripeTxn>(stripe, secret, "/v1/balance_transactions", { payout: p.id });
      } catch (err) {
        throw stripeProblem(err);
      }
      const already = new Set((await db.query("SELECT stripe_id FROM software_balance WHERE business_id = $1 AND kind = 'fee' AND stripe_id = ANY($2)", [businessId, txns.map((t) => t.id)])).rows.map((r) => r.stripe_id));
      fee = 0;
      for (const t of txns) {
        if (t.type === "payout" || already.has(t.id)) continue;
        if (t.type === "stripe_fee" || t.reporting_category === "fee") fee += -t.amount;
        else fee += t.fee;
      }
    }
    await db.query(
      `INSERT INTO stripe_payouts (business_id, stripe_id, arrival_date, status, amount_cents, fee_cents) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (business_id, stripe_id) DO UPDATE SET arrival_date = EXCLUDED.arrival_date, status = EXCLUDED.status, amount_cents = EXCLUDED.amount_cents, fee_cents = EXCLUDED.fee_cents, updated_at = now()`,
      [businessId, p.id, localDate(p.arrival_date, b.timezone), p.status, p.amount, fee],
    );
  }
  // The books follow, in one transaction; payouts before the books start or in closed books are left as they are.
  let posted = 0;
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await ensureChart(c, businessId);
    const { booksStart, closedThrough } = await ledgerSettings(c, businessId);
    const bank = b.payout_account_id ?? "checking";
    for (const p of (await c.query("SELECT stripe_id, arrival_date, status, amount_cents, fee_cents FROM stripe_payouts WHERE business_id = $1", [businessId])).rows) {
      if ((booksStart && p.arrival_date < booksStart) || (closedThrough && p.arrival_date <= closedThrough)) continue;
      const net = Number(p.amount_cents);
      const fee = Number(p.fee_cents);
      const want: JournalEntry | null =
        p.status === "paid" && net > 0
          ? { date: p.arrival_date, basis: "both", lines: [{ account: bank, debit: net, credit: 0 }, ...(fee > 0 ? [{ account: "payment_fees", debit: fee, credit: 0 }] : []), { account: "card_clearing", debit: 0, credit: net + Math.max(fee, 0) }] }
          : null;
      await syncSource(c, crypto, businessId, "stripe_payout", p.stripe_id, want, null);
      if (want) posted++;
    }
    const bankId = b.payout_account_id ?? (await c.query("SELECT id FROM ledger_accounts WHERE business_id = $1 AND key = 'checking'", [businessId])).rows[0]?.id;
    if (bankId) {
      await refreshLines(c, bankId);
      await matchOpenLines(c, businessId, bankId);
    }
    await c.query("UPDATE ledger_settings SET payouts_read_at = now(), payouts_error = NULL WHERE business_id = $1", [businessId]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  return { payouts: payouts.length, posted };
}

function stripeProblem(err: unknown): PayoutSyncError {
  if (err instanceof StripeError) {
    if (err.status === 401) return new PayoutSyncError("Stripe didn't accept the connected key. Connect Stripe again with a current key.");
    if (err.status === 403) return new PayoutSyncError("Your Stripe key can't read payouts. If it's a restricted key, give it Read access to payouts and balance.");
    if (err.status === 429) return new PayoutSyncError("Stripe asked us to slow down. It will be read again later.");
  }
  return new PayoutSyncError("Couldn't reach Stripe. It will be tried again later.");
}

/** Runs a payout read and keeps its outcome in plain words (never Stripe's raw message). */
export async function syncPayoutsSafely(db: Db, crypto: FieldCrypto, stripe: StripeApi, businessId: string) {
  try {
    return { ok: true as const, ...(await syncPayouts(db, crypto, stripe, businessId)) };
  } catch (err) {
    const message = err instanceof PayoutSyncError || err instanceof HttpError ? err.message : "Something went wrong reading Stripe payouts. It will be tried again later.";
    await ensureChart(db, businessId).catch(() => {});
    await db.query("UPDATE ledger_settings SET payouts_error = $2, payouts_read_at = now() WHERE business_id = $1", [businessId, message]);
    return { ok: false as const, message };
  }
}

/** Background: every open business with Stripe connected, read every 6 hours. */
export async function syncAllPayouts(db: Db, crypto: FieldCrypto, stripe: StripeApi, limit = 5): Promise<{ synced: number; failed: number }> {
  const due = (
    await db.query<{ id: string }>(
      `SELECT b.id FROM businesses b LEFT JOIN ledger_settings s ON s.business_id = b.id
        WHERE b.stripe_secret_enc IS NOT NULL AND b.closed_at IS NULL
          AND (s.payouts_read_at IS NULL OR s.payouts_read_at < now() - make_interval(secs => $1))
        ORDER BY s.payouts_read_at NULLS FIRST LIMIT $2`,
      [PAYOUTS_EVERY_MS / 1000, limit],
    )
  ).rows;
  let synced = 0;
  let failed = 0;
  for (const r of due) {
    const res = await syncPayoutsSafely(db, crypto, stripe, r.id);
    if (res.ok) synced++;
    else failed++;
  }
  return { synced, failed };
}
