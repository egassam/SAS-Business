import { expect, type Page } from "@playwright/test";
import pg from "pg";
import { expectAccessible, mailTo, massagePractice, uid } from "./helpers";

/** Accessible in light and dark, and no sideways scrolling at 320px wide or with 200% text. */
export async function check(page: Page, name: string) {
  await expectAccessible(page, name);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  for (const zoom of ["", "200%"]) {
    await page.evaluate((z) => (document.documentElement.style.fontSize = z), zoom);
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth);
    });
    expect(overflow, `${name} ${zoom}`).toBeLessThanOrEqual(0);
  }
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await page.setViewportSize(size);
}
export const H = { "x-sas-request": "1" };

export async function sql(q: string, values: unknown[]) {
  const db = new pg.Client({ connectionString: Object.assign(new URL(process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres"), { pathname: "/sas_business_e2e" }).toString() });
  await db.connect();
  await db.query(q, values);
  await db.end();
}

/** A practice with workouts on, the app's list added, and a client. */
export async function gym(page: Page) {
  await massagePractice(page);
  const businessId = (await (await page.request.get("/api/auth/me")).json()).businesses[0].id as string;
  const base = `/api/businesses/${businessId}`;
  const business = await (await page.request.get(base)).json();
  const modules = (business.business ?? business).modules as string[];
  expect((await page.request.put(`${base}/modules`, { headers: H, data: { modules, menuOff: ["insurance"] } })).ok()).toBe(true);
  // Online, the app's own address is always known; the test server has none.
  await sql("UPDATE businesses SET public_base_url = 'https://app.example.com' WHERE id = $1", [businessId]);
  const email = `member${uid()}@example.com`;
  const clientId = (await (await page.request.post(`${base}/clients`, { headers: H, data: { name: "Jamie Rivera", email } })).json()).id as string;
  return { base, email, clientId, businessId };
}

/** Signs a phone in with the emailed code. */
export async function signIn(m: Page, email: string) {
  await m.getByLabel("Email").fill(email);
  await m.getByRole("button", { name: "Email me a code" }).click();
  await expect(m.getByLabel("6-digit code")).toBeFocused();
  const code = () => mailTo(email).map((x) => /^Subject: (\d{6}) is your sign-in code/m.exec(x)?.[1]).filter(Boolean).at(-1);
  await expect.poll(code).toBeTruthy();
  await m.getByLabel("6-digit code").fill(code()!);
  await m.getByRole("button", { name: "Sign in" }).click();
}
