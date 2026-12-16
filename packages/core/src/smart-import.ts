/**
 * One-button import (owner, 2026-12-10): works out what a spreadsheet holds (clients, balances,
 * appointments, services, products, gift certificates, packages or expenses), which columns hold
 * what, and turns its rows into records. It reads exports from QuickBooks, Square, Vagaro,
 * MassageBook, Mindbody, Jane, ClinicSense and any other spreadsheet by their column names.
 * Everything here runs on the person's own device; nothing is sent until they choose Import.
 */
import { parseAmountCents, parseCustomerBalances, type CustomerBalance } from "./imports.js";
import { parseBirthday } from "./retention.js";
import { normalizeGiftCode } from "./pos.js";
import { EXPENSE_CATEGORIES, EXPENSE_METHODS, type ExpenseCategory, type ExpenseMethod } from "./accounting.js";

export const IMPORT_KINDS = [
  "clients", "balances", "services", "products", "packages", "gifts", "appointments", "expenses",
  "accounts", "trial_balance", "vendors", "open_invoices", "unpaid_bills",
] as const;
/** The QuickBooks books reports (Replace QuickBooks part 6, owner 2026-12-16): owner and bookkeeper only. */
export const BOOKS_IMPORT_KINDS = ["accounts", "trial_balance", "vendors", "open_invoices", "unpaid_bills"] as const;
export type BooksImportKind = (typeof BOOKS_IMPORT_KINDS)[number];
export const isBooksImportKind = (k: string): k is BooksImportKind => (BOOKS_IMPORT_KINDS as readonly string[]).includes(k);
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const IMPORT_KIND_LABELS: Record<ImportKind, string> = {
  clients: "Clients",
  balances: "Balances (credit and what clients owe)",
  services: "Services",
  products: "Products",
  packages: "Packages clients still have",
  gifts: "Gift certificates not used up",
  appointments: "Appointments",
  expenses: "Expenses",
  accounts: "Chart of accounts (QuickBooks Account List)",
  trial_balance: "Account balances (QuickBooks Trial Balance)",
  vendors: "Vendors",
  open_invoices: "Unpaid invoices (QuickBooks Open Invoices)",
  unpaid_bills: "Unpaid bills (QuickBooks Unpaid Bills)",
};

/** The order things are imported in: what others refer to comes first. */
export const IMPORT_ORDER: readonly ImportKind[] = [
  "accounts", "trial_balance", "vendors", "services", "products", "clients", "balances", "open_invoices", "unpaid_bills", "packages", "gifts", "appointments", "expenses",
];

const norm = (s: unknown) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

interface FieldDef {
  id: string;
  label: string;
  /** Header names that mean this field, best first. Exact matches beat "contains". */
  exact: string[];
  contains?: string[];
}

const f = (id: string, label: string, exact: string[], contains: string[] = []): FieldDef => ({ id, label, exact, contains });

const CLIENT_NAME = ["customer", "customer name", "customer full name", "client", "client name", "full name", "name", "display name", "patient", "patient name", "contact", "contact name", "guest", "guest name"];
const FIRST = ["first name", "given name", "first", "client first name", "customer first name", "patient first name", "firstname"];
const LAST = ["last name", "surname", "family name", "last", "client last name", "customer last name", "patient last name", "lastname"];

/** The fields each kind of file can fill, with the header names that point to them. */
export const IMPORT_FIELDS: Record<ImportKind, FieldDef[]> = {
  clients: [
    f("name", "Name", CLIENT_NAME),
    f("firstName", "First name (if names are split)", FIRST),
    f("lastName", "Last name (if names are split)", LAST),
    f("phone", "Phone", ["mobile", "mobile phone", "cell", "cell phone", "phone", "phone number", "phone numbers", "mobile number", "primary phone", "day phone", "home phone"], ["mobile", "cell", "phone"]),
    f("email", "Email", ["email", "email address", "e mail", "primary email"], ["email"]),
    f("birthday", "Birthday", ["birthday", "birth date", "birthdate", "date of birth", "dob"], ["birth"]),
    f("balance", "Balance", ["balance", "open balance", "balance total", "customer balance", "account balance"]),
  ],
  balances: [f("name", "Name", CLIENT_NAME), f("balance", "Balance", ["total", "balance", "open balance", "balance total", "customer balance", "amount"])],
  services: [
    f("name", "Service name", ["service", "service name", "services", "treatment", "treatment name", "name", "title", "item name"], ["service"]),
    f("duration", "Length", ["duration", "length", "minutes", "duration minutes", "duration mins", "time", "service duration", "mins"], ["duration", "length", "minutes"]),
    f("price", "Price", ["price", "cost", "rate", "fee", "amount", "service price", "default price"], ["price"]),
  ],
  products: [
    f("name", "Product name", ["product", "product name", "item", "item name", "name", "title", "description"], ["product", "item name"]),
    f("price", "Price", ["price", "retail price", "sale price", "unit price", "cost", "amount"], ["price"]),
  ],
  packages: [
    f("client", "Client", CLIENT_NAME),
    f("firstName", "Client first name", FIRST),
    f("lastName", "Client last name", LAST),
    f("name", "Package name", ["package", "package name", "series", "series name", "pass", "pass name", "membership", "pricing option", "item", "service"], ["package", "series"]),
    f("sessionsLeft", "Sessions left", ["sessions remaining", "remaining sessions", "sessions left", "visits remaining", "remaining visits", "remaining", "visits left", "uses remaining", "remaining uses", "sessions", "remaining count"], ["remaining", "left"]),
    f("valueLeft", "Value left", ["value remaining", "remaining value", "value left", "balance", "amount remaining", "remaining balance", "value"], []),
    f("price", "Price paid", ["price", "price paid", "amount paid", "paid", "cost"], []),
    f("sessionsTotal", "Sessions in the package", ["total sessions", "sessions total", "total visits", "count", "number of sessions"], []),
  ],
  gifts: [
    f("code", "Code", ["code", "gift code", "certificate code", "certificate number", "gift card number", "card number", "voucher code", "number", "gift certificate", "certificate", "id", "certificate id"], ["code", "number"]),
    f("balance", "Amount left", ["balance", "remaining balance", "amount remaining", "remaining", "current balance", "value remaining", "remaining value", "balance remaining"], ["remaining", "balance"]),
    f("amount", "Original amount", ["amount", "value", "original amount", "original value", "initial amount", "face value", "purchase amount", "price"], []),
    f("recipient", "Who it's for", ["recipient", "recipient name", "to", "for", "gift to", "issued to", "holder", "name"], ["recipient"]),
    f("from", "From", ["from", "purchaser", "purchaser name", "purchased by", "buyer", "sender", "bought by", "customer", "gift from"], ["purchas", "buyer"]),
    f("email", "Recipient email", ["recipient email", "email", "email address"], ["email"]),
    f("purchased", "Date bought", ["date", "purchase date", "date purchased", "purchased", "issued", "issue date", "date issued", "created", "sold"], ["purchase", "issue"]),
    f("expires", "Expires", ["expires", "expiration", "expiration date", "expiry", "expiry date", "expires on", "valid until"], ["expir"]),
  ],
  appointments: [
    f("client", "Client", [...CLIENT_NAME, "booked by", "customer name"]),
    f("firstName", "Client first name", FIRST),
    f("lastName", "Client last name", LAST),
    f("date", "Date", ["date", "appointment date", "start date", "service date", "day", "booking date", "visit date"], ["date"]),
    f("time", "Start time", ["time", "start time", "start", "appointment time", "from", "begins", "time start"], ["start"]),
    f("end", "End time", ["end time", "end", "to", "finish", "ends", "time end"], ["end"]),
    f("duration", "Length", ["duration", "length", "minutes", "duration minutes", "mins"], ["duration", "length"]),
    f("service", "Service", ["service", "service name", "services", "treatment", "appointment type", "type", "item"], ["service", "treatment"]),
    f("staff", "Staff", ["staff", "staff member", "provider", "employee", "therapist", "practitioner", "with", "service provider", "resource", "team member"], ["staff", "provider", "employee", "therapist", "practitioner"]),
    f("status", "Status", ["status", "appointment status", "state"], ["status"]),
  ],
  expenses: [
    f("date", "Date", ["date", "transaction date", "posted date", "posting date", "expense date", "trans date", "post date"], ["date"]),
    f("amount", "Amount", ["amount", "total", "expense amount", "transaction amount", "amount usd"], ["amount"]),
    f("debit", "Money out (debit)", ["debit", "debits", "withdrawal", "withdrawals", "money out", "payment", "outflow", "debit amount"], ["debit", "withdraw"]),
    f("vendor", "Paid to", ["vendor", "payee", "merchant", "description", "name", "paid to", "supplier", "memo description", "transaction description"], ["vendor", "payee", "merchant", "description"]),
    f("category", "Category", ["category", "expense category", "type", "account", "expense account"], ["category"]),
    f("method", "Paid by", ["payment method", "method", "paid with", "payment type", "account name"], ["method"]),
    f("note", "Note", ["memo", "note", "notes"], ["memo", "note"]),
  ],
  accounts: [
    f("name", "Account", ["account", "account name", "full name", "name", "account full name"], ["account name"]),
    f("number", "Number", ["account #", "account number", "number", "acct #", "acct num", "account no", "acct no", "account num"], []),
    f("type", "Type", ["type", "account type"], []),
    f("detail", "Detail type", ["detail type", "detail account type", "detail"], ["detail"]),
    f("balance", "Balance", ["balance", "quickbooks balance", "bank balance", "ending balance"], []),
  ],
  trial_balance: [
    f("name", "Account", ["account", "account name", "name", ""]),
    f("debit", "Debit", ["debit", "debits"], ["debit"]),
    f("credit", "Credit", ["credit", "credits"], ["credit"]),
  ],
  vendors: [
    f("name", "Vendor", ["vendor", "vendor name", "supplier", "supplier name", "display name", "payee", "company", "company name", "name"], ["vendor"]),
    f("email", "Email", ["email", "email address", "e mail", "primary email"], ["email"]),
    f("phone", "Phone", ["phone", "phone numbers", "phone number", "primary phone", "mobile", "work phone"], ["phone"]),
    f("address", "Address", ["billing address", "address", "street", "street address", "mailing address", "street address 1"], ["address"]),
    f("city", "City", ["city", "billing address city"], []),
    f("state", "State", ["state", "billing address state", "state province"], []),
    f("zip", "ZIP", ["zip", "zip code", "postal code", "billing address postal code"], []),
    f("is1099", "1099", ["track 1099", "1099", "1099 vendor", "1099 tracking", "eligible for 1099", "track payments for 1099"], ["1099"]),
    f("tin", "Tax ID", ["tax id", "tin", "ein", "ssn", "business id no", "tax id number", "taxpayer id", "federal id"], []),
  ],
  open_invoices: [
    f("date", "Date", ["date", "invoice date", "transaction date"], []),
    f("type", "Transaction type", ["transaction type", "type"], []),
    f("number", "Number", ["num", "no", "number", "invoice no", "invoice number", "ref no", "invoice"], []),
    f("party", "Customer", [...CLIENT_NAME, "customer full name", "name"]),
    f("due", "Due date", ["due date", "due"], ["due"]),
    f("amount", "Amount", ["amount", "total", "original amount"], []),
    f("open", "Still owed", ["open balance", "balance", "amount due", "balance due", "open amount"], ["open"]),
  ],
  unpaid_bills: [
    f("date", "Date", ["date", "bill date", "transaction date"], []),
    f("type", "Transaction type", ["transaction type", "type"], []),
    f("number", "Number", ["num", "no", "number", "bill no", "bill number", "ref no", "ref"], []),
    f("party", "Vendor", ["vendor", "vendor name", "supplier", "payee", "name"]),
    f("due", "Due date", ["due date", "due"], ["due"]),
    f("amount", "Amount", ["amount", "total", "original amount"], []),
    f("open", "Still owed", ["open balance", "balance", "amount due", "balance due", "open amount"], ["open"]),
  ],
};

export type ColumnMap = Record<string, number | null>;

/** Matches header cells to a kind's fields: exact names first, then "contains"; each column used once. */
export function mapColumns(kind: ImportKind, header: string[]): ColumnMap {
  const h = header.map(norm);
  const used = new Set<number>();
  const out: ColumnMap = {};
  const fields = IMPORT_FIELDS[kind];
  for (const fd of fields) out[fd.id] = null;
  // Pass 1: exact names, in each field's order of preference.
  for (const fd of fields) {
    for (const name of fd.exact) {
      const i = h.findIndex((c, j) => c === name && !used.has(j));
      if (i !== -1) {
        out[fd.id] = i;
        used.add(i);
        break;
      }
    }
  }
  // Pass 2: "contains" for fields still empty.
  for (const fd of fields) {
    if (out[fd.id] !== null) continue;
    for (const part of fd.contains ?? []) {
      const i = h.findIndex((c, j) => c.includes(part) && !used.has(j));
      if (i !== -1) {
        out[fd.id] = i;
        used.add(i);
        break;
      }
    }
  }
  return out;
}

const has = (c: ColumnMap, id: string) => c[id] !== null && c[id] !== undefined;
const hasName = (c: ColumnMap, nameKey: string) => has(c, nameKey) || (has(c, "firstName") && has(c, "lastName"));

/** Does this header (with its mapped columns) look like this kind of file? Higher is more sure; 0 is no. */
function kindScore(kind: ImportKind, header: string[], c: ColumnMap, rows: string[][], headerRow: number): number {
  const words = header.map(norm).join(" | ");
  const w = (re: RegExp) => re.test(words);
  const count = Object.values(c).filter((v) => v !== null).length;
  const amounts = (col: number | null) => {
    if (col === null) return 0;
    const vals = rows.slice(headerRow + 1, headerRow + 40).map((r) => String(r[col] ?? "").trim()).filter(Boolean);
    return vals.length ? vals.filter((v) => parseAmountCents(v) !== null).length / vals.length : 0;
  };
  // Report titles above the header ("Unpaid Bills", "A/R Aging") and the transaction types in the rows.
  const title = rows.slice(0, Math.max(headerRow, 0)).map((r) => r.map(norm).join(" ")).join(" | ");
  const types = (() => {
    if (!has(c, "type")) return "";
    return rows.slice(headerRow + 1, headerRow + 60).map((r) => norm(r[c.type!])).join(" | ");
  })();
  const vendorish = w(/vendor|supplier|payee/);
  switch (kind) {
    case "trial_balance":
      return has(c, "debit") && has(c, "credit") && has(c, "name") && !w(/\bdate\b|description|memo|payee/) ? 30 + count : 0;
    case "accounts":
      return has(c, "name") && has(c, "type") && w(/account/) && (has(c, "detail") || has(c, "balance") || /account list|chart of accounts/.test(title)) && !w(/\bdate\b|customer|vendor/) ? 26 + count : 0;
    case "open_invoices":
    case "unpaid_bills": {
      if (!has(c, "date") || !has(c, "open") || !(has(c, "due") || has(c, "amount"))) return 0;
      const bills = /unpaid bills|a p aging|payable/.test(title) || /\bbill\b/.test(types) || vendorish;
      const invoices = /open invoices|a r aging|receivable|invoice list/.test(title) || /\binvoice\b/.test(types) || w(/customer|client/);
      if (kind === "unpaid_bills") return bills && !invoices ? 24 + count : bills ? 20 + count : 0;
      return invoices && !bills ? 24 + count : invoices ? 20 + count : 0;
    }
    case "vendors":
      return has(c, "name") && vendorish && !has(c, "date") && !w(/debit|credit|\bdate\b/) ? 19 + count : 0;
    case "gifts":
      return w(/gift|certificate|voucher/) && has(c, "code") && (has(c, "balance") || has(c, "amount")) ? 20 + count : 0;
    case "packages":
      return hasName(c, "client") && has(c, "sessionsLeft") && (has(c, "name") || w(/package|series|pass/)) ? 18 + count : 0;
    case "appointments": {
      // The date can be its own column, or part of a "Start" column ("2026-12-14 14:30").
      const startDates = (() => {
        if (!has(c, "time")) return 0;
        const vals = rows.slice(headerRow + 1, headerRow + 40).map((r) => String(r[c.time!] ?? "").trim()).filter(Boolean);
        return vals.length ? vals.filter((v) => parseDateCell(v)?.minute != null).length / vals.length : 0;
      })();
      return hasName(c, "client") && (has(c, "date") || startDates >= 0.6) && (has(c, "time") || has(c, "service") || has(c, "staff")) && !has(c, "sessionsLeft") ? 14 + count : 0;
    }
    case "expenses":
      return has(c, "date") && (has(c, "amount") || has(c, "debit")) && (has(c, "vendor") || has(c, "category")) && !w(/\bclient\b|customer name|first name|patient/) ? 12 + count : 0;
    case "services":
      return has(c, "name") && (has(c, "duration") || w(/service|treatment/)) && has(c, "price") && !w(/\bclient\b|customer|first name|patient|date/) ? 10 + count : 0;
    case "products":
      return has(c, "name") && has(c, "price") && w(/product|item|sku|retail|inventory|stock|quantity/) && !w(/duration|\bclient\b|customer|first name|date/) ? 10 + count : 0;
    case "balances":
      // A balance report: names and amounts, no contact details.
      return has(c, "name") && has(c, "balance") && amounts(c.balance!) >= 0.6 && !w(/phone|email|mobile|vendor|supplier|\btype\b|detail/) ? 9 + count : 0;
    case "clients":
      return hasName(c, "name") && (has(c, "phone") || has(c, "email") || has(c, "birthday") || w(/customer|client|patient/)) && !w(/vendor|supplier/) ? 8 + count : 0;
  }
}

export interface SheetGuess {
  kind: ImportKind;
  headerRow: number;
  columns: ColumnMap;
  /** Also found in the same file (a client list with a balance column also has balances). */
  alsoBalances: boolean;
}

/**
 * Finds the header row (reports start with titles and blank rows) and the kind of file.
 * Null when nothing fits; the person can still choose the kind and columns themselves.
 */
export function guessSheet(rows: string[][]): SheetGuess | null {
  let best: (SheetGuess & { score: number }) | null = null;
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const header = (rows[r] ?? []).map((v) => String(v ?? ""));
    if (header.filter((v) => v.trim()).length < 1) continue;
    for (const kind of IMPORT_KINDS) {
      const columns = mapColumns(kind, header);
      const score = kindScore(kind, header, columns, rows, r);
      if (score > 0 && (!best || score > best.score)) best = { kind, headerRow: r, columns, alsoBalances: false, score };
    }
  }
  if (!best) {
    // QuickBooks Desktop balance reports have no header names at all: a column of amounts by name.
    const balances = parseCustomerBalances(rows);
    if (balances && balances.length) return { kind: "balances", headerRow: -1, columns: { name: null, balance: null }, alsoBalances: false };
    return null;
  }
  const { score: _score, ...guess } = best;
  if (guess.kind === "clients" && guess.columns.balance !== null && rows.slice(guess.headerRow + 1).some((r) => (parseAmountCents(String(r[guess.columns.balance!] ?? "")) ?? 0) !== 0)) {
    guess.alsoBalances = true;
  }
  return guess;
}

/** Which program a file probably came from, by its name and columns (only a label; nothing depends on it). */
export function guessImportSource(fileName: string, header: string[]): string | null {
  const n = fileName.toLowerCase();
  const h = header.map(norm);
  const names: Array<[RegExp, string]> = [
    [/quickbooks|\bqbo\b|\bqb\b/, "QuickBooks"],
    [/square/, "Square"],
    [/vagaro/, "Vagaro"],
    [/massagebook/, "MassageBook"],
    [/mindbody|mind body/, "Mindbody"],
    [/clinicsense|clinic sense/, "ClinicSense"],
    [/\bjane\b|janeapp/, "Jane"],
    [/google|takeout/, "Google Calendar"],
  ];
  for (const [re, label] of names) if (re.test(n)) return label;
  if (h.includes("square customer id") || (h.includes("reference id") && h.includes("surname"))) return "Square";
  if (h.some((c) => c.startsWith("mindbody")) || h.includes("mindbody id")) return "Mindbody";
  if (h.includes("customer") && h.includes("phone numbers")) return "QuickBooks";
  return null;
}

// ---- Reading cells ---------------------------------------------------------------------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const validDate = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= 1900 && y <= 2200;

/** "2:30 PM", "14:30", "2pm", "9:00:00 AM" -> minutes after midnight; null if it isn't a time. */
export function parseTimeCell(text: string): number | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])\.?\s*m?\.?\s*$/i.exec(text) ?? /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  if (mi > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + mi;
}

/**
 * A date (and time, if the cell has one) in the usual spreadsheet shapes: 2026-12-14, 2026-12-14 14:30,
 * 12/14/2026, 12/14/26 2:30 PM, Dec 14, 2026, Monday, December 14, 2026, 14-Dec-2026. US order for slashes.
 */
export function parseDateCell(text: string): { date: string; minute: number | null } | null {
  let t = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!t) return null;
  t = t.replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+/i, "");
  let y = 0, mo = 0, d = 0, rest = "";
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](.*))?$/.exec(t))) [y, mo, d, rest] = [+m[1]!, +m[2]!, +m[3]!, m[4] ?? ""];
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})(?:,?\s+(.*))?$/.exec(t))) [mo, d, y, rest] = [+m[1]!, +m[2]!, +m[3]!, m[4] ?? ""];
  else if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})(?:,?\s+(?:at\s+)?(.*))?$/i.exec(t))) [mo, d, y, rest] = [MONTHS.indexOf(m[1]!.toLowerCase()) + 1, +m[2]!, +m[3]!, m[4] ?? ""];
  else if ((m = /^(\d{1,2})[- ]([a-z]{3})[a-z]*[- ](\d{2}|\d{4})(?:\s+(.*))?$/i.exec(t))) [d, mo, y, rest] = [+m[1]!, MONTHS.indexOf(m[2]!.toLowerCase()) + 1, +m[3]!, m[4] ?? ""];
  else return null;
  if (y < 100) y += 2000;
  if (!validDate(y, mo, d)) return null;
  rest = rest.replace(/(\.\d+)?(z|[+-]\d{2}:?\d{2})$/i, "").trim();
  const minute = rest ? parseTimeCell(rest) : null;
  if (rest && minute === null) return null;
  return { date: `${y}-${pad(mo)}-${pad(d)}`, minute };
}

/** "60", "60 min", "1 hr", "1 hour 30 minutes", "1:30", "90m", "1.5 hours" -> minutes; null if not a length. */
export function parseMinutesCell(text: string): number | null {
  const t = String(text ?? "").trim().toLowerCase();
  if (!t) return null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(t))) return +m[1]! * 60 + +m[2]!;
  if ((m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)?$/.exec(t))) return Math.round(+m[1]!);
  const h = /(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\b/.exec(t);
  const mi = /(\d+)\s*(m|min|mins|minute|minutes)\b/.exec(t);
  if (!h && !mi) return null;
  return Math.round((h ? +h[1]! * 60 : 0) + (mi ? +mi[1]! : 0));
}

const cell = (r: string[], i: number | null | undefined) => (i === null || i === undefined ? "" : String(r[i] ?? "").replace(/\s+/g, " ").trim());
const firstPhone = (raw: string) => (/[+()\d][\d\s().+-]{6,}\d/.exec(raw)?.[0] ?? raw).trim();
const firstEmail = (raw: string) => (/[^\s,;<>]+@[^\s,;<>]+\.[a-z]{2,}/i.exec(raw)?.[0] ?? "").trim();
const personName = (r: string[], c: ColumnMap, key: string) => {
  let name = cell(r, c[key]);
  const split = [cell(r, c.firstName), cell(r, c.lastName)].filter(Boolean).join(" ");
  // "Rivera, Jamie" (last, first) reads better as "Jamie Rivera".
  if (!name || (split && name.split(" ").length === 1 && split.includes(name))) name = split || name;
  else if (/^[^,]+, [^,]+$/.test(name) && !split) name = name.replace(/^([^,]+), (.+)$/, "$2 $1");
  return name.replace(/\s+/g, " ").trim();
};
const isTotal = (s: string) => /^(total|grand total|subtotal)\b/i.test(s);
const dataRows = (rows: string[][], headerRow: number) => rows.slice(headerRow + 1).filter((r) => r.some((v) => String(v ?? "").trim()));

// ---- Records ---------------------------------------------------------------------------------

export interface ClientRecord {
  name: string;
  phone: string;
  email: string;
  /** "MM-DD" */
  birthday: string | null;
}

export function readClients(rows: string[][], headerRow: number, c: ColumnMap): ClientRecord[] {
  const out: ClientRecord[] = [];
  const seen = new Set<string>();
  for (const r of dataRows(rows, headerRow)) {
    const name = personName(r, c, "name");
    if (!name || isTotal(name)) continue;
    const key = norm(name);
    if (seen.has(key)) continue;
    seen.add(key);
    const birthdayRaw = cell(r, c.birthday);
    const full = parseDateCell(birthdayRaw);
    out.push({
      name: name.slice(0, 120),
      phone: firstPhone(cell(r, c.phone)).slice(0, 40),
      email: firstEmail(cell(r, c.email)).slice(0, 254),
      birthday: full ? parseBirthday(full.date) : parseBirthday(birthdayRaw.replace(/^(\d{1,2})\/(\d{1,2})\/\d{2,4}$/, "$1/$2")),
    });
  }
  return out;
}

/** Balances from a balance report, or from a client list's balance column. */
export function readBalances(rows: string[][], headerRow: number, c: ColumnMap): CustomerBalance[] {
  if (headerRow < 0 || c.balance === null || c.balance === undefined) return parseCustomerBalances(rows) ?? [];
  const out: CustomerBalance[] = [];
  const seen = new Set<string>();
  for (const r of dataRows(rows, headerRow)) {
    const name = personName(r, c, "name");
    if (!name || isTotal(name)) continue;
    const cents = parseAmountCents(cell(r, c.balance));
    if (cents === null || cents === 0 || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push({ name: name.slice(0, 120), cents });
  }
  return out;
}

export interface ServiceRecord {
  name: string;
  durationMinutes: number;
  priceCents: number;
}

export function readServices(rows: string[][], headerRow: number, c: ColumnMap): ServiceRecord[] {
  const out: ServiceRecord[] = [];
  const seen = new Set<string>();
  for (const r of dataRows(rows, headerRow)) {
    const name = cell(r, c.name).slice(0, 120);
    if (!name || isTotal(name) || seen.has(norm(name))) continue;
    seen.add(norm(name));
    // A length in the name ("60-minute massage") when there is no length column.
    const minutes = parseMinutesCell(cell(r, c.duration)) ?? Number(/(\d{2,3})[ -]?(?:min|minute)/i.exec(name)?.[1] ?? 60);
    const price = parseAmountCents(cell(r, c.price));
    out.push({ name, durationMinutes: Math.min(720, Math.max(5, Math.round(minutes / 5) * 5)), priceCents: Math.max(0, price ?? 0) });
  }
  return out;
}

export interface ProductRecord {
  name: string;
  priceCents: number;
}

export function readProducts(rows: string[][], headerRow: number, c: ColumnMap): ProductRecord[] {
  const out: ProductRecord[] = [];
  const seen = new Set<string>();
  for (const r of dataRows(rows, headerRow)) {
    const name = cell(r, c.name).slice(0, 120);
    if (!name || isTotal(name) || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push({ name, priceCents: Math.max(0, parseAmountCents(cell(r, c.price)) ?? 0) });
  }
  return out;
}

export interface PackageRecord {
  client: string;
  name: string;
  sessionsLeft: number;
  /** What the sessions left are worth (what the business still owes the client). */
  valueLeftCents: number;
}

export function readPackages(rows: string[][], headerRow: number, c: ColumnMap): PackageRecord[] {
  const out: PackageRecord[] = [];
  for (const r of dataRows(rows, headerRow)) {
    const client = personName(r, c, "client");
    if (!client || isTotal(client)) continue;
    const left = Math.round(Number(cell(r, c.sessionsLeft).replace(/[^\d.]/g, "")) || 0);
    if (left < 1) continue;
    let value = parseAmountCents(cell(r, c.valueLeft));
    if (value === null) {
      // Worked out from the price and the size of the package: the unused share of what was paid.
      const price = parseAmountCents(cell(r, c.price));
      const total = Math.round(Number(cell(r, c.sessionsTotal).replace(/[^\d.]/g, "")) || 0);
      value = price !== null && total >= left && total > 0 ? Math.round((price * left) / total) : 0;
    }
    out.push({ client: client.slice(0, 120), name: (cell(r, c.name) || "Package").slice(0, 80), sessionsLeft: Math.min(1000, left), valueLeftCents: Math.max(0, value) });
  }
  return out;
}

export interface GiftRecord {
  code: string;
  balanceCents: number;
  recipient: string;
  from: string;
  email: string;
  purchasedOn: string | null;
  expiresOn: string | null;
}

/** A gift certificate code from another program, as it is looked up: letters and numbers only, upper case. */
export function normalizeImportedGiftCode(input: string): string | null {
  const t = String(input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return t.length >= 4 && t.length <= 40 ? t : null;
}

export function readGifts(rows: string[][], headerRow: number, c: ColumnMap): GiftRecord[] {
  const out: GiftRecord[] = [];
  const seen = new Set<string>();
  for (const r of dataRows(rows, headerRow)) {
    const raw = cell(r, c.code);
    if (isTotal(raw)) continue;
    const code = normalizeImportedGiftCode(raw);
    if (!code || seen.has(code)) continue;
    // What's left on it: the balance column, else the original amount (nothing used yet).
    const balance = parseAmountCents(cell(r, c.balance)) ?? parseAmountCents(cell(r, c.amount));
    if (balance === null || balance <= 0) continue;
    seen.add(code);
    out.push({
      code: raw.trim().slice(0, 60),
      balanceCents: balance,
      recipient: (personNameOnly(cell(r, c.recipient)) || "Gift certificate holder").slice(0, 120),
      from: personNameOnly(cell(r, c.from)).slice(0, 120),
      email: firstEmail(cell(r, c.email)).slice(0, 254),
      purchasedOn: parseDateCell(cell(r, c.purchased))?.date ?? null,
      expiresOn: parseDateCell(cell(r, c.expires))?.date ?? null,
    });
  }
  return out;
}
const personNameOnly = (s: string) => (/^[^,]+, [^,]+$/.test(s) ? s.replace(/^([^,]+), (.+)$/, "$2 $1") : s);

export interface AppointmentRecord {
  client: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  service: string;
  staff: string;
}

/** Statuses that mean the visit isn't happening. */
const NOT_HAPPENING = /cancel|no[ -]?show|deleted|declined|rejected|void/i;

export interface AppointmentRead {
  appointments: AppointmentRecord[];
  /** Rows left out because they were cancelled or no-shows. */
  cancelled: number;
  /** Rows without a date and time that could be read. */
  unreadable: number;
}

export function readAppointments(rows: string[][], headerRow: number, c: ColumnMap): AppointmentRead {
  const out: AppointmentRecord[] = [];
  let cancelled = 0;
  let unreadable = 0;
  for (const r of dataRows(rows, headerRow)) {
    const client = personName(r, c, "client");
    if (!client || isTotal(client)) continue;
    if (NOT_HAPPENING.test(cell(r, c.status))) {
      cancelled++;
      continue;
    }
    const day = parseDateCell(cell(r, c.date)) ?? parseDateCell(cell(r, c.time));
    // The start time is its own column, or part of the date ("12/14/2026 2:30 PM"), or a full date and time.
    const timeCell = cell(r, c.time);
    const start = day?.minute ?? parseTimeCell(timeCell) ?? parseDateCell(timeCell)?.minute ?? null;
    if (!day || start === null) {
      unreadable++;
      continue;
    }
    const endCell = cell(r, c.end);
    const end = parseTimeCell(endCell) ?? parseDateCell(endCell)?.minute ?? null;
    let minutes = parseMinutesCell(cell(r, c.duration)) ?? (end !== null && end > start ? end - start : 60);
    minutes = Math.min(720, Math.max(5, minutes));
    out.push({ client: client.slice(0, 120), date: day.date, startMinute: start, durationMinutes: minutes, service: cell(r, c.service).slice(0, 120), staff: cell(r, c.staff).slice(0, 120) });
  }
  return { appointments: out, cancelled, unreadable };
}

export interface ExpenseRecord {
  date: string;
  amountCents: number;
  vendor: string;
  category: ExpenseCategory;
  method: ExpenseMethod;
  note: string;
}

const CATEGORY_WORDS: Array<[ExpenseCategory, RegExp]> = [
  ["rent", /\brent\b|lease|landlord|suite|studio space/i],
  ["supplies", /suppl|oil|lotion|linen|sheet|towel|massage table|amazon|walmart|target|costco|bodywork mall|massage warehouse/i],
  ["laundry", /laundr|cleaning|dry clean|janitor/i],
  ["advertising", /advertis|marketing|facebook|\bmeta\b|google ads|instagram|yelp|groupon|print|flyer|business card/i],
  ["insurance", /insurance|\babmp\b|\bamta\b|liability/i],
  ["licenses", /licen|\bdues\b|membership|board of|permit|registration|certif/i],
  ["education", /\bceu|continuing ed|course|class|workshop|seminar|training|school/i],
  ["software", /software|subscription|app store|google workspace|microsoft|adobe|quickbooks|intuit|zoom|dropbox|apple\.com|icloud|squarespace|wix|godaddy|domain|hosting|no sas/i],
  ["utilities", /utilit|electric|power|water|gas company|internet|wifi|phone|verizon|at&t|\batt\b|t-mobile|comcast|xfinity|spectrum|cox/i],
  ["equipment", /equipment|furniture|table|chair|stool|heater|speaker|ikea|best buy/i],
  ["repairs", /repair|maintenance|plumb|handyman|fix/i],
  ["bank_fees", /\bfee\b|fees|service charge|interest charge|overdraft|stripe|square fee|paypal fee|processing/i],
  ["travel", /travel|mileage|\bgas\b|fuel|shell|exxon|chevron|\bbp\b|casey|quiktrip|qt |uber|lyft|parking|hotel|airline|toll/i],
  ["meals", /restaurant|cafe|coffee|starbucks|meal|lunch|dinner|pizza|grill|doordash|grubhub/i],
  ["contract_labor", /contract|freelanc|1099|subcontract/i],
  ["wages", /payroll|wage|salary|gusto|adp/i],
  ["taxes", /\btax\b|taxes|irs|department of revenue|dept of revenue/i],
];

/** The app's category for a category name or description, else "other". */
export function guessExpenseCategory(category: string, vendor: string): ExpenseCategory {
  const cat = norm(category);
  if (cat) {
    const exact = EXPENSE_CATEGORIES.find((x) => norm(x.id) === cat || norm(x.label) === cat || norm(x.label).startsWith(cat));
    if (exact) return exact.id;
    for (const [id, re] of CATEGORY_WORDS) if (re.test(category)) return id;
  }
  for (const [id, re] of CATEGORY_WORDS) if (re.test(vendor)) return id;
  return "other";
}

function guessMethod(text: string, fallback: ExpenseMethod): ExpenseMethod {
  const t = text.toLowerCase();
  if (!t) return fallback;
  if (/venmo/.test(t)) return "venmo";
  if (/cash ?app/.test(t)) return "cashapp";
  if (/check|cheque/.test(t)) return "check";
  if (/cash/.test(t)) return "cash";
  if (/card|visa|master|amex|discover|credit/.test(t)) return "card";
  if (/bank|ach|transfer|checking|savings|debit/.test(t)) return "bank";
  return (EXPENSE_METHODS as readonly string[]).includes(t) ? (t as ExpenseMethod) : fallback;
}

export interface ExpenseRead {
  expenses: ExpenseRecord[];
  /** Money coming in (deposits, refunds) in a bank or card export: not expenses, left out. */
  moneyIn: number;
}

/**
 * Expenses from an expense list or a bank or card export. In an export with money in and out
 * (minus amounts are money out), only money out is an expense.
 */
export function readExpenses(rows: string[][], headerRow: number, c: ColumnMap, defaultMethod: ExpenseMethod = "card"): ExpenseRead {
  const body = dataRows(rows, headerRow);
  const amounts = body.map((r) => parseAmountCents(cell(r, c.amount))).filter((v): v is number => v !== null);
  const signed = amounts.some((v) => v < 0) && amounts.some((v) => v > 0);
  const out: ExpenseRecord[] = [];
  let moneyIn = 0;
  for (const r of body) {
    const day = parseDateCell(cell(r, c.date));
    if (!day) continue;
    let cents: number | null = null;
    const debit = parseAmountCents(cell(r, c.debit));
    if (debit !== null && debit !== 0) cents = Math.abs(debit);
    else {
      const a = parseAmountCents(cell(r, c.amount));
      if (a === null || a === 0) {
        if (has(c, "debit")) moneyIn++;
        continue;
      }
      if (signed && a > 0) {
        moneyIn++;
        continue;
      }
      cents = Math.abs(a);
    }
    if (!cents) continue;
    const vendor = cell(r, c.vendor).slice(0, 120);
    out.push({
      date: day.date,
      amountCents: Math.min(cents, 100_000_000),
      vendor,
      category: guessExpenseCategory(cell(r, c.category), vendor),
      method: guessMethod(cell(r, c.method), defaultMethod),
      note: cell(r, c.note).slice(0, 500),
    });
  }
  return { expenses: out, moneyIn };
}

/**
 * The form a gift certificate code is stored and looked up in: this app's GFT-XXXX-XXXX-XXXX codes,
 * or (for certificates brought over from another program) letters and numbers only.
 */
export function giftCodeForLookup(input: string): string | null {
  return normalizeGiftCode(input) ?? normalizeImportedGiftCode(input);
}

/**
 * Who can import what (owner, 2026-12-10): the owner and admins import everything; bookkeepers import
 * expenses (balances need the client list, which bookkeepers don't see).
 */
export function canImport(role: string, kind: ImportKind | "calendar"): boolean {
  // QuickBooks books reports (owner, 2026-12-16): owner and bookkeeper; unpaid invoices need the client list (owner).
  if (kind === "open_invoices") return role === "owner";
  if (isBooksImportKind(kind)) return role === "owner" || role === "bookkeeper";
  if (role === "owner" || role === "admin") return true;
  return role === "bookkeeper" && kind === "expenses";
}
