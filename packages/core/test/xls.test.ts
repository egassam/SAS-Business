import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { detectClientColumns, findHeaderRow, rowsToClients } from "../src/imports.js";
import { XlsError, isOldExcel, readXls } from "../src/xls.js";

const fixture = (name: string) => new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

describe("old Excel (.xls) files", () => {
  it("reads a QuickBooks-style customer list from the first sheet", () => {
    const bytes = fixture("quickbooks-customers.xls");
    expect(isOldExcel(bytes)).toBe(true);
    const rows = readXls(bytes);
    expect(rows[0]).toEqual(["Customer Contact List"]);
    expect(rows[3]).toEqual(["Customer", "Phone Numbers", "Email", "Balance"]);
    expect(rows[4]).toEqual(["Rivera, Jamie", "Phone: (555) 010-1234", "jamie@example.com", "125.5"]);
    expect(rows[5]).toEqual(["Zoë Müller", "5550102222", "", "0"]);
    expect(rows[6]).toEqual(["Morgan Lee", "", "morgan@example.com", "-42"]);
    expect(rows.flat()).not.toContain("not this sheet");
  });

  it("feeds straight into the client import", () => {
    const rows = readXls(fixture("quickbooks-customers.xls"));
    const h = findHeaderRow(rows);
    expect(rowsToClients(rows, h, detectClientColumns(rows[h]!))).toEqual([
      { name: "Rivera, Jamie", phone: "(555) 010-1234", email: "jamie@example.com" },
      { name: "Zoë Müller", phone: "5550102222", email: "" },
      { name: "Morgan Lee", phone: "", email: "morgan@example.com" },
    ]);
  });

  it("reads large files whose text is split across many records", () => {
    const rows = readXls(fixture("many-customers.xls"));
    expect(rows).toHaveLength(1201);
    for (const i of [1, 77, 500, 999, 1200]) {
      expect(rows[i]).toEqual([`Client Number ${String(i).padStart(4, "0")} Ñandú`, `555-01${String(i).padStart(4, "0")}`, `client${i}@example.com`]);
    }
  });

  it("reads tiny files stored in the mini stream, with wide (non-Latin) text and numbers", () => {
    expect(readXls(fixture("small-mini-stream.xls"))).toEqual([
      ["Customer", "Phone", "Email"],
      ["Avery Stone", "5550103333", "avery@example.com"],
      ["Łukasz Nowak", "1234567"],
    ]);
  });

  it("rejects files that are not old Excel files", () => {
    expect(() => readXls(new TextEncoder().encode("Customer,Phone\nA,1"))).toThrow(XlsError);
    expect(isOldExcel(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(false);
  });

  it("does not hang or crash on a damaged file", () => {
    const bytes = fixture("quickbooks-customers.xls").slice(0, 1500);
    expect(() => readXls(bytes)).toThrow();
  });
});
