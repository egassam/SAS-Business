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
  await page.getByRole("link", { name: "More", exact: true }).click();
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
