/**
 * Accounting: expense categories, report periods and the money math behind
 * the reports. Amounts are integer cents. Income is counted when it is earned:
 * a visit paid with a package session or a gift certificate is income on the
 * day of the visit; selling a package or a gift certificate is money owed to
 * the client (a liability) until it is used.
 */

// ---- Expenses ----------------------------------------------------------------------

/** Common small-business expense categories (close to the IRS Schedule C lines). */
export const EXPENSE_CATEGORIES = [
  { id: "rent", label: "Rent or space" },
  { id: "supplies", label: "Supplies (oils, lotions, linens)" },
  { id: "laundry", label: "Laundry and cleaning" },
  { id: "advertising", label: "Advertising and marketing" },
  { id: "insurance", label: "Insurance" },
  { id: "licenses", label: "Licenses, dues and fees" },
  { id: "education", label: "Continuing education" },
  { id: "software", label: "Software and subscriptions" },
  { id: "utilities", label: "Utilities, phone and internet" },
  { id: "equipment", label: "Equipment and furniture" },
  { id: "repairs", label: "Repairs and maintenance" },
  { id: "bank_fees", label: "Bank and card fees" },
  { id: "travel", label: "Travel and mileage" },
  { id: "meals", label: "Meals" },
  { id: "contract_labor", label: "Contract labor" },
  { id: "wages", label: "Wages and payroll" },
  { id: "taxes", label: "Taxes and licenses paid" },
  { id: "other", label: "Other" },
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]["id"];
export const EXPENSE_CATEGORY_IDS = EXPENSE_CATEGORIES.map((c) => c.id) as ExpenseCategory[];
export const expenseCategoryLabel = (id: string): string => EXPENSE_CATEGORIES.find((c) => c.id === id)?.label ?? "Other";

/** How an expense was paid. */
export const EXPENSE_METHODS = ["card", "bank", "cash", "check", "venmo", "cashapp", "other"] as const;
export type ExpenseMethod = (typeof EXPENSE_METHODS)[number];
export const EXPENSE_METHOD_LABELS: Record<ExpenseMethod, string> = {
  card: "Debit or credit card",
  bank: "Bank transfer",
  cash: "Cash",
  check: "Check",
  venmo: "Venmo",
  cashapp: "Cash App",
  other: "Other",
};

// ---- Periods -------------------------------------------------------------------------

export interface Period {
  id: string;
  label: string;
  from: string;
  to: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
/** Days in a month (month 1-12). */
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthEnd = (y: number, m: number) => ymd(y, m, daysInMonth(y, m));

/** One-tap report periods, worked out from today's date (YYYY-MM-DD) in the business's time zone. */
export function reportPeriods(today: string): Period[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const q = Math.floor((m - 1) / 3); // 0-3
  const lm = m === 1 ? 12 : m - 1;
  const lmy = m === 1 ? y - 1 : y;
  const lq = q === 0 ? 3 : q - 1;
  const lqy = q === 0 ? y - 1 : y;
  return [
    { id: "this-month", label: "This month", from: ymd(y, m, 1), to: monthEnd(y, m) },
    { id: "last-month", label: "Last month", from: ymd(lmy, lm, 1), to: monthEnd(lmy, lm) },
    { id: "this-quarter", label: "This quarter", from: ymd(y, q * 3 + 1, 1), to: monthEnd(y, q * 3 + 3) },
    { id: "last-quarter", label: "Last quarter", from: ymd(lqy, lq * 3 + 1, 1), to: monthEnd(lqy, lq * 3 + 3) },
    { id: "this-year", label: "This year", from: ymd(y, 1, 1), to: ymd(y, 12, 31) },
    { id: "last-year", label: "Last year", from: ymd(y - 1, 1, 1), to: ymd(y - 1, 12, 31) },
  ];
}

/** Each month (YYYY-MM) that a period touches, in order. */
export function monthsIn(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const end = to.slice(0, 7);
  while (`${String(y).padStart(4, "0")}-${pad(m)}` <= end && out.length < 1200) {
    out.push(`${String(y).padStart(4, "0")}-${pad(m)}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

// ---- Sales -----------------------------------------------------------------------------

export interface SaleLineFact {
  kind: "service" | "product" | "custom" | "package" | "gift" | "fee" | "membership" | "surcharge" | "deposit";
  name: string;
  unitCents: number;
  quantity: number;
  discountCents: number;
  taxable: boolean;
}

export interface SaleFact {
  id: string;
  date: string;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  orderDiscountCents: number;
  lines: SaleLineFact[];
}

export interface SaleParts {
  /** Before discounts. */
  servicesCents: number;
  productsCents: number;
  /** No-show and late-cancel fees. */
  feesCents: number;
  /** Membership dues and membership fees (sign-up, early cancel). */
  membershipsCents: number;
  /** Credit card surcharges (never discounted or taxed). */
  surchargesCents: number;
  otherCents: number;
  /** Line and whole-sale discounts on earned items. */
  discountCents: number;
  /** Earned income after discounts. */
  incomeCents: number;
  /** Packages and gift certificates sold: owed to clients, not income. */
  packagesCents: number;
  giftsCents: number;
  /** Deposits paid when booking online: owed to clients until used at checkout or kept. */
  depositsCents: number;
  /** Earned items that were taxed (after discounts), and items that were not. */
  taxableCents: number;
  nonTaxableCents: number;
  taxCents: number;
  tipCents: number;
}

/** Splits one sale into income, prepaid (owed) amounts, tax and tip. */
export function saleParts(s: SaleFact): SaleParts {
  const p: SaleParts = {
    servicesCents: 0, productsCents: 0, feesCents: 0, membershipsCents: 0, surchargesCents: 0, otherCents: 0, discountCents: s.orderDiscountCents, incomeCents: 0,
    packagesCents: 0, giftsCents: 0, depositsCents: 0, taxableCents: 0, nonTaxableCents: 0, taxCents: s.taxCents, tipCents: s.tipCents,
  };
  // Surcharges take no share of the discount and no tax (as at checkout).
  const lines = s.lines.filter((l) => l.kind !== "surcharge");
  for (const l of s.lines) if (l.kind === "surcharge") {
    p.surchargesCents += l.unitCents * l.quantity;
    p.nonTaxableCents += l.unitCents * l.quantity;
  }
  const nets = lines.map((l) => l.unitCents * l.quantity - l.discountCents);
  const afterLines = nets.reduce((a, b) => a + b, 0);
  // The whole-sale discount is shared across lines as at checkout (last line takes the leftover cent).
  let shared = 0;
  lines.forEach((l, i) => {
    const gross = l.unitCents * l.quantity;
    const share = i === lines.length - 1 ? s.orderDiscountCents - shared : afterLines === 0 ? 0 : Math.floor((s.orderDiscountCents * nets[i]!) / afterLines);
    shared += share;
    const net = nets[i]! - share;
    if (l.kind === "package") p.packagesCents += net;
    else if (l.kind === "gift") p.giftsCents += net;
    else if (l.kind === "deposit") p.depositsCents += net;
    else {
      if (l.kind === "service") p.servicesCents += gross;
      else if (l.kind === "product") p.productsCents += gross;
      else if (l.kind === "fee") p.feesCents += gross;
      else if (l.kind === "membership") p.membershipsCents += gross;
      else p.otherCents += gross;
      p.discountCents += l.discountCents;
      if (l.taxable) p.taxableCents += net;
      else p.nonTaxableCents += net;
    }
  });
  // (Discounts on packages and gift certificates are already netted out of what is owed for them.)
  p.incomeCents = p.servicesCents + p.productsCents + p.feesCents + p.membershipsCents + p.surchargesCents + p.otherCents - p.discountCents;
  return p;
}

export interface RefundParts {
  incomeCents: number;
  prepaidCents: number;
  taxCents: number;
  tipCents: number;
}

/**
 * Splits a refund of part of a sale in proportion to what the sale was made of
 * (income, prepaid items, tax, tip). The income share takes any leftover cent.
 */
export function refundParts(parts: SaleParts, totalCents: number, amountCents: number): RefundParts {
  if (totalCents <= 0) return { incomeCents: amountCents, prepaidCents: 0, taxCents: 0, tipCents: 0 };
  const share = (x: number) => Math.floor((amountCents * x) / totalCents);
  const taxCents = share(parts.taxCents);
  const tipCents = share(parts.tipCents);
  const prepaidCents = share(parts.packagesCents + parts.giftsCents + (parts.depositsCents ?? 0));
  return { incomeCents: amountCents - taxCents - tipCents - prepaidCents, prepaidCents, taxCents, tipCents };
}

// ---- Reports ---------------------------------------------------------------------------

export type ColumnType = "text" | "money" | "number" | "percent";
export type Cell = string | number | null;

export interface ReportTable {
  caption: string;
  columns: Array<{ label: string; type: ColumnType }>;
  /** Percent cells are tenths of a percent (125 = 12.5%). */
  rows: Array<{ cells: Cell[]; style?: "heading" | "subtotal" | "total" }>;
}

export interface ReportDoc {
  id: ReportId;
  title: string;
  from: string;
  to: string;
  /** Headline numbers shown as cards. */
  summary: Array<{ label: string; cents: number; tone?: "good" | "bad"; /** A count, not money. */ count?: boolean }>;
  tables: ReportTable[];
  /** A simple bar chart: one bar group per label. */
  chart?: { caption: string; labels: string[]; series: Array<{ name: string; values: number[] }> };
  notes: string[];
}

export const REPORTS = [
  { id: "profit-loss", title: "Profit and loss", icon: "📈", description: "Did you make money? Income minus expenses.", period: "this-month" },
  { id: "monthly", title: "Month by month", icon: "📅", description: "Income, expenses and profit for each month.", period: "this-year" },
  { id: "money-in-out", title: "Money in and out", icon: "💵", description: "Cash, checks, Venmo, Cash App and cards: to match your bank and cash drawer.", period: "this-month" },
  { id: "sales-by-item", title: "Sales by service and product", icon: "🧾", description: "What sold, how many, and for how much.", period: "this-month" },
  { id: "expenses", title: "Expenses by category", icon: "🧮", description: "Where the money went, ready for your taxes.", period: "this-month" },
  { id: "sales-tax", title: "Sales tax", icon: "🏛️", description: "Taxable sales and tax collected, for filing.", period: "this-quarter" },
  { id: "tips", title: "Tips", icon: "🙏", description: "Tips collected for each person.", period: "this-month" },
  { id: "owed", title: "What you owe clients", icon: "🎁", description: "Unused packages, gift certificates and account credit.", period: "this-month" },
  { id: "top-clients", title: "Top clients", icon: "⭐", description: "Who spent the most, and how often they came.", period: "this-year" },
  { id: "mileage", title: "Mileage log", icon: "🚗", description: "Business trips, miles and the standard mileage deduction.", period: "this-year" },
] as const;
export type ReportId = (typeof REPORTS)[number]["id"];
export const isReportId = (s: string): s is ReportId => REPORTS.some((r) => r.id === s);

/** Turns a report into CSV text (tables one after another), safe to open in Excel. */
export function reportToCsv(doc: ReportDoc): string {
  const esc = (v: string) => {
    // Neutralize spreadsheet formulas (CSV injection) and quote when needed.
    const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const cell = (c: Cell, type: ColumnType) =>
    c === null ? "" : typeof c === "number" ? (type === "money" ? (c / 100).toFixed(2) : type === "percent" ? `${(c / 10).toFixed(1)}%` : String(c)) : esc(c);
  const lines = [[esc(doc.title)], [`${doc.from} to ${doc.to}`], []].map((r) => r.join(","));
  for (const s of doc.summary) lines.push([esc(s.label), s.count ? String(s.cents) : (s.cents / 100).toFixed(2)].join(","));
  for (const t of doc.tables) {
    lines.push("", esc(t.caption), t.columns.map((c) => esc(c.label)).join(","));
    for (const r of t.rows) lines.push(r.cells.map((c, i) => cell(c, t.columns[i]?.type ?? "text")).join(","));
  }
  for (const n of doc.notes) lines.push("", esc(n));
  return lines.join("\r\n") + "\r\n";
}

// ---- Repeating expenses ------------------------------------------------------------------

export type ExpenseFrequency = "weekly" | "monthly" | "yearly";
export const EXPENSE_FREQUENCIES: readonly ExpenseFrequency[] = ["weekly", "monthly", "yearly"];

/** A repeating expense: it falls on the start date's weekday, day of the month, or date of the year. */
export interface ExpenseRepeat {
  frequency: ExpenseFrequency;
  startDate: string;
  /** Last day it can fall on (stopped), or null for no end. */
  endDate: string | null;
}

/**
 * Dates a repeating expense falls on between `from` and `to` (inclusive), oldest first.
 * Monthly on the 31st falls on the last day of shorter months; yearly on February 29
 * falls on February 28 in other years.
 */
export function expenseRepeatDates(r: ExpenseRepeat, from: string, to: string): string[] {
  const lo = r.startDate > from ? r.startDate : from;
  const hi = r.endDate && r.endDate < to ? r.endDate : to;
  if (lo > hi) return [];
  const [sy, sm, sd] = r.startDate.split("-").map(Number) as [number, number, number];
  const out: string[] = [];
  if (r.frequency === "weekly") {
    const step = 7 * 86_400_000;
    const start = Date.UTC(sy, sm - 1, sd);
    const first = Math.max(0, Math.ceil((Date.parse(`${lo}T00:00:00Z`) - start) / step));
    for (let t = start + first * step; ; t += step) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (d > hi) break;
      out.push(d);
    }
    return out;
  }
  const [ly, lm] = lo.split("-").map(Number) as [number, number];
  let y = ly;
  let m = r.frequency === "monthly" ? lm : sm;
  if (r.frequency === "yearly" && ymd(y, m, 1) < ymd(ly, lm, 1)) y++;
  for (;;) {
    const d = ymd(y, m, Math.min(sd, daysInMonth(y, m)));
    if (d > hi) break;
    if (d >= lo) out.push(d);
    if (r.frequency === "monthly") {
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    } else y++;
  }
  return out;
}

/** "Every month on the 1st", "Every week on Monday", "Every year on March 15". */
export function describeExpenseRepeat(r: Pick<ExpenseRepeat, "frequency" | "startDate">): string {
  const [y, m, d] = r.startDate.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (r.frequency === "weekly") return `Every week on ${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(date)}`;
  if (r.frequency === "yearly") return `Every year on ${new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" }).format(date)}`;
  const suffix = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
  return d >= 29 ? `Every month on the ${d}${suffix} (or the last day of shorter months)` : `Every month on the ${d}${suffix}`;
}

// ---- Mileage --------------------------------------------------------------------------

/**
 * Miles are kept in tenths (12.3 miles = 123) and the rate in tenths of a cent per mile
 * (70 cents = 700, 72.5 cents = 725), so nothing is lost to rounding until the end.
 */
export function mileageCents(milesTenths: number, rateTenthCents: number): number {
  return Math.floor((milesTenths * rateTenthCents + 50) / 100);
}

/** "12.3" -> 123 tenths of a mile, or null. Up to one decimal, at most 9,999.9 miles. */
export function parseMiles(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,4}(\.\d)?$/.test(t)) return null;
  const v = Math.round(Number(t) * 10);
  return v > 0 ? v : null;
}

/** "70" or "72.5" cents per mile -> 700 or 725 tenths of a cent, or null. */
export function parseRateCents(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,3}(\.\d)?$/.test(t)) return null;
  const v = Math.round(Number(t) * 10);
  return v > 0 && v <= 5000 ? v : null;
}

export const formatMiles = (tenths: number) => `${(tenths / 10).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
export const formatRate = (tenthCents: number) => `${(tenthCents / 10).toLocaleString("en-US", { maximumFractionDigits: 1 })}¢`;
