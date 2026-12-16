import { describe, expect, it } from "vitest";
import {
  billEntries,
  billExpenses,
  canImport,
  dayAfter,
  guessSheet,
  matchQbAccount,
  newAccountCode,
  parseCsv,
  qbAccountType,
  qbOpeningEntry,
  readQbAccounts,
  readQbOpenItems,
  readQbTrialBalance,
  readQbVendors,
  type OurAccount,
} from "../src/index.js";

// Fake data only, shaped like QuickBooks Online report exports.
const TRIAL = `Trial Balance
Rivera Bodywork LLC
"As of December 31, 2026"

,Debit,Credit
Checking,"5,200.00",
Undeposited Funds,150.00,
Accounts Receivable (A/R),"1,000.00",
Massage Tables,"2,400.00",
Accounts Payable (A/P),,300.00
Chase Ink Card,,450.00
Opening Balance Equity,,"1,000.00"
Owner's Investment,,"5,000.00"
Services,,"9,000.00"
Rent or Lease,"6,000.00",
Utilities:Electric,500.00,
Bank Fees,500.00,
Something odd,,0.00
TOTAL,"$15,750.00","$15,750.00"
`;

const ACCOUNTS = `Account List
Rivera Bodywork LLC

Account,Type,Detail type,Description,Balance
Checking,Bank,Checking,,"5,200.00"
Massage Tables,Fixed Assets,Machinery & Equipment,,"2,400.00"
Chase Ink Card,Credit Card,Credit Card,,450.00
Services,Income,Service/Fee Income,,
`;

const OPEN_INVOICES = `Open Invoices
Rivera Bodywork LLC
All Dates

Date,Transaction type,Num,Due date,Past due,Amount,Open balance
Jamie Fakename
12/01/2026,Invoice,1045,12/31/2026,0,600.00,600.00
12/15/2026,Invoice,1051,01/14/2027,0,500.00,400.00
12/20/2026,Payment,,12/20/2026,0,-50.00,-50.00
Total for Jamie Fakename,,,,,"1,050.00","950.00"
Pat Testperson
11/20/2026,Invoice,1040,12/20/2026,11,50.00,50.00
Total for Pat Testperson,,,,,50.00,50.00
TOTAL,,,,,"1,100.00","1,000.00"
`;

const UNPAID_BILLS = `Unpaid Bills
Rivera Bodywork LLC
All Dates

Date,Transaction type,Num,Due date,Past due,Amount,Open balance
Linen Supply Co
12/10/2026,Bill,INV-88,01/09/2027,0,300.00,300.00
Total for Linen Supply Co,,,,,300.00,300.00
TOTAL,,,,,300.00,300.00
`;

const VENDORS = `Vendor,Company name,Email,Phone,Street Address,City,State,Zip,Track 1099,Tax ID,Open balance
Linen Supply Co,Linen Supply Co,orders@linen.example,555-0100,1 Main St,Manhattan,KS,66502,No,,300.00
Pat Helper,,pat@helper.example,555-0101,,,,,Yes,123-45-6789,0.00
`;

const OURS: OurAccount[] = [
  { id: "a-check", code: "1000", name: "Checking", type: "asset", key: "checking" },
  { id: "a-clear", code: "1100", name: "Card payments on the way", type: "asset", key: "card_clearing" },
  { id: "a-ar", code: "1200", name: "Money clients owe", type: "asset", key: "receivable" },
  { id: "a-equip", code: "1500", name: "Equipment", type: "asset", key: "equipment" },
  { id: "a-ap", code: "2000", name: "Bills to pay", type: "liability", key: "payable" },
  { id: "a-card", code: "2100", name: "Business credit card", type: "liability", key: "credit_card" },
  { id: "a-inv", code: "3000", name: "Owner's investment", type: "equity", key: "owner_investment" },
  { id: "a-re", code: "3900", name: "Retained earnings", type: "equity", key: "retained_earnings" },
  { id: "a-obe", code: "3950", name: "Opening balance equity", type: "equity", key: "opening_equity" },
  { id: "a-svc", code: "4000", name: "Service sales", type: "income", key: "sales_services" },
  { id: "a-rent", code: "6000", name: "Rent or space", type: "expense", key: "expense_rent" },
  { id: "a-util", code: "6080", name: "Utilities, phone and internet", type: "expense", key: "expense_utilities" },
  { id: "a-bank", code: "6110", name: "Bank and card fees", type: "expense", key: "expense_bank_fees" },
];

describe("QuickBooks import (part 6)", () => {
  it("recognizes each QuickBooks report", () => {
    expect(guessSheet(parseCsv(TRIAL))?.kind).toBe("trial_balance");
    expect(guessSheet(parseCsv(ACCOUNTS))?.kind).toBe("accounts");
    expect(guessSheet(parseCsv(OPEN_INVOICES))?.kind).toBe("open_invoices");
    expect(guessSheet(parseCsv(UNPAID_BILLS))?.kind).toBe("unpaid_bills");
    expect(guessSheet(parseCsv(VENDORS))?.kind).toBe("vendors");
    // A plain client list is still a client list.
    expect(guessSheet(parseCsv("Customer,Phone Numbers,Email\nJamie Fakename,555-0102,j@example.com\n"))?.kind).toBe("clients");
  });

  it("reads the trial balance and its date, and the account list's types", () => {
    const rows = parseCsv(TRIAL);
    const g = guessSheet(rows)!;
    const tb = readQbTrialBalance(rows, g.headerRow, g.columns);
    expect(tb.asOf).toBe("2026-12-31");
    expect(dayAfter(tb.asOf!)).toBe("2027-01-01");
    expect(tb.debitCents).toBe(1575000);
    expect(tb.creditCents).toBe(1575000);
    expect(tb.accounts.find((a) => a.name === "Checking")!.cents).toBe(520000);
    expect(tb.accounts.find((a) => a.name === "Services")!.cents).toBe(-900000);
    expect(tb.accounts.some((a) => a.name === "TOTAL")).toBe(false);
    const arows = parseCsv(ACCOUNTS);
    const ag = guessSheet(arows)!;
    const list = readQbAccounts(arows, ag.headerRow, ag.columns);
    expect(list.map((a) => [a.name, a.qbType])).toEqual([["Checking", "Bank"], ["Massage Tables", "Fixed Assets"], ["Chase Ink Card", "Credit Card"], ["Services", "Income"]]);
    // A card balance is a credit.
    expect(list[2]!.cents).toBe(-45000);
    expect(qbAccountType({ name: "Massage Tables", number: "", qbType: "Fixed Assets", cents: 0 })).toBe("asset");
    expect(qbAccountType({ name: "Mystery", number: "6200", qbType: "", cents: 100 })).toBe("expense");
    expect(qbAccountType({ name: "Bank Fees", number: "", qbType: "", cents: 100 })).toBe("expense");
    expect(qbAccountType({ name: "Business Checking", number: "", qbType: "", cents: 100 })).toBe("asset");
    expect(qbAccountType({ name: "Prepaid Expenses", number: "", qbType: "", cents: 100 })).toBe("asset");
  });

  it("matches QuickBooks accounts to the app's, and numbers new ones", () => {
    const m = (name: string, qbType = "", cents = 1) => matchQbAccount({ name, number: "", qbType, cents }, OURS);
    expect(m("Checking", "Bank")).toBe("a-check");
    expect(m("Undeposited Funds")).toBe("a-clear");
    expect(m("Accounts Receivable (A/R)")).toBe("a-ar");
    expect(m("Accounts Payable (A/P)", "", -1)).toBe("a-ap");
    expect(m("Chase Ink Card", "Credit Card", -1)).toBe("a-card");
    expect(m("Opening Balance Equity", "Equity", -1)).toBe("a-obe");
    expect(m("Owner's Investment", "Equity", -1)).toBe("a-inv");
    expect(m("Services", "Income", -1)).toBe("a-svc");
    expect(m("Rent or Lease", "Expenses")).toBe("a-rent");
    expect(m("Utilities:Electric", "Expenses")).toBe("a-util");
    expect(m("Bank Fees", "Expenses")).toBe("a-bank");
    // No match: a new account.
    expect(m("Massage Tables", "Fixed Assets")).toBeNull();
    expect(newAccountCode("asset", "", new Set(["1600"]))).toBe("1601");
    expect(newAccountCode("asset", "1550", new Set(["1600"]))).toBe("1550");
    expect(newAccountCode("expense", "6000", new Set(["6000", "6960"]))).toBe("6961");
  });

  it("opens the balance sheet accounts, folds income and expenses into retained earnings, leaves receivables and payables to the open items", () => {
    const o = qbOpeningEntry("2027-01-01", [
      { account: "a-check", type: "asset", key: "checking", cents: 520000 },
      { account: "a-clear", type: "asset", key: "card_clearing", cents: 15000 },
      { account: "a-ar", type: "asset", key: "receivable", cents: 100000 },
      { account: "new-tables", type: "asset", key: null, cents: 240000 },
      { account: "a-ap", type: "liability", key: "payable", cents: -30000 },
      { account: "a-card", type: "liability", key: "credit_card", cents: -45000 },
      { account: "a-obe", type: "equity", key: "opening_equity", cents: -100000 },
      { account: "a-inv", type: "equity", key: "owner_investment", cents: -500000 },
      { account: "a-svc", type: "income", key: "sales_services", cents: -900000 },
      { account: "a-rent", type: "expense", key: "expense_rent", cents: 600000 },
      { account: "a-util", type: "expense", key: "expense_utilities", cents: 50000 },
      { account: "a-bank", type: "expense", key: "expense_bank_fees", cents: 50000 },
    ]);
    expect(o.foldedCents).toBe(200000); // $2,000 profit before the start
    expect(o.receivableCents).toBe(100000);
    expect(o.payableCents).toBe(30000);
    const line = (a: string) => o.entry!.lines.find((l) => l.account === a);
    expect(line("a-check")).toEqual({ account: "a-check", debit: 520000, credit: 0 });
    expect(line("retained_earnings")).toEqual({ account: "retained_earnings", debit: 0, credit: 200000 });
    expect(line("a-ar")).toBeUndefined();
    expect(line("a-ap")).toBeUndefined();
    // Opening balance equity takes what the open invoices and bills will bring: 1,000 - (1,000 AR - 300 AP) = 300.
    expect(line("opening_equity")).toEqual({ account: "opening_equity", debit: 0, credit: 30000 });
    const d = o.entry!.lines.reduce((s, l) => s + l.debit, 0);
    const c = o.entry!.lines.reduce((s, l) => s + l.credit, 0);
    expect(d).toBe(c);
    expect(o.entry!.basis).toBe("both");
  });

  it("reads open invoices, unpaid bills and vendors", () => {
    const ir = parseCsv(OPEN_INVOICES);
    const ig = guessSheet(ir)!;
    const inv = readQbOpenItems(ir, ig.headerRow, ig.columns);
    expect(inv.items).toEqual([
      { party: "Jamie Fakename", number: "1045", date: "2026-12-01", dueDate: "2026-12-31", cents: 60000 },
      { party: "Jamie Fakename", number: "1051", date: "2026-12-15", dueDate: "2027-01-14", cents: 40000 },
      { party: "Pat Testperson", number: "1040", date: "2026-11-20", dueDate: "2026-12-20", cents: 5000 },
    ]);
    expect(inv.credits).toBe(1);
    const br = parseCsv(UNPAID_BILLS);
    const bg = guessSheet(br)!;
    expect(readQbOpenItems(br, bg.headerRow, bg.columns).items).toEqual([{ party: "Linen Supply Co", number: "INV-88", date: "2026-12-10", dueDate: "2027-01-09", cents: 30000 }]);
    const vr = parseCsv(VENDORS);
    const vg = guessSheet(vr)!;
    const v = readQbVendors(vr, vg.headerRow, vg.columns);
    expect(v[0]).toEqual({ name: "Linen Supply Co", email: "orders@linen.example", phone: "555-0100", address: "1 Main St, Manhattan, KS 66502", is1099: false, tin: "" });
    expect(v[1]!.is1099).toBe(true);
    expect(v[1]!.tin).toBe("123-45-6789");
  });

  it("an opening bill is owed from opening balance equity and is never an expense here", () => {
    const bill = { date: "2026-12-10", lines: [{ category: "other", cents: 30000 }], opening: "2027-01-01" };
    const pays = [{ id: "p1", date: "2027-01-05", cents: 30000, account: "checking" }];
    expect(billExpenses(bill, pays, "cash")).toEqual([]);
    expect(billExpenses(bill, pays, "accrual")).toEqual([]);
    const e = billEntries(bill, pays);
    expect([...e.keys()]).toEqual(["open", "pay:p1"]);
    expect(e.get("open")!.date).toBe("2027-01-01");
    expect(e.get("open")!.lines).toEqual([{ account: "opening_equity", debit: 30000, credit: 0 }, { account: "payable", debit: 0, credit: 30000 }]);
    expect(e.get("pay:p1")!.basis).toBe("both");
  });

  it("only the owner and bookkeeper bring in the books; unpaid invoices need the client list", () => {
    expect(canImport("owner", "trial_balance")).toBe(true);
    expect(canImport("bookkeeper", "trial_balance")).toBe(true);
    expect(canImport("bookkeeper", "unpaid_bills")).toBe(true);
    expect(canImport("admin", "trial_balance")).toBe(false);
    expect(canImport("bookkeeper", "open_invoices")).toBe(false);
    expect(canImport("owner", "open_invoices")).toBe(true);
    expect(canImport("admin", "clients")).toBe(true);
  });
});
