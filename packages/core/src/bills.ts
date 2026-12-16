// Replace QuickBooks, part 4 (owner's answers 2026-12-16): bills (money owed to vendors), part payments, the
// unpaid-bills-by-age report and 1099 totals. Pure functions; amounts are whole cents.
import { agingBucket, type AgingBucket } from "./invoices.js";
import type { JournalEntry, JournalLine } from "./ledger.js";
import { daysBetween } from "./memberships.js";

export interface BillLineFact {
  category: string;
  cents: number;
}
export interface BillPaymentFact {
  id: string;
  date: string;
  cents: number;
  /** The ledger account it was paid from (key or id): a bank account, cash, or a card. */
  account: string;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const byDate = (a: BillPaymentFact, b: BillPaymentFact) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Splits `cents` across `weights` in proportion, never losing a cent (largest remainders). */
function split(cents: number, weights: number[]): number[] {
  const total = sum(weights);
  if (!total) return weights.map(() => 0);
  const raw = weights.map((w) => (cents * w) / total);
  const out = raw.map(Math.floor);
  let left = cents - sum(out);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const o of order) {
    if (left <= 0) break;
    out[o.i]!++;
    left--;
  }
  return out;
}

/**
 * Each payment's share of each line (cash basis counts the expense when paid, in proportion). Worked out on what's
 * been paid so far, so once a bill is paid in full every line is counted exactly.
 */
export function paymentShares(lines: BillLineFact[], payments: BillPaymentFact[]): Map<string, number[]> {
  const total = sum(lines.map((l) => l.cents));
  const out = new Map<string, number[]>();
  let paid = 0;
  let before = lines.map(() => 0);
  for (const p of [...payments].sort(byDate)) {
    paid += p.cents;
    const now = split(Math.min(paid, total), lines.map((l) => l.cents));
    out.set(p.id, now.map((c, i) => c - before[i]!));
    before = now;
  }
  return out;
}

/** A bill's expenses by category and date, as Profit and loss counts them: accrual on the bill date, cash when paid. */
export function billExpenses(bill: { date: string; lines: BillLineFact[]; opening?: string | null }, payments: BillPaymentFact[], basis: "cash" | "accrual"): Array<{ date: string; category: string; cents: number }> {
  // A bill brought over from QuickBooks was an expense in the old books.
  if (bill.opening) return [];
  if (basis === "accrual") return bill.lines.filter((l) => l.cents).map((l) => ({ date: bill.date, category: l.category, cents: l.cents }));
  const shares = paymentShares(bill.lines, payments);
  const out: Array<{ date: string; category: string; cents: number }> = [];
  for (const p of payments) (shares.get(p.id) ?? []).forEach((c, i) => c && out.push({ date: p.date, category: bill.lines[i]!.category, cents: c }));
  return out;
}

function merged(lines: JournalLine[]): JournalLine[] {
  const m = new Map<string, JournalLine>();
  for (const l of lines) {
    const k = `${l.account}|${l.debit ? "d" : "c"}`;
    const have = m.get(k);
    if (have) {
      have.debit += l.debit;
      have.credit += l.credit;
    } else m.set(k, { ...l });
  }
  return [...m.values()].filter((l) => l.debit || l.credit);
}

/**
 * The books for one bill: accrual counts the expense on the bill date (owed in Bills to pay) and each payment
 * pays it down; cash counts the expense when paid, from the account it was paid from. Keys are stable for syncing.
 */
export function billEntries(bill: { date: string; lines: BillLineFact[]; opening?: string | null }, payments: BillPaymentFact[]): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  const total = sum(bill.lines.map((l) => l.cents));
  if (bill.opening) {
    // Brought over from QuickBooks (part 6): owed from Opening balance equity on the books start date (it was an
    // expense in the old books), and each payment just pays it down, on both bases.
    if (total > 0) out.set("open", { date: bill.opening, basis: "both", lines: [{ account: "opening_equity", debit: total, credit: 0 }, { account: "payable", debit: 0, credit: total }] });
    for (const p of payments) {
      if (p.cents > 0) out.set(`pay:${p.id}`, { date: p.date, basis: "both", lines: [{ account: "payable", debit: p.cents, credit: 0 }, { account: p.account, debit: 0, credit: p.cents }] });
    }
    return out;
  }
  if (total > 0) {
    out.set("accrual:bill", { date: bill.date, basis: "accrual", lines: merged([...bill.lines.map((l) => ({ account: `expense_${l.category}`, debit: l.cents, credit: 0 })), { account: "payable", debit: 0, credit: total }]) });
  }
  const shares = paymentShares(bill.lines, payments);
  for (const p of payments) {
    if (p.cents <= 0) continue;
    out.set(`accrual:pay:${p.id}`, { date: p.date, basis: "accrual", lines: [{ account: "payable", debit: p.cents, credit: 0 }, { account: p.account, debit: 0, credit: p.cents }] });
    const s = shares.get(p.id) ?? [];
    out.set(`cash:pay:${p.id}`, {
      date: p.date,
      basis: "cash",
      lines: merged([...bill.lines.map((l, i) => ({ account: `expense_${l.category}`, debit: s[i] ?? 0, credit: 0 })), { account: p.account, debit: 0, credit: p.cents }]),
    });
  }
  return out;
}

// ---- Due dates and the aging report ---------------------------------------------------------

export const addDaysTo = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** How many days before the due date a bill counts as due soon (home card and email). */
export const BILL_DUE_SOON_DAYS = 3;

export type BillState = "paid" | "overdue" | "due_soon" | "open";
export function billState(b: { dueDate: string; balanceCents: number }, today: string): BillState {
  if (b.balanceCents <= 0) return "paid";
  const d = daysBetween(today, b.dueDate);
  if (d < 0) return "overdue";
  if (d <= BILL_DUE_SOON_DAYS) return "due_soon";
  return "open";
}

export interface BillAgingRow {
  vendorId: string | null;
  vendor: string;
  buckets: Record<AgingBucket, number>;
  totalCents: number;
}

/** Unpaid bills by how late they are, one row per vendor (largest first), with totals. */
export function billAgingReport(bills: Array<{ vendorId: string | null; vendor: string; dueDate: string; balanceCents: number }>, asOf: string): { rows: BillAgingRow[]; totals: Record<AgingBucket, number>; totalCents: number } {
  const empty = (): Record<AgingBucket, number> => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 });
  const rows = new Map<string, BillAgingRow>();
  const totals = empty();
  for (const b of bills) {
    if (b.balanceCents <= 0) continue;
    const k = b.vendorId ?? `name:${b.vendor}`;
    const r: BillAgingRow = rows.get(k) ?? { vendorId: b.vendorId, vendor: b.vendor, buckets: empty(), totalCents: 0 };
    const bucket = agingBucket(daysBetween(b.dueDate, asOf));
    r.buckets[bucket] += b.balanceCents;
    r.totalCents += b.balanceCents;
    totals[bucket] += b.balanceCents;
    rows.set(k, r);
  }
  const list = [...rows.values()].sort((a, b) => b.totalCents - a.totalCents || a.vendor.localeCompare(b.vendor));
  return { rows: list, totals, totalCents: sum(list.map((r) => r.totalCents)) };
}

// ---- 1099s ----------------------------------------------------------------------------------

/**
 * The amount paid to a vendor in a year at which a 1099-NEC is needed: $600 through 2025, $2,000 for payments
 * made from 2026 on (raised by the 2025 tax law). Check with your accountant.
 */
export const form1099Threshold = (year: number): number => (year >= 2026 ? 200000 : 60000);

/** A tax ID as 9 digits (SSN or EIN, dashes and spaces allowed), or null when it isn't one. */
export function normalizeTin(value: string): string | null {
  const d = value.replace(/[\s-]/g, "");
  return /^\d{9}$/.test(d) && !/^0{9}$/.test(d) ? d : null;
}

/** The last four digits only, for showing: •••-••-1234. */
export const maskTin = (last4: string | null): string => (last4 ? `•••-••-${last4}` : "");
