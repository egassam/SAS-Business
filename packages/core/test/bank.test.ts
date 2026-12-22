import { describe, expect, it } from "vitest";
import { differenceHints, findTransfers, actionFits, autoMatch, flipStatement, lineKeys, looksLikeStatement, parseCsv, readStatement, ruleFor, ruleTextFrom, type BankRule } from "../src/index.js";

// Fake data only.
describe("reading statements", () => {
  it("reads a CSV with one signed amount column and a running balance", () => {
    const s = readStatement("Date,Description,Amount,Balance\n12/01/2027,DEPOSIT FAKE VENMO,150.00,1150.00\n12/02/2027,FAKE LANDLORD LLC RENT,-800.00,350.00\n,Pending,5.00,\n")!;
    expect(s.lines).toEqual([
      { date: "2027-12-01", amountCents: 15000, description: "DEPOSIT FAKE VENMO", ref: null },
      { date: "2027-12-02", amountCents: -80000, description: "FAKE LANDLORD LLC RENT", ref: null },
    ]);
    expect(s.ending).toEqual({ date: "2027-12-02", cents: 35000 });
    expect(s.skipped).toBe(1);
  });

  it("reads separate money in and out columns, after title rows", () => {
    const s = readStatement('Fake Bank Statement\n\n"Posting Date","Description","Debit","Credit"\n2027-12-03,"FAKE COFFEE #123","4.50",""\n2027-12-04,"FAKE PAYROLL","","1,000.00"\n')!;
    expect(s.lines.map((l) => l.amountCents)).toEqual([-450, 100000]);
  });

  it("reads a type column on all-positive amounts, and flips a card export", () => {
    const s = readStatement("Trans Date,Description,Amount,Type\n12/05/2027,FAKE STORE,25.00,Sale\n12/06/2027,THANK YOU PAYMENT,100.00,Payment\n")!;
    expect(s.lines.map((l) => l.amountCents)).toEqual([-2500, 10000]);
    expect(flipStatement(s).lines.map((l) => l.amountCents)).toEqual([2500, -10000]);
  });

  it("reads OFX and QFX with the bank's ids and the ending balance", () => {
    const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20271207120000<TRNAMT>-42.10<FITID>A1<NAME>FAKE GAS &amp; GO<MEMO>POS PURCHASE
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20271208<TRNAMT>300.00<FITID>A2<NAME>STRIPE TRANSFER
</BANKTRANLIST><LEDGERBAL><BALAMT>1257.90<DTASOF>20271208</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const s = readStatement(ofx)!;
    expect(s.lines).toEqual([
      { date: "2027-12-07", amountCents: -4210, description: "FAKE GAS & GO POS PURCHASE", ref: "A1" },
      { date: "2027-12-08", amountCents: 30000, description: "STRIPE TRANSFER", ref: "A2" },
    ]);
    expect(s.ending).toEqual({ date: "2027-12-08", cents: 125790 });
  });

  it("tells a statement from an expense list, and keys duplicates", () => {
    expect(looksLikeStatement(parseCsv("Date,Description,Amount,Balance\n12/01/2027,A,-1.00,5.00\n"))).toBe(true);
    expect(looksLikeStatement(parseCsv("Date,Vendor,Amount,Category\n12/01/2027,A,1.00,Supplies\n"))).toBe(false);
    expect(readStatement("Name,Phone\nA,1\n")).toBeNull();
    const keys = lineKeys([
      { date: "2027-12-01", amountCents: -450, description: "Fake Coffee", ref: null },
      { date: "2027-12-01", amountCents: -450, description: "FAKE  COFFEE", ref: null },
      { date: "2027-12-01", amountCents: -450, description: "x", ref: "F1" },
    ]);
    expect(keys).toEqual(["2027-12-01|-450|fake coffee|1", "2027-12-01|-450|fake coffee|2", "ref|F1"]);
  });
});

describe("matching and rules", () => {
  it("matches same amounts within 10 days, closest first, each book line once", () => {
    const m = autoMatch(
      [
        { date: "2027-12-10", amountCents: 5000 },
        { date: "2027-12-11", amountCents: 5000 },
        { date: "2027-12-30", amountCents: -100 },
      ],
      [
        { entryId: "e1", date: "2027-12-11", netCents: 5000 },
        { entryId: "e2", date: "2027-12-01", netCents: 5000 },
        { entryId: "e3", date: "2027-12-01", netCents: -100 },
      ],
    );
    expect(m.get(1)).toBe("e1");
    expect(m.get(0)).toBe("e2");
    expect(m.has(2)).toBe(false);
  });

  it("finds the rule with the longest words, by direction", () => {
    const rules: BankRule[] = [
      { id: "1", text: "fake", direction: "any", action: { kind: "ignore" } },
      { id: "2", text: "fake landlord", direction: "out", action: { kind: "expense", category: "rent" } },
      { id: "3", text: "fake landlord", direction: "in", action: { kind: "income", accountId: "x" } },
    ];
    expect(ruleFor({ description: "ACH FAKE LANDLORD LLC 0042", amountCents: -80000 }, rules)!.id).toBe("2");
    expect(ruleFor({ description: "FAKE LANDLORD REFUND", amountCents: 100 }, rules)!.id).toBe("3");
    expect(ruleFor({ description: "FAKERY", amountCents: -1 }, rules)).toBeNull();
    expect(ruleTextFrom("POS PURCHASE FAKE COFFEE #1234 12/01")).toBe("fake coffee");
    expect(actionFits({ kind: "expense", category: "rent" }, 100)).toBe(false);
    expect(actionFits({ kind: "transfer", accountId: "a" }, 100)).toBe(true);
  });

  it("pairs transfers between the business's own accounts, only when one line fits, and is sure only when the words say so", () => {
    const l = (id: string, accountId: string, amountCents: number, description: string, date = "2027-12-10", kind: "bank" | "card" | "debt" = "bank") => ({ id, accountId, amountCents, description, date, kind });
    const ids = (r: ReturnType<typeof findTransfers>) => r.map((t) => [t.out.id, t.in.id, t.sure]);
    expect(ids(findTransfers([l("a", "chk", -50000, "ONLINE TRANSFER TO SAV"), l("b", "sav", 50000, "DEPOSIT", "2027-12-12")]))).toEqual([["a", "b", true]]);
    expect(ids(findTransfers([l("a", "chk", -50000, "CHECK 1042"), l("b", "sav", 50000, "DEPOSIT")]))).toEqual([["a", "b", false]]);
    // A card payment says so in its own words; "payment" alone isn't enough between two bank accounts; a loan is only suggested.
    expect(ids(findTransfers([l("a", "chk", -20000, "FAKE BANK CRCARD"), l("b", "cc", 20000, "PAYMENT THANK YOU", "2027-12-11", "card")]))).toEqual([["a", "b", true]]);
    expect(ids(findTransfers([l("a", "chk", -20000, "RENT PAYMENT"), l("b", "sav", 20000, "DEPOSIT")]))).toEqual([["a", "b", false]]);
    expect(ids(findTransfers([l("a", "chk", -20000, "TRANSFER"), l("b", "loan", 20000, "PAYMENT", "2027-12-10", "debt")]))).toEqual([["a", "b", false]]);
    // Too far apart, the same account, or two that could fit: nothing.
    expect(findTransfers([l("a", "chk", -50000, "TRANSFER"), l("b", "sav", 50000, "TRANSFER", "2027-12-20")])).toEqual([]);
    expect(findTransfers([l("a", "chk", -50000, "TRANSFER"), l("b", "chk", 50000, "TRANSFER")])).toEqual([]);
    expect(findTransfers([l("a", "chk", -50000, "TRANSFER"), l("b", "sav", 50000, "TRANSFER"), l("c", "sav", 50000, "TRANSFER")])).toEqual([]);
  });

  it("says what could explain a reconciling difference", () => {
    const lines = [
      { id: "1", date: "2027-12-01", amountCents: -2500, description: "FAKE STORE", ignored: false },
      { id: "2", date: "2027-12-01", amountCents: -2500, description: "Fake store", ignored: false },
      { id: "3", date: "2027-12-02", amountCents: 900, description: "FAKE REFUND", ignored: true },
    ];
    const kinds = (endingCents: number, clearedCents: number, first = false) => differenceHints({ endingCents, clearedCents, first, lines }).map((h) => h.kind);
    expect(kinds(10000, 10000, true)).toEqual([]);
    expect(kinds(12500, 10000)).toEqual(["extra", "extra"]);
    expect(differenceHints({ endingCents: 12500, clearedCents: 10000, first: false, lines })[0]).toMatchObject({ lineId: "1", twice: true });
    expect(kinds(10900, 10000)).toEqual(["ignored"]);
    expect(kinds(152025, 125025)).toEqual(["swapped"]);
    expect(kinds(33698, -33698)).toEqual(["sign"]);
    expect(kinds(700, 0, true)).toEqual(["opening"]);
  });
});
