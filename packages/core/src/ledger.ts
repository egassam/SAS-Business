// General ledger, part 1 core (Replace QuickBooks; design: docs/LEDGER_DESIGN.md, owner's answers 2026-12-14).
// Pure functions only: the default chart of accounts and the rules that turn what the app records into balanced
// journal entries. Nothing here touches the database yet. All amounts are whole cents.
import { EXPENSE_CATEGORIES, type ExpenseCategory, type ExpenseMethod, type RefundParts, type SaleParts } from "./accounting.js";
import { incomeSchedule } from "./software.js";

export const ENTITY_TYPES = ["sole_owner", "single_llc", "partnership", "s_corp", "c_corp"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export const ENTITY_TYPE_LABELS: Record<EntityType, string> = {
  sole_owner: "Sole owner",
  single_llc: "Single-member LLC",
  partnership: "Partnership or multi-member LLC",
  s_corp: "S corporation",
  c_corp: "C corporation",
};

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense", "other_income", "other_expense"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
/** Accounts whose balance normally sits on the debit side. Contra accounts (discounts, refunds, depreciation) flip it. */
export const debitNormal = (type: AccountType, contra = false): boolean => (type === "asset" || type === "expense" || type === "other_expense") !== contra;

export interface AccountDef {
  /** Account number, shown with the name ("4000 Service sales"; owner, 2026-12-14: "both"). */
  code: string;
  name: string;
  type: AccountType;
  /** Stable key the app posts to. Accounts with one can be renamed and renumbered but not removed. */
  key: string;
  contra?: boolean;
  /** Owner index for per-owner equity (partnerships). */
  owner?: number;
}

const expenseAccounts: AccountDef[] = EXPENSE_CATEGORIES.map((c, i) => ({ code: String(6000 + i * 10), name: c.label, type: "expense" as const, key: `expense_${c.id}` }));

function equityAccounts(entity: EntityType, owners: string[]): AccountDef[] {
  switch (entity) {
    case "sole_owner":
    case "single_llc":
      return [
        { code: "3000", name: "Owner's investment", type: "equity", key: "owner_investment" },
        { code: "3100", name: "Owner's draws", type: "equity", key: "owner_draws", contra: true },
      ];
    case "partnership": {
      const names = owners.length > 0 ? owners : ["Partner 1", "Partner 2"];
      return names.flatMap((n, i) => [
        { code: `30${String(i).padStart(2, "0")}`, name: `Capital: ${n}`, type: "equity" as const, key: `capital_${i}`, owner: i },
        { code: `31${String(i).padStart(2, "0")}`, name: `Draws: ${n}`, type: "equity" as const, key: `draws_${i}`, owner: i, contra: true },
      ]);
    }
    case "s_corp":
      return [
        { code: "3000", name: "Common stock", type: "equity", key: "common_stock" },
        { code: "3050", name: "Paid-in capital", type: "equity", key: "paid_in_capital" },
        { code: "3100", name: "Shareholder distributions", type: "equity", key: "distributions", contra: true },
      ];
    case "c_corp":
      return [
        { code: "3000", name: "Common stock", type: "equity", key: "common_stock" },
        { code: "3050", name: "Paid-in capital", type: "equity", key: "paid_in_capital" },
        { code: "3200", name: "Dividends paid", type: "equity", key: "dividends", contra: true },
      ];
  }
}

/**
 * The starting chart of accounts for a new business. Owner's answers: Venmo, Cash App and Zelle land straight in
 * the bank (no "on the way" account); no inventory accounts for now; discounts and refunds have their own lines.
 */
export function defaultChart(entity: EntityType, owners: string[] = []): AccountDef[] {
  return [
    { code: "1000", name: "Checking", type: "asset", key: "checking" },
    { code: "1010", name: "Savings", type: "asset", key: "savings" },
    { code: "1050", name: "Cash drawer", type: "asset", key: "cash" },
    { code: "1100", name: "Card payments on the way", type: "asset", key: "card_clearing" },
    { code: "1200", name: "Money clients owe", type: "asset", key: "receivable" },
    { code: "1400", name: "Prepaid expenses", type: "asset", key: "prepaid" },
    { code: "1500", name: "Equipment", type: "asset", key: "equipment" },
    { code: "1510", name: "Furniture", type: "asset", key: "furniture" },
    { code: "1520", name: "Computers", type: "asset", key: "computers" },
    { code: "1530", name: "Vehicles", type: "asset", key: "vehicles" },
    { code: "1540", name: "Buildings and improvements", type: "asset", key: "buildings" },
    { code: "1590", name: "Accumulated depreciation", type: "asset", key: "accumulated_depreciation", contra: true },
    { code: "2000", name: "Bills to pay", type: "liability", key: "payable" },
    { code: "2100", name: "Business credit card", type: "liability", key: "credit_card" },
    { code: "2200", name: "Sales tax to pay", type: "liability", key: "sales_tax" },
    { code: "2300", name: "Tips owed to staff", type: "liability", key: "tips_owed" },
    { code: "2400", name: "Packages owed to clients", type: "liability", key: "packages_owed" },
    { code: "2410", name: "Gift certificates owed", type: "liability", key: "gifts_owed" },
    { code: "2420", name: "Account credit and deposits owed", type: "liability", key: "credit_owed" },
    { code: "2430", name: "Dues paid ahead", type: "liability", key: "dues_ahead" },
    { code: "2500", name: "Payroll taxes to pay", type: "liability", key: "payroll_taxes_owed" },
    { code: "2510", name: "Wages to pay", type: "liability", key: "wages_owed" },
    { code: "2700", name: "Loans", type: "liability", key: "loans" },
    ...equityAccounts(entity, owners),
    { code: "3900", name: "Retained earnings", type: "equity", key: "retained_earnings" },
    { code: "3950", name: "Opening balance equity", type: "equity", key: "opening_equity" },
    { code: "4000", name: "Service sales", type: "income", key: "sales_services" },
    { code: "4100", name: "Product sales", type: "income", key: "sales_products" },
    { code: "4200", name: "Memberships", type: "income", key: "memberships" },
    { code: "4210", name: "Membership sign-up fees", type: "income", key: "signup_fees" },
    { code: "4300", name: "Classes and drop-ins", type: "income", key: "classes" },
    { code: "4400", name: "No-show and late-cancel fees", type: "income", key: "fees" },
    { code: "4500", name: "Credit card surcharges", type: "income", key: "surcharges" },
    { code: "4600", name: "Gift certificates and packages kept", type: "income", key: "prepaid_kept" },
    { code: "4700", name: "Software subscriptions", type: "income", key: "software" },
    { code: "4750", name: "Insurance payments", type: "income", key: "insurance_payments" },
    { code: "4800", name: "Other sales", type: "income", key: "sales_other" },
    { code: "4900", name: "Discounts", type: "income", key: "discounts", contra: true },
    { code: "4910", name: "Refunds", type: "income", key: "refunds", contra: true },
    ...expenseAccounts,
    { code: "6900", name: "Card and payment fees", type: "expense", key: "payment_fees" },
    { code: "6910", name: "Car and truck (mileage)", type: "expense", key: "mileage" },
    { code: "6920", name: "Depreciation", type: "expense", key: "depreciation" },
    { code: "6930", name: "Wages", type: "expense", key: "wages" },
    { code: "6940", name: "Payroll taxes", type: "expense", key: "payroll_taxes" },
    { code: "6950", name: "Interest", type: "expense", key: "interest" },
    { code: "6960", name: "Bad debts", type: "expense", key: "bad_debts" },
    { code: "7000", name: "Interest earned", type: "other_income", key: "interest_earned" },
    { code: "7100", name: "Gain on selling assets", type: "other_income", key: "gain_on_sale" },
    { code: "8000", name: "Other expenses", type: "other_expense", key: "other_expense" },
    { code: "8100", name: "Loss on selling assets", type: "other_expense", key: "loss_on_sale" },
  ];
}

/** The equity account an owner's own money goes into (expenses paid personally, mileage). */
export function ownerMoneyInKey(entity: EntityType, owner = 0): string {
  return entity === "partnership" ? `capital_${owner}` : entity === "sole_owner" || entity === "single_llc" ? "owner_investment" : "paid_in_capital";
}

// ---- Entries -------------------------------------------------------------------------------

export type Basis = "cash" | "accrual";
export interface JournalLine {
  account: string;
  debit: number;
  credit: number;
}
export interface JournalEntry {
  date: string;
  /** "both" unless cash and accrual books differ for this event. */
  basis: Basis | "both";
  lines: JournalLine[];
}

const dr = (account: string, cents: number): JournalLine => ({ account, debit: cents, credit: 0 });
const cr = (account: string, cents: number): JournalLine => ({ account, debit: 0, credit: cents });

/** Drops zero lines and merges lines on the same account and side. */
function tidy(lines: JournalLine[]): JournalLine[] {
  const out: JournalLine[] = [];
  for (const l of lines) {
    if (l.debit < 0 || l.credit < 0 || !Number.isInteger(l.debit) || !Number.isInteger(l.credit)) throw new Error("Amounts must be whole, non-negative cents.");
    if (l.debit === 0 && l.credit === 0) continue;
    const same = out.find((o) => o.account === l.account && (o.debit > 0) === (l.debit > 0));
    if (same) {
      same.debit += l.debit;
      same.credit += l.credit;
    } else out.push({ ...l });
  }
  return out;
}

function entry(date: string, basis: JournalEntry["basis"], lines: JournalLine[]): JournalEntry {
  const e = { date, basis, lines: tidy(lines) };
  if (!isBalanced(e)) throw new Error("Journal entry does not balance.");
  return e;
}

export function isBalanced(e: { lines: JournalLine[] }): boolean {
  let d = 0;
  let c = 0;
  for (const l of e.lines) {
    d += l.debit;
    c += l.credit;
  }
  return d === c;
}

/**
 * Splits `total` across `weights` in proportion, in whole cents; the rounding remainder goes to the largest
 * weight (first on a tie), so the parts always add up to the total.
 */
export function splitProportional(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let largest = 0;
  weights.forEach((w, i) => {
    if (w > weights[largest]!) largest = i;
  });
  parts[largest]! += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

// ---- Where money goes -----------------------------------------------------------------------

/** How a sale or payment was paid, as the ledger sees it. */
export type PayMethod = "cash" | "card" | "venmo" | "cashapp" | "zelle" | "check" | "bank" | "credit" | "package" | "gift" | "other";

/** Debit account for money received. Card payments wait in "on the way" until the payout; payment apps land in the bank. */
export function receivedInto(method: PayMethod): string {
  switch (method) {
    case "cash":
      return "cash";
    case "card":
      return "card_clearing";
    case "credit":
      return "credit_owed";
    case "package":
      return "packages_owed";
    case "gift":
      return "gifts_owed";
    default:
      return "checking";
  }
}

/**
 * Credit account for an expense, by how it was paid. "card" (debit or credit card) is the business credit card
 * until part 3 lets each business pick its accounts; "owner" is the owner's own money.
 */
export function paidFrom(method: ExpenseMethod | "owner", entity: EntityType): string {
  if (method === "owner") return ownerMoneyInKey(entity);
  if (method === "card") return "credit_card";
  if (method === "cash") return "cash";
  return "checking";
}

// ---- Posting rules ---------------------------------------------------------------------------

export type SaleLineKind = "service" | "product" | "membership" | "signup_fee" | "class" | "fee" | "package" | "gift";
const saleLineAccount: Record<SaleLineKind, string> = {
  service: "sales_services",
  product: "sales_products",
  membership: "memberships",
  signup_fee: "signup_fees",
  class: "classes",
  fee: "fees",
  // Packages and gift certificates sold are owed to the client, not income.
  package: "packages_owed",
  gift: "gifts_owed",
};

export interface LedgerSaleInput {
  date: string;
  /** Each line before tax and before the order discount. */
  lines: Array<{ kind: SaleLineKind; cents: number; taxCents?: number }>;
  discountCents?: number;
  tipCents?: number;
  surchargeCents?: number;
  payments: Array<{ method: PayMethod; cents: number }>;
}

/**
 * A sale. Income lines show the price before discounts; the discount is its own line (owner: "yes"). Package and
 * gift certificate lines are owed to the client. Payments by package, gift certificate or account credit take the
 * money off what is owed: that is when it becomes income.
 */
export function postSale(s: LedgerSaleInput): JournalEntry {
  const lines: JournalLine[] = [];
  for (const p of s.payments) lines.push(dr(receivedInto(p.method), p.cents));
  for (const l of s.lines) {
    lines.push(cr(saleLineAccount[l.kind], l.cents));
    if (l.taxCents) lines.push(cr("sales_tax", l.taxCents));
  }
  if (s.discountCents) {
    // A discount on prepaid lines lowers what is owed; on income lines it is a Discounts line.
    const income = s.lines.map((l) => (l.kind === "package" || l.kind === "gift" ? 0 : l.cents));
    const prepaid = s.lines.map((l) => (l.kind === "package" || l.kind === "gift" ? l.cents : 0));
    const incomeTotal = income.reduce((a, b) => a + b, 0);
    const prepaidTotal = prepaid.reduce((a, b) => a + b, 0);
    const [onIncome, onPrepaid] = splitProportional(s.discountCents, [incomeTotal, prepaidTotal]);
    lines.push(dr("discounts", onIncome!));
    if (onPrepaid) {
      const parts = splitProportional(onPrepaid, prepaid);
      s.lines.forEach((l, i) => lines.push(dr(saleLineAccount[l.kind], parts[i]!)));
    }
  }
  if (s.tipCents) lines.push(cr("tips_owed", s.tipCents));
  if (s.surchargeCents) lines.push(cr("surcharges", s.surchargeCents));
  return entry(s.date, "both", lines);
}

/** The ledger's name for how the app recorded a payment or refund (cards, in the app or on another machine, wait as card payments on the way). */
export function ledgerMethod(appMethod: string): PayMethod {
  switch (appMethod) {
    case "card_online":
    case "card_external":
      return "card";
    case "cash":
    case "check":
    case "venmo":
    case "cashapp":
    case "zelle":
    case "bank":
    case "credit":
    case "package":
    case "gift":
      return appMethod;
    default:
      return "other";
  }
}

/**
 * A sale, from the same parts the reports use (`saleParts`), so the books and Profit and loss agree to the cent.
 * Income lines before discounts, Discounts as its own line, packages and gift certificates sold owed to the client.
 * If the payments don't cover the total, the rest is money the client owes (more than the total: owed back as credit).
 */
export function postSaleParts(date: string, p: SaleParts, totalCents: number, payments: Array<{ method: PayMethod; cents: number }>): JournalEntry {
  const paid = payments.reduce((a, x) => a + x.cents, 0);
  return entry(date, "both", [
    ...payments.map((x) => dr(receivedInto(x.method), x.cents)),
    dr("receivable", Math.max(totalCents - paid, 0)),
    cr("credit_owed", Math.max(paid - totalCents, 0)),
    cr("sales_services", p.servicesCents),
    cr("sales_products", p.productsCents),
    cr("fees", p.feesCents),
    cr("memberships", p.membershipsCents),
    cr("surcharges", p.surchargesCents),
    cr("sales_other", p.otherCents),
    dr("discounts", p.discountCents),
    cr("packages_owed", p.packagesCents),
    cr("gifts_owed", p.giftsCents),
    cr("sales_tax", p.taxCents),
    cr("tips_owed", p.tipCents),
  ]);
}

/**
 * A card to charge later, paid (owner, 2026-12-20): the sale left it as money the client owes; now it's money
 * in, with any credit card surcharge the client paid on top of it as surcharge income.
 */
export function postLaterPaid(date: string, cents: number, feeCents: number, method: PayMethod): JournalEntry {
  return entry(date, "both", [dr(receivedInto(method), cents + feeCents), cr("receivable", cents), cr("surcharges", feeCents)]);
}

/** A card to charge later that will never be paid: no longer owed, and an expense that day (the sale stays as income). */
export function postLaterWrittenOff(date: string, cents: number): JournalEntry {
  return entry(date, "both", [dr("bad_debts", cents), cr("receivable", cents)]);
}

/**
 * A refund of part or all of a sale, split as the reports split it (`refundParts`): the income part is a Refunds
 * line; the prepaid part comes off packages and gift certificates owed (in proportion to what the sale sold of each).
 */
export function postRefundParts(date: string, sale: SaleParts, r: RefundParts, to: PayMethod, totalCents = totalOf(sale)): JournalEntry {
  const giftCents = Math.min(r.prepaidCents, refundGiftShare(sale, totalCents, r));
  return postRefund({ date, incomeCents: r.incomeCents, taxCents: r.taxCents, tipCents: r.tipCents, packageCents: r.prepaidCents - giftCents, giftCents, to });
}

const totalOf = (p: SaleParts) => p.incomeCents + p.packagesCents + p.giftsCents + p.taxCents + p.tipCents;

/** The gift certificates' share of a refund, worked out as Profit and loss does (rounded down). */
function refundGiftShare(sale: SaleParts, totalCents: number, r: RefundParts): number {
  const amount = r.incomeCents + r.prepaidCents + r.taxCents + r.tipCents;
  return totalCents > 0 && sale.giftsCents ? Math.floor((amount * sale.giftsCents) / totalCents) : 0;
}

/** A refund's gift certificate share on cash basis: it was counted as income the day it was sold, so it comes off income. */
export function postGiftRefundCash(date: string, sale: SaleParts, totalCents: number, r: RefundParts): JournalEntry | null {
  const share = refundGiftShare(sale, totalCents, r);
  return share > 0 ? entry(date, "cash", [dr("prepaid_kept", share), cr("gifts_owed", share)]) : null;
}

/** Moves an amount from one account to another; a negative amount moves it the other way. */
function move(date: string, basis: JournalEntry["basis"], debitAccount: string, creditAccount: string, cents: number): JournalEntry {
  return cents >= 0 ? entry(date, basis, [dr(debitAccount, cents), cr(creditAccount, cents)]) : entry(date, basis, [dr(creditAccount, -cents), cr(debitAccount, -cents)]);
}

export interface LedgerGift {
  createdDate: string;
  expiresOn: string | null;
  initialCents: number;
  voidedDate: string | null;
  voidRefundCents: number;
  voidMethod: PayMethod | null;
  voidedByOrderRefund: boolean;
  /** Brought over from another program (no sale here). */
  opening: boolean;
}

/**
 * A gift certificate's own entries, keyed so each can be kept in step (selling it and paying with it are part of
 * the sales). Follows Profit and loss exactly: on cash basis it is income the day it's sold, on accrual the day after
 * it expires (never, if it never expires); a use after that day comes off income again (the visit was income),
 * and so does money handed back. Voided before that day, what wasn't handed back is kept. Brought over from
 * another program: owed from opening balance equity on accrual; on cash basis it was income in the old books, so
 * each use here comes off income.
 */
export function giftEntries(g: LedgerGift, uses: Array<{ id: string; date: string; cents: number }>, today: string): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  const sum = (xs: Array<{ cents: number }>) => xs.reduce((a, u) => a + u.cents, 0);
  if (g.opening && g.initialCents > 0) out.set("accrual:open", entry(g.createdDate, "accrual", [dr("opening_equity", g.initialCents), cr("gifts_owed", g.initialCents)]));
  if (g.voidedDate && g.voidRefundCents > 0) out.set("void_refund", entry(g.voidedDate, "both", [dr("gifts_owed", g.voidRefundCents), cr(receivedInto(g.voidMethod ?? "other"), g.voidRefundCents)]));
  for (const basis of ["cash", "accrual"] as const) {
    const incomeOn = g.opening && basis === "cash" ? "0000-00-00" : basis === "cash" ? g.createdDate : g.expiresOn;
    const after = (d: string) => incomeOn !== null && (basis === "cash" ? d >= incomeOn : d > incomeOn);
    if (g.voidedDate && !after(g.voidedDate)) {
      const kept = g.initialCents - g.voidRefundCents - sum(uses);
      if (!g.voidedByOrderRefund && kept > 0) out.set(`${basis}:kept`, entry(g.voidedDate, basis, [dr("gifts_owed", kept), cr("prepaid_kept", kept)]));
      continue;
    }
    const due = incomeOn !== null && (basis === "cash" ? incomeOn <= today : incomeOn < today);
    if (due && !(g.opening && basis === "cash")) {
      const unused = g.initialCents - sum(uses.filter((u) => !after(u.date)));
      if (unused) out.set(`${basis}:count`, move(incomeOn!, basis, "gifts_owed", "prepaid_kept", unused));
    }
    for (const u of uses) if (after(u.date) && u.cents) out.set(`${basis}:use:${u.id}`, move(u.date, basis, "prepaid_kept", "gifts_owed", u.cents));
    if (g.voidedDate && g.voidRefundCents > 0) out.set(`${basis}:back`, entry(g.voidedDate, basis, [dr("prepaid_kept", g.voidRefundCents), cr("gifts_owed", g.voidRefundCents)]));
  }
  return out;
}

export interface LedgerPackage {
  createdDate: string;
  priceCents: number;
  opening: boolean;
  closedDate: string | null;
  keptCents: number;
}

/**
 * A package's own entries (selling it and using its sessions are part of the sales): one brought over from before
 * is owed from opening balance equity, at its value before any corrections, with each correction of the value on
 * its own date; money refunded on the package; what was kept when it closed is income that day.
 */
export function packageEntries(
  p: LedgerPackage,
  corrections: Array<{ id: string; date: string; deltaCents: number }>,
  refunds: Array<{ id: string; date: string; cents: number; method: PayMethod }>,
): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  if (p.opening) {
    const original = p.priceCents - corrections.reduce((a, c) => a + c.deltaCents, 0);
    if (original) out.set("open", move(p.createdDate, "both", "opening_equity", "packages_owed", original));
    for (const c of corrections) if (c.deltaCents) out.set(`corr:${c.id}`, move(c.date, "both", "opening_equity", "packages_owed", c.deltaCents));
  }
  for (const r of refunds) if (r.cents > 0) out.set(`refund:${r.id}`, entry(r.date, "both", [dr("packages_owed", r.cents), cr(receivedInto(r.method), r.cents)]));
  if (p.closedDate && p.keptCents > 0) out.set("kept", entry(p.closedDate, "both", [dr("packages_owed", p.keptCents), cr("prepaid_kept", p.keptCents)]));
  return out;
}

export interface LedgerRefundInput {
  date: string;
  /** The refunded part of each: income (already net of discount), tax, tip, surcharge, prepaid (package/gift). */
  incomeCents: number;
  taxCents?: number;
  tipCents?: number;
  surchargeCents?: number;
  packageCents?: number;
  giftCents?: number;
  /** Where the money goes back to. */
  to: PayMethod;
}

/** A refund: income refunded is its own Refunds line (owner: "yes"); tax, tips and prepaid amounts are taken back. */
export function postRefund(r: LedgerRefundInput): JournalEntry {
  const total = r.incomeCents + (r.taxCents ?? 0) + (r.tipCents ?? 0) + (r.surchargeCents ?? 0) + (r.packageCents ?? 0) + (r.giftCents ?? 0);
  return entry(r.date, "both", [
    dr("refunds", r.incomeCents),
    dr("sales_tax", r.taxCents ?? 0),
    dr("tips_owed", r.tipCents ?? 0),
    dr("surcharges", r.surchargeCents ?? 0),
    dr("packages_owed", r.packageCents ?? 0),
    dr("gifts_owed", r.giftCents ?? 0),
    cr(receivedInto(r.to), total),
  ]);
}

/** Unused package visits or a gift certificate balance kept (expired, or kept on closing), on the date the law allows. */
export function postPrepaidKept(date: string, kind: "package" | "gift", cents: number): JournalEntry {
  return entry(date, "both", [dr(kind === "package" ? "packages_owed" : "gifts_owed", cents), cr("prepaid_kept", cents)]);
}

/** Account credit or a booking deposit paid in, kept (late cancel or no-show), or paid back. */
export function postCredit(date: string, what: "in" | "kept" | "back", cents: number, method: PayMethod = "card"): JournalEntry {
  if (what === "in") return entry(date, "both", [dr(receivedInto(method), cents), cr("credit_owed", cents)]);
  if (what === "kept") return entry(date, "both", [dr("credit_owed", cents), cr("fees", cents)]);
  return entry(date, "both", [dr("credit_owed", cents), cr(receivedInto(method), cents)]);
}

/**
 * One account credit entry. Credit used at checkout or given back on a refund is already part of that sale or
 * refund (and on invoices, part of the invoice payment), so "used" and "returned" post nothing here. A reward is
 * a discount the day it's given (as in Profit and loss); a balance brought over or a correction is not income.
 */
export function postCreditEntry(date: string, kind: string, cents: number, method: PayMethod | null): JournalEntry | null {
  switch (kind) {
    case "opening":
      return move(date, "both", "opening_equity", "credit_owed", cents);
    case "adjusted":
      return cents ? move(date, "both", "opening_equity", "credit_owed", cents) : null;
    case "received":
      return move(date, "both", receivedInto(method ?? "other"), "credit_owed", cents);
    case "paid_back":
      return move(date, "both", "credit_owed", receivedInto(method ?? "other"), -cents);
    case "reward":
      return move(date, "both", "discounts", "credit_owed", cents);
    default:
      return null;
  }
}

export interface LedgerInvoice {
  /** Given when sent; drafts post nothing. */
  number: number | null;
  invoiceDate: string;
  voidedDate: string | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  /** No-show and late-cancel fees billed on it (the rest is service income). */
  feeCents: number;
  /** A balance brought over from QuickBooks: owed, but it was income in the old books. */
  opening: boolean;
}

/**
 * An invoice's entries, as Profit and loss counts it (on both bases): income on its invoice date, taken back on
 * the day it's voided; each payment (not removed) takes it off what the client owes, with any card surcharge as
 * income the day it's paid.
 */
export function invoiceEntries(inv: LedgerInvoice, payments: Array<{ id: string; date: string; cents: number; feeCents: number; method: PayMethod }>): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  if (inv.number !== null && inv.totalCents > 0) {
    const lines = inv.opening
      ? [dr("receivable", inv.totalCents), cr("opening_equity", inv.totalCents)]
      : [dr("receivable", inv.totalCents), cr("fees", inv.feeCents), cr("sales_services", inv.subtotalCents - inv.feeCents), cr("sales_tax", inv.taxCents)];
    const sent = entry(inv.invoiceDate, "both", lines);
    out.set("sent", sent);
    if (inv.voidedDate) out.set("void", entry(inv.voidedDate, "both", sent.lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit }))));
  }
  for (const p of payments) {
    if (p.cents + p.feeCents <= 0) continue;
    out.set(`pay:${p.id}`, entry(p.date, "both", [dr(receivedInto(p.method), p.cents + p.feeCents), cr("receivable", p.cents), cr("surcharges", p.feeCents)]));
  }
  return out;
}

/**
 * A paid software subscription invoice (software company type), as the software books count it: cash basis,
 * income the day it's paid; accrual, a plan longer than a month is earned month by month (paid ahead until then).
 * Card payments wait in Card payments on the way.
 */
export function softwareInvoiceEntries(p: { paidOn: string; periodStart: string | null; periodEnd: string | null; subtotalCents: number; taxCents: number }): Map<string, JournalEntry> {
  const out = new Map<string, JournalEntry>();
  const total = p.subtotalCents + p.taxCents;
  if (total <= 0) return out;
  out.set("cash", entry(p.paidOn, "cash", [dr("card_clearing", total), cr("software", p.subtotalCents), cr("sales_tax", p.taxCents)]));
  const sched = incomeSchedule({ paidDate: p.paidOn, periodStart: p.periodStart, periodEnd: p.periodEnd, amountCents: p.subtotalCents }, "accrual");
  if (sched.length === 1 && sched[0]!.d === p.paidOn) {
    out.set("accrual", entry(p.paidOn, "accrual", [dr("card_clearing", total), cr("software", p.subtotalCents), cr("sales_tax", p.taxCents)]));
    return out;
  }
  out.set("accrual:paid", entry(p.paidOn, "accrual", [dr("card_clearing", total), cr("dues_ahead", p.subtotalCents), cr("sales_tax", p.taxCents)]));
  sched.forEach((s, i) => {
    if (s.c) out.set(`accrual:earn:${i}`, entry(s.d, "accrual", [dr("dues_ahead", s.c), cr("software", s.c)]));
  });
  return out;
}

/** Stripe's fees and refunds on software subscriptions (both books, on the day Stripe made them). */
export function softwareBalanceEntry(kind: "fee" | "refund", date: string, cents: number): JournalEntry | null {
  if (cents <= 0) return null;
  return kind === "fee" ? entry(date, "both", [dr("payment_fees", cents), cr("card_clearing", cents)]) : entry(date, "both", [dr("refunds", cents), cr("card_clearing", cents)]);
}

/** Money from an insurance company on a claim: income the day it's paid, on both books. Money it takes back is a minus. */
export function claimPaymentEntry(date: string, cents: number): JournalEntry | null {
  if (!cents) return null;
  const n = Math.abs(cents);
  return entry(date, "both", cents > 0 ? [dr("checking", n), cr("insurance_payments", n)] : [dr("insurance_payments", n), cr("checking", n)]);
}

export interface InvoiceLine {
  kind: SaleLineKind;
  cents: number;
  taxCents?: number;
}

/** An invoice sent: on accrual, the client owes it now. Nothing on cash. */
export function postInvoiceSent(date: string, lines: InvoiceLine[]): JournalEntry {
  const total = lines.reduce((a, l) => a + l.cents + (l.taxCents ?? 0), 0);
  return entry(date, "accrual", [dr("receivable", total), ...lines.flatMap((l) => [cr(saleLineAccount[l.kind], l.cents), cr("sales_tax", l.taxCents ?? 0)])]);
}

/**
 * A payment on an invoice: two entries. Accrual: it pays down what the client owes. Cash: it is income now, split
 * across the invoice's lines and tax in proportion to the amount paid.
 */
export function postInvoicePayment(date: string, lines: InvoiceLine[], paidCents: number, method: PayMethod): JournalEntry[] {
  const parts = splitProportional(
    paidCents,
    lines.flatMap((l) => [l.cents, l.taxCents ?? 0]),
  );
  const cashLines: JournalLine[] = [dr(receivedInto(method), paidCents)];
  lines.forEach((l, i) => {
    cashLines.push(cr(saleLineAccount[l.kind], parts[i * 2]!));
    cashLines.push(cr("sales_tax", parts[i * 2 + 1]!));
  });
  return [entry(date, "accrual", [dr(receivedInto(method), paidCents), cr("receivable", paidCents)]), entry(date, "cash", cashLines)];
}

/**
 * Membership dues paid. Monthly dues are income when paid. A yearly plan on accrual waits in "Dues paid ahead"
 * and becomes income one month at a time (see `postDuesEarned`); on cash it is income when paid.
 */
export function postDues(date: string, cents: number, taxCents: number, method: PayMethod, yearly: boolean): JournalEntry[] {
  const paid = dr(receivedInto(method), cents + taxCents);
  if (!yearly) return [entry(date, "both", [paid, cr("memberships", cents), cr("sales_tax", taxCents)])];
  return [entry(date, "cash", [paid, cr("memberships", cents), cr("sales_tax", taxCents)]), entry(date, "accrual", [paid, cr("dues_ahead", cents), cr("sales_tax", taxCents)])];
}

/** One month of a yearly plan earned (accrual). `month` is 0 to 11; the last month takes the rounding. */
export function postDuesEarned(date: string, yearCents: number, month: number): JournalEntry {
  const base = Math.floor(yearCents / 12);
  const cents = month === 11 ? yearCents - base * 11 : base;
  return entry(date, "accrual", [dr("dues_ahead", cents), cr("memberships", cents)]);
}

/** An expense, by category, paid from a business account or the owner's own money. */
export function postExpense(date: string, category: ExpenseCategory, cents: number, method: ExpenseMethod | "owner", entity: EntityType): JournalEntry {
  return entry(date, "both", [dr(`expense_${category}`, cents), cr(paidFrom(method, entity), cents)]);
}

/** Mileage driven in the owner's own car: an expense the owner paid for. */
export function postMileage(date: string, cents: number, entity: EntityType, owner = 0): JournalEntry {
  return entry(date, "both", [dr("mileage", cents), cr(ownerMoneyInKey(entity, owner), cents)]);
}

/** A card processor payout: the money arrives in the bank, less fees. */
export function postPayout(date: string, grossCents: number, feeCents: number): JournalEntry {
  return entry(date, "both", [dr("checking", grossCents - feeCents), dr("payment_fees", feeCents), cr("card_clearing", grossCents)]);
}

/** Owner money in (contribution) or out (draw or distribution). */
export function postOwnerMoney(date: string, what: "in" | "out", cents: number, entity: EntityType, owner = 0, account = "checking"): JournalEntry {
  const outKey = entity === "partnership" ? `draws_${owner}` : entity === "s_corp" ? "distributions" : entity === "c_corp" ? "dividends" : "owner_draws";
  return what === "in" ? entry(date, "both", [dr(account, cents), cr(ownerMoneyInKey(entity, owner), cents)]) : entry(date, "both", [dr(outKey, cents), cr(account, cents)]);
}

// ---- Balances ---------------------------------------------------------------------------------

/** Balance of each account (positive on its normal side) from entries for one basis. */
export function balances(chart: AccountDef[], entries: JournalEntry[], basis: Basis): Map<string, number> {
  const byKey = new Map(chart.map((a) => [a.key, a]));
  const out = new Map<string, number>();
  for (const e of entries) {
    if (e.basis !== "both" && e.basis !== basis) continue;
    for (const l of e.lines) {
      const a = byKey.get(l.account);
      if (!a) throw new Error(`Unknown account: ${l.account}`);
      const sign = debitNormal(a.type, a.contra) ? 1 : -1;
      out.set(l.account, (out.get(l.account) ?? 0) + sign * (l.debit - l.credit));
    }
  }
  return out;
}

/** Net income (income less contra income and expenses) for one basis. */
export function netIncome(chart: AccountDef[], entries: JournalEntry[], basis: Basis): number {
  const b = balances(chart, entries, basis);
  let total = 0;
  for (const a of chart) {
    const v = b.get(a.key) ?? 0;
    if (a.type === "income" || a.type === "other_income") total += a.contra ? -v : v;
    if (a.type === "expense" || a.type === "other_expense") total -= v;
  }
  return total;
}

export const accountLabel = (a: Pick<AccountDef, "code" | "name">): string => `${a.code} ${a.name}`;
