import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, massagePractice } from "./helpers";

async function sql(page: Page, query: string) {
  const me = await (await page.request.get("/api/auth/me")).json();
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(query, [me.businesses[0].id]);
  await db.end();
}

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(0);
}

/** At 320px wide and with 200% text: no sideways scrolling. */
async function narrowAndZoomed(page: Page) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await noHorizontalScroll(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}

// Meta is the stand-in in start-api.mjs (fake keys, fake Pages, fake posts). The Meta app's keys stay set
// afterwards: other tests' businesses aren't connected, so they only see a "connect them" hint.
test("Facebook and Instagram: admin keys, the owner connects their Page, posts now (Try again after a failure) and schedules", async ({ page }, info) => {
  test.setTimeout(180_000);
  await massagePractice(page);

  // The No SAS Business admin sets the Meta app's keys (this test's business stands in for the never-billed one).
  await sql(page, "UPDATE businesses SET plan_status = 'comped' WHERE id = $1");
  await page.goto("/admin");
  const admin = page.getByRole("form", { name: "Facebook and Instagram posting" });
  await admin.getByLabel("App ID").fill("1234567890");
  await admin.getByLabel("App Secret").fill("wrongsecret");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("alert")).toContainText("Meta didn't accept these keys");
  await admin.getByLabel("App Secret").fill("metae2esecret");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByRole("status")).toContainText("Businesses can connect Facebook and Instagram.");
  await expectAccessible(page, "admin with the Meta app");

  // The owner connects from Marketing.
  await page.goto("/marketing");
  await page.getByRole("link", { name: /Facebook and Instagram/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Facebook and Instagram" })).toBeVisible();
  const start = page.getByRole("region", { name: "Connect your accounts" });
  await expect(start).toContainText("Before you start");
  await expect(start).toContainText("professional");
  await expectAccessible(page, "social, not connected");
  await narrowAndZoomed(page);
  await start.getByRole("button", { name: "Connect Facebook and Instagram" }).click();
  // Facebook's window (the stand-in) sends them back; they manage two Pages and pick theirs.
  await expect(page).toHaveURL(/\/marketing\/social$/);
  await expect(page.getByRole("status").filter({ hasText: "You manage more than one Facebook Page" })).toBeVisible();
  const choose = page.getByRole("form", { name: "Choose your business's Page" });
  await expect(choose.getByRole("radio", { name: /Fake Other Page/ })).toBeVisible();
  await expectAccessible(page, "social, choose a Page");
  await choose.getByRole("radio", { name: /Healing Hands Massage/ }).check();
  await choose.getByRole("button", { name: "Use this Page" }).click();
  const connected = page.getByRole("region", { name: "Connected" });
  await expect(connected).toContainText("Healing Hands Massage");
  await expect(connected).toContainText("@healinghands");
  await expectAccessible(page, "social, connected");
  await narrowAndZoomed(page);

  // A square design for the post.
  await page.goto("/marketing/designs/new?kind=special");
  await page.getByRole("button", { name: "Save design" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  // A post for today with the picture: post now. Instagram fails the first time (the stand-in), Facebook goes out.
  await page.goto("/marketing/planner");
  await page.getByRole("button", { name: "Add a post" }).click();
  await page.getByLabel("Caption").fill(`Fresh start special this week (${info.project.name}). #massage #fail-instagram`);
  await page.getByLabel("Picture (optional)").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
  const card = page.getByRole("article", { name: /^Planned: Fresh start special/ });
  await card.getByRole("button", { name: /^Post or schedule/ }).click();
  const form = card.getByRole("form", { name: "Post to Healing Hands Massage" });
  await expect(form.getByRole("checkbox", { name: "Facebook" })).toBeChecked();
  await expect(form.getByRole("checkbox", { name: "Instagram @healinghands" })).toBeChecked();
  await expect(form.getByRole("radio", { name: "Now" })).toBeChecked();
  await expectAccessible(page, "post or schedule form");
  await narrowAndZoomed(page);
  await form.getByRole("button", { name: "Post now" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Didn't post: Facebook said: The media could not be fetched." }).first()).toBeVisible();
  await expect(card.getByRole("alert")).toContainText("It did go out on Facebook");
  await expectAccessible(page, "failed post");
  await card.getByRole("button", { name: /^Try again/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Posted\.$/ })).toBeVisible();
  const posted = page.getByRole("article", { name: /^Posted: Fresh start special/ });
  await expect(posted).toContainText("Posted to Facebook and Instagram");

  // Make the picture the link on Facebook (owner, 2026-12-18): a link post whose card opens the page.
  await page.getByRole("button", { name: "Add a post" }).click();
  // It's chosen in the post form, and the preview shows the wide tappable card.
  await page.getByLabel("Caption").fill(`Spa day (${info.project.name}).\nSee more: https://example.com/spa`);
  await page.getByLabel("Picture (optional)").selectOption({ index: 1 });
  const makeLink = page.getByRole("checkbox", { name: "Make the picture the link on Facebook" });
  await expect(makeLink).not.toBeChecked();
  const fbPreview = page.getByRole("article", { name: "Facebook preview" });
  await expect(fbPreview).toContainText("Healing Hands Massage");
  await expect(fbPreview.getByRole("img", { name: /^Your design:/ })).toBeVisible();
  await makeLink.check();
  await expect(page.getByText("The picture opens example.com/spa.")).toBeVisible();
  await expect(fbPreview).toContainText("Tapping the picture opens the page.");
  // The wide copy is drawn for the card.
  await expect.poll(() => fbPreview.getByRole("img", { name: /^Your design:/ }).evaluate((i: HTMLImageElement) => (i.naturalHeight ? i.naturalWidth / i.naturalHeight : 0))).toBeGreaterThan(1.8);
  await expectAccessible(page, "post form with the previews");
  await narrowAndZoomed(page);
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
  const linkPost = page.getByRole("article", { name: /^Planned: Spa day/ });
  await linkPost.getByRole("button", { name: /^Post or schedule/ }).click();
  const linkForm = linkPost.getByRole("form", { name: "Post to Healing Hands Massage" });
  await expect(linkForm).toContainText("On Facebook, the picture is the link: tapping it opens example.com/spa.");
  await linkForm.getByRole("checkbox", { name: "Instagram @healinghands" }).uncheck();
  await expectAccessible(page, "post form with the picture as the link");
  await narrowAndZoomed(page);
  await linkForm.getByRole("button", { name: "Post now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Posted to Facebook." })).toBeVisible();
  // Facebook read the card's page and picture (the stand-in checks); people who tap it go on to the page.
  const cardLink = (await (await page.request.get("http://127.0.0.1:3194/__last-feed-link")).json()).link as string;
  expect(cardLink).toMatch(/\/api\/social-link\/[0-9a-f-]{36}\/[A-Za-z0-9_-]+$/);
  const tap = await page.request.get(cardLink, { maxRedirects: 0 });
  expect(tap.status()).toBe(302);
  expect(tap.headers().location).toBe("https://example.com/spa");

  // A post next week, words only: scheduled for Facebook; the background job posts it when it's due.
  await page.getByRole("button", { name: "Add a post" }).click();
  const nextWeek = new Date(Date.now() + 7 * 86400_000).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  await page.getByLabel("Date").fill(nextWeek);
  await page.getByLabel("Caption").fill("Open spots next week. Book online.");
  await page.getByRole("button", { name: "Save post" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Post saved." })).toBeVisible();
  // Saving moves the planner to the post's month by itself; a reload goes back to this month.
  const otherMonth = !nextWeek.startsWith(new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }).slice(0, 7));
  const later = page.getByRole("article", { name: /^Planned: Open spots next week/ });
  await later.getByRole("button", { name: /^Post or schedule/ }).click();
  const laterForm = later.getByRole("form", { name: "Post to Healing Hands Massage" });
  await expect(laterForm.getByRole("checkbox", { name: "Instagram @healinghands" })).not.toBeChecked();
  await expect(laterForm.getByRole("radio", { name: "At a time I choose" })).toBeChecked();
  await laterForm.getByLabel("Time", { exact: true }).fill("10:30");
  await laterForm.getByRole("button", { name: "Schedule post" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Scheduled\. It posts to Facebook on .*10:30 AM\.$/ })).toBeVisible();
  await expect(later).toContainText("Scheduled");
  await expectAccessible(page, "scheduled post");
  await sql(page, "UPDATE marketing_posts SET publish_at = now() WHERE business_id = $1 AND publish_status = 'scheduled'");
  await expect(async () => {
    await page.reload();
    if (otherMonth) await page.getByRole("button", { name: "Next month" }).click();
    await expect(page.getByRole("article", { name: /^Posted: Open spots next week/ })).toContainText("Posted to Facebook", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  // Disconnecting.
  await page.goto("/marketing/social");
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("button", { name: "Yes, disconnect" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Disconnected\./ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Facebook and Instagram" })).toBeVisible();
});
