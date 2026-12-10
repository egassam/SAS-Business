import { describe, expect, it } from "vitest";
import {
  guessImportSource,
  guessSheet,
  guessExpenseCategory,
  normalizeImportedGiftCode,
  parseCsv,
  parseDateCell,
  parseMinutesCell,
  parseTimeCell,
  readAppointments,
  readBalances,
  readClients,
  readExpenses,
  readGifts,
  readPackages,
  readProducts,
  readServices,
} from "../src/index.js";

const csv = (lines: string[]) => parseCsv(lines.join("\n"));

describe("reading cells", () => {
  it("reads dates and times in the usual shapes", () => {
    expect(parseDateCell("2026-12-14")).toEqual({ date: "2026-12-14", minute: null });
    expect(parseDateCell("2026-12-14T14:30:00Z")).toEqual({ date: "2026-12-14", minute: 870 });
    expect(parseDateCell("12/14/2026 2:30 PM")).toEqual({ date: "2026-12-14", minute: 870 });
    expect(parseDateCell("12/14/26")).toEqual({ date: "2026-12-14", minute: null });
    expect(parseDateCell("Dec 14, 2026")).toEqual({ date: "2026-12-14", minute: null });
    expect(parseDateCell("Monday, December 14, 2026 at 9:00 AM")).toEqual({ date: "2026-12-14", minute: 540 });
    expect(parseDateCell("14-Dec-2026")).toEqual({ date: "2026-12-14", minute: null });
    expect(parseDateCell("2/30/2026")).toBeNull();
    expect(parseDateCell("Jamie Rivera")).toBeNull();
    expect(parseTimeCell("9:00 AM")).toBe(540);
    expect(parseTimeCell("12:15 pm")).toBe(735);
    expect(parseTimeCell("12 AM")).toBe(0);
    expect(parseTimeCell("17:45")).toBe(1065);
    expect(parseTimeCell("25:00")).toBeNull();
    expect(parseMinutesCell("60")).toBe(60);
    expect(parseMinutesCell("90 min")).toBe(90);
    expect(parseMinutesCell("1 hr 30 min")).toBe(90);
    expect(parseMinutesCell("1.5 hours")).toBe(90);
    expect(parseMinutesCell("1:15")).toBe(75);
    expect(parseMinutesCell("soon")).toBeNull();
  });
});

describe("recognizing files", () => {
  it("a Square customer export: clients, split names, birthdays, labeled Square", () => {
    const rows = csv([
      "Reference ID,First Name,Surname,Email Address,Phone Number,Birthday,Square Customer ID",
      ",Jamie,Rivera,jamie@example.com,(555) 010-1234,1990-03-14,ABC1",
      ",Morgan,Lee,,555-010-2222,,ABC2",
    ]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("clients");
    expect(guessImportSource("export-20261210.csv", rows[0]!)).toBe("Square");
    expect(readClients(rows, g.headerRow, g.columns)).toEqual([
      { name: "Jamie Rivera", phone: "(555) 010-1234", email: "jamie@example.com", birthday: "03-14" },
      { name: "Morgan Lee", phone: "555-010-2222", email: "", birthday: null },
    ]);
  });

  it("a QuickBooks customer list with an open balance: clients and balances", () => {
    const rows = csv(["Customer Contact List", "", "Customer,Phone Numbers,Email,Open Balance", "Jamie Rivera,Phone: 555-010-1234,jamie@example.com,-125.00", "Morgan Lee,,,0.00", "Total,,,-125.00"]);
    const g = guessSheet(rows)!;
    expect(g).toMatchObject({ kind: "clients", headerRow: 2, alsoBalances: true });
    expect(readClients(rows, g.headerRow, g.columns).map((c) => c.name)).toEqual(["Jamie Rivera", "Morgan Lee"]);
    expect(readBalances(rows, g.headerRow, g.columns)).toEqual([{ name: "Jamie Rivera", cents: -12500 }]);
  });

  it("a QuickBooks Customer Balance Summary: balances", () => {
    const rows = csv(["Customer Balance Summary", "All Dates", "", ",Total", "Jamie Rivera,-125.00", "Morgan Lee,640.00", "TOTAL,515.00"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("balances");
    expect(readBalances(rows, g.headerRow, g.columns)).toEqual([
      { name: "Jamie Rivera", cents: -12500 },
      { name: "Morgan Lee", cents: 64000 },
    ]);
  });

  it("an appointment export (Vagaro-style): skips cancelled visits, reads lengths from start and end", () => {
    const rows = csv([
      "Appointment Date,Start Time,End Time,Customer,Service,Provider,Status",
      "12/14/2026,10:00 AM,11:30 AM,\"Rivera, Jamie\",90 Minute Massage,Casey Therapist,Confirmed",
      "12/15/2026,1:00 PM,2:00 PM,Morgan Lee,60 Minute Massage,Casey Therapist,Cancelled",
      "12/16/2026,,,Avery Stone,60 Minute Massage,Casey Therapist,Booked",
    ]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("appointments");
    expect(readAppointments(rows, g.headerRow, g.columns)).toEqual({
      appointments: [{ client: "Jamie Rivera", date: "2026-12-14", startMinute: 600, durationMinutes: 90, service: "90 Minute Massage", staff: "Casey Therapist" }],
      cancelled: 1,
      unreadable: 1,
    });
  });

  it("an appointment export with the date and time in one column and a duration (Mindbody-style)", () => {
    const rows = csv(["Client First Name,Client Last Name,Start,Duration,Service Name,Staff", "Jamie,Rivera,2026-12-14 14:30,60 min,Deep Tissue,Casey"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("appointments");
    expect(readAppointments(rows, g.headerRow, g.columns).appointments[0]).toMatchObject({ client: "Jamie Rivera", date: "2026-12-14", startMinute: 870, durationMinutes: 60 });
  });

  it("a service menu", () => {
    const rows = csv(["Service Name,Duration,Price", "Swedish Massage,60 min,$85.00", "Hot Stone,1 hr 30 min,120", "Chair Massage 15 min,,25"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("services");
    expect(readServices(rows, g.headerRow, g.columns)).toEqual([
      { name: "Swedish Massage", durationMinutes: 60, priceCents: 8500 },
      { name: "Hot Stone", durationMinutes: 90, priceCents: 12000 },
      { name: "Chair Massage 15 min", durationMinutes: 15, priceCents: 2500 },
    ]);
  });

  it("a product list", () => {
    const rows = csv(["Item Name,SKU,Price,Quantity", "Lavender Oil,LAV-1,$18.00,12", "Foam Roller,FR-2,35,3"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("products");
    expect(readProducts(rows, g.headerRow, g.columns)).toEqual([
      { name: "Lavender Oil", priceCents: 1800 },
      { name: "Foam Roller", priceCents: 3500 },
    ]);
  });

  it("packages clients still have, with the value worked out from the price when there's no value column", () => {
    const rows = csv(["Client,Package,Sessions Remaining,Total Sessions,Price Paid", "Jamie Rivera,5 Massages,3,5,$400.00", "Morgan Lee,10 Pack,0,10,700"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("packages");
    expect(readPackages(rows, g.headerRow, g.columns)).toEqual([{ client: "Jamie Rivera", name: "5 Massages", sessionsLeft: 3, valueLeftCents: 24000 }]);
  });

  it("gift certificates not used up", () => {
    const rows = csv([
      "Gift Certificate Code,Amount,Remaining Balance,Recipient,Purchaser,Purchase Date,Expiration Date",
      "GC-1001,100.00,60.00,Avery Stone,Jamie Rivera,11/20/2026,11/20/2031",
      "GC-1002,50.00,0.00,Sam Park,Morgan Lee,10/1/2026,",
    ]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("gifts");
    expect(readGifts(rows, g.headerRow, g.columns)).toEqual([
      { code: "GC-1001", balanceCents: 6000, recipient: "Avery Stone", from: "Jamie Rivera", email: "", purchasedOn: "2026-11-20", expiresOn: "2031-11-20" },
    ]);
    expect(normalizeImportedGiftCode(" gc-1001 ")).toBe("GC1001");
    expect(normalizeImportedGiftCode("ab")).toBeNull();
  });

  it("a bank export: only money out, with categories guessed", () => {
    const rows = csv([
      "Posting Date,Description,Amount,Type",
      "12/01/2026,MASSAGE WAREHOUSE ORDER 1234,-84.10,DEBIT",
      "12/02/2026,DEPOSIT SQUARE INC,412.00,CREDIT",
      "12/03/2026,VERIZON WIRELESS,-65.00,ACH",
      "12/04/2026,LANDLORD RENT DEC,-900.00,CHECK",
    ]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("expenses");
    const r = readExpenses(rows, g.headerRow, g.columns, "bank");
    expect(r.moneyIn).toBe(1);
    expect(r.expenses.map((e) => [e.date, e.amountCents, e.category])).toEqual([
      ["2026-12-01", 8410, "supplies"],
      ["2026-12-03", 6500, "utilities"],
      ["2026-12-04", 90000, "rent"],
    ]);
    expect(guessExpenseCategory("Advertising", "")).toBe("advertising");
    expect(guessExpenseCategory("", "Mystery Shop")).toBe("other");
  });

  it("a card export with a debit column", () => {
    const rows = csv(["Transaction Date,Merchant,Debit,Credit,Category", "2026-12-05,Starbucks,5.25,,Dining", "2026-12-06,Payment Thank You,,500.00,Payment"]);
    const g = guessSheet(rows)!;
    expect(g.kind).toBe("expenses");
    const r = readExpenses(rows, g.headerRow, g.columns);
    expect(r.expenses).toEqual([{ date: "2026-12-05", amountCents: 525, vendor: "Starbucks", category: "meals", method: "card", note: "" }]);
    expect(r.moneyIn).toBe(1);
  });

  it("nothing recognizable", () => {
    expect(guessSheet(csv(["Foo,Bar", "1,2"]))).toBeNull();
  });
});
