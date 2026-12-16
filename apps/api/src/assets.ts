// Replace QuickBooks, part 5 (owner's answers 2026-12-16): fixed assets (depreciation posted at each month's end),
// selling or throwing them out, and loans (each payment split into interest and principal).
// Names and notes are encrypted; audits carry ids and amounts only.
import { assetEntries, lastOfMonth, loanEntries, splitLoanPayments, utcToZoned, type AssetCategory, type DepreciationMethod, type MacrsClass } from "@sas/core";
import { HttpError } from "./auth.js";
import { payFromAccount } from "./bills.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { assertOpen, ensureChart, ledgerSettings, syncSet } from "./ledger.js";

type Q = { query: Db["query"] };

export const businessToday = async (db: Q, businessId: string): Promise<string> => {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  return utcToZoned(Date.now(), tz).date;
};

export interface AssetRow {
  id: string;
  name_enc: string;
  note_enc: string | null;
  category: AssetCategory;
  in_service_date: string;
  cost_cents: string | number;
  salvage_cents: string | number;
  method: DepreciationMethod;
  life_months: number;
  macrs_class: MacrsClass;
  bonus_bps: number;
  paid_account_id: string | null;
  disposed_date: string | null;
  disposal_proceeds_cents: string | number;
  disposal_account_id: string | null;
  deleted_at: Date | null;
}

export const assetFact = (a: AssetRow) => ({
  category: a.category,
  inServiceDate: a.in_service_date,
  costCents: Number(a.cost_cents),
  salvageCents: Number(a.salvage_cents),
  method: a.method,
  lifeMonths: a.life_months,
  macrsClass: a.macrs_class,
  bonusBps: a.bonus_bps,
});

/**
 * Brings the books in line with one asset (source "asset", ids "<asset id>:<key>"): the purchase, each month's
 * depreciation once the month has ended, and the sale. Months in closed books that weren't posted yet, and months
 * before the books start for an asset already in the opening balances, are left out.
 */
export async function syncAsset(db: Q, crypto: FieldCrypto | null, businessId: string, assetId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const a = (await db.query<AssetRow>("SELECT * FROM fixed_assets WHERE id = $1 AND business_id = $2", [assetId, businessId])).rows[0];
  let want = new Map();
  if (a && !a.deleted_at) {
    const { booksStart, closedThrough } = await ledgerSettings(db, businessId);
    const posted = new Set(
      (await db.query<{ source_id: string }>("SELECT source_id FROM journal_entries WHERE business_id = $1 AND source = 'asset' AND source_id LIKE $2 AND reversed_by IS NULL", [businessId, `${assetId}:dep:%`])).rows.map((r) => r.source_id),
    );
    const keep = (m: string) => {
      const end = lastOfMonth(m);
      if (!a.paid_account_id && booksStart && end < booksStart) return false;
      return !closedThrough || end > closedThrough || posted.has(`${assetId}:dep:${m}`);
    };
    want = assetEntries(
      {
        ...assetFact(a),
        paidFrom: a.paid_account_id,
        disposal: a.disposed_date ? { date: a.disposed_date, proceedsCents: Number(a.disposal_proceeds_cents), account: a.disposal_account_id } : null,
      },
      await businessToday(db, businessId),
      keep,
    );
  }
  await syncSet(db, crypto, businessId, "asset", assetId, want, userId);
}

/** The background job: posts each month's depreciation once the month has ended. */
export async function syncAllAssets(db: Db, crypto: FieldCrypto): Promise<number> {
  const rows = (await db.query<{ id: string; business_id: string }>("SELECT id, business_id FROM fixed_assets WHERE deleted_at IS NULL AND disposed_date IS NULL")).rows;
  let failed = 0;
  for (const r of rows) {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await syncAsset(c, crypto, r.business_id, r.id);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => {});
      failed++;
    } finally {
      c.release();
    }
  }
  return failed;
}

/** Works the split of every payment on a loan out again, saves it and brings the books in line (source "loan"). */
export async function syncLoan(db: Q, crypto: FieldCrypto | null, businessId: string, loanId: string, userId?: string | null): Promise<void> {
  await ensureChart(db, businessId);
  const loan = (await db.query("SELECT start_date, principal_cents, rate_bps, received_account_id, deleted_at FROM loans WHERE id = $1 AND business_id = $2", [loanId, businessId])).rows[0];
  let want = new Map();
  if (loan && !loan.deleted_at) {
    const pays = (await db.query("SELECT id, pay_date, amount_cents, extra, account_id, interest_cents, principal_cents FROM loan_payments WHERE loan_id = $1 AND deleted_at IS NULL ORDER BY pay_date, created_at, id", [loanId])).rows;
    const split = splitLoanPayments(
      Number(loan.principal_cents),
      loan.rate_bps,
      pays.map((p) => ({ id: p.id, date: p.pay_date, cents: Number(p.amount_cents), extra: p.extra })),
    );
    if (split.error) throw new HttpError(400, split.error);
    const account = new Map(pays.map((p) => [p.id as string, p.account_id as string]));
    for (const r of split.rows) {
      const was = pays.find((p) => p.id === r.id)!;
      if (Number(was.interest_cents) !== r.interestCents || Number(was.principal_cents) !== r.principalCents)
        await db.query("UPDATE loan_payments SET interest_cents = $2, principal_cents = $3 WHERE id = $1", [r.id, r.interestCents, r.principalCents]);
    }
    want = loanEntries(
      { date: loan.start_date, principalCents: Number(loan.principal_cents), receivedInto: loan.received_account_id, account: "loans" },
      split.rows.map((r) => ({ id: r.id, date: r.date, principalCents: r.principalCents, interestCents: r.interestCents, account: account.get(r.id)! })),
    );
  }
  await syncSet(db, crypto, businessId, "loan", loanId, want, userId);
}

/** The accounts a loan payment can come from: bank accounts, cash and cards, not the loans account itself. */
async function loanPayFrom(db: Q, businessId: string, accountId: string) {
  const a = await payFromAccount(db, businessId, accountId);
  if (a.key === "loans") throw new HttpError(400, "Choose the account it was paid from.");
}

/** Records a loan payment (run in a transaction), split into interest and principal. Returns its id. */
export async function addLoanPayment(db: Q, crypto: FieldCrypto, businessId: string, loanId: string, p: { date: string; cents: number; accountId: string; extra: boolean }, userId: string | null): Promise<string> {
  const loan = (await db.query("SELECT start_date FROM loans WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL FOR UPDATE", [loanId, businessId])).rows[0];
  if (!loan) throw new HttpError(404, "not_found");
  if (p.date < loan.start_date) throw new HttpError(400, "A payment can't be before the loan started.");
  await loanPayFrom(db, businessId, p.accountId);
  await assertOpen(db, businessId, p.date);
  const id = (
    await db.query<{ id: string }>("INSERT INTO loan_payments (business_id, loan_id, pay_date, amount_cents, extra, account_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id", [
      businessId, loanId, p.date, p.cents, p.extra, p.accountId, userId,
    ])
  ).rows[0]!.id;
  await syncLoan(db, crypto, businessId, loanId, userId);
  return id;
}

/** Removes a loan payment (run in a transaction); later payments are split again. */
export async function removeLoanPayment(db: Q, crypto: FieldCrypto, businessId: string, paymentId: string, userId: string | null): Promise<string> {
  const p = (await db.query("SELECT loan_id, pay_date FROM loan_payments WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [paymentId, businessId])).rows[0];
  if (!p) throw new HttpError(404, "not_found");
  await assertOpen(db, businessId, p.pay_date);
  await db.query("UPDATE loan_payments SET deleted_at = now() WHERE id = $1", [paymentId]);
  await syncLoan(db, crypto, businessId, p.loan_id, userId);
  return p.loan_id;
}

/**
 * Profit and loss facts from assets and loans, read from the books (so they always agree): depreciation, loan
 * interest, and the gain or loss on selling assets, by date.
 */
export async function assetBooksIn(db: Q, businessId: string, from: string, to: string): Promise<Array<{ d: string; depreciation: number; interest: number; gain: number; loss: number }>> {
  const rows = (
    await db.query(
      `SELECT e.entry_date AS d, a.type, a.key, COALESCE(SUM(l.debit_cents - l.credit_cents), 0)::bigint AS net
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.business_id = $1 AND e.entry_date BETWEEN $2 AND $3 AND a.type IN ('income', 'other_income', 'expense', 'other_expense')
          AND (e.source IN ('asset', 'loan') OR (e.source = 'reversal' AND EXISTS (SELECT 1 FROM journal_entries o WHERE o.id::text = e.source_id AND o.source IN ('asset', 'loan'))))
        GROUP BY e.entry_date, a.type, a.key`,
      [businessId, from, to],
    )
  ).rows;
  const out = new Map<string, { d: string; depreciation: number; interest: number; gain: number; loss: number }>();
  for (const r of rows) {
    const x = out.get(r.d) ?? { d: r.d, depreciation: 0, interest: 0, gain: 0, loss: 0 };
    const net = Number(r.net);
    if (r.type === "income" || r.type === "other_income") x.gain -= net;
    else if (r.key === "depreciation") x.depreciation += net;
    else if (r.key === "interest") x.interest += net;
    else x.loss += net;
    out.set(r.d, x);
  }
  return [...out.values()];
}
