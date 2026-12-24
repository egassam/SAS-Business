import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { mailTo, massagePractice } from "./helpers";
import { H, check } from "./workout-helpers";

// Asking for signatures is one switch for the whole server, so this file has its own server: the other tests,
// running side by side, aren't asked to sign.
const adminDb = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
let api: ChildProcess;
let origin = "";
let dbUrl = "";
const us = { company: "Fake Software Co", address: "1 Fake St\nTestville, KS 00000", signer: "Pat Fakeowner", title: "Owner" };

async function sql(q: string, values: unknown[] = [], url = dbUrl) {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const r = await db.query(q, values);
  await db.end();
  return r.rows;
}

test.beforeAll(async ({}, info) => {
  test.setTimeout(90_000);
  const name = `sas_business_e2e_ha_${info.project.name}`;
  await sql(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`, [], adminDb);
  await sql(`CREATE DATABASE ${name}`, [], adminDb);
  dbUrl = Object.assign(new URL(adminDb), { pathname: `/${name}` }).toString();
  const port = info.project.name === "phone" ? "3111" : "3112";
  origin = `http://localhost:${port}`;
  api = spawn("pnpm", ["--filter", "@sas/api", "start"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: dbUrl, DATA_KEY: randomBytes(32).toString("base64"), PORT: port, AUTH_RATE_LIMIT_PER_MINUTE: "1000", RATE_LIMIT_PER_MINUTE: "100000", REMINDER_INTERVAL_SECONDS: "0", SYSTEM_SMTP_URL: "smtp://127.0.0.1:2526", SYSTEM_MAIL_FROM: "codes@example.com", SMS_PROVIDER: "mock" },
  });
  await expect.poll(() => fetch(`${origin}/api/health`).then((r) => r.ok, () => false), { timeout: 60_000 }).toBe(true);
});
test.afterAll(() => {
  if (api?.pid) process.kill(-api.pid);
});

/** A massage practice on this file's own server. */
async function practice(page: Page) {
  await page.route(/^http:\/\/localhost:5174\/api\//, async (route) => {
    const u = new URL(route.request().url());
    // A page that's already gone has nobody to answer.
    await route.fetch({ url: `${origin}${u.pathname}${u.search}` }).then((response) => route.fulfill({ response })).catch(() => {});
  });
  const { email } = await massagePractice(page);
  const me = await (await page.request.get(`${origin}/api/auth/me`)).json();
  return { email, id: me.businesses[0].id as string };
}

test("the admin turns it on; a new practice signs before its first client; one with clients is asked right away", async ({ browser }, info) => {
  test.setTimeout(150_000);
  const opts = info.project.use;
  const contextOpts = { viewport: opts.viewport, userAgent: opts.userAgent, isMobile: opts.isMobile, hasTouch: opts.hasTouch, deviceScaleFactor: opts.deviceScaleFactor, baseURL: opts.baseURL, timezoneId: opts.timezoneId };
  const open = async () => (await browser.newContext(contextOpts)).newPage();

  // A practice that already has a client, before anything is asked.
  const old = await open();
  const oldBiz = await practice(old);
  expect((await old.request.post(`${origin}/api/businesses/${oldBiz.id}/clients`, { headers: H, data: { name: "Jamie Rivera" } })).status()).toBe(201);

  const admin = await open();
  const own = await practice(admin);
  // The first business on a server is the never-billed one: here that's the admin's instead.
  await sql("UPDATE businesses SET plan_status = CASE WHEN id = $1 THEN 'comped' ELSE 'none' END", [own.id]);
  await admin.goto("/admin");
  const side = admin.getByRole("region", { name: "HIPAA agreement with customers" });
  await expect(side.getByText("Off. Fill in who")).toBeVisible();
  await side.getByRole("button", { name: "Save and start asking" }).click();
  await expect(side.getByRole("alert")).toBeVisible();
  await side.getByLabel("Your legal name").fill(us.company);
  await side.getByLabel("Mailing address for notices").fill(us.address);
  await side.getByLabel("Who signs for No SAS Business").fill(us.signer);
  await side.getByText("Read the agreement").click();
  await expect(side.getByText(/^This agreement is between Fake Software Co/)).toBeVisible();
  await side.getByRole("button", { name: "Save and start asking" }).click();
  await expect(side.getByText("Saved. Businesses where HIPAA applies are now asked to sign.")).toBeVisible();
  await expect(side.getByRole("heading", { name: "Not signed yet (1)" })).toBeVisible();
  await check(admin, "admin page with the HIPAA agreement");

  // A new practice: clients wait for the signature.
  const fresh = await open();
  const freshBiz = await practice(fresh);
  await fresh.goto("/clients");
  await fresh.getByRole("button", { name: "Add a client" }).click();
  await fresh.getByLabel("Name", { exact: true }).fill("Taylor Reed");
  await fresh.getByRole("button", { name: "Add client" }).click();
  await expect(fresh.getByText("The owner needs to sign the HIPAA agreement before clients are added.")).toBeVisible();
  const banner = fresh.getByRole("region", { name: "HIPAA agreement" });
  await expect(banner).toBeVisible();
  await check(fresh, "clients, before signing");
  await banner.getByRole("link", { name: "Read and sign" }).click();
  await expect(fresh.getByRole("heading", { level: 1, name: "HIPAA agreement" })).toBeVisible();
  await expect(fresh.getByRole("heading", { name: "12. General" })).toBeVisible();
  await fresh.getByRole("button", { name: "Sign the agreement" }).click();
  await expect(fresh.getByText("Check the box to agree.")).toBeVisible();
  await expect(fresh.getByLabel("Your title")).toBeFocused();
  await check(fresh, "signing, with errors");
  await fresh.getByLabel("Business's legal name").fill("Healing Hands Fake LLC");
  await fresh.getByLabel("Your title").fill("Owner");
  await fresh.getByRole("checkbox", { name: /I have read this agreement/ }).check();
  await fresh.getByLabel("Your full name").fill("Casey Therapist");
  await fresh.getByRole("button", { name: "Sign the agreement" }).click();
  await expect(fresh.getByText(/Signed\. A copy is on its way to your email/)).toBeVisible();
  await expect(fresh.getByRole("region", { name: "Signatures" })).toContainText("Casey Therapist, Owner, Healing Hands Fake LLC");
  await expect(banner).toBeHidden();
  await check(fresh, "signed agreement");
  await expect.poll(() => mailTo(freshBiz.email).some((m) => m.includes("Subject: Your signed HIPAA agreement") && m.includes("Healing Hands Fake LLC"))).toBe(true);
  await fresh.goto("/clients");
  await fresh.getByRole("button", { name: "Add a client" }).click();
  await fresh.getByLabel("Name", { exact: true }).fill("Taylor Reed");
  await fresh.getByRole("button", { name: "Add client" }).click();
  await expect(fresh.getByRole("link", { name: /Taylor Reed/ })).toBeVisible();
  await fresh.goto("/more");
  await fresh.getByRole("link", { name: /HIPAA agreement/ }).click();
  await expect(fresh.getByRole("region", { name: "Signatures" })).toBeVisible();

  // The practice with a client: asked in place of the app, except its data, plan and HIPAA setting.
  await old.goto("/schedule");
  await expect(old.getByText("Please read and sign it to go on.")).toBeVisible();
  await expect(old.getByRole("navigation", { name: "Main" })).toBeHidden();
  await check(old, "asked right away");
  await old.getByRole("link", { name: "Your data" }).click();
  await expect(old.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
  await old.goto("/schedule");
  await old.getByLabel("Your title").fill("Owner");
  await old.getByRole("checkbox", { name: /I have read this agreement/ }).check();
  await old.getByLabel("Your full name").fill("Casey Therapist");
  await old.getByRole("button", { name: "Sign the agreement" }).click();
  await old.getByRole("button", { name: "Continue" }).click();
  await expect(old.getByRole("heading", { level: 1, name: "Schedule" })).toBeVisible();

  await admin.reload();
  await expect(side.getByRole("heading", { name: "Signed (2)" })).toBeVisible();
  await side.getByText("Healing Hands Fake LLC", { exact: true }).click();
  await expect(side.getByText("Casey Therapist, Owner, Healing Hands Fake LLC")).toBeVisible();
  await check(admin, "admin page, who signed");
  for (const p of [old, admin, fresh]) await p.context().close();
});
