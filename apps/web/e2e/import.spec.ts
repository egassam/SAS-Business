import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { expectAccessible, massagePractice, plusDays, turnOnTwoStep, uid } from "./helpers";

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

async function openImport(page: import("@playwright/test").Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Import/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
}

const csvFile = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });

test("one button: QuickBooks clients and a Google Calendar export chosen together, refusing a double-booking", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);
  await openImport(page);
  await expectAccessible(page, "import (empty)");
  await expect(page.getByRole("button", { name: "Choose files to import" })).toBeVisible();

  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const start = plusDays(today, 7);
  await page.getByLabel("Files to import").setInputFiles([
    {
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
    },
    { name: "takeout.zip", mimeType: "application/zip", buffer: googleExportZip(start) },
  ]);
  await expect(page.getByRole("heading", { name: "What we found" })).toBeVisible();
  const clientsCard = page.getByRole("region", { name: "Clients", exact: true });
  await expect(clientsCard).toContainText("3 clients.");
  await expect(clientsCard).toContainText("looks like QuickBooks");
  const calendar = page.getByRole("region", { name: "Calendar appointments", exact: true });
  // Events are matched to clients in the client file chosen with it.
  await expect(calendar).toContainText(/5 events;\s*3 selected/);
  await calendar.getByText("Check and fix").click();
  await expect(calendar.getByText("Cannot import: All-day events are not appointments.")).toBeVisible();
  await expect(calendar.getByLabel(/Client for “Dentist”/)).toHaveValue("");
  await clientsCard.getByText("Check and fix").click();
  await expect(clientsCard.getByLabel("Name", { exact: true })).toHaveValue("0");
  await expectAccessible(page, "import preview");

  await page.getByRole("button", { name: "Import all 2 files" }).click();
  await expect(page.getByRole("heading", { name: "What was imported" })).toBeFocused();
  await expect(clientsCard).toContainText("3 clients added.");
  await expect(calendar).toContainText("2 of 3 appointments imported.");
  await expect(calendar).toContainText(/Avery Stone: it would double-book/);
  await expectAccessible(page, "import results");

  // The imported weekly appointment repeats forever.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByLabel("Go to date").fill(plusDays(start, 7 * 520));
  await expect(page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ })).toBeVisible();

  // Choosing the client file again adds nobody twice.
  await openImport(page);
  await page.getByLabel("Files to import").setInputFiles(csvFile("customers.csv", ["Customer,Phone,Email", "Jamie Rivera,,", "Morgan Lee,,morgan@example.com"]));
  await expect(page.getByRole("region", { name: "Clients", exact: true })).toContainText("2 clients: 0 new, 2 already here");
  await page.getByRole("button", { name: "Import this file" }).click();
  await expect(page.getByRole("region", { name: "Clients", exact: true })).toContainText("0 clients added; 2 already here (1 got missing details).");
});

test("services, products, packages, gift certificates, appointments and bank expenses from one .zip", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  await openImport(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));
  const [y, m, d] = plusDays(today, 3).split("-");
  const zip = zipSync({
    "export/clients.csv": strToU8(["First Name,Last Name,Phone,Email", "Jamie,Rivera,555-010-1234,jamie@example.com", "Morgan,Lee,,"].join("\n")),
    "export/services.csv": strToU8(["Service Name,Duration,Price", "Swedish Massage,60 min,$85.00", "Hot Stone,1 hr 30 min,120"].join("\n")),
    "export/products.csv": strToU8(["Item Name,SKU,Price,Quantity", "Lavender Oil,LAV-1,$18.00,12"].join("\n")),
    "export/packages.csv": strToU8(["Client,Package,Sessions Remaining,Total Sessions,Price Paid", "Jamie Rivera,5 Massages,3,5,$400.00", "Pat Nobody,10 Pack,2,10,700"].join("\n")),
    "export/gifts.csv": strToU8(["Gift Certificate Code,Amount,Remaining Balance,Recipient,Purchaser,Purchase Date,Expiration Date", "GC-1001,100.00,60.00,Avery Stone,Jamie Rivera,11/20/2026,"].join("\n")),
    "export/appointments.csv": strToU8(
      ["Appointment Date,Start Time,End Time,Customer,Service,Provider,Status", `${m}/${d}/${y},10:00 AM,11:30 AM,"Rivera, Jamie",Hot Stone,Casey Therapist,Confirmed`, `${m}/${d}/${y},1:00 PM,2:00 PM,Sam Park,Swedish Massage,Casey Therapist,Cancelled`].join("\n"),
    ),
    "export/bank.csv": strToU8(["Posting Date,Description,Amount,Type", "12/01/2026,MASSAGE WAREHOUSE ORDER 1234,-84.10,DEBIT", "12/02/2026,DEPOSIT SQUARE INC,412.00,CREDIT"].join("\n")),
  });
  await page.getByLabel("Files to import").setInputFiles({ name: "my-old-program.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await expect(page.getByRole("region", { name: "Services", exact: true })).toContainText("2 services.");
  await expect(page.getByRole("region", { name: "Products", exact: true })).toContainText("1 product.");
  await expect(page.getByRole("region", { name: "Packages clients still have", exact: true })).toContainText("2 packages with 5 sessions left");
  await expect(page.getByRole("region", { name: "Gift certificates not used up", exact: true })).toContainText("1 gift certificate with $60.00 left on them.");
  await expect(page.getByRole("region", { name: "Appointments", exact: true })).toContainText("1 appointment from");
  await expect(page.getByRole("region", { name: "Appointments", exact: true })).toContainText("1 cancelled left out");
  // A bank statement goes to the Bank screen in the books, so nothing is counted twice.
  const bankCard = page.getByRole("region", { name: "Bank and card statements" });
  await expect(bankCard).toContainText("bank.csv: 2 lines");
  await expect(bankCard.getByRole("button", { name: "Open on the Bank screen for bank.csv" })).toBeVisible();
  await expectAccessible(page, "many kinds preview");

  await page.getByRole("button", { name: "Import all 6 files" }).click();
  await expect(page.getByRole("heading", { name: "What was imported" })).toBeFocused();
  await expect(page.getByRole("region", { name: "Clients", exact: true })).toContainText("2 clients added.");
  await expect(page.getByRole("region", { name: "Services", exact: true })).toContainText("2 services added.");
  await expect(page.getByRole("region", { name: "Products", exact: true })).toContainText("1 product added.");
  await expect(page.getByRole("region", { name: "Packages clients still have", exact: true })).toContainText("1 package added.");
  await expect(page.getByRole("region", { name: "Packages clients still have", exact: true })).toContainText("Pat Nobody: 10 Pack (not in your client list)");
  await expect(page.getByRole("region", { name: "Gift certificates not used up", exact: true })).toContainText("1 gift certificate added.");
  await expect(page.getByRole("region", { name: "Appointments", exact: true })).toContainText("1 of 1 appointment imported.");
  await expectAccessible(page, "many kinds imported");
  await bankCard.getByRole("button", { name: "Open on the Bank screen for bank.csv" }).click();
  await expect(page).toHaveURL(/\/accounting\/books\/bank$/);
  await expect(page.getByText("bank.csv is a bank or card statement")).toBeVisible();
  await expect(page.getByRole("button", { name: "Bring in 2 lines to Checking" })).toBeVisible();
});

test("reads every kind of QuickBooks .xls file: web page, Excel 2003 XML and genuine old Excel", async ({ page }) => {
  test.setTimeout(90_000);
  await massagePractice(page);
  await openImport(page);
  const input = page.getByLabel("Files to import");

  const html = `<html><body><table><tr><td>Customer Contact List</td></tr><tr><th>Customer</th><th>Phone Numbers</th><th>Email</th></tr>
    <tr><td>Jamie Rivera</td><td>(555) 010-1234</td><td>jamie@example.com</td></tr><tr><td>Morgan Lee</td><td>555-010-2222</td><td></td></tr></table></body></html>`;
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(html) });
  await expect(page.getByText("2 clients.")).toBeVisible();
  await page.getByRole("button", { name: "Leave out Customers.xls" }).click();

  const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Sheet1"><Table>
    <Row><Cell><Data ss:Type="String">Customer</Data></Cell><Cell><Data ss:Type="String">Phone</Data></Cell><Cell><Data ss:Type="String">Email</Data></Cell></Row>
    <Row><Cell><Data ss:Type="String">Avery Stone</Data></Cell><Cell ss:Index="3"><Data ss:Type="String">avery@example.com</Data></Cell></Row>
  </Table></Worksheet></Workbook>`;
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(xml) });
  await expect(page.getByText("1 client.")).toBeVisible();
  await page.getByText("Check and fix").click();
  await expect(page.getByText("avery@example.com")).toBeVisible();
  await page.getByRole("button", { name: "Leave out Customers.xls" }).click();

  // A genuine old-format Excel file (made with a real .xls writer, fake people).
  const realXls = readFileSync(fileURLToPath(new URL("../../../packages/core/test/fixtures/quickbooks-customers.xls", import.meta.url)));
  await input.setInputFiles({ name: "Customers.xls", mimeType: "application/vnd.ms-excel", buffer: realXls });
  await expect(page.getByText("3 clients.")).toBeVisible();
  await page.getByRole("region", { name: "Clients", exact: true }).getByText("Check and fix").click();
  await expect(page.getByText(/Zoë Müller/)).toBeVisible();
  await expectAccessible(page, "old excel preview");

  // A damaged one explains what to do instead of failing silently; a file nobody recognizes asks what it is.
  await input.setInputFiles([
    { name: "Broken.xls", mimeType: "application/vnd.ms-excel", buffer: realXls.subarray(0, 1500) },
    csvFile("mystery.csv", ["Foo,Bar", "1,2"]),
  ]);
  await expect(page.getByRole("alert")).toContainText("Google Sheets");
  const mystery = page.getByRole("region", { name: "Not recognized", exact: true });
  await mystery.getByLabel("What does this file have?").selectOption({ label: "Products" });
  await expect(page.getByRole("region", { name: "Products", exact: true }).getByLabel("This file has")).toHaveValue("products");
  await expectAccessible(page, "damaged excel message");
});

test("new-business setup can lead straight to importing", async ({ page }) => {
  const email = `e2e${uid()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Your name").fill("Casey Therapist");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long test password");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Business name").fill("Healing Hands Massage");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: /Massage therapy/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("checkbox", { name: /Bring my information over from another program next/ }).check();
  await expectAccessible(page, "setup with import choice");
  await page.getByRole("button", { name: "Finish setup" }).click();
  await turnOnTwoStep(page, email);
  await page.getByRole("link", { name: "Next: bring your information over" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose files to import" })).toBeVisible();
});
