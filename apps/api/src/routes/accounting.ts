import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_IDS,
  EXPENSE_METHODS,
  EXPENSE_METHOD_LABELS,
  MONEY_IN_METHODS,
  PAYMENT_METHOD_LABELS,
  REPORTS,
  can,
  expenseCategoryLabel,
  formatCents,
  formatMiles,
  formatRate,
  isReportId,
  monthsIn,
  refundParts,
  saleParts,
  toDay,
  utcToZoned,
  type ReportDoc,
  type ReportId,
  type ReportTable,
  type AccountingBasis,
  giftIncomeDate,
  type SaleFact,
  type SaleParts,
} from "@sas/core";
import { assetBooksIn } from "../assets.js";
import { billExpensesIn } from "../bills.js";
import { softwareBooks, softwarePayments } from "../software-books.js";
import { recordAudit } from "../audit.js";
import { assertOpen, booksTotals, syncExpense, syncYearClose } from "../ledger.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import { storedName } from "../encrypt-names.js";
import type { Db } from "../db.js";
import { BUSINESS_TODAY_SQL, outstandingGiftsCents } from "./gifts.js";
import { loadTrips, postDueRepeats } from "./accounting-extras.js";
import { visibleSql } from "../client-access.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Negative of an amount, never -0. */
const neg = (c: number) => (c ? -c : 0);
const monthLabel = (ym: string) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

interface Refund {
  saleId: string;
  date: string;
  method: string;
  amountCents: number;
  parts: ReturnType<typeof refundParts>;
}
interface Expense {
  id: string;
  date: string;
  category: string;
  amountCents: number;
  method: string;
  vendor: string;
  note: string;
  /** Added by a repeating expense. */
  repeating: boolean;
  receipts: Array<{ id: string; mime: string }>;
}

const formatMilesText = (tenths: number) => formatMiles(tenths);

/**
 * The money math behind the reports (Profit and loss and the rest), outside the routes so the books' check can
 * run it too (also in the background worker).
 */
export function accountingCore(db: Db, crypto: FieldCrypto) {
  async function businessToday(businessId: string): Promise<string> {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  }

  /** Expenses left out (they're in the business's other books) only come with `all`: reports never count them. */
  async function loadExpenses(businessId: string, from: string, to: string, all = false): Promise<Array<Expense & { leftOut: boolean }>> {
    // Repeating expenses (rent, subscriptions) are added up to today first.
    await postDueRepeats(db, businessId, await businessToday(businessId));
    const receipts = new Map<string, Array<{ id: string; mime: string }>>();
    for (const r of (
      await db.query<{ id: string; expense_id: string; mime: string }>(
        `SELECT r.id, r.expense_id, r.mime FROM expense_receipts r JOIN expenses e ON e.id = r.expense_id
          WHERE r.business_id = $1 AND r.deleted_at IS NULL AND e.expense_date BETWEEN $2 AND $3 ORDER BY r.created_at`,
        [businessId, from, to],
      )
    ).rows) receipts.set(r.expense_id, [...(receipts.get(r.expense_id) ?? []), { id: r.id, mime: r.mime }]);
    const { rows } = await db.query(
      `SELECT id, expense_date, category, amount_cents, method, vendor_enc, note_enc, repeat_id, vendor_id, left_out_at IS NOT NULL AS left_out FROM expenses
        WHERE business_id = $1 AND deleted_at IS NULL AND ($4 OR left_out_at IS NULL) AND expense_date BETWEEN $2 AND $3 ORDER BY expense_date DESC, created_at DESC`,
      [businessId, from, to, all],
    );
    return rows.map((r) => ({
      id: r.id,
      date: r.expense_date,
      category: r.category,
      amountCents: r.amount_cents,
      method: r.method,
      vendor: r.vendor_enc ? crypto.decrypt(r.vendor_enc) : "",
      note: r.note_enc ? crypto.decrypt(r.note_enc) : "",
      repeating: r.repeat_id !== null,
      vendorId: r.vendor_id ?? null,
      leftOut: r.left_out,
      receipts: receipts.get(r.id) ?? [],
    }));
  }

  // ---- Facts the reports are built from ---------------------------------------------------

  type SaleRow = SaleFact & { staffId: string; clientId: string | null; appointmentId: string | null; parts: SaleParts };

  async function salesWhere(where: string, params: unknown[]): Promise<SaleRow[]> {
    const sales = (
      await db.query(
        `SELECT id, sale_date, tax_cents, tip_cents, total_cents, order_discount_cents, created_by, client_id, appointment_id FROM sales s WHERE ${where}`,
        params,
      )
    ).rows;
    if (!sales.length) return [];
    const lines = (
      await db.query("SELECT sale_id, kind, name_enc, unit_cents, quantity, discount_cents, taxable FROM sale_lines WHERE sale_id = ANY($1) ORDER BY sale_id, position", [sales.map((s) => s.id)])
    ).rows;
    const byId = new Map<string, SaleFact["lines"]>();
    for (const l of lines) {
      const list = byId.get(l.sale_id) ?? [];
      list.push({ kind: l.kind, name: storedName(crypto, l), unitCents: l.unit_cents, quantity: l.quantity, discountCents: l.discount_cents, taxable: l.taxable });
      byId.set(l.sale_id, list);
    }
    return sales.map((s) => {
      const fact: SaleFact = {
        id: s.id, date: s.sale_date, taxCents: s.tax_cents, tipCents: s.tip_cents, totalCents: s.total_cents, orderDiscountCents: s.order_discount_cents, lines: byId.get(s.id) ?? [],
      };
      return { ...fact, staffId: s.created_by, clientId: s.client_id, appointmentId: s.appointment_id, parts: saleParts(fact) };
    });
  }

  /**
   * Gift certificate money as income, by the business's accounting basis. Each certificate's money counts once:
   * when it pays for something, or on its income date if it is still unused then (cash basis: the day it is sold;
   * accrual: the day it expires; one that never expires stays owed). Use after that day was already counted, and
   * money handed back after it comes off income. A certificate voided before that day keeps what was not paid back.
   */
  async function giftIncome(businessId: string, from: string, to: string, refunds: Array<{ refund_date: string; amount_cents: number; sale: SaleRow }>) {
    const b = (await db.query<{ basis: AccountingBasis; today: string }>(`SELECT accounting_basis AS basis, ${BUSINESS_TODAY_SQL} AS today FROM businesses b WHERE id = $1`, [businessId])).rows[0]!;
    const certs = (
      await db.query(
        "SELECT id, created_date, expires_on, initial_cents, voided_date, void_refund_cents, voided_by_order_refund, opening FROM gift_certificates WHERE business_id = $1",
        [businessId],
      )
    ).rows;
    const uses = (
      await db.query<{ gift_id: string; d: string; c: number }>(
        "SELECT r.gift_id, r.redeemed_date AS d, r.amount_cents AS c FROM gift_redemptions r JOIN gift_certificates g ON g.id = r.gift_id WHERE g.business_id = $1",
        [businessId],
      )
    ).rows;
    const usesOf = new Map<string, Array<{ d: string; c: number }>>();
    for (const u of uses) usesOf.set(u.gift_id, [...(usesOf.get(u.gift_id) ?? []), u]);
    const inPeriod = (d: string) => d >= from && d <= to;
    // On the income date itself: cash counts the sale that day, so that day's use was already counted.
    // An expiring certificate can still be used on its last day, and counts as income once that day has passed.
    const after = (d: string, incomeOn: string | null) => incomeOn !== null && (b.basis === "cash" ? d >= incomeOn : d > incomeOn);
    const due = (incomeOn: string) => (b.basis === "cash" ? incomeOn <= b.today : incomeOn < b.today);
    const out = {
      basis: b.basis,
      /** Unused money counted as income on its income date. */
      counted: [] as Array<{ d: string; c: number }>,
      /** Used after it was counted (taken off income, since the visit's income was counted already). */
      used: [] as Array<{ d: string; c: number }>,
      /** Handed back after it was counted: a void's refund, or a refund of the sale that sold it. */
      back: [] as Array<{ d: string; c: number }>,
      /** Voided before its income date: what wasn't handed back counts as kept, the day it was voided. */
      kept: [] as Array<{ d: string; c: number }>,
    };
    for (const g of certs) {
      // Brought over from another program: on a cash basis its money was counted there already, so every use comes off income here.
      const incomeOn = g.opening && b.basis === "cash" ? "0000-00-00" : giftIncomeDate(g.created_date, b.basis, g.expires_on);
      const list = usesOf.get(g.id) ?? [];
      const voidedFirst = g.voided_date !== null && !after(g.voided_date, incomeOn);
      if (voidedFirst) {
        const kept = g.initial_cents - g.void_refund_cents - list.reduce((t, u) => t + u.c, 0);
        if (!g.voided_by_order_refund && kept > 0 && inPeriod(g.voided_date)) out.kept.push({ d: g.voided_date, c: kept });
        continue;
      }
      if (incomeOn && due(incomeOn) && inPeriod(incomeOn)) {
        const unused = g.initial_cents - list.filter((u) => !after(u.d, incomeOn)).reduce((t, u) => t + u.c, 0);
        if (unused) out.counted.push({ d: incomeOn, c: unused });
      }
      for (const u of list) if (after(u.d, incomeOn) && inPeriod(u.d)) out.used.push({ d: u.d, c: u.c });
      if (g.voided_date && g.void_refund_cents > 0 && inPeriod(g.voided_date)) out.back.push({ d: g.voided_date, c: g.void_refund_cents });
    }
    // Refunds of sales that sold certificates: the certificates' share, once counted (cash basis: always).
    for (const r of refunds) {
      if (!r.sale.parts.giftsCents || r.sale.totalCents <= 0 || b.basis !== "cash") continue;
      out.back.push({ d: r.refund_date, c: Math.floor((r.amount_cents * r.sale.parts.giftsCents) / r.sale.totalCents) });
    }
    return out;
  }

  async function facts(businessId: string, from: string, to: string) {
    const sales = await salesWhere("s.business_id = $1 AND s.left_out_at IS NULL AND s.sale_date BETWEEN $2 AND $3", [businessId, from, to]);
    const refundRows = (
      await db.query(
        `SELECT r.sale_id, r.refund_date, r.method, r.amount_cents FROM sale_refunds r JOIN sales s ON s.id = r.sale_id
          WHERE s.business_id = $1 AND s.left_out_at IS NULL AND r.refund_date BETWEEN $2 AND $3`,
        [businessId, from, to],
      )
    ).rows;
    // Refunds can be for sales made before the period: split each by what its sale was made of.
    const refundSales = new Map((await salesWhere("s.id = ANY($1)", [[...new Set(refundRows.map((r) => r.sale_id))]])).map((s) => [s.id, s]));
    const refunds: Refund[] = refundRows.map((r) => {
      const s = refundSales.get(r.sale_id)!;
      return { saleId: r.sale_id, date: r.refund_date, method: r.method, amountCents: r.amount_cents, parts: refundParts(s.parts, s.totalCents, r.amount_cents) };
    });
    const packageKept = (
      await db.query("SELECT closed_date AS d, kept_cents AS c FROM client_packages WHERE business_id = $1 AND closed_date BETWEEN $2 AND $3 AND kept_cents > 0", [businessId, from, to])
    ).rows as Array<{ d: string; c: number }>;
    const gifts = await giftIncome(businessId, from, to, refundRows.map((r) => ({ ...r, sale: refundSales.get(r.sale_id)! })));
    const giftKept = gifts.kept;
    const expenses = await loadExpenses(businessId, from, to);
    // Invoices are income on their invoice date; voiding one takes it back on the day it is voided.
    // Balances carried over from QuickBooks (opening) were income in the old books, so they are left out.
    const invoices = (
      await db.query(
        `SELECT invoice_date AS d, subtotal_cents AS sub, taxable_cents AS taxable, tax_cents AS tax, 1 AS sign FROM invoices
          WHERE business_id = $1 AND number IS NOT NULL AND NOT opening AND invoice_date BETWEEN $2 AND $3
         UNION ALL
         SELECT voided_date AS d, subtotal_cents, taxable_cents, tax_cents, -1 FROM invoices
          WHERE business_id = $1 AND state = 'void' AND NOT opening AND voided_date BETWEEN $2 AND $3`,
        [businessId, from, to],
      )
    ).rows.map((r) => ({ d: r.d as string, sub: r.sign * r.sub, taxable: r.sign * r.taxable, tax: r.sign * r.tax, count: r.sign as number }));
    // Rewards paid as account credit: a discount on the day they're given (when used, the credit becomes income like any other).
    const rewards = (
      await db.query("SELECT entry_date AS d, amount_cents AS c FROM client_credit_entries WHERE business_id = $1 AND kind = 'reward' AND entry_date BETWEEN $2 AND $3", [businessId, from, to])
    ).rows as Array<{ d: string; c: number }>;
    // Credit card surcharges paid on invoices, and on cards charged later by pay link: income on the day paid (refunded payments are left out, as in Money in and out).
    const invoiceSurcharges = (
      await db.query(
        `SELECT paid_date AS d, fee_cents AS c FROM invoice_payments WHERE business_id = $1 AND removed_at IS NULL AND fee_cents > 0 AND paid_date BETWEEN $2 AND $3
         UNION ALL
         SELECT paid_date, fee_cents FROM later_charges WHERE business_id = $1 AND status = 'paid' AND fee_cents > 0 AND paid_date BETWEEN $2 AND $3`,
        [businessId, from, to],
      )
    ).rows as Array<{ d: string; c: number }>;
    // Cards to charge later that were never paid: a bad debt on the day they're written off.
    const writeOffs = (
      await db.query("SELECT written_off_on AS d, amount_cents AS c FROM later_charges WHERE business_id = $1 AND status = 'written_off' AND written_off_on BETWEEN $2 AND $3", [businessId, from, to])
    ).rows as Array<{ d: string; c: number }>;
    // What insurance companies paid on claims, the day they paid it (minus: taken back).
    const insurance = (
      await db.query("SELECT answer_date AS d, paid_cents AS c FROM claim_answers WHERE business_id = $1 AND removed_at IS NULL AND paid_cents <> 0 AND answer_date BETWEEN $2 AND $3", [businessId, from, to])
    ).rows as Array<{ d: string; c: number }>;
    // Software subscriptions read from Stripe (the software company module), on the business's basis.
    const software = await softwareBooks(db, businessId, from, to, gifts.basis === "cash" ? "cash" : "accrual");
    // Stripe's fees on card payments, read with each payout (the day it reaches the bank): bank and card fees.
    const payoutFees = (
      await db.query(`SELECT p.arrival_date AS d, p.fee_cents AS c FROM stripe_payouts p WHERE p.business_id = $1 AND p.fee_cents > 0 AND p.arrival_date BETWEEN $2 AND $3
          AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.business_id = p.business_id AND e.source = 'stripe_payout' AND e.source_id = p.stripe_id AND e.reversed_by IS NULL)`, [businessId, from, to])
    ).rows.map((r) => ({ d: r.d as string, c: Number(r.c) }));
    // Income and expenses typed straight into the books (journal entries, sorted bank lines), on the business's basis.
    const booked = (
      await db.query(
        `SELECT e.entry_date AS d,
                COALESCE(SUM(CASE WHEN a.type IN ('income','other_income') THEN l.credit_cents - l.debit_cents ELSE 0 END), 0)::bigint AS inc,
                COALESCE(SUM(CASE WHEN a.type IN ('expense','other_expense') THEN l.debit_cents - l.credit_cents ELSE 0 END), 0)::bigint AS exp
           FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
          WHERE e.business_id = $1 AND e.entry_date BETWEEN $2 AND $3 AND e.basis IN ('both', $4)
            AND (e.source IN ('manual', 'bank_line') OR (e.source = 'reversal' AND EXISTS (SELECT 1 FROM journal_entries o WHERE o.id::text = e.source_id AND o.source IN ('manual', 'bank_line'))))
          GROUP BY e.entry_date`,
        [businessId, from, to, gifts.basis === "cash" ? "cash" : "accrual"],
      )
    ).rows.map((r) => ({ d: r.d as string, income: Number(r.inc), expense: Number(r.exp) }));
    // Bills (books part 4): accrual on the bill date, cash as they're paid, by category.
    const bills = await billExpensesIn(db, businessId, from, to, gifts.basis === "cash" ? "cash" : "accrual");
    // Assets and loans (books part 5): depreciation, loan interest, gains and losses on selling assets.
    const assetBooks = await assetBooksIn(db, businessId, from, to);
    return { sales, refunds, packageKept, giftKept, gifts, expenses, invoices, rewards, invoiceSurcharges, software, payoutFees, booked, bills, assetBooks, writeOffs, insurance };
  }
  type Facts = Awaited<ReturnType<typeof facts>>;

  /** Profit and loss numbers for the facts whose dates match `keep`. */
  function pl(f: Facts, keep: (d: string) => boolean = () => true) {
    const sales = f.sales.filter((s) => keep(s.date));
    const refunds = f.refunds.filter((r) => keep(r.date));
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const services = sum(sales.map((s) => s.parts.servicesCents));
    const products = sum(sales.map((s) => s.parts.productsCents));
    const other = sum(sales.map((s) => s.parts.otherCents));
    const fees = sum(sales.map((s) => s.parts.feesCents));
    const memberships = sum(sales.map((s) => s.parts.membershipsCents ?? 0));
    const surcharges = sum(sales.map((s) => s.parts.surchargesCents)) + sum(f.invoiceSurcharges.filter((k) => keep(k.d)).map((k) => k.c));
    const discounts = sum(sales.map((s) => s.parts.discountCents));
    const refunded = sum(refunds.map((r) => r.parts.incomeCents));
    const packageKept = sum(f.packageKept.filter((k) => keep(k.d)).map((k) => k.c));
    const giftKept = sum(f.giftKept.filter((k) => keep(k.d)).map((k) => k.c));
    const giftCounted = sum(f.gifts.counted.filter((k) => keep(k.d)).map((k) => k.c));
    const giftUsedCounted = sum(f.gifts.used.filter((k) => keep(k.d)).map((k) => k.c));
    const giftBackCounted = sum(f.gifts.back.filter((k) => keep(k.d)).map((k) => k.c));
    /** All gift certificate lines together (counted, kept, less use and money back after counting). */
    const giftNet = giftCounted + giftKept - giftUsedCounted - giftBackCounted;
    const invoices = f.invoices.filter((v) => keep(v.d));
    const invoiced = sum(invoices.map((v) => v.sub));
    const rewards = sum(f.rewards.filter((r) => keep(r.d)).map((r) => r.c));
    const software = sum(f.software.income.filter((k) => keep(k.d)).map((k) => k.c));
    const insurance = sum(f.insurance.filter((k) => keep(k.d)).map((k) => k.c));
    const softwareRefunded = sum(f.software.refunds.filter((k) => keep(k.d)).map((k) => k.c));
    const softwareFees = sum(f.software.fees.filter((k) => keep(k.d)).map((k) => k.c));
    const payoutFees = sum(f.payoutFees.filter((k) => keep(k.d)).map((k) => k.c));
    const bookedIncome = sum(f.booked.filter((k) => keep(k.d)).map((k) => k.income));
    const bookedExpenses = sum(f.booked.filter((k) => keep(k.d)).map((k) => k.expense));
    const ab = f.assetBooks.filter((k) => keep(k.d));
    const depreciation = sum(ab.map((k) => k.depreciation));
    const loanInterest = sum(ab.map((k) => k.interest));
    const assetGain = sum(ab.map((k) => k.gain));
    const badDebts = sum(f.writeOffs.filter((k) => keep(k.d)).map((k) => k.c));
    const assetLoss = sum(ab.map((k) => k.loss));
    const income = services + products + fees + memberships + surcharges + other - discounts - rewards - refunded + packageKept + giftNet + invoiced + insurance + software - softwareRefunded + bookedIncome + assetGain;
    const expenses = f.expenses.filter((e) => keep(e.date));
    const byCategory = new Map<string, { count: number; cents: number }>();
    for (const e of expenses) {
      const c = byCategory.get(e.category) ?? { count: 0, cents: 0 };
      c.count++;
      c.cents += e.amountCents;
      byCategory.set(e.category, c);
    }
    // Stripe's fees on software subscriptions are bank and card fees.
    if (softwareFees) {
      const c = byCategory.get("bank_fees") ?? { count: 0, cents: 0 };
      c.cents += softwareFees;
      byCategory.set("bank_fees", c);
    }
    // Stripe's fees on card payments (with each payout) are bank and card fees too.
    if (payoutFees) {
      const c = byCategory.get("bank_fees") ?? { count: 0, cents: 0 };
      c.cents += payoutFees;
      byCategory.set("bank_fees", c);
    }
    // Expenses typed straight into the books go under Other.
    if (bookedExpenses) {
      const c = byCategory.get("other") ?? { count: 0, cents: 0 };
      c.cents += bookedExpenses;
      byCategory.set("other", c);
    }
    // Bills go under their categories.
    const bills = f.bills.filter((b) => keep(b.date));
    for (const b of bills) {
      const c = byCategory.get(b.category) ?? { count: 0, cents: 0 };
      c.cents += b.cents;
      byCategory.set(b.category, c);
    }
    const billExpenseTotal = sum(bills.map((b) => b.cents));
    const expenseTotal = sum(expenses.map((e) => e.amountCents)) + softwareFees + payoutFees + bookedExpenses + billExpenseTotal + depreciation + loanInterest + assetLoss + badDebts;
    return {
      services, products, fees, memberships, surcharges, other, discounts, rewards, refunded, packageKept, giftKept, giftCounted, giftUsedCounted, giftBackCounted, giftNet, basis: f.gifts.basis, invoiced, insurance, software, softwareRefunded, softwareFees, payoutFees, bookedIncome, bookedExpenses, billExpenseTotal, depreciation, loanInterest, assetGain, assetLoss, badDebts, income, byCategory, expenseTotal, profit: income - expenseTotal,
      tax: sum(sales.map((s) => s.parts.taxCents)) - sum(refunds.map((r) => r.parts.taxCents)) + sum(invoices.map((v) => v.tax)) + sum(f.software.tax.filter((k) => keep(k.d)).map((k) => k.c)),
      invoiceTaxable: sum(invoices.map((v) => v.taxable)),
      invoiceNonTaxable: sum(invoices.map((v) => v.sub - v.taxable)),
      invoiceTax: sum(invoices.map((v) => v.tax)),
      invoiceCount: sum(invoices.map((v) => v.count)),
      tips: sum(sales.map((s) => s.parts.tipCents)) - sum(refunds.map((r) => r.parts.tipCents)),
      packagesSold: sum(sales.map((s) => s.parts.packagesCents)),
      giftsSold: sum(sales.map((s) => s.parts.giftsCents)),
      saleCount: sales.length,
    };
  }

  return { businessToday, loadExpenses, salesWhere, giftIncome, facts, pl };
}

async function inTx(db: Db, run: (c: import("pg").PoolClient) => Promise<void>): Promise<void> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await run(c);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

export interface BooksCheck {
  from: string;
  to: string;
  basis: "cash" | "accrual";
  rows: Array<{ label: string; books: number; reports: number }>;
  ok: boolean;
}

/** The books against Profit and loss for a period, on the business's basis: income, expenses, sales tax and tips must agree to the cent. */
export async function booksCheck(db: Db, crypto: FieldCrypto, businessId: string, from: string, to: string): Promise<BooksCheck> {
  const core = accountingCore(db, crypto);
  const f = await core.facts(businessId, from, to);
  const p = core.pl(f);
  const basis = f.gifts.basis === "cash" ? "cash" : "accrual";
  const b = await booksTotals(db, businessId, from, to, basis);
  const rows = [
    { label: "Income", books: b.income, reports: p.income },
    { label: "Expenses", books: b.expenses, reports: p.expenseTotal },
    { label: "Sales tax", books: b.tax, reports: p.tax },
    { label: "Tips", books: b.tips, reports: p.tips },
  ];
  return { from, to, basis, rows, ok: rows.every((r) => r.books === r.reports) };
}

/** The daily check: a few businesses each run, this year so far; the result is kept (numbers only). Returns the ids that didn't agree. */
export async function checkDueBooks(db: Db, crypto: FieldCrypto, limit = 5): Promise<string[]> {
  const due = (
    await db.query<{ id: string; today: string }>(
      `SELECT b.id, ${BUSINESS_TODAY_SQL} AS today FROM businesses b JOIN ledger_settings s ON s.business_id = b.id
        WHERE b.closed_at IS NULL AND s.backfilled_at IS NOT NULL AND (s.checked_on IS NULL OR s.checked_on < ${BUSINESS_TODAY_SQL}) LIMIT $1`,
      [limit],
    )
  ).rows;
  const bad: string[] = [];
  for (const b of due) {
    // Partnerships: finished years' profit into the partners' capital (kept in step with late changes).
    await inTx(db, (c) => syncYearClose(c, b.id)).catch(() => {});
    // One business's trouble never stops the others: it counts as not agreeing (and is tried again tomorrow).
    const ok = await booksCheck(db, crypto, b.id, `${b.today.slice(0, 4)}-01-01`, b.today).then((r) => r.ok, () => false);
    await db.query("UPDATE ledger_settings SET checked_on = $2, check_ok = $3 WHERE business_id = $1", [b.id, b.today, ok]);
    if (!ok) bad.push(b.id);
  }
  return bad;
}

export async function registerAccounting(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  /** Reports need finance:read; changing expenses needs finance:write (owner, bookkeeper). */
  async function member(req: FastifyRequest, businessId: string, need: "read" | "write") {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden");
    return m;
  }

  /** Runs work in one database transaction, so an expense and its books entry are saved together or not at all. */
  async function inTx<T>(work: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const out = await work(c);
      await c.query("COMMIT");
      return out;
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
  }

  function period(q: { from?: string; to?: string }) {
    const from = date.parse(q.from);
    const to = date.parse(q.to);
    if (toDay(to) < toDay(from) || toDay(to) - toDay(from) > 731) throw new HttpError(400, "invalid_input", "Choose up to two years at a time.");
    return { from, to };
  }

  // ---- Expenses ----------------------------------------------------------------------

  const expenseBody = z.object({
    date,
    category: z.enum(EXPENSE_CATEGORY_IDS as [string, ...string[]], { message: "Choose a category." }),
    amountCents: z.number().int().min(1, "Enter the amount.").max(100_000_000),
    method: z.enum(EXPENSE_METHODS, { message: "Choose how it was paid." }),
    vendor: z.string().trim().max(120).default(""),
    note: z.string().trim().max(500).default(""),
    /** A vendor from the list (books part 4), for 1099 totals; left as it is when not sent. */
    vendorId: z.uuid().nullable().optional(),
  });
  const checkVendor = async (c: { query: Db["query"] }, businessId: string, vendorId: string | null | undefined) => {
    if (vendorId && !(await c.query("SELECT 1 FROM vendors WHERE id = $1 AND business_id = $2", [vendorId, businessId])).rowCount) throw new HttpError(400, "Choose a vendor from your list.");
  };


  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/expenses", async (req) => {
    const m = await member(req, req.params.id, "read");
    const { from, to } = period(req.query);
    const expenses = await loadExpenses(m.businessId, from, to, true);
    await recordAudit(db, { action: "expense.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense", ip: req.ip, metadata: { from, to, count: expenses.length } });
    return { expenses, totalCents: expenses.filter((e) => !e.leftOut).reduce((t, e) => t + e.amountCents, 0) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/expenses", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const b = expenseBody.parse(req.body);
    const rows = await inTx(async (c) => {
      await assertOpen(c, m.businessId, b.date);
      await checkVendor(c, m.businessId, b.vendorId);
      const ins = await c.query<{ id: string }>(
        `INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, vendor_enc, note_enc, created_by, vendor_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [m.businessId, b.date, b.category, b.amountCents, b.method, b.vendor ? crypto.encrypt(b.vendor) : null, b.note ? crypto.encrypt(b.note) : null, m.userId, b.vendorId ?? null],
      );
      await syncExpense(c, crypto, m.businessId, ins.rows[0]!.id, m.userId);
      return ins.rows;
    });
    await recordAudit(db, { action: "expense.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense", resourceId: rows[0]!.id, ip: req.ip, metadata: { amountCents: b.amountCents, category: b.category } });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  app.put<{ Params: { id: string; expenseId: string } }>("/api/businesses/:id/expenses/:expenseId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = z.uuid().parse(req.params.expenseId);
    const b = expenseBody.parse(req.body);
    await inTx(async (c) => {
      const was = (await c.query("SELECT expense_date, left_out_at FROM expenses WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL", [m.businessId, id])).rows[0];
      if (!was) throw new HttpError(404, "not_found");
      if (was.left_out_at) throw new HttpError(409, "left_out", "This expense is left out of the books here because it's in your other books. Put it back under Books, In your other books, then change it.");
      await assertOpen(c, m.businessId, was.expense_date, b.date);
      await checkVendor(c, m.businessId, b.vendorId);
      await c.query(
        `UPDATE expenses SET expense_date = $3, category = $4, amount_cents = $5, method = $6, vendor_enc = $7, note_enc = $8, updated_at = now(),
                vendor_id = CASE WHEN $9::boolean THEN $10::uuid ELSE vendor_id END
          WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL`,
        [m.businessId, id, b.date, b.category, b.amountCents, b.method, b.vendor ? crypto.encrypt(b.vendor) : null, b.note ? crypto.encrypt(b.note) : null, b.vendorId !== undefined, b.vendorId ?? null],
      );
      await syncExpense(c, crypto, m.businessId, id, m.userId);
    });
    await recordAudit(db, { action: "expense.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense", resourceId: id, ip: req.ip, metadata: { amountCents: b.amountCents, category: b.category } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; expenseId: string } }>("/api/businesses/:id/expenses/:expenseId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = z.uuid().parse(req.params.expenseId);
    // Kept in the database (marked deleted) so the books can always be traced.
    await inTx(async (c) => {
      const was = (await c.query("SELECT expense_date FROM expenses WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL", [m.businessId, id])).rows[0];
      if (!was) throw new HttpError(404, "not_found");
      await assertOpen(c, m.businessId, was.expense_date);
      await c.query("UPDATE expenses SET deleted_at = now() WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL", [m.businessId, id]);
      await syncExpense(c, crypto, m.businessId, id, m.userId);
    });
    await recordAudit(db, { action: "expense.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  const { businessToday, loadExpenses, salesWhere, facts, pl } = accountingCore(db, crypto);

  const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part * 1000) / whole));
  const moneyTable = (caption: string, first: string, rows: ReportTable["rows"], more: string[] = ["Amount"]): ReportTable => ({
    caption,
    columns: [{ label: first, type: "text" }, ...more.map((label) => ({ label, type: "money" as const }))],
    rows,
  });

  // ---- Reports -------------------------------------------------------------------------

  async function build(id: ReportId, m: { businessId: string; userId: string; role: Parameters<typeof can>[0] }, from: string, to: string): Promise<ReportDoc> {
    const meta = REPORTS.find((r) => r.id === id)!;
    const doc: ReportDoc = { id, title: meta.title, from, to, summary: [], tables: [], notes: [] };

    if (id === "profit-loss") {
      const f = await facts(m.businessId, from, to);
      const p = pl(f);
      const trips = await loadTrips(db, crypto, m.businessId, from, to);
      const mileage = { milesTenths: trips.reduce((s, t) => s + t.milesTenths, 0), deductionCents: trips.reduce((s, t) => s + t.deductionCents, 0) };
      const income: ReportTable["rows"] = [
        { cells: ["Services", p.services] },
        { cells: ["Products", p.products] },
        ...(p.fees ? [{ cells: ["No-show and late-cancel fees", p.fees] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.memberships ? [{ cells: ["Memberships", p.memberships] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.surcharges ? [{ cells: ["Credit card surcharges", p.surcharges] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.other ? [{ cells: ["Other items", p.other] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.invoiced ? [{ cells: ["Invoices", p.invoiced] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.insurance ? [{ cells: ["Insurance payments", p.insurance] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.software ? [{ cells: ["Software subscriptions", p.software] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.softwareRefunded ? [{ cells: ["Software subscription refunds", -p.softwareRefunded] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.bookedIncome ? [{ cells: ["Other income entered in the books", p.bookedIncome] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.assetGain ? [{ cells: ["Gain on selling assets", p.assetGain] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.discounts ? [{ cells: ["Discounts", -p.discounts] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.rewards ? [{ cells: ["Rewards given (account credit)", -p.rewards] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.refunded ? [{ cells: ["Refunds", -p.refunded] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.packageKept ? [{ cells: ["Package balances kept (closed packages)", p.packageKept] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.giftCounted
          ? [{ cells: [p.basis === "cash" ? "Gift certificates sold" : "Expired gift certificates (unused balance)", p.giftCounted] as ReportTable["rows"][number]["cells"] }]
          : []),
        ...(p.giftUsedCounted ? [{ cells: ["Paid with gift certificates already counted", -p.giftUsedCounted] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.giftBackCounted ? [{ cells: ["Gift certificate money paid back", -p.giftBackCounted] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.giftKept ? [{ cells: ["Gift certificate balances kept (voided)", p.giftKept] as ReportTable["rows"][number]["cells"] }] : []),
        { cells: ["Total income", p.income], style: "total" },
      ];
      const expenses: ReportTable["rows"] = [
        ...EXPENSE_CATEGORIES.filter((c) => p.byCategory.has(c.id)).map((c) => ({ cells: [c.label, p.byCategory.get(c.id)!.cents] as ReportTable["rows"][number]["cells"] })),
        ...(p.depreciation ? [{ cells: ["Depreciation", p.depreciation] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.loanInterest ? [{ cells: ["Loan interest", p.loanInterest] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.assetLoss ? [{ cells: ["Loss on selling assets", p.assetLoss] as ReportTable["rows"][number]["cells"] }] : []),
        ...(p.badDebts ? [{ cells: ["Bad debts (cards never paid)", p.badDebts] as ReportTable["rows"][number]["cells"] }] : []),
        { cells: ["Total expenses", p.expenseTotal], style: "total" },
      ];
      doc.summary = [
        { label: "Income", cents: p.income },
        { label: "Expenses", cents: p.expenseTotal },
        { label: p.profit >= 0 ? "Profit" : "Loss", cents: p.profit, tone: p.profit >= 0 ? "good" : "bad" },
      ];
      doc.tables = [
        moneyTable("Income", "Income", income),
        moneyTable("Expenses", "Expense", expenses.length > 1 ? expenses : [{ cells: ["No expenses entered", 0] }, ...expenses]),
        moneyTable("Profit", "", [{ cells: [p.profit >= 0 ? "Net profit" : "Net loss", p.profit], style: "total" }]),
        ...(mileage.deductionCents
          ? [
              moneyTable("For your taxes", "Item", [
                { cells: [`Mileage deduction (${formatMilesText(mileage.milesTenths)} miles at the standard rate)`, mileage.deductionCents] },
              ]),
            ]
          : []),
        moneyTable("Collected but not income", "Item", [
          { cells: ["Sales tax collected (owed to the government)", p.tax] },
          { cells: ["Tips (belong to the person who earned them)", p.tips] },
          { cells: ["Packages sold (owed to clients until used)", p.packagesSold] },
          { cells: ["Gift certificates sold (owed until used)", p.giftsSold] },
          ...(f.software.paidAheadCents ? [{ cells: ["Software subscriptions paid ahead (owed until earned)", f.software.paidAheadCents] as ReportTable["rows"][number]["cells"] }] : []),
        ]),
      ];
      doc.notes = [
        ...(p.basis === "cash"
          ? [
              "Cash basis: a gift certificate counts as income the day it is sold. A visit paid with one was counted then, so it is taken off here.",
              "A visit paid with a package session counts on the day of the visit. Selling a package is money owed to the client (a short-term liability) until its sessions are used.",
            ]
          : [
              "Accrual basis: income is counted when it is earned. A visit paid with a package session or a gift certificate counts on the day of the visit.",
              "Selling a package is money owed to the client (a short-term liability) until its sessions are used. A gift certificate is owed (a long-term liability) until it is used; what is left on one when it expires counts as income then.",
            ]),
        "Change cash or accrual under Accounting, Settings. Ask your tax preparer which one you file with.",
        ...(p.software || p.softwareFees
          ? [
              p.basis === "cash"
                ? "Software subscriptions come from your Stripe account and count on the day they're paid, before the sales tax Stripe collected. Stripe's fees are under Bank and card fees."
                : "Software subscriptions come from your Stripe account, before the sales tax Stripe collected. A monthly payment counts on the day it's paid; a yearly one is spread evenly over its 12 months. Stripe's fees are under Bank and card fees.",
            ]
          : []),
        ...(p.billExpenseTotal ? [p.basis === "cash" ? "Bills count as expenses when you pay them, under their categories." : "Bills count as expenses on the bill date, under their categories, paid or not."] : []),
        ...(p.depreciation || p.assetGain || p.assetLoss ? ["Depreciation is posted at the end of each month for your equipment and other assets (Books, Equipment and other assets). A gain or loss on selling one is the price less what it was still worth in the books. Ask your accountant how these go on your return."] : []),
        ...(p.badDebts ? ["Bad debts are Card, charge later amounts you wrote off, on the day you did. Ask your tax preparer whether any sales tax in them can be claimed back."] : []),
        ...(p.loanInterest ? ["Loan interest is the interest part of each loan payment; the rest pays down the loan and isn't an expense."] : []),
        ...(p.insurance ? ["Insurance payments count on the day the insurer paid, on cash and accrual. What it writes off is never counted as income."] : []),
        ...(p.payoutFees ? ["Stripe's fees on card payments are read with each payout and counted on the day it reaches your bank, under Bank and card fees."] : []),
        ...(p.bookedIncome || p.bookedExpenses ? ["Income and expenses entered in the books (journal entries and sorted bank lines) are included: income on its own line, expenses under Other."] : []),
        ...(p.invoiced ? ["Invoices count on their invoice date, paid or not; what is still unpaid is under Invoices. A voided invoice is taken back on the day it was voided."] : []),
        ...(mileage.deductionCents ? ["The mileage deduction is not money spent, so it does not change the profit above. It lowers taxable profit; ask your tax preparer."] : []),
      ];
    }

    if (id === "monthly") {
      const f = await facts(m.businessId, from, to);
      const months = monthsIn(from, to);
      const per = months.map((ym) => ({ ym, ...pl(f, (d) => d.startsWith(ym)) }));
      const all = pl(f);
      doc.summary = [
        { label: "Income", cents: all.income },
        { label: "Expenses", cents: all.expenseTotal },
        { label: all.profit >= 0 ? "Profit" : "Loss", cents: all.profit, tone: all.profit >= 0 ? "good" : "bad" },
      ];
      doc.tables = [
        {
          caption: "Each month",
          columns: [{ label: "Month", type: "text" }, { label: "Income", type: "money" }, { label: "Expenses", type: "money" }, { label: "Profit", type: "money" }, { label: "Sales", type: "number" }],
          rows: [
            ...per.map((p) => ({ cells: [monthLabel(p.ym), p.income, p.expenseTotal, p.profit, p.saleCount] })),
            { cells: ["Total", all.income, all.expenseTotal, all.profit, all.saleCount], style: "total" as const },
          ],
        },
      ];
      doc.chart = { caption: "Income and expenses by month", labels: per.map((p) => monthLabel(p.ym)), series: [{ name: "Income", values: per.map((p) => p.income) }, { name: "Expenses", values: per.map((p) => p.expenseTotal) }] };
    }

    if (id === "money-in-out") {
      const rows = new Map<string, { in: number; refunded: number; out: number }>();
      const label = (method: string) => (method === "card_external" || method === "card" ? "Card" : method === "bank" ? "Bank transfer" : method === "zelle" ? "Zelle" : (PAYMENT_METHOD_LABELS as Record<string, string>)[method] ?? "Other");
      const add = (method: string, k: "in" | "refunded" | "out", c: number) => {
        const key = label(method);
        const r = rows.get(key) ?? { in: 0, refunded: 0, out: 0 };
        r[k] += c;
        rows.set(key, r);
      };
      const q = async (sql: string) => (await db.query<{ method: string; c: string }>(sql, [m.businessId, from, to])).rows;
      for (const r of await q(`SELECT p.method, SUM(p.amount_cents) AS c FROM sale_payments p JOIN sales s ON s.id = p.sale_id WHERE s.business_id = $1 AND s.left_out_at IS NULL AND s.sale_date BETWEEN $2 AND $3 GROUP BY p.method`)) {
        if ((MONEY_IN_METHODS as readonly string[]).includes(r.method)) add(r.method, "in", Number(r.c));
      }
      for (const r of await q(`SELECT r.method, SUM(r.amount_cents) AS c FROM sale_refunds r JOIN sales s ON s.id = r.sale_id WHERE s.business_id = $1 AND s.left_out_at IS NULL AND r.refund_date BETWEEN $2 AND $3 GROUP BY r.method`)) {
        if ((MONEY_IN_METHODS as readonly string[]).includes(r.method)) add(r.method, "refunded", Number(r.c));
      }
      for (const r of await q(`SELECT f.method, SUM(f.amount_cents) AS c FROM package_refunds f JOIN client_packages cp ON cp.id = f.client_package_id WHERE cp.business_id = $1 AND f.refund_date BETWEEN $2 AND $3 GROUP BY f.method`)) add(r.method, "refunded", Number(r.c));
      for (const r of await q(`SELECT void_method AS method, SUM(void_refund_cents) AS c FROM gift_certificates WHERE business_id = $1 AND voided_date BETWEEN $2 AND $3 AND void_refund_cents > 0 GROUP BY void_method`)) add(r.method, "refunded", Number(r.c));
      for (const r of await q(`SELECT method, SUM(amount_cents) AS c FROM expenses WHERE business_id = $1 AND deleted_at IS NULL AND left_out_at IS NULL AND expense_date BETWEEN $2 AND $3 GROUP BY method`)) add(r.method, "out", Number(r.c));
      // Invoice payments come in on the day they are paid (payments removed as mistakes are left out).
      for (const r of await q(`SELECT method, SUM(amount_cents + fee_cents) AS c FROM invoice_payments WHERE business_id = $1 AND removed_at IS NULL AND paid_date BETWEEN $2 AND $3 AND method <> 'credit' GROUP BY method`)) add(r.method, "in", Number(r.c));
      // Account credit: money paid ahead comes in; credit paid back to a client goes out.
      for (const r of await q(`SELECT method, SUM(amount_cents) AS c FROM client_credit_entries WHERE business_id = $1 AND kind = 'received' AND entry_date BETWEEN $2 AND $3 GROUP BY method`)) add(r.method, "in", Number(r.c));
      for (const r of await q(`SELECT method, SUM(-amount_cents) AS c FROM client_credit_entries WHERE business_id = $1 AND kind = 'paid_back' AND entry_date BETWEEN $2 AND $3 GROUP BY method`)) add(r.method, "refunded", Number(r.c));
      // What insurance companies paid on claims; what they took back goes out.
      for (const r of await q(`SELECT method, COALESCE(SUM(paid_cents) FILTER (WHERE paid_cents > 0), 0) AS c FROM claim_answers WHERE business_id = $1 AND removed_at IS NULL AND answer_date BETWEEN $2 AND $3 GROUP BY method`)) if (Number(r.c)) add(r.method, "in", Number(r.c));
      for (const r of await q(`SELECT method, COALESCE(SUM(-paid_cents) FILTER (WHERE paid_cents < 0), 0) AS c FROM claim_answers WHERE business_id = $1 AND removed_at IS NULL AND answer_date BETWEEN $2 AND $3 GROUP BY method`)) if (Number(r.c)) add(r.method, "refunded", Number(r.c));
      // Software subscriptions (the software company module): paid in, refunded, and the fees Stripe kept.
      const software = await softwarePayments(db, m.businessId, from, to);
      const stripeMoves = (await db.query<{ kind: "fee" | "refund"; c: string }>("SELECT kind, SUM(cents) AS c FROM software_balance WHERE business_id = $1 AND on_date BETWEEN $2 AND $3 GROUP BY kind", [m.businessId, from, to])).rows;
      const SOFTWARE = "Software subscriptions (Stripe)";
      if (software.length || stripeMoves.length) {
        const of = (kind: string) => Number(stripeMoves.find((r) => r.kind === kind)?.c ?? 0);
        rows.set(SOFTWARE, { in: software.reduce((t, p) => t + p.paidCents, 0), refunded: of("refund"), out: of("fee") });
      }
      const order = ["Cash", "Check", "Venmo", "Cash App", "Zelle", "Card", "Card online (Stripe)", "Bank transfer", SOFTWARE, "Other"];
      const list = [...rows.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
      const tot = list.reduce((t, [, r]) => ({ in: t.in + r.in, refunded: t.refunded + r.refunded, out: t.out + r.out }), { in: 0, refunded: 0, out: 0 });
      const net = tot.in - tot.refunded - tot.out;
      doc.summary = [
        { label: "Money in", cents: tot.in },
        { label: "Money out (refunds and expenses)", cents: tot.refunded + tot.out },
        { label: "Net change", cents: net, tone: net >= 0 ? "good" : "bad" },
      ];
      doc.tables = [
        moneyTable(
          "By payment method",
          "Method",
          [
            ...list.map(([k, r]) => ({ cells: [k, r.in, r.refunded, r.out, r.in - r.refunded - r.out] as ReportTable["rows"][number]["cells"] })),
            { cells: ["Total", tot.in, tot.refunded, tot.out, net], style: "total" },
          ],
          ["Taken in", "Refunded", "Expenses paid", "Net"],
        ),
      ];
      const daily = (
        await db.query<{ d: string; n: string; c: string }>(
          `SELECT s.sale_date AS d, COUNT(DISTINCT s.id) AS n, COALESCE(SUM(p.amount_cents) FILTER (WHERE p.method = ANY($4)), 0) AS c
             FROM sales s LEFT JOIN sale_payments p ON p.sale_id = s.id
            WHERE s.business_id = $1 AND s.left_out_at IS NULL AND s.sale_date BETWEEN $2 AND $3 GROUP BY s.sale_date ORDER BY s.sale_date`,
          [m.businessId, from, to, [...MONEY_IN_METHODS]],
        )
      ).rows;
      doc.tables.push({
        caption: "Money taken in each day",
        columns: [{ label: "Date", type: "text" }, { label: "Sales", type: "number" }, { label: "Taken in", type: "money" }],
        rows: daily.length ? daily.map((r) => ({ cells: [r.d, Number(r.n), Number(r.c)] })) : [{ cells: ["No sales", 0, 0] }],
      });
      doc.notes = [
        "Visits paid with package sessions or gift certificates bring in no new money; that money came in when the package or certificate was sold.",
        "Invoice payments count on the day they were paid. The daily list below shows sales only.",
        ...(rows.has(SOFTWARE) ? ["Software subscriptions count when the customer paid, with the sales tax Stripe collected. Expenses paid on that line are Stripe's fees."] : []),
      ];
    }

    if (id === "sales-by-item") {
      const f = await facts(m.businessId, from, to);
      const items = new Map<string, { name: string; type: string; qty: number; gross: number; discount: number }>();
      const typeName = { service: "Service", product: "Product", custom: "Other", package: "Package (prepaid)", gift: "Gift certificate (prepaid)", fee: "Fee", membership: "Membership", surcharge: "Credit card surcharge" } as const;
      let orderDiscount = 0;
      for (const s of f.sales) {
        orderDiscount += s.orderDiscountCents;
        for (const l of s.lines) {
          const key = `${l.kind}:${l.kind === "gift" ? "Gift certificate" : l.name}`;
          const it = items.get(key) ?? { name: l.kind === "gift" ? "Gift certificates" : l.name, type: typeName[l.kind], qty: 0, gross: 0, discount: 0 };
          it.qty += l.quantity;
          it.gross += l.unitCents * l.quantity;
          it.discount += l.discountCents;
          items.set(key, it);
        }
      }
      const list = [...items.values()].sort((a, b) => b.gross - b.discount - (a.gross - a.discount));
      const p = pl(f);
      doc.summary = [
        { label: "Income from sales", cents: p.income - p.packageKept - p.giftNet },
        { label: "Number of sales", cents: p.saleCount, count: true },
        { label: "Average sale", cents: p.saleCount ? Math.round((p.services + p.products + p.fees + p.other - p.discounts) / p.saleCount) : 0 },
      ];
      doc.tables = [
        {
          caption: "Items sold",
          columns: [{ label: "Item", type: "text" }, { label: "Type", type: "text" }, { label: "Quantity", type: "number" }, { label: "Price total", type: "money" }, { label: "Discounts", type: "money" }, { label: "Net", type: "money" }],
          rows: [
            ...list.map((i) => ({ cells: [i.name, i.type, i.qty, i.gross, neg(i.discount), i.gross - i.discount] as ReportTable["rows"][number]["cells"] })),
            ...(orderDiscount ? [{ cells: ["Whole-sale discounts", "", null, null, -orderDiscount, -orderDiscount] as ReportTable["rows"][number]["cells"] }] : []),
            ...(p.refunded ? [{ cells: ["Refunds", "", null, null, null, -p.refunded] as ReportTable["rows"][number]["cells"] }] : []),
          ],
        },
      ];
      if (!list.length) doc.tables[0]!.rows = [{ cells: ["No sales", "", 0, 0, 0, 0] }];
      doc.notes = ["Packages and gift certificates are listed for reference; they are owed to clients, not income, until used."];
    }

    if (id === "mileage") {
      const trips = await loadTrips(db, crypto, m.businessId, from, to);
      const miles = trips.reduce((s, t) => s + t.milesTenths, 0);
      const cents = trips.reduce((s, t) => s + t.deductionCents, 0);
      doc.summary = [
        { label: "Trips", cents: trips.length, count: true },
        { label: "Mileage deduction", cents },
      ];
      doc.tables = [
        {
          caption: "Trips",
          columns: [{ label: "Date", type: "text" }, { label: "Miles", type: "text" }, { label: "Where and why", type: "text" }, { label: "Rate", type: "text" }, { label: "Deduction", type: "money" }],
          rows: trips.length
            ? [
                ...[...trips].reverse().map((t) => ({ cells: [t.date, formatMilesText(t.milesTenths), t.purpose, formatRate(t.rateTenthCents), t.deductionCents] as ReportTable["rows"][number]["cells"] })),
                { cells: ["Total", formatMilesText(miles), "", "", cents], style: "total" as const },
              ]
            : [{ cells: ["No trips logged", "", "", "", 0] }],
        },
      ];
      doc.notes = [
        "Keep this log with your tax records: the IRS asks for the date, miles and business purpose of each trip.",
        "Check the IRS standard mileage rate for each year. If you use it for a car, do not also deduct that car's gas, repairs or insurance as expenses.",
        "Driving from home to your regular place of work is commuting, not a business trip.",
      ];
    }

    if (id === "expenses") {
      const expenses = await loadExpenses(m.businessId, from, to);
      const total = expenses.reduce((t, e) => t + e.amountCents, 0);
      const byCat = EXPENSE_CATEGORIES.map((c) => ({ c, list: expenses.filter((e) => e.category === c.id) })).filter((x) => x.list.length);
      doc.summary = [{ label: "Total expenses", cents: total }];
      doc.tables = [
        {
          caption: "By category",
          columns: [{ label: "Category", type: "text" }, { label: "Number", type: "number" }, { label: "Amount", type: "money" }, { label: "Share", type: "percent" }],
          rows: [
            ...byCat.map(({ c, list }) => {
              const cents = list.reduce((t, e) => t + e.amountCents, 0);
              return { cells: [c.label, list.length, cents, pct(cents, total)] as ReportTable["rows"][number]["cells"] };
            }),
            { cells: ["Total", expenses.length, total, total ? 1000 : 0], style: "total" },
          ],
        },
        {
          caption: "Every expense",
          columns: [{ label: "Date", type: "text" }, { label: "Category", type: "text" }, { label: "Paid to", type: "text" }, { label: "Paid with", type: "text" }, { label: "Amount", type: "money" }],
          rows: expenses.length
            ? expenses.map((e) => ({ cells: [e.date, expenseCategoryLabel(e.category), e.vendor, EXPENSE_METHOD_LABELS[e.method as keyof typeof EXPENSE_METHOD_LABELS] ?? "Other", e.amountCents] }))
            : [{ cells: ["No expenses entered", "", "", "", 0] }],
        },
      ];
    }

    if (id === "sales-tax") {
      const f = await facts(m.businessId, from, to);
      // Software payments, with the tax Stripe collected on them, in the month they were paid (as in the books).
      const software = await softwarePayments(db, m.businessId, from, to);
      const rate = (await db.query<{ r: number }>("SELECT tax_rate_bps AS r FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.r;
      const rows = monthsIn(from, to).map((ym) => {
        const sales = f.sales.filter((s) => s.date.startsWith(ym));
        const refunds = f.refunds.filter((r) => r.date.startsWith(ym));
        const taxable = sales.reduce((t, s) => t + s.parts.taxableCents, 0);
        const nonTaxable = sales.reduce((t, s) => t + s.parts.nonTaxableCents, 0);
        const tax = sales.reduce((t, s) => t + s.parts.taxCents, 0);
        const back = refunds.reduce((t, r) => t + r.parts.taxCents, 0);
        const inv = pl(f, (d) => d.startsWith(ym));
        const soft = software.filter((p) => p.date.startsWith(ym)).reduce((a, p) => ({ taxable: a.taxable + p.taxableCents, nonTaxable: a.nonTaxable + p.nonTaxableCents, tax: a.tax + p.taxCents }), { taxable: 0, nonTaxable: 0, tax: 0 });
        return { ym, taxable: taxable + inv.invoiceTaxable + soft.taxable, nonTaxable: nonTaxable + inv.invoiceNonTaxable + soft.nonTaxable, tax: tax + inv.invoiceTax + soft.tax, back };
      });
      const t = rows.reduce((a, r) => ({ taxable: a.taxable + r.taxable, nonTaxable: a.nonTaxable + r.nonTaxable, tax: a.tax + r.tax, back: a.back + r.back }), { taxable: 0, nonTaxable: 0, tax: 0, back: 0 });
      doc.summary = [
        { label: "Sales tax to pay", cents: t.tax - t.back },
        { label: "Taxable sales", cents: t.taxable },
        { label: "Non-taxable sales", cents: t.nonTaxable },
      ];
      doc.tables = [
        {
          caption: "By month",
          columns: [{ label: "Month", type: "text" }, { label: "Taxable sales", type: "money" }, { label: "Non-taxable sales", type: "money" }, { label: "Tax collected", type: "money" }, { label: "Tax refunded", type: "money" }, { label: "Tax to pay", type: "money" }],
          rows: [
            ...rows.map((r) => ({ cells: [monthLabel(r.ym), r.taxable, r.nonTaxable, r.tax, neg(r.back), r.tax - r.back] as ReportTable["rows"][number]["cells"] })),
            { cells: ["Total", t.taxable, t.nonTaxable, t.tax, neg(t.back), t.tax - t.back], style: "total" },
          ],
        },
      ];
      doc.notes = [
        `Your sales tax rate is ${(rate / 100).toFixed(2)}%. Change it in Payments, packages and products.`,
        "Packages, gift certificates and tips are never taxed. Refunds return tax in proportion to the sale.",
        "Invoices count in the month of their invoice date (a voided invoice comes off in the month it was voided).",
      ];
      if (software.length) {
        // Tax is filed state by state, and software is often sold in many.
        const places = new Map<string, { taxable: number; nonTaxable: number; tax: number }>();
        for (const p of software) {
          const a = places.get(p.place) ?? { taxable: 0, nonTaxable: 0, tax: 0 };
          places.set(p.place, { taxable: a.taxable + p.taxableCents, nonTaxable: a.nonTaxable + p.nonTaxableCents, tax: a.tax + p.taxCents });
        }
        const list = [...places.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        doc.tables.push({
          caption: "Software subscriptions by state (included above)",
          columns: [{ label: "State", type: "text" }, { label: "Taxable sales", type: "money" }, { label: "Non-taxable sales", type: "money" }, { label: "Tax collected", type: "money" }],
          rows: [
            ...list.map(([place, a]) => ({ cells: [place, a.taxable, a.nonTaxable, a.tax] as ReportTable["rows"][number]["cells"] })),
            { cells: ["Total", ...(["taxable", "nonTaxable", "tax"] as const).map((k) => list.reduce((t, [, a]) => t + a[k], 0))] as ReportTable["rows"][number]["cells"], style: "total" },
          ],
        });
        doc.notes.push(
          "Software subscriptions count in the month they were paid, with the tax Stripe collected. An invoice with tax on it counts as taxable.",
          "Stripe doesn't say here how much of a software refund was tax, so tax given back on those isn't taken off. Check Stripe's tax report before filing.",
        );
      }
    }

    if (id === "tips") {
      const f = await facts(m.businessId, from, to);
      const people = new Map<string, { count: number; tips: number; back: number }>();
      for (const s of f.sales) {
        if (!s.tipCents) continue;
        const p = people.get(s.staffId) ?? { count: 0, tips: 0, back: 0 };
        p.count++;
        p.tips += s.tipCents;
        people.set(s.staffId, p);
      }
      const saleStaff = new Map((await db.query("SELECT id, created_by FROM sales WHERE id = ANY($1)", [f.refunds.map((r) => r.saleId)])).rows.map((r) => [r.id, r.created_by]));
      for (const r of f.refunds) {
        if (!r.parts.tipCents) continue;
        const id = saleStaff.get(r.saleId)!;
        const p = people.get(id) ?? { count: 0, tips: 0, back: 0 };
        p.back += r.parts.tipCents;
        people.set(id, p);
      }
      const names = new Map(
        (await db.query("SELECT id, name_enc FROM users WHERE id = ANY($1)", [[...people.keys()]])).rows.map((u) => [u.id, crypto.decrypt(u.name_enc)]),
      );
      const list = [...people.entries()].map(([id, p]) => ({ name: names.get(id) ?? "Someone", ...p })).sort((a, b) => b.tips - a.tips);
      const total = list.reduce((t, p) => t + p.tips - p.back, 0);
      doc.summary = [{ label: "Tips", cents: total }];
      doc.tables = [
        {
          caption: "By person (who checked the client out)",
          columns: [{ label: "Person", type: "text" }, { label: "Sales with a tip", type: "number" }, { label: "Tips", type: "money" }, { label: "Refunded", type: "money" }, { label: "Net tips", type: "money" }],
          rows: list.length
            ? [...list.map((p) => ({ cells: [p.name, p.count, p.tips, neg(p.back), p.tips - p.back] as ReportTable["rows"][number]["cells"] })), { cells: ["Total", list.reduce((t, p) => t + p.count, 0), list.reduce((t, p) => t + p.tips, 0), neg(list.reduce((t, p) => t + p.back, 0)), total], style: "total" }]
            : [{ cells: ["No tips", 0, 0, 0, 0] }],
        },
      ];
      doc.notes = ["Tips belong to the person who earned them. If you work alone and keep your tips, they are part of your taxable income."];
    }

    if (id === "owed") {
      const q = async (sql: string, params: unknown[] = [m.businessId, from, to]) => Number((await db.query<{ c: string }>(sql, params)).rows[0]!.c);
      const pkgOwed = await q(
        `SELECT COALESCE(SUM(cp.price_cents - COALESCE((SELECT SUM(value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)), 0) AS c
           FROM client_packages cp WHERE cp.business_id = $1 AND cp.closed_at IS NULL`,
        [m.businessId],
      );
      const giftOwed = await outstandingGiftsCents(db, m.businessId);
      // Class packs (owner, 2026-12-17): the price less classes used and refunds, for packs still open.
      const packOwed = await q(
        `SELECT COALESCE(SUM(GREATEST(0, p.price_cents - p.refund_cents - COALESCE((SELECT SUM(s.total_cents) FROM class_bookings cb JOIN sales s ON s.id = cb.use_sale_id WHERE cb.pack_id = p.id), 0))), 0) AS c
           FROM class_packs p WHERE p.business_id = $1 AND p.status = 'active'`,
        [m.businessId],
      );
      const packSold = await q(`SELECT COALESCE(SUM(p.price_cents), 0) AS c FROM class_packs p JOIN sales s ON s.id = p.sale_id WHERE p.business_id = $1 AND s.sale_date BETWEEN $2 AND $3`);
      const packUsed = await q(`SELECT COALESCE(SUM(s.total_cents), 0) AS c FROM class_bookings cb JOIN sales s ON s.id = cb.use_sale_id WHERE cb.business_id = $1 AND s.sale_date BETWEEN $2 AND $3`);
      const packBack = await q(`SELECT COALESCE(SUM(refund_cents), 0) AS c FROM class_packs WHERE business_id = $1 AND refunded_classes > 0 AND closed_on BETWEEN $2 AND $3`);
      const packKept = await q(`SELECT COALESCE(SUM(s.total_cents), 0) AS c FROM class_packs p JOIN sales s ON s.id = p.kept_sale_id WHERE p.business_id = $1 AND s.sale_date BETWEEN $2 AND $3`);
      const f = await facts(m.businessId, from, to);
      const p = pl(f);
      const pkgEntered = await q(`SELECT COALESCE(SUM(price_cents), 0) AS c FROM client_packages WHERE business_id = $1 AND source = 'opening' AND created_date BETWEEN $2 AND $3`);
      const pkgUsed = await q(`SELECT COALESCE(SUM(r.value_cents), 0) AS c FROM package_redemptions r JOIN client_packages cp ON cp.id = r.client_package_id WHERE cp.business_id = $1 AND r.redeemed_date BETWEEN $2 AND $3`);
      const pkgBack = await q(`SELECT COALESCE(SUM(f.amount_cents), 0) AS c FROM package_refunds f JOIN client_packages cp ON cp.id = f.client_package_id WHERE cp.business_id = $1 AND f.refund_date BETWEEN $2 AND $3`);
      const giftUsed = await q(`SELECT COALESCE(SUM(r.amount_cents), 0) AS c FROM gift_redemptions r JOIN gift_certificates g ON g.id = r.gift_id WHERE g.business_id = $1 AND r.redeemed_date BETWEEN $2 AND $3`);
      const giftBack = await q(`SELECT COALESCE(SUM(void_refund_cents), 0) AS c FROM gift_certificates WHERE business_id = $1 AND voided_date BETWEEN $2 AND $3`);
      const creditOwed = await q(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM client_credit_entries WHERE business_id = $1`, [m.businessId]);
      const creditSum = (kinds: string[]) => q(`SELECT COALESCE(SUM(amount_cents), 0) AS c FROM client_credit_entries WHERE business_id = $1 AND entry_date BETWEEN $2 AND $3 AND kind = ANY($4)`, [m.businessId, from, to, kinds]);
      const creditIn = await creditSum(["opening", "received", "returned", "reward"]);
      const creditUsed = -(await creditSum(["used"]));
      const creditBack = -(await creditSum(["paid_back"]));
      const creditFixed = await creditSum(["adjusted"]);
      doc.summary = [
        { label: "Owed now, total", cents: pkgOwed + packOwed + giftOwed + creditOwed },
        { label: "Unused packages", cents: pkgOwed },
        ...(packOwed || packSold ? [{ label: "Unused class packs", cents: packOwed }] : []),
        { label: "Gift certificate balances", cents: giftOwed },
        { label: "Account credit", cents: creditOwed },
      ];
      doc.tables = [
        moneyTable(
          "During this period",
          "",
          [
            { cells: ["Packages", p.packagesSold - packSold + pkgEntered, pkgUsed, pkgBack, p.packageKept] },
            ...(packSold || packUsed || packBack || packKept ? [{ cells: ["Class packs", packSold, packUsed, packBack, packKept] as ReportTable["rows"][number]["cells"] }] : []),
            { cells: ["Gift certificates", p.giftsSold, giftUsed, giftBack, p.giftKept + p.giftCounted] },
            { cells: [creditFixed ? `Account credit (corrections ${creditFixed > 0 ? "+" : "-"}${formatCents(Math.abs(creditFixed))})` : "Account credit", creditIn, creditUsed, creditBack, 0] },
          ],
          ["Sold or entered", "Used (became income)", "Paid back", "Kept as income"],
        ),
      ];
      doc.notes = [
        "“Owed now” is today's balance, whatever period is chosen.",
        "This is a liability: services or money you still owe. An accountant may list gift certificates expected to be used within a year as a current liability.",
      ];
    }

    if (id === "top-clients") {
      if (!can(m.role, "phi:read")) throw new HttpError(403, "forbidden", "Only people who can see client details can see this report.");
      const rows = (
        await db.query(
          `SELECT s.client_id, c.name_enc, COUNT(*)::int AS sales, COUNT(s.appointment_id)::int AS visits,
                  SUM(s.total_cents - s.tip_cents)::int AS spent, MAX(s.sale_date) AS last,
                  COALESCE(SUM((SELECT SUM(amount_cents) FROM sale_refunds r WHERE r.sale_id = s.id)), 0)::int AS refunded
             FROM sales s JOIN clients c ON c.id = s.client_id
            WHERE s.business_id = $1 AND s.left_out_at IS NULL AND s.sale_date BETWEEN $2 AND $3 AND s.client_id IS NOT NULL AND ${visibleSql("c", 4)}
            GROUP BY s.client_id, c.name_enc`,
          [m.businessId, from, to, m.userId],
        )
      ).rows
        .map((r) => ({ name: crypto.decrypt(r.name_enc), sales: r.sales, visits: r.visits, spent: r.spent - r.refunded, last: r.last }))
        .sort((a, b) => b.spent - a.spent)
        .slice(0, 25);
      doc.summary = [{ label: "Spent by these clients", cents: rows.reduce((t, r) => t + r.spent, 0) }];
      doc.tables = [
        {
          caption: "Top 25 clients by spending",
          columns: [{ label: "Client", type: "text" }, { label: "Visits checked out", type: "number" }, { label: "Sales", type: "number" }, { label: "Spent (before tips, after refunds)", type: "money" }, { label: "Last sale", type: "text" }],
          rows: rows.length ? rows.map((r) => ({ cells: [r.name, r.visits, r.sales, r.spent, r.last] })) : [{ cells: ["No sales to clients", 0, 0, 0, ""] }],
        },
      ];
    }

    return doc;
  }

  app.get<{ Params: { id: string; report: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/reports/:report", async (req) => {
    const m = await member(req, req.params.id, "read");
    if (!isReportId(req.params.report)) throw new HttpError(404, "not_found");
    const { from, to } = period(req.query);
    const doc = await build(req.params.report, m, from, to);
    await recordAudit(db, {
      action: "report.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId,
      resourceType: req.params.report === "top-clients" ? "client" : "report", ip: req.ip, metadata: { report: req.params.report, from, to },
    });
    return doc;
  });
}
