/**
 * Live bank connection (Replace QuickBooks part 8, owner 2026-12-17). A business connects its bank through Plaid
 * or Stripe Financial Connections (No SAS Business picks which; both are built). New lines come in by themselves
 * each day and go through the same matching and sorting as an uploaded statement. Only for businesses where
 * HIPAA is off, since the providers don't sign a BAA and bank descriptions can name clients.
 */
import type { StatementLine } from "./bank.js";

export type BankLinkProvider = "plaid" | "stripe";
export const BANK_LINK_PROVIDER_LABELS: Record<BankLinkProvider, string> = { plaid: "Plaid", stripe: "Stripe Financial Connections" };

/** The furthest back a first pull goes (Plaid's limit is 730 days). */
export const BANK_LINK_MAX_DAYS = 730;

const DAY = 86_400_000;
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);

/**
 * Where the first pull starts: the month they picked ("YYYY-MM"), else the books start date, else January 1 of
 * this year; never more than 730 days back, never after today.
 */
export function bankLinkStart(today: string, booksStart: string | null, month?: string | null): string {
  const earliest = toDay(ms(today) - (BANK_LINK_MAX_DAYS - 1) * DAY);
  let start = month && /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : (booksStart ?? `${today.slice(0, 4)}-01-01`);
  if (start < earliest) start = earliest;
  if (start > today) start = today;
  return start;
}

/** Days of history to ask the provider for, from the start date to today (30 at least). */
export function bankLinkDays(start: string, today: string): number {
  return Math.min(BANK_LINK_MAX_DAYS, Math.max(30, Math.round((ms(today) - ms(start)) / DAY) + 1));
}

/** The months to offer for "start from": the last 24, newest first, as YYYY-MM. */
export function bankLinkMonths(today: string): string[] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: 24 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return d.toISOString().slice(0, 7);
  });
}

export interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  /** Plaid: positive is money out of the account. */
  amount: number;
  date: string;
  name?: string | null;
  merchant_name?: string | null;
  pending?: boolean;
  iso_currency_code?: string | null;
}

export interface StripeFcTransaction {
  id: string;
  account: string;
  /** Stripe: positive is money into the account, in cents. */
  amount: number;
  currency?: string;
  description?: string | null;
  status: "pending" | "posted" | "void";
  transacted_at: number;
}

const cents = (dollars: number) => Math.round(dollars * 100);

/** A Plaid transaction as a statement line (money in positive), or null while it's pending or not in dollars. */
export function plaidLine(t: PlaidTransaction): StatementLine | null {
  if (t.pending) return null;
  if (t.iso_currency_code && t.iso_currency_code !== "USD") return null;
  return { date: t.date, amountCents: -cents(t.amount), description: (t.merchant_name || t.name || "").trim(), ref: `plaid:${t.transaction_id}` };
}

/** A Stripe Financial Connections transaction as a statement line, or null unless it's posted and in dollars. */
export function stripeFcLine(t: StripeFcTransaction, timeZone = "UTC"): StatementLine | null {
  if (t.status !== "posted") return null;
  if (t.currency && t.currency !== "usd") return null;
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t.transacted_at * 1000));
  return { date, amountCents: t.amount, description: (t.description ?? "").trim(), ref: `stripe:${t.id}` };
}

/**
 * Lines a connection brings that are already in from an uploaded statement: same amount, within `days` days,
 * each uploaded line claimed once (the nearest date first). Returns, for each new line, the index of the
 * uploaded line it repeats, or -1.
 */
export function alreadyUploaded(lines: Array<{ date: string; amountCents: number }>, uploaded: Array<{ date: string; amountCents: number }>, days = 3): number[] {
  const taken = new Set<number>();
  return lines.map((l) => {
    let best = -1;
    let bestGap = Infinity;
    uploaded.forEach((u, i) => {
      if (taken.has(i) || u.amountCents !== l.amountCents) return;
      const gap = Math.abs(ms(u.date) - ms(l.date)) / DAY;
      if (gap <= days && gap < bestGap) {
        best = i;
        bestGap = gap;
      }
    });
    if (best >= 0) taken.add(best);
    return best;
  });
}

/** Which kind of books account a provider's account goes to: a card is owed (liability), the rest is money (asset). */
export const bankLinkAccountType = (kind: "depository" | "credit" | "other"): "asset" | "liability" => (kind === "credit" ? "liability" : "asset");
