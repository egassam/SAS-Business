import { expect, test } from "@playwright/test";
import { bookAppointment, expectAccessible, massagePractice } from "./helpers";

test("sells a 10-pack, pays a massage with one session, and tracks what is owed", async ({ page }) => {
  test.setTimeout(150_000);
  await massagePractice(page);
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA").format(new Date()));

  // Price and package set-up.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /^Services/ }).click();
  await page.getByRole("button", { name: "Change price, deposit or who does it for 60-minute massage" }).click();
  await page.getByLabel("Price of 60-minute massage in dollars").fill("90");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "now costs $90.00" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Payments, packages and products/ }).click();
  await page.getByLabel("Package name").fill("10-pack");
  await page.getByLabel("Number of sessions").fill("10");
  await page.getByLabel("Package price in dollars").fill("800");
  await page.getByRole("checkbox", { name: "60-minute massage" }).check();
  await page.getByRole("button", { name: "Add package" }).click();
  await expect(page.getByText(/10-pack · 10 sessions · \$800\.00 \(\$80\.00 each\) · for 60-minute massage/)).toBeVisible();
  await expectAccessible(page, "package setup");

  // Today's visit for Jamie.
  await bookAppointment(page, { client: "Jamie Rivera", newClient: true, date: today, time: "10:00", service: "60-minute massage" });
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();

  // Sell the 10-pack (a separate sale).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "New sale" }).click();
  await page.getByLabel("Client (optional)").selectOption({ label: "Jamie Rivera" });
  await page.getByLabel("Sell a package").selectOption({ label: "10-pack: 10 sessions ($800.00)" });
  await page.getByRole("radio", { name: "Venmo" }).check();
  await page.getByRole("button", { name: "Complete sale · $800.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Receipt #1" })).toBeVisible();
  await expect(page.getByRole("article")).toContainText("10-pack (prepaid package)");

  // Check out the visit with one session, plus a $15 cash tip.
  await page.getByRole("link", { name: "Schedule", exact: true }).click();
  await page.getByRole("button", { name: /Jamie Rivera/ }).click();
  await page.getByRole("link", { name: "Check out" }).click();
  await expect(page.getByText(/10-pack: 10 sessions left \(\$800\.00\)/)).toBeVisible();
  await page.getByRole("button", { name: "Use 1 session of 10-pack" }).click();
  await expect(page.getByLabel("Price for 60-minute massage")).toHaveValue("80.00");
  await expect(page.getByText("Package sessions pay $80.00. Nothing else to pay.")).toBeVisible();
  await page.getByLabel("Tip in dollars (optional)").fill("15");
  await expect(page.getByText("Package sessions pay $80.00. $15.00 is left to pay.")).toBeVisible();
  await expectAccessible(page, "checkout with package");
  await page.getByRole("button", { name: "Complete sale · $95.00" }).click();
  const receipt = page.getByRole("article");
  await expect(receipt).toContainText("Paid with 1 session of 10-pack");
  await expect(receipt).toContainText("Paid by Cash");

  // Sales: money in $815, packages sold $800, session used $80, owed $720.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  const summary = page.getByRole("region", { name: "End of day" });
  await expect(summary).toContainText("Total taken in$815.00");
  await expect(summary).toContainText("Packages sold (prepaid, not yet earned)$800.00");
  await expect(summary).toContainText("Package sessions used (earned)$80.00");
  await expect(summary).toContainText("Prepaid balance owed to clients now$720.00");
  await expectAccessible(page, "sales with packages");

  // A client who bought a package before No SAS Business.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Clients", exact: true }).click();
  await page.getByRole("button", { name: "Add a client" }).click();
  await page.getByLabel("Name").fill("Morgan Lee");
  await page.getByRole("button", { name: "Add client" }).click();
  await page.getByRole("link", { name: /Morgan Lee/ }).click();
  await page.getByRole("button", { name: "Add a package bought before No SAS Business" }).click();
  await page.getByLabel("Which package").selectOption({ label: "10-pack" });
  await page.getByLabel("Sessions left").fill("4");
  await expect(page.getByLabel("What those sessions are worth, in dollars")).toHaveValue("320.00");
  await page.getByRole("button", { name: "Add package" }).click();
  await expect(page.getByText("10-pack added with 4 sessions left.")).toBeVisible();
  await expectAccessible(page, "client packages");

  // A correction: Morgan really had 5 sessions left, worth $375.
  await page.getByRole("button", { name: "Correct 10-pack" }).click();
  await expect(page.getByLabel("Sessions left", { exact: true })).toHaveValue("4");
  await page.getByLabel("Sessions left", { exact: true }).fill("5");
  await page.getByLabel("What the sessions left are worth, in dollars").fill("375");
  await expectAccessible(page, "correct a package");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByText("10-pack corrected: 5 sessions left, $375.00 prepaid.")).toBeVisible();
  await expect(page.getByText(/10-pack: 5 of 5 sessions left · \$375\.00 prepaid/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Corrections to 10-pack" })).toContainText("4 → 5 sessions left, $320.00 → $375.00");

  // The report adds them up.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Packages report/ }).click();
  await expect(page.getByRole("region", { name: "Total" })).toContainText("Prepaid balance owed to clients$1,095.00");
  await expect(page.getByRole("row", { name: /Jamie Rivera.*9 of 10.*\$720\.00/ })).toBeVisible();
  await expectAccessible(page, "packages report");

  // Edit the package for sale: new price from now on.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "More", exact: true }).click();
  await page.getByRole("link", { name: /Payments, packages and products/ }).click();
  await page.getByRole("button", { name: "Edit 10-pack" }).click();
  await expect(page.getByRole("heading", { name: "Edit 10-pack" })).toBeFocused();
  await expect(page.getByLabel("Package price in dollars")).toHaveValue("800.00");
  await page.getByLabel("Package price in dollars").fill("850");
  await expectAccessible(page, "edit package");
  await page.getByRole("button", { name: "Save package" }).click();
  await expect(page.getByText("10-pack was saved.")).toBeVisible();
  await expect(page.getByText(/10-pack · 10 sessions · \$850\.00 \(\$85\.00 each\)/)).toBeVisible();
});
