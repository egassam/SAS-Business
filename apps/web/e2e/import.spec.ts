import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { expectAccessible, massagePractice, plusDays } from "./helpers";

/** A minimal Excel file shaped like a QuickBooks "Customer Contact List" export (fake people). */
function quickBooksXlsx(rows: string[][]): Buffer {
  const strings: string[] = [];
  const idx = (v: string) => (strings.includes(v) ? strings.indexOf(v) : strings.push(v) - 1);
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheetRows = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === "" ? "" : `<c r="${col(ci)}${ri + 1}" t="s"><v>${idx(v)}</v></c>`)).join("")}</row>`)
    .join("");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": "",
    "xl/sharedStrings.xml": "",
  };
  files["xl/worksheets/sheet1.xml"] = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  files["xl/sharedStrings.xml"] = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`;
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");

/** A zip shaped like Google Calendar's export (one .ics per calendar). */
function googleExportZip(from: string): Buffer {
  const d = from.replace(/-/g, "");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
    vevent("UID:g1", "SUMMARY:Jamie Rivera - 60 min massage", `DTSTART;TZID=America/Chicago:${d}T100000`, `DTEND;TZID=America/Chicago:${d}T110000`, "RRULE:FREQ=WEEKLY"),
    vevent("UID:g2", "SUMMARY:Morgan Lee", `DTSTART;TZID=America/Chicago:${d}T130000`, `DTEND;TZID=America/Chicago:${d}T143000`, "RRULE:FREQ=WEEKLY;INTERVAL=2"),
    vevent("UID:g3", "SUMMARY:Avery Stone", `DTSTART;TZID=America/Chicago:${d}T103000`, `DTEND;TZID=America/Chicago:${d}T113000`, "RRULE:FREQ=WEEKLY"),
    vevent("UID:g4", "SUMMARY:Dentist", `DTSTART;TZID=America/Chicago:${d}T160000`, `DTEND;TZID=America/Chicago:${d}T170000`),
    vevent("UID:g5", "SUMMARY:Holiday", `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${d}`),
    "END:VCALENDAR",
  ].join("\r\n");
  return Buffer.from(zipSync({ "Calendar/casey@example.com.ics": strToU8(ics) }));
}

test("imports QuickBooks clients and a Google Calendar export, refusing a double-booking", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Import/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await expectAccessible(page, "import (empty)");

  await page.getByLabel("Customer list file (CSV or Excel)").setInputFiles({
    name: "Customer Contact List.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: quickBooksXlsx([
      ["Customer Contact List"],
      ["Healing Hands Massage"],
      [],
      ["Customer", "Phone Numbers", "Email"],
      ["Jamie Rivera", "Phone: (555) 010-1234", "jamie@example.com"],
      ["Morgan Lee", "555-010-2222", ""],
      ["Avery Stone", "", "avery@example.com"],
    ]),
  });
  await expect(page.getByLabel("Name column", { exact: true })).toHaveValue("0");
  await expect(page.getByText(/3\s*new clients found/)).toBeVisible();
  await expectAccessible(page, "client import preview");
  await page.getByRole("button", { name: "Import 3 clients" }).click();
  await expect(page.getByRole("status").filter({ hasText: "3 clients imported." })).toBeVisible();

  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const start = plusDays(today, 7);
  await page.getByLabel("Calendar export (.zip or .ics)").setInputFiles({ name: "takeout.zip", mimeType: "application/zip", buffer: googleExportZip(start) });
  await expect(page.getByText(/5 events found;\s*3\s*selected/)).toBeVisible();
  await expect(page.getByText("Cannot import: All-day events are not appointments.")).toBeVisible();
  await expect(page.getByLabel(/Client for “Dentist”/)).toHaveValue("");
  await expectAccessible(page, "calendar import preview");
  await page.getByRole("button", { name: "Import 3 appointments" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "2 of 3 appointments imported." })).toBeVisible();
  await expect(page.getByText(/Avery Stone: Not imported: it would double-book/)).toBeVisible();

  // The imported weekly appointment repeats forever.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByLabel("Go to date").fill(plusDays(start, 7 * 520));
  await expect(page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ })).toBeVisible();
});

test("reads every kind of QuickBooks .xls file: web page, Excel 2003 XML and genuine old Excel", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Import/ }).click();
  const input = page.getByLabel("Customer list file (CSV or Excel)");

  const html = `<html><body><table><tr><td>Customer Contact List</td></tr><tr><th>Customer</th><th>Phone Numbers</th><th>Email</th></tr>
    <tr><td>Jamie Rivera</td><td>(555) 010-1234</td><td>jamie@example.com</td></tr><tr><td>Morgan Lee</td><td>555-010-2222</td><td></td></tr></table></body></html>`;
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(html) });
  await expect(page.getByText(/2\s*new clients found/)).toBeVisible();

  const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Sheet1"><Table>
    <Row><Cell><Data ss:Type="String">Customer</Data></Cell><Cell><Data ss:Type="String">Phone</Data></Cell><Cell><Data ss:Type="String">Email</Data></Cell></Row>
    <Row><Cell><Data ss:Type="String">Avery Stone</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">avery@example.com</Data></Cell></Row>
  </Table></Worksheet></Workbook>`;
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(xml) });
  await expect(page.getByText(/1\s*new client found/)).toBeVisible();
  await expect(page.getByText("avery@example.com")).toBeVisible();

  // A genuine old-format Excel file (made with a real .xls writer, fake people).
  const realXls = readFileSync(fileURLToPath(new URL("../../../packages/core/test/fixtures/quickbooks-customers.xls", import.meta.url)));
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: realXls });
  await expect(page.getByText(/3\s*new clients found/)).toBeVisible();
  await expect(page.getByText("Zoë Müller")).toBeVisible();
  await expectAccessible(page, "old excel preview");

  // A damaged one explains what to do instead of failing silently.
  await input.setInputFiles({ name: "Broken.xls", mimeType: "application/vnd.ms-excel", buffer: realXls.subarray(0, 1500) });
  await expect(page.getByRole("alert")).toContainText("Google Sheets");
  await expectAccessible(page, "damaged excel message");
});
