/**
 * Invoices: bills sent to a client (a person or an organization) to be paid later,
 * by check, bank transfer, Venmo, Cash App, Zelle, cash or card. Amounts are
 * integer cents; quantities are hundredths (1.5 hours = 150).
 *
 * An invoice is income on its invoice date (when it is earned), and the money
 * comes in when each payment is recorded. Until it is paid in full, what is left
 * is money the client owes the business.
 */

export const INVOICE_PAYMENT_METHODS = ["check", "bank", "zelle", "venmo", "cashapp", "cash", "card_external", "other", "credit"] as const;
export type InvoicePaymentMethod = (typeof INVOICE_PAYMENT_METHODS)[number];
export const INVOICE_PAYMENT_METHOD_LABELS: Record<InvoicePaymentMethod, string> = {
  check: "Check",
  bank: "Bank transfer (ACH)",
  zelle: "Zelle",
  venmo: "Venmo",
  cashapp: "Cash App",
  cash: "Cash",
  card_external: "Card (other device)",
  other: "Other",
  credit: "Account credit",
};

/** Payment terms: days from the invoice date to the due date. */
export const INVOICE_TERMS = [
  { days: 0, label: "Due on receipt" },
  { days: 7, label: "Net 7 (due in 7 days)" },
  { days: 15, label: "Net 15 (due in 15 days)" },
  { days: 30, label: "Net 30 (due in 30 days)" },
  { days: 45, label: "Net 45 (due in 45 days)" },
  { days: 60, label: "Net 60 (due in 60 days)" },
] as const;
export const INVOICE_TERM_DAYS = INVOICE_TERMS.map((t) => t.days) as number[];

export const MAX_INVOICE_LINES = 100;
export const MAX_INVOICE_CENTS = 100_000_000; // $1,000,000

export interface InvoiceLineInput {
  /** The date the work was done (YYYY-MM-DD), if given. */
  serviceDate?: string | null;
  /** One of the business's services, or null for anything else (described in words). */
  serviceId?: string | null;
  description: string;
  /** Hundredths: 1 = 100, 1.5 = 150. */
  quantityHundredths: number;
  unitCents: number;
  taxable: boolean;
  /** Only for the business (for example, which therapist to pay); never printed or emailed. */
  privateNote?: string;
}

export interface InvoiceTotals {
  /** Each line's amount (quantity x price, rounded to the cent). */
  lineCents: number[];
  subtotalCents: number;
  taxableCents: number;
  taxCents: number;
  totalCents: number;
}

const roundDiv = (n: number, d: number) => Math.floor((n * 2 + d) / (2 * d)); // half up, n >= 0

/** Line amounts, subtotal, sales tax (on taxable lines, at the business's rate) and total. */
export function invoiceTotals(lines: readonly InvoiceLineInput[], taxRateBps: number): InvoiceTotals {
  const lineCents = lines.map((l) => roundDiv(l.quantityHundredths * l.unitCents, 100));
  const subtotalCents = lineCents.reduce((a, b) => a + b, 0);
  const taxableCents = lineCents.reduce((a, c, i) => a + (lines[i]!.taxable ? c : 0), 0);
  const taxCents = roundDiv(taxableCents * taxRateBps, 10000);
  return { lineCents, subtotalCents, taxableCents, taxCents, totalCents: subtotalCents + taxCents };
}

/** A problem with the lines, in plain words, or null when they are fine. */
export function invoiceLinesProblem(lines: readonly InvoiceLineInput[]): string | null {
  if (!lines.length) return "Add at least one line.";
  if (lines.length > MAX_INVOICE_LINES) return `An invoice can have up to ${MAX_INVOICE_LINES} lines.`;
  for (const [i, l] of lines.entries()) {
    const n = i + 1;
    if (l.serviceDate && !/^\d{4}-\d{2}-\d{2}$/.test(l.serviceDate)) return `Line ${n}: enter the date like 2026-12-07.`;
    if (!l.description.trim()) return `Line ${n}: choose a service, or describe what you are charging for.`;
    if ((l.privateNote ?? "").length > 1000) return `Line ${n}: keep the private notes to 1,000 characters.`;
    if (l.description.length > 300) return `Line ${n}: keep the description to 300 characters.`;
    if (!Number.isInteger(l.quantityHundredths) || l.quantityHundredths < 1 || l.quantityHundredths > 10_000_00) return `Line ${n}: enter a quantity from 0.01 to 10,000.`;
    if (!Number.isInteger(l.unitCents) || l.unitCents < 0 || l.unitCents > MAX_INVOICE_CENTS) return `Line ${n}: enter a price from $0.00 to $1,000,000.`;
  }
  return null;
}

/** "1.5" -> 150, "2" -> 200; null when it is not a quantity with up to 2 decimals. */
export function parseQuantity(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t) && !/^\.\d{1,2}$/.test(t)) return null;
  const [w = "0", f = ""] = t.split(".");
  return Number(w || "0") * 100 + Number(f.padEnd(2, "0") || "0");
}

/** 150 -> "1.5", 200 -> "2". */
export function formatQuantity(hundredths: number): string {
  const w = Math.floor(hundredths / 100);
  const f = hundredths % 100;
  return f === 0 ? String(w) : `${w}.${String(f).padStart(2, "0").replace(/0$/, "")}`;
}

/** YYYY-MM-DD plus a number of days. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The invoice number as shown: INV-0042. */
export function formatInvoiceNumber(n: number): string {
  return `INV-${String(n).padStart(4, "0")}`;
}

export type InvoiceState = "draft" | "sent" | "void";
export type InvoiceStatus = "draft" | "unpaid" | "partly_paid" | "overdue" | "paid" | "void";
export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: "Draft",
  unpaid: "Unpaid",
  partly_paid: "Partly paid",
  overdue: "Overdue",
  paid: "Paid",
  void: "Void",
};

/** What to show for an invoice: draft, paid, overdue (past the due date with money left), and so on. */
export function invoiceStatus(v: { state: InvoiceState; totalCents: number; paidCents: number; dueDate: string }, today: string): InvoiceStatus {
  if (v.state === "void") return "void";
  if (v.state === "draft") return "draft";
  if (v.paidCents >= v.totalCents) return "paid";
  if (v.dueDate < today) return "overdue";
  return v.paidCents > 0 ? "partly_paid" : "unpaid";
}

/** Days past due (0 when not yet due). */
export function daysOverdue(dueDate: string, today: string): number {
  return Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000));
}
