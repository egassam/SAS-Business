// Replace QuickBooks, part 3 (owner's answers 2026-12-16): bank and card statements, matching them to the books,
// rules that sort lines, and reconciling. Pure functions; amounts are whole cents. A statement line's amount is
// signed from the account's side: plus is money into the account (a deposit, or a payment toward a card),
// minus is money out (a purchase, a check, a fee). That is a debit (plus) or credit (minus) on its ledger account.
import { parseAmountCents, parseCsv } from "./imports.js";
import { parseDateCell } from "./smart-import.js";

export interface StatementLine {
  date: string;
  amountCents: number;
  description: string;
  /** The bank's own id for the line (OFX FITID), when the file has one. */
  ref: string | null;
}

export interface Statement {
  lines: StatementLine[];
  /** The ending balance and its date, when the file says (OFX LEDGERBAL, or a running balance column). */
  ending: { date: string; cents: number } | null;
  /** Rows that weren't lines (titles, totals, pending rows without a date). */
  skipped: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MAX = 100_000_000_00;

/** Is this text an OFX or QFX file (what banks call "Quicken" or "Money" downloads)? */
export const isOfx = (text: string): boolean => /OFXHEADER|<OFX>/i.test(text.slice(0, 2000));

/** OFX and QFX (SGML or XML): each STMTTRN, and LEDGERBAL as the ending balance. */
export function readOfx(text: string): Statement {
  const tag = (block: string, name: string) => {
    const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block);
    return m ? m[1]!.trim() : "";
  };
  const ofxDate = (v: string) => (/^\d{8}/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);
  const lines: StatementLine[] = [];
  let skipped = 0;
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi)) {
    const b = m[1]!;
    const date = ofxDate(tag(b, "DTPOSTED"));
    const cents = parseAmountCents(tag(b, "TRNAMT"));
    if (!date || cents === null || cents === 0 || Math.abs(cents) > MAX) {
      skipped++;
      continue;
    }
    const name = tag(b, "NAME");
    const memo = tag(b, "MEMO");
    lines.push({ date, amountCents: cents, description: decodeEntities([name, memo && memo !== name ? memo : ""].filter(Boolean).join(" ")).slice(0, 300), ref: tag(b, "FITID").slice(0, 100) || null });
  }
  const bal = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|<\/CCSTMTRS>)/i.exec(text);
  let ending: Statement["ending"] = null;
  if (bal) {
    const cents = parseAmountCents(tag(bal[1]!, "BALAMT"));
    const date = ofxDate(tag(bal[1]!, "DTASOF"));
    if (cents !== null && date) ending = { date, cents };
  }
  return { lines, ending, skipped };
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

const DATE_NAMES = ["date", "transaction date", "posted date", "posting date", "trans date", "post date", "effective date"];
const AMOUNT_NAMES = ["amount", "transaction amount", "amount usd", "net amount"];
const OUT_NAMES = ["debit", "debits", "withdrawal", "withdrawals", "money out", "outflow", "debit amount", "charges", "charge"];
const IN_NAMES = ["credit", "credits", "deposit", "deposits", "money in", "inflow", "credit amount", "payments", "payment"];
const DESC_NAMES = ["description", "payee", "merchant", "name", "transaction description", "memo description", "details", "original description", "transaction"];
const MEMO_NAMES = ["memo", "note", "notes", "extended description"];
const BAL_NAMES = ["balance", "running balance", "running bal", "available balance", "ledger balance"];
const TYPE_NAMES = ["type", "transaction type", "credit debit", "debit credit", "cr dr", "dr cr"];

interface Columns {
  date: number;
  amount: number | null;
  out: number | null;
  in: number | null;
  desc: number | null;
  memo: number | null;
  balance: number | null;
  type: number | null;
}

function findColumns(header: string[]): Columns | null {
  const h = header.map(norm);
  const used = new Set<number>();
  const pick = (names: string[]) => {
    for (const n of names) {
      const i = h.findIndex((c, j) => c === n && !used.has(j));
      if (i !== -1) {
        used.add(i);
        return i;
      }
    }
    return null;
  };
  const date = pick(DATE_NAMES);
  if (date === null) return null;
  const amount = pick(AMOUNT_NAMES);
  const out = pick(OUT_NAMES);
  const inn = pick(IN_NAMES);
  if (amount === null && out === null && inn === null) return null;
  return { date, amount, out, in: inn, desc: pick(DESC_NAMES), memo: pick(MEMO_NAMES), balance: pick(BAL_NAMES), type: pick(TYPE_NAMES) };
}

/**
 * A bank or card export already split into rows (CSV, or the rows of an Excel sheet). Finds the header row,
 * then reads each line. Separate money in / money out columns give the sign; a single amount column keeps its
 * own sign (a "Debit/Credit" type column turns all-positive amounts into money out for debits).
 */
export function readStatementRows(rows: string[][]): Statement | null {
  let headerRow = -1;
  let cols: Columns | null = null;
  for (let r = 0; r < Math.min(rows.length, 20) && !cols; r++) {
    cols = findColumns((rows[r] ?? []).map((v) => String(v ?? "")));
    if (cols) headerRow = r;
  }
  if (!cols) return null;
  const c = cols;
  const cell = (row: string[], i: number | null) => (i === null ? "" : String(row[i] ?? "").trim());
  const lines: StatementLine[] = [];
  let skipped = 0;
  let ending: Statement["ending"] = null;
  for (const row of rows.slice(headerRow + 1)) {
    const d = parseDateCell(cell(row, c.date));
    let cents: number | null = null;
    if (c.out !== null || c.in !== null) {
      const o = parseAmountCents(cell(row, c.out));
      const i = parseAmountCents(cell(row, c.in));
      if (o) cents = -Math.abs(o);
      else if (i) cents = Math.abs(i);
      else if (c.amount !== null) cents = parseAmountCents(cell(row, c.amount));
    } else cents = parseAmountCents(cell(row, c.amount));
    if (cents !== null && c.type !== null && cents > 0) {
      const t = norm(cell(row, c.type));
      if (/^(debit|dr|withdrawal|sale|purchase)/.test(t)) cents = -cents;
    }
    if (!d || cents === null || cents === 0 || Math.abs(cents) > MAX) {
      skipped++;
      continue;
    }
    const desc = cell(row, c.desc);
    const memo = cell(row, c.memo);
    lines.push({ date: d.date, amountCents: cents, description: [desc, memo && memo !== desc ? memo : ""].filter(Boolean).join(" ").slice(0, 300), ref: null });
    const bal = parseAmountCents(cell(row, c.balance));
    if (bal !== null && (!ending || d.date >= ending.date)) ending = { date: d.date, cents: bal };
  }
  return lines.length ? { lines, ending, skipped } : null;
}

/** A statement file's text (CSV, OFX or QFX). Null when it isn't a statement this can read. */
export function readStatement(text: string): Statement | null {
  if (isOfx(text)) {
    const s = readOfx(text);
    return s.lines.length ? s : null;
  }
  return readStatementRows(parseCsv(text));
}

/** Swaps money in and out (some card exports show purchases as plus). */
export const flipStatement = (s: Statement): Statement => ({ ...s, lines: s.lines.map((l) => ({ ...l, amountCents: -l.amountCents })), ending: s.ending ? { ...s.ending, cents: -s.ending.cents } : null });

/** Does a sheet look like a bank or card statement (not an expense list)? Money in and out, or a running balance, or an OFX file. */
export function looksLikeStatement(rows: string[][]): boolean {
  const s = readStatementRows(rows);
  if (!s) return false;
  const header = rows.find((r) => findColumns(r.map((v) => String(v ?? ""))))!.map((v) => norm(String(v ?? "")));
  if (header.some((h) => /category|expense/.test(h))) return false;
  const c = findColumns(header)!;
  const hasIn = s.lines.some((l) => l.amountCents > 0);
  const hasOut = s.lines.some((l) => l.amountCents < 0);
  return c.balance !== null || (c.in !== null && c.out !== null) || (hasIn && hasOut);
}

/** The same lines found twice (a file uploaded again, or two overlapping statements): a key for each line, with its place among identical lines in the same file. */
export function lineKeys(lines: StatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    if (l.ref) return `ref|${l.ref}`;
    const base = `${l.date}|${l.amountCents}|${norm(l.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

// ---- Matching -------------------------------------------------------------------------------

export interface BookLine {
  /** The journal entry it belongs to. */
  entryId: string;
  date: string;
  /** Debits less credits on the bank's ledger account. */
  netCents: number;
}

const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000;

/** How many days apart a bank line and a book line can be and still match (checks and deposits can take a while). */
export const MATCH_DAYS = 10;

/**
 * Pairs statement lines with book lines of the same amount within MATCH_DAYS, closest date first; each book line
 * is used once. Returns line index -> entry id.
 */
export function autoMatch(lines: Array<{ date: string; amountCents: number }>, books: BookLine[]): Map<number, string> {
  const pairs: Array<{ li: number; bi: number; gap: number }> = [];
  lines.forEach((l, li) =>
    books.forEach((b, bi) => {
      if (b.netCents !== l.amountCents) return;
      const gap = days(l.date, b.date);
      if (gap <= MATCH_DAYS) pairs.push({ li, bi, gap });
    }),
  );
  pairs.sort((a, b) => a.gap - b.gap || a.li - b.li || a.bi - b.bi);
  const usedLines = new Set<number>();
  const usedBooks = new Set<number>();
  const out = new Map<number, string>();
  for (const p of pairs) {
    if (usedLines.has(p.li) || usedBooks.has(p.bi)) continue;
    usedLines.add(p.li);
    usedBooks.add(p.bi);
    out.set(p.li, books[p.bi]!.entryId);
  }
  return out;
}

// ---- Rules ----------------------------------------------------------------------------------

export type SortAction =
  | { kind: "expense"; category: string }
  | { kind: "income"; accountId: string }
  | { kind: "transfer"; accountId: string }
  | { kind: "owner"; owner: number }
  /** Pays a bill (part 4): a payment of the line's amount from this account. Not used in rules. */
  | { kind: "bill"; billId: string }
  | { kind: "loan"; loanId: string }
  /** Money from a card machine that isn't Stripe, for card sales already rung up; the fee it kept goes to card fees. */
  | { kind: "card_deposit"; feeCents: number }
  | { kind: "ignore" };

export interface BankRule {
  id: string;
  /** Lowercase words the description must contain. */
  text: string;
  direction: "in" | "out" | "any";
  action: SortAction;
}

/** The words a rule looks for, from a line's description: letters only, no card numbers, dates or store numbers. */
export function ruleTextFrom(description: string): string {
  const words = norm(description)
    .split(" ")
    .filter((w) => w.length > 1 && !/\d/.test(w) && !["pos", "purchase", "debit", "card", "ach", "online", "payment", "recurring", "withdrawal", "deposit", "transfer", "ppd", "web", "id", "co", "des"].includes(w));
  return words.slice(0, 3).join(" ");
}

/** The rule for a line: the one with the longest matching words wins. */
export function ruleFor(line: { description: string; amountCents: number }, rules: BankRule[]): BankRule | null {
  const d = ` ${norm(line.description)} `;
  const dir = line.amountCents > 0 ? "in" : "out";
  let best: BankRule | null = null;
  for (const r of rules) {
    if (r.direction !== "any" && r.direction !== dir) continue;
    const t = norm(r.text);
    if (!t || !d.includes(` ${t} `)) continue;
    if (!best || t.length > norm(best.text).length) best = r;
  }
  return best;
}

/** Which choices make sense for a line: an expense or owner money taken out is money out; income and owner money put in are money in. */
export function actionFits(action: SortAction, amountCents: number): boolean {
  if (action.kind === "expense" || action.kind === "bill" || action.kind === "loan") return amountCents < 0;
  if (action.kind === "income" || action.kind === "card_deposit") return amountCents > 0;
  return true;
}

// ---- Transfers between the business's own accounts (review idea 16) ----------------------------

/** How many days apart the two sides of a transfer can be. */
export const TRANSFER_DAYS = 5;

export interface TransferLine {
  id: string;
  accountId: string;
  /** "card" for a credit card; "debt" for another account that's owed on (it might be a loan, so it's only suggested). */
  kind: "bank" | "card" | "debt";
  date: string;
  amountCents: number;
  description: string;
}

const TRANSFER_WORDS = /\b(transfer|xfer|xfr|tfr|trnsfr|trfr|transf)\b/;
const CARD_PAYMENT_WORDS = /\b(transfer|xfer|xfr|payment|pymt|pmt|autopay|epay|epayment|thank you)\b/;

/**
 * Lines in two of the business's own accounts that look like one transfer: the same amount out of one and into the
 * other, within TRANSFER_DAYS, and no other line either could pair with. `sure` when a description also says so.
 */
export function findTransfers(lines: TransferLine[]): Array<{ out: TransferLine; in: TransferLine; sure: boolean }> {
  const byAmount = new Map<number, TransferLine[]>();
  for (const l of lines) byAmount.set(Math.abs(l.amountCents), [...(byAmount.get(Math.abs(l.amountCents)) ?? []), l]);
  const found: Array<{ out: TransferLine; in: TransferLine; sure: boolean }> = [];
  for (const group of byAmount.values()) {
    const fits = (o: TransferLine, i: TransferLine) => o.accountId !== i.accountId && days(o.date, i.date) <= TRANSFER_DAYS;
    const outs = group.filter((l) => l.amountCents < 0);
    const ins = group.filter((l) => l.amountCents > 0);
    for (const o of outs) {
      const to = ins.filter((i) => fits(o, i));
      if (to.length !== 1 || outs.filter((x) => fits(x, to[0]!)).length !== 1) continue;
      const i = to[0]!;
      const a = norm(o.description);
      const b = norm(i.description);
      const cards = o.kind === "card" || i.kind === "card";
      const says = TRANSFER_WORDS.test(a) || TRANSFER_WORDS.test(b) || (cards && CARD_PAYMENT_WORDS.test(i.kind === "card" ? b : a));
      found.push({ out: o, in: i, sure: says && o.kind !== "debt" && i.kind !== "debt" });
    }
  }
  return found;
}

// ---- Why a reconciliation doesn't come out to zero (review idea 18) -----------------------------

export type DifferenceHint =
  /** An ignored line of exactly the difference. */
  | { kind: "ignored"; lineId: string; date: string; cents: number }
  /** A line that, taken away, makes it zero: maybe not on this statement, or in twice. */
  | { kind: "extra"; lineId: string; date: string; cents: number; twice: boolean }
  /** Two digits swapped in the ending balance as typed. */
  | { kind: "swapped"; endingCents: number }
  /** The ending balance has the wrong sign. */
  | { kind: "sign"; endingCents: number }
  /** Never reconciled before: the balance the account started with may be missing. */
  | { kind: "opening"; cents: number };

/** What could explain a difference, likeliest first. */
export function differenceHints(v: {
  endingCents: number;
  clearedCents: number;
  first: boolean;
  lines: Array<{ id: string; date: string; amountCents: number; description: string; ignored: boolean }>;
}): DifferenceHint[] {
  const diff = v.endingCents - v.clearedCents;
  if (diff === 0) return [];
  const out: DifferenceHint[] = [];
  if (v.clearedCents !== 0 && v.endingCents === -v.clearedCents) out.push({ kind: "sign", endingCents: v.clearedCents });
  const e = String(Math.abs(v.endingCents));
  const c = String(Math.abs(v.clearedCents));
  if (Math.sign(v.endingCents) === Math.sign(v.clearedCents) && e.length === c.length) {
    for (let k = 0; k < e.length - 1; k++) {
      if (e.slice(0, k) + e[k + 1] + e[k] + e.slice(k + 2) === c) {
        out.push({ kind: "swapped", endingCents: v.clearedCents });
        break;
      }
    }
  }
  for (const l of v.lines) if (l.ignored && l.amountCents === diff) out.push({ kind: "ignored", lineId: l.id, date: l.date, cents: l.amountCents });
  for (const l of v.lines) {
    if (l.ignored || l.amountCents !== -diff) continue;
    const twice = v.lines.some((x) => x.id !== l.id && !x.ignored && x.date === l.date && x.amountCents === l.amountCents && norm(x.description) === norm(l.description));
    out.push({ kind: "extra", lineId: l.id, date: l.date, cents: l.amountCents, twice });
  }
  if (v.first) out.push({ kind: "opening", cents: diff });
  return out.slice(0, 5);
}
