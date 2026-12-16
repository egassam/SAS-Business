// Replace QuickBooks, part 6 (owner's answers 2026-12-16): bringing another business over from QuickBooks Online.
// Balances on a start date and what's still open (unpaid invoices and bills); older history stays in QuickBooks.
// Each QuickBooks account is matched to one of the app's by type and name, and the person checks the list
// before anything is saved. Pure functions; amounts are whole cents.
import { parseAmountCents } from "./imports.js";
import { guessExpenseCategory, parseDateCell, type ColumnMap } from "./smart-import.js";
import type { AccountType, JournalEntry, JournalLine } from "./ledger.js";

const norm = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const cell = (r: string[], i: number | null | undefined) => (i === null || i === undefined ? "" : String(r[i] ?? "").replace(/\s+/g, " ").trim());
const isTotal = (s: string) => /^(total|grand total|subtotal|net income)\b/i.test(s.trim());
const filled = (r: string[]) => r.filter((v) => String(v ?? "").trim()).length;

// ---- Accounts --------------------------------------------------------------------------------

export interface QbAccount {
  /** As QuickBooks shows it, sub-accounts with their parent ("Utilities:Electric"). */
  name: string;
  number: string;
  /** QuickBooks' own type ("Bank", "Accounts receivable (A/R)", "Credit Card", ...), when the file has it. */
  qbType: string;
  /** The balance as a debit-positive amount (debit minus credit), when the file has one. */
  cents: number | null;
}

/** "1000 Checking" with no number column: the number in front. */
function splitNumber(name: string, number: string): { name: string; number: string } {
  if (number) return { name, number };
  const m = /^(\d{3,7})\s+(.+)$/.exec(name);
  return m ? { name: m[2]!, number: m[1]! } : { name, number: "" };
}

/** The QuickBooks Account List report (or chart of accounts export). */
export function readQbAccounts(rows: string[][], headerRow: number, c: ColumnMap): QbAccount[] {
  const out: QbAccount[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(headerRow + 1)) {
    const raw = cell(r, c.name);
    if (!raw || isTotal(raw)) continue;
    const { name, number } = splitNumber(raw, cell(r, c.number));
    if (seen.has(norm(name))) continue;
    seen.add(norm(name));
    const qbType = cell(r, c.type);
    const bal = parseAmountCents(cell(r, c.balance));
    out.push({ name: name.slice(0, 100), number: number.slice(0, 10), qbType, cents: bal === null ? null : debitSideOfQbType(qbType, name) ? bal : -bal });
  }
  return out;
}

export interface QbTrialBalance {
  /** The "As of" date in the report's title, when it has one. */
  asOf: string | null;
  accounts: QbAccount[];
  debitCents: number;
  creditCents: number;
}

/** The QuickBooks Trial Balance report: one row per account, a Debit and a Credit column. */
export function readQbTrialBalance(rows: string[][], headerRow: number, c: ColumnMap): QbTrialBalance {
  let asOf: string | null = null;
  for (const r of rows.slice(0, Math.max(headerRow, 0))) {
    const t = r.map((v) => String(v ?? "")).join(" ");
    const m = /as of\s+(.+?)\s*$/i.exec(t.trim());
    const d = m ? parseDateCell(m[1]!.replace(/,\s*$/, "")) : null;
    if (d) asOf = d.date;
  }
  const nameCol = c.name ?? 0;
  const accounts: QbAccount[] = [];
  let debitCents = 0;
  let creditCents = 0;
  for (const r of rows.slice(headerRow + 1)) {
    const raw = cell(r, nameCol);
    if (!raw || isTotal(raw)) continue;
    const d = parseAmountCents(cell(r, c.debit)) ?? 0;
    const k = parseAmountCents(cell(r, c.credit)) ?? 0;
    if (!d && !k && filled(r) <= 1) continue;
    debitCents += d;
    creditCents += k;
    const { name, number } = splitNumber(raw, "");
    const same = accounts.find((a) => norm(a.name) === norm(name));
    if (same) same.cents = (same.cents ?? 0) + d - k;
    else accounts.push({ name: name.slice(0, 100), number, qbType: "", cents: d - k });
  }
  return { asOf, accounts, debitCents, creditCents };
}

/** The day after a date ("as of December 31" means the books here start January 1). */
export function dayAfter(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** QuickBooks' account types, as the app's. */
const QB_TYPES: Array<[RegExp, AccountType]> = [
  [/^bank|accounts receivable|a r\b|other current asset|fixed asset|other asset/, "asset"],
  [/accounts payable|a p\b|credit card|other current liabilit|long term liabilit|liabilit/, "liability"],
  [/^equity/, "equity"],
  [/other income/, "other_income"],
  [/other expense/, "other_expense"],
  [/^income/, "income"],
  [/cost of goods|^expense/, "expense"],
];

/** The app's type for a QuickBooks account: from its QuickBooks type, else a guess from its number and name. */
export function qbAccountType(a: { name: string; number: string; qbType: string; cents: number | null }): AccountType {
  const t = norm(a.qbType);
  for (const [re, type] of QB_TYPES) if (t && re.test(t)) return type;
  const n = norm(a.name);
  // Fees, charges and the usual expense words first ("Bank Fees" is an expense, not a bank account).
  if (/\bfees?\b|charges?\b|expense|\brent\b|lease\b|utilit|insurance|suppl|advertis|marketing|meals|travel|repairs|postage|dues\b|cost of/.test(n) && !/payable|prepaid|accrued/.test(n)) return "expense";
  if (/receivable|checking|savings|\bbank\b|petty cash|cash on hand|undeposited|prepaid|inventory|equipment|furniture|vehicle|computer|building|deposit/.test(n) && !/payable/.test(n)) return "asset";
  if (/accumulated depreciation/.test(n)) return "asset";
  if (/payable|credit card|\bvisa\b|mastercard|\bamex\b|american express|discover|\bloan\b|note payable|line of credit|sales tax|payroll liabilit|owed/.test(n)) return "liability";
  if (/equity|capital|draw|distribution|retained|dividend|stock|owner/.test(n)) return "equity";
  if (/interest earned|interest income|other income/.test(n)) return "other_income";
  if (/other expense/.test(n)) return "other_expense";
  if (/income|sales|revenue|fees earned|services/.test(n)) return "income";
  const num = Number(a.number.slice(0, 1));
  if (a.number && num >= 1 && num <= 8) return (["asset", "liability", "equity", "income", "expense", "expense", "other_income", "other_expense"] as AccountType[])[num - 1]!;
  return (a.cents ?? 0) >= 0 ? "expense" : "income";
}

/** Does QuickBooks show this kind of account's balance as a debit (assets and expenses)? */
function debitSideOfQbType(qbType: string, name: string): boolean {
  const type = qbAccountType({ name, number: "", qbType, cents: 0 });
  const contra = /accumulated depreciation|draw|distribution|dividend/.test(norm(name));
  return (type === "asset" || type === "expense" || type === "other_expense") !== contra;
}

export interface OurAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  key: string | null;
}

/** The app's accounts that QuickBooks' usual names point to. */
const KEY_NAMES: Array<[RegExp, string]> = [
  [/^checking\b|business checking/, "checking"],
  [/^savings\b|business savings|money market/, "savings"],
  [/petty cash|cash on hand|cash drawer|^cash$/, "cash"],
  [/undeposited funds|payments to deposit|card payments on the way/, "card_clearing"],
  [/accounts receivable|^a r\b/, "receivable"],
  [/prepaid expense/, "prepaid"],
  [/accumulated depreciation/, "accumulated_depreciation"],
  [/^equipment|machinery/, "equipment"],
  [/furniture/, "furniture"],
  [/computer/, "computers"],
  [/vehicle|truck|^car\b/, "vehicles"],
  [/building|leasehold improvement/, "buildings"],
  [/accounts payable|^a p\b/, "payable"],
  [/sales tax/, "sales_tax"],
  [/gift card|gift certificate/, "gifts_owed"],
  [/payroll liabilit|payroll tax/, "payroll_taxes_owed"],
  [/opening balance equity/, "opening_equity"],
  [/retained earnings/, "retained_earnings"],
  [/owner s investment|owners investment|owner investment|owner s equity|owners equity|owner contribution/, "owner_investment"],
  [/owner s draw|owners draw|owner draw|owner distribution/, "owner_draws"],
  [/common stock/, "common_stock"],
  [/paid in capital|additional paid/, "paid_in_capital"],
  [/shareholder distribution/, "distributions"],
  [/dividends/, "dividends"],
  [/^sales of product|product sales|merchandise sales/, "sales_products"],
  [/^services$|service income|service sales|services income|^sales$|^income$|^revenue$|sales income/, "sales_services"],
  [/membership/, "memberships"],
  [/discount/, "discounts"],
  [/refund/, "refunds"],
  [/interest earned|interest income/, "interest_earned"],
  [/merchant fee|processing fee|card fee|payment fee|stripe fee|square fee/, "payment_fees"],
  [/depreciation expense|^depreciation$/, "depreciation"],
  [/interest expense|^interest paid/, "interest"],
  [/^wages|salaries|payroll expense/, "wages"],
  [/^payroll tax expense|employer tax/, "payroll_taxes"],
  [/^loan|notes payable|note payable/, "loans"],
];

/**
 * The app's account a QuickBooks account goes to, or null for a new account. The same name first (with its
 * QuickBooks parent and number left off), then QuickBooks' usual names, then the expense categories; the
 * type has to agree.
 */
export function matchQbAccount(a: QbAccount, ours: OurAccount[]): string | null {
  const type = qbAccountType(a);
  const leaf = norm(a.name.split(":").pop());
  const full = norm(a.name);
  const sameType = ours.filter((o) => o.type === type || (type === "expense" && o.type === "other_expense") || (type === "income" && o.type === "other_income"));
  const byName = sameType.find((o) => norm(o.name) === full || norm(o.name) === leaf);
  if (byName) return byName.id;
  const t = norm(a.qbType);
  if (/accounts receivable|^a r\b/.test(t)) return ours.find((o) => o.key === "receivable")?.id ?? null;
  if (/accounts payable|^a p\b/.test(t)) return ours.find((o) => o.key === "payable")?.id ?? null;
  for (const [re, key] of KEY_NAMES) {
    if (!re.test(leaf) && !re.test(full)) continue;
    const o = sameType.find((x) => x.key === key);
    if (o) return o.id;
  }
  if (/credit card/.test(t) || /credit card/.test(full)) {
    const cards = sameType.filter((o) => o.key === "credit_card");
    if (cards.length) return cards[0]!.id;
  }
  if (type === "expense") {
    const cat = guessExpenseCategory(a.name.split(":").pop() ?? a.name, "");
    if (cat !== "other" || /^other|miscellaneous/.test(leaf)) {
      const o = sameType.find((x) => x.key === `expense_${cat}`);
      if (o) return o.id;
    }
  }
  return null;
}

/** Where each type's new accounts are numbered from, when QuickBooks' own number is missing or taken. */
const NEW_CODE_FROM: Record<AccountType, number> = { asset: 1600, liability: 2800, equity: 3800, income: 4950, expense: 6960, other_income: 7200, other_expense: 8200 };

/** A free number for a new account: QuickBooks' own when it's free, else the next free one for its type. */
export function newAccountCode(type: AccountType, qbNumber: string, used: Set<string>): string {
  if (/^[A-Za-z0-9.-]{1,10}$/.test(qbNumber) && !used.has(qbNumber)) return qbNumber;
  let n = NEW_CODE_FROM[type];
  while (used.has(String(n))) n++;
  return String(n);
}

// ---- Opening balances ------------------------------------------------------------------------

export interface OpeningLine {
  /** The app account (id or key). */
  account: string;
  type: AccountType;
  key: string | null;
  /** Debit-positive (debit minus credit), as the trial balance shows it. */
  cents: number;
}

export interface QbOpening {
  entry: JournalEntry | null;
  /** Income and expenses up to the start date, moved into retained earnings (this app's year starts fresh). */
  foldedCents: number;
  /** Money clients owe and bills to pay: these come from the unpaid invoices and bills instead. */
  receivableCents: number;
  payableCents: number;
}

/**
 * The opening entry for a QuickBooks trial balance on the books start date. Balance sheet accounts open with what
 * they held; income and expense accounts (what was earned and spent before the start) go into retained earnings,
 * so this year's Profit and loss here starts from the start date; money clients owe and bills to pay are left to
 * the unpaid invoices and bills (each brought in on its own, so they can be collected and paid). What's left over
 * goes to Opening balance equity.
 */
export function qbOpeningEntry(date: string, lines: OpeningLine[]): QbOpening {
  const by = new Map<string, number>();
  const add = (account: string, cents: number) => by.set(account, (by.get(account) ?? 0) + cents);
  let foldedCents = 0;
  let receivableCents = 0;
  let payableCents = 0;
  for (const l of lines) {
    if (!l.cents) continue;
    if (l.key === "receivable") receivableCents += l.cents;
    else if (l.key === "payable") payableCents -= l.cents;
    else if (l.type === "income" || l.type === "expense" || l.type === "other_income" || l.type === "other_expense") {
      foldedCents -= l.cents;
      add("retained_earnings", l.cents);
    } else add(l.key === "opening_equity" || l.key === "retained_earnings" ? l.key : l.account, l.cents);
  }
  let net = 0;
  for (const c of by.values()) net += c;
  if (net) add("opening_equity", -net);
  const out: JournalLine[] = [...by].filter(([, c]) => c).map(([account, c]) => ({ account, debit: Math.max(c, 0), credit: Math.max(-c, 0) }));
  return { entry: out.length >= 2 ? { date, basis: "both", lines: out } : null, foldedCents, receivableCents, payableCents };
}

// ---- Vendors and what's still open ------------------------------------------------------------

export interface QbVendor {
  name: string;
  email: string;
  phone: string;
  address: string;
  is1099: boolean;
  tin: string;
}

export function readQbVendors(rows: string[][], headerRow: number, c: ColumnMap): QbVendor[] {
  const out: QbVendor[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(headerRow + 1)) {
    const name = cell(r, c.name);
    if (!name || isTotal(name) || seen.has(norm(name))) continue;
    seen.add(norm(name));
    const place = [cell(r, c.city), [cell(r, c.state), cell(r, c.zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const yes = norm(cell(r, c.is1099));
    out.push({
      name: name.slice(0, 120),
      email: (/[^\s,;<>]+@[^\s,;<>]+\.[a-z]{2,}/i.exec(cell(r, c.email))?.[0] ?? "").slice(0, 254),
      phone: cell(r, c.phone).slice(0, 40),
      address: [cell(r, c.address), place].filter(Boolean).join(", ").slice(0, 300),
      is1099: /^(yes|y|true|1|x|checked|track)/.test(yes),
      tin: cell(r, c.tin).replace(/[^0-9]/g, "").length === 9 ? cell(r, c.tin) : "",
    });
  }
  return out;
}

export interface QbOpenItem {
  /** The customer or vendor. */
  party: string;
  number: string;
  date: string;
  dueDate: string;
  /** What's still owed. */
  cents: number;
}

export interface QbOpenRead {
  items: QbOpenItem[];
  /** Credits and unapplied payments (negative amounts): left out. */
  credits: number;
  unreadable: number;
}

/**
 * The Open Invoices and Unpaid Bills reports: one row per invoice or bill with what's still owed. QuickBooks groups
 * them under a row with the customer's or vendor's name and a "Total for ..." row, unless the file has its own
 * name column.
 */
export function readQbOpenItems(rows: string[][], headerRow: number, c: ColumnMap): QbOpenRead {
  const items: QbOpenItem[] = [];
  let credits = 0;
  let unreadable = 0;
  let group = "";
  for (const r of rows.slice(headerRow + 1)) {
    if (!filled(r)) continue;
    const first = String(r.find((v) => String(v ?? "").trim()) ?? "").trim();
    const dateText = cell(r, c.date);
    const date = parseDateCell(dateText);
    if (!date) {
      if (isTotal(first)) continue;
      if (filled(r) === 1 || (!dateText && parseAmountCents(cell(r, c.open)) === null)) {
        group = first.replace(/^total for\s+/i, "");
        continue;
      }
      if (dateText) unreadable++;
      continue;
    }
    const open = parseAmountCents(cell(r, c.open)) ?? parseAmountCents(cell(r, c.amount));
    if (open === null) {
      unreadable++;
      continue;
    }
    if (open <= 0) {
      if (open < 0) credits++;
      continue;
    }
    const party = cell(r, c.party) || group;
    if (!party) {
      unreadable++;
      continue;
    }
    const due = parseDateCell(cell(r, c.due));
    items.push({ party: party.slice(0, 120), number: cell(r, c.number).slice(0, 40), date: date.date, dueDate: due?.date ?? date.date, cents: open });
  }
  return { items, credits, unreadable };
}
