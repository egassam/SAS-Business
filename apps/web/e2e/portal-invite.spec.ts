import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { expectAccessible, massagePractice, uid } from "./helpers";

// Client portal invitations (owner, 2026-12-14: try it with a few clients before sending to all). Fake data only.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
const mails = (to: string) =>
  readdirSync(mailDir)
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map((f) => readFileSync(`${mailDir}/${f}`, "utf8"))
    .filter((m) => m.startsWith(`X-Test-To: ${to}`))
    .map((m) => m.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
const codes = (to: string) => mails(to).map((m) => /^Subject: (\d{6}) is your sign-in code/m.exec(m)?.[1]).filter((c): c is string => !!c);
const invites = (to: string) => mails(to).filter((m) => /^Subject: Your client portal at /m.test(m));

/** No sideways scrolling at 320px wide, or with 200% text. */
async function noHorizontalScroll(page: Page) {
  const size = page.viewportSize()!;
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.setViewportSize(size);
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  expect(await sideways()).toBeLessThanOrEqual(0);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
}

test("client portal invitations: testing with one invited client, then on for everyone and Invite all clients", async ({ page, browser }, info) => {
  test.skip(!!process.env.E2E_BASE_URL, "needs the test mail server");
  test.setTimeout(150_000);
  await massagePractice(page);
  const H = { "x-sas-request": "1" };
  const me = await (await page.request.get("/api/auth/me")).json();
  const businessId = me.businesses[0].id as string;
  const api = async (method: "POST" | "PUT", url: string, data: object) => {
    const r = await page.request.fetch(`/api/businesses/${businessId}${url}`, { method, headers: H, data });
    expect(r.ok(), `${url}: ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  const slug = `invite-${info.project.name}-${uid()}`;
  const jamieEmail = `jamie.${uid()}@example.com`;
  const samEmail = `sam.${uid()}@example.com`;
  await api("PUT", "/email/settings", { host: "127.0.0.1", port: 2526, secure: false, user: "", password: "", fromName: "Healing Hands Massage", fromAddress: "owner@example.com", contactPhone: "(785) 555-0100", remindersEnabled: false, reminderHours: 24 });
  const jamie = (await api("POST", "/clients", { name: "Jamie Rivera", email: jamieEmail })).id as string;
  await api("POST", "/clients", { name: "Sam Lee", email: samEmail });

  // The owner puts the portal in testing.
  await page.goto("/online-booking");
  await page.getByLabel("Booking page name").fill(slug);
  await page.getByRole("radio", { name: /Testing: only clients I invite/ }).check();
  await expectAccessible(page, "online booking, portal in testing");
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The client portal is in testing" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Your client portal" })).toContainText("only clients you invite can sign in");
  await expect(page.getByRole("region", { name: "Invite all clients" })).toHaveCount(0);

  // Jamie is invited from their client page, with a note.
  await page.goto(`/clients/${jamie}`);
  const card = page.getByRole("region", { name: "Client portal" });
  await expect(card).toContainText("Not invited yet.");
  await card.getByRole("button", { name: "Invite to the client portal" }).click();
  await card.getByLabel("Personal note (optional)").fill("Would you try our new client portal?");
  await expectAccessible(page, "client page, portal invitation");
  await noHorizontalScroll(page);
  await card.getByRole("button", { name: "Send invitation" }).click();
  await expect(card.getByRole("status").filter({ hasText: `Invitation sent to ${jamieEmail}.` })).toBeVisible();
  await expect(card).toContainText("Invited on");
  await expect(card.getByRole("button", { name: "Invite again" })).toBeVisible();
  await expect.poll(() => invites(jamieEmail).length, { timeout: 10_000 }).toBe(1);
  const invite = invites(jamieEmail)[0]!;
  expect(invite).toContain("Would you try our new client portal?");
  expect(invite).toContain(`/portal/${slug}`);

  // Sam, not invited, gets no code; Jamie signs in.
  const context = await browser.newContext({ ...info.project.use, timezoneId: "America/Chicago" });
  const client = await context.newPage();
  await client.goto(`/portal/${slug}`);
  await client.getByLabel("Email").fill(samEmail);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect(client.getByRole("status").filter({ hasText: "we've sent a 6-digit code" })).toBeVisible();
  await client.goto(`/portal/${slug}`);
  await client.getByLabel("Email").fill(jamieEmail);
  await client.getByRole("button", { name: "Email me a code" }).click();
  await expect.poll(() => codes(jamieEmail).length, { timeout: 10_000 }).toBe(1);
  await client.getByLabel("6-digit code").fill(codes(jamieEmail)[0]!);
  await client.getByRole("button", { name: "Sign in" }).click();
  await expect(client.getByRole("heading", { name: "Hello, Jamie" })).toBeVisible();
  expect(codes(samEmail)).toHaveLength(0);
  await context.close();

  // On for everyone, then Invite all clients: Sam gets the invitation; Jamie isn't emailed again.
  await page.goto("/online-booking");
  await page.getByRole("radio", { name: /On for everyone/ }).check();
  await page.getByRole("button", { name: "Save online booking" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The client portal is on." })).toBeVisible();
  const all = page.getByRole("region", { name: "Invite all clients" });
  await expect(all).toContainText("1 client not invited yet.");
  await all.getByRole("button", { name: "Invite all clients" }).click();
  await expectAccessible(page, "invite all clients, confirm");
  await noHorizontalScroll(page);
  await all.getByRole("button", { name: "Yes, send to 1 client" }).click();
  await expect(all).toContainText("Everyone with an email address has been invited.", { timeout: 20_000 });
  await expect.poll(() => invites(samEmail).length, { timeout: 15_000 }).toBe(1);
  expect(invites(jamieEmail)).toHaveLength(1);
});
