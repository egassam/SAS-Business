import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice } from "./helpers";

async function sellGift(page: Page, recipient: string) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Sales", exact: true }).click();
  await page.getByRole("link", { name: "New sale" }).click();
  await page.getByRole("button", { name: "Sell a gift certificate" }).click();
  await page.getByRole("button", { name: "$100" }).click();
  await page.getByLabel("For (recipient's name)").fill(recipient);
  await page.getByLabel("From", { exact: true }).fill("Jamie Rivera");
  await page.getByRole("button", { name: "Add gift certificate" }).click();
  await page.getByRole("radio", { name: "Cash", exact: true }).check();
  await page.getByRole("button", { name: "Complete sale · $100.00" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Receipt #/ })).toBeVisible();
}

test("a refund recorded twice can be undone: on the receipt, and the money part of a void", async ({ page }) => {
  test.setTimeout(120_000);
  await massagePractice(page);

  // Refunding the whole receipt voids the certificate it sold, with no second refund.
  await sellGift(page, "Avery Stone");
  await page.getByRole("button", { name: "Refund" }).click();
  await page.getByRole("radio", { name: "Other", exact: true }).check();
  await page.getByLabel("Refund amount in dollars").fill("100");
  await page.getByRole("button", { name: "Record refund" }).click();
  await expect(page.getByRole("status").filter({ hasText: "$100.00 refunded by Other." })).toBeVisible();
  const undo = page.getByRole("region", { name: "Refund recorded by mistake?" });
  await expect(undo).toContainText("$100.00 by Other");
  await page.getByRole("link", { name: /Print or email the \$100\.00 gift certificate/ }).click();
  await expect(page.getByText(/Balance \$0\.00 of \$100\.00 · void/)).toBeVisible();
  await page.goBack();

  // It was a mistake: undo it, and the certificate is good again.
  await undo.getByRole("button", { name: "Undo the $100.00 Other refund" }).click();
  await expectAccessible(page, "undo a refund");
  await undo.getByRole("button", { name: "Yes, undo $100.00" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The $100.00 refund is undone" })).toBeVisible();
  await expect(page.getByRole("article", { name: /Receipt number/ })).not.toContainText("Refunded by");
  await page.getByRole("link", { name: /Print or email the \$100\.00 gift certificate/ }).click();
  await expect(page.getByText(/Balance \$100\.00 of \$100\.00$/)).toBeVisible();

  // Voided with $100 cash back by mistake: an owner undoes the money part; it stays void.
  await page.getByRole("button", { name: "Void this certificate" }).click();
  await page.getByRole("button", { name: "Void certificate" }).click();
  const given = page.getByRole("region", { name: "Money given back" });
  await expect(given).toContainText("$100.00 was recorded as given back by Cash");
  await expectAccessible(page, "money given back on a void");
  await given.getByRole("button", { name: "Undo the $100.00 given back" }).click();
  await expect(page.getByRole("status").filter({ hasText: "no longer counts as given back" })).toBeVisible();
  await expect(given).toBeHidden();
  await expect(page.getByText(/· void/)).toBeVisible();
});
