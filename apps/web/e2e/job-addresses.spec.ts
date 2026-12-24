import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { clientPhone, mailTo, plusDays, uid } from "./helpers";
import { check, cleaning, signIn } from "./workout-helpers";

/** Job addresses (owner, 2026-12-24): on the client's page, the visit, the emails, online booking and invoices. Fake data only. */
const snap = async (page: Page, info: TestInfo, name: string) => {
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${info.project.name}-address-${name}.png`, fullPage: true });
};
const HOME = "12 Oak St, Manhattan, KS 66502";
const RENTAL = "88 Elm Ave, Manhattan, KS 66503";

test("a cleaner keeps a client's addresses, books at one, sees directions and the gate code, and the client is emailed where", async ({ page }, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  page.on("dialog", (d) => d.accept());
  const t = await cleaning(page);

  await page.goto(`/clients/${t.clientId}`);
  const box = page.getByRole("region", { name: "Job addresses" });
  await box.getByRole("button", { name: "Add an address" }).click();
  await box.getByRole("button", { name: "Save address" }).click();
  await expect(box.getByRole("alert")).toContainText("Please fix the highlighted fields.");
  await expect(box.getByText("Enter the address: street, city, state and ZIP code.")).toBeVisible();
  await check(page, "adding an address with a mistake");
  await box.getByLabel("Address", { exact: true }).fill(HOME);
  await box.getByLabel("Private access notes (optional)").fill("Gate code 4411. Friendly dog.");
  await box.getByRole("button", { name: "Save address" }).click();
  await expect(box.getByRole("status")).toContainText("Address saved.");
  await box.getByRole("button", { name: "Add an address" }).click();
  await box.getByLabel("Name", { exact: true }).fill("Rental");
  await box.getByLabel("Address", { exact: true }).fill(RENTAL);
  await box.getByRole("button", { name: "Save address" }).click();
  await expect(box.getByRole("listitem")).toHaveCount(2);
  await expect(box.getByRole("link", { name: "Directions to Rental (opens a map)" })).toHaveAttribute("href", /^(maps:|geo:|https:\/\/www\.google\.com\/maps).*88%20Elm/);
  await check(page, "a client's addresses");
  await snap(page, info, "client");

  // Booking: the main one is filled in; choose the other.
  const day = plusDays(t.today, 3);
  await page.goto("/schedule/new");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Jamie Rivera" });
  await expect(page.getByLabel("Job address")).toHaveValue(/.{36}/);
  await expect(page.getByLabel("Job address").locator("option:checked")).toContainText("Home: 12 Oak St");
  await page.getByLabel("Job address").selectOption({ label: `Rental: ${RENTAL}` });
  await page.getByLabel("Date", { exact: true }).fill(day);
  await page.getByLabel("Start time").fill("10:00");
  await check(page, "booking with an address");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(t.email).filter((m) => m.includes(`Where: ${RENTAL}`)).length).toBe(1);

  // On the visit: directions; changed to Home, with its gate code.
  await page.goto(`/schedule?date=${day}&view=day`);
  const open = async () => {
    await page.getByRole("button", { name: /10:00 AM – 11:00 AM\s*Jamie Rivera/ }).click();
    return page.getByRole("dialog", { name: "Jamie Rivera" });
  };
  let dialog = await open();
  await expect(dialog.getByText(`Rental: ${RENTAL}`)).toBeVisible();
  await dialog.getByRole("button", { name: "Change address" }).click();
  await dialog.getByLabel("Address", { exact: true }).selectOption({ label: `Home: ${HOME}` });
  await check(page, "changing a visit's address");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The visit is now at Home." })).toBeVisible();
  dialog = await open();
  await expect(dialog.getByText("Gate code 4411. Friendly dog.")).toBeVisible();
  await expect(dialog.getByRole("link", { name: /^Directions to Home/ })).toBeVisible();
  await check(page, "a visit with its address");
  await snap(page, info, "visit");
  expect(mailTo(t.email).join("")).not.toContain("4411");

  // A new client with a new address, all from the booking screen.
  await page.goto("/schedule/new");
  await page.getByRole("button", { name: "Add a new client" }).click();
  await page.getByLabel("New client's name").fill("Sam Ortiz");
  await page.getByLabel("Date", { exact: true }).fill(day);
  await page.getByLabel("Start time").fill("13:00");
  await page.getByLabel("Job address (optional)").fill("5 Pine Rd, Manhattan, KS 66502");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked." })).toBeVisible();
  await page.goto(`/schedule?date=${day}&view=day`);
  await page.getByRole("button", { name: /1:00 PM – 2:00 PM\s*Sam Ortiz/ }).click();
  await expect(page.getByRole("dialog", { name: "Sam Ortiz" }).getByText("5 Pine Rd")).toBeVisible();

  // On an invoice.
  await page.goto(`/invoices/new?client=${t.clientId}`);
  await expect(page.getByLabel("Where the work is done (optional)")).toHaveValue(HOME);
  await page.getByLabel("Choose one of their addresses").selectOption({ label: `Rental: ${RENTAL}` });
  await expect(page.getByLabel("Where the work is done (optional)")).toHaveValue(RENTAL);
  await page.getByLabel("Service, line 1").selectOption({ index: 1 });
  await check(page, "an invoice with an address");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Where the work is done" })).toBeVisible();
  await expect(page.getByText(RENTAL)).toBeVisible();
  await check(page, "an invoice showing the address");
});

test("booking online asks where: typed by a new client, picked by one signed in", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  const t = await cleaning(page);
  await t.send("POST", `/clients/${t.clientId}/addresses`, { label: "Home", address: HOME, accessNotes: "Gate code 4411" });
  const day = plusDays(t.today, 4);
  const nina = `nina${uid()}@example.com`;
  const m = await clientPhone(browser, info);
  await m.goto(`/book/${t.slug}`);
  await m.getByRole("radio", { name: /House cleaning/ }).check();
  await m.getByLabel("Or pick another date").fill(day);
  await m.getByRole("radio", { name: "10:00 AM", exact: true }).check();
  await m.getByLabel("Your name").fill("Nina New");
  await m.getByLabel("Email").fill(nina);
  await m.getByLabel("Phone", { exact: true }).fill("555-010-0303");
  const agree = m.getByRole("checkbox", { name: /cancel/i });
  if (await agree.count()) await agree.first().check();
  await m.getByRole("button", { name: /^(Book|Confirm|Request)/ }).click();
  await expect(m.getByRole("alert")).toContainText("Enter the address: street, city, state and ZIP code.");
  await m.getByLabel("Address of the job").fill("5 Pine Rd, Manhattan, KS 66502");
  await check(m, "booking online with the address");
  await snap(m, info, "online");
  await m.getByRole("button", { name: /^(Book|Confirm|Request)/ }).click();
  await expect(m.getByText("We'll come to 5 Pine Rd, Manhattan, KS 66502.")).toBeVisible();
  await check(m, "booked with the address");
  await expect.poll(() => mailTo(nina).filter((x) => x.includes("Where: 5 Pine Rd, Manhattan, KS 66502")).length).toBe(1);

  // Signed in: their address is there to pick, without the gate code.
  await m.goto(`/portal/${t.slug}`);
  await signIn(m, t.email);
  await m.getByRole("link", { name: "Book an appointment" }).click();
  await m.getByRole("radio", { name: /House cleaning/ }).check();
  await m.getByLabel("Or pick another date").fill(day);
  await m.getByRole("radio", { name: "1:00 PM", exact: true }).check();
  await expect(m.getByRole("radio", { name: /Home 12 Oak St/ })).toBeChecked();
  await expect(m.getByRole("radio", { name: "A new address" })).toBeVisible();
  await expect(m.getByText("4411")).toHaveCount(0);
  await check(m, "booking signed in with an address");
  await snap(m, info, "signed-in");
  if (await agree.count()) await agree.first().check();
  await m.getByRole("button", { name: /^(Book|Confirm|Request)/ }).click();
  await expect(m.getByText(`We'll come to ${HOME}.`)).toBeVisible();
  await m.goto(`/portal/${t.slug}`);
  await expect(m.getByText(`At ${HOME}`)).toBeVisible();
  await check(m, "the portal with an address");
  await m.context().close();
});

test("an opening from the waitlist asks for the address too", async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const t = await cleaning(page);
  await t.send("PUT", "/waitlist/settings", { enabled: true, cutoffHours: 2 });
  const day = plusDays(t.today, 5);
  const visit = await t.send("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, serviceId: t.serviceId, date: day, startMinute: 600, durationMinutes: 60, emailClient: false });
  const wanda = `wanda${uid()}@example.com`;
  const joined = await page.request.post(`/api/book/${t.slug}/waitlist`, { headers: { "x-sas-request": "1" }, data: { serviceId: t.serviceId, fromDate: day, toDate: day, times: [], name: "Wanda Waiting", email: wanda, phone: "(555) 010-2222" } });
  expect(joined.ok(), await joined.text()).toBe(true);
  await t.send("POST", `/appointments/${visit.id}/cancel`, { date: day, emailClient: false });
  const link = () => mailTo(wanda).map((x) => /\/waitlist#([A-Za-z0-9_-]+)/.exec(x.replace(/=3D/g, "="))?.[1]).filter(Boolean).at(-1);
  await expect.poll(link).toBeTruthy();
  const m = await clientPhone(browser, info);
  await m.goto(`/waitlist#${link()}`);
  await m.getByLabel("Address of the job").fill("9");
  const agree = m.getByRole("checkbox", { name: /cancel/i });
  if (await agree.count()) await agree.first().check();
  await m.getByRole("button", { name: /^(Book|Yes)/ }).first().click();
  await expect(m.getByRole("alert")).toContainText("Enter the address: street, city, state and ZIP code.");
  await check(m, "a waitlist opening with the address");
  await m.getByLabel("Address of the job").fill("9 Birch Ln, Manhattan, KS 66502");
  await m.getByRole("button", { name: /^(Book|Yes)/ }).first().click();
  await expect.poll(() => mailTo(wanda).filter((x) => x.includes("Where: 9 Birch Ln")).length).toBe(1);
  await m.context().close();
});

test("each service says where it happens: a phone call asks for no address, in the app or online, and the emails say so", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  const t = await cleaning(page);
  await t.send("POST", `/clients/${t.clientId}/addresses`, { label: "Home", address: HOME });
  const day = plusDays(t.today, 4);
  const early = await t.send("POST", "/appointments", { staffUserId: t.ownerId, clientId: t.clientId, serviceId: t.serviceId, date: day, startMinute: 540, durationMinutes: 60, emailClient: false });
  expect(early.id).toBeTruthy();

  // Switched for one service.
  await page.goto("/services");
  const card = page.getByRole("listitem").filter({ hasText: "House cleaning" });
  await card.getByRole("button", { name: /^Change price, place, who does it or forms/ }).click();
  await expect(card.getByLabel("Where it happens")).toHaveValue("client");
  await card.getByLabel("Where it happens").selectOption({ label: "By phone or video" });
  await check(page, "choosing where a service happens");
  await snap(page, info, "service-place");
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "House cleaning is now by phone or video. Visits already booked stay as they are." })).toBeVisible();
  await expect(card.getByText(/· by phone or video/)).toBeVisible();
  // A new one, at the business.
  await page.getByLabel("Service name", { exact: true }).fill("Color consult");
  await page.locator("#new-place").selectOption({ label: "At your place" });
  await page.getByRole("button", { name: "Add service" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Color consult" }).getByText(/· at your place/)).toBeVisible();
  await check(page, "services with their places");

  // Booking in the app: the address box is gone.
  await page.goto("/schedule/new");
  await page.getByLabel("Client", { exact: true }).selectOption({ label: "Jamie Rivera" });
  await expect(page.getByLabel("Job address")).toBeVisible();
  await page.getByLabel("Service", { exact: true }).selectOption(t.serviceId);
  await expect(page.getByLabel("Job address")).toHaveCount(0);
  await expect(page.getByText("This service is by phone or video. No address is needed.")).toBeVisible();
  await page.getByLabel("Date", { exact: true }).fill(day);
  await page.getByLabel("Start time").fill("10:00");
  await check(page, "booking a phone call");
  await page.getByRole("button", { name: "Book appointment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Appointment booked. The client was emailed." })).toBeVisible();
  await expect.poll(() => mailTo(t.email).filter((m) => m.includes("Where: By phone or video")).length).toBe(1);

  // The visit says so, and an address can still be added; the one booked before keeps its address.
  await page.goto(`/schedule?date=${day}&view=day`);
  await page.getByRole("button", { name: /10:00 AM – .*Jamie Rivera/ }).click();
  const dialog = page.getByRole("dialog", { name: "Jamie Rivera" });
  await expect(dialog.getByText("By phone or video.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add an address" })).toBeVisible();
  await check(page, "a visit by phone");
  await page.goto(`/schedule?date=${day}&view=day`);
  await page.getByRole("button", { name: /9:00 AM – .*Jamie Rivera/ }).click();
  await expect(dialog.getByText(`Home: ${HOME}`)).toBeVisible();

  // Online: nothing to type.
  const nina = `nina${uid()}@example.com`;
  const m = await clientPhone(browser, info);
  await m.goto(`/book/${t.slug}`);
  await m.getByRole("radio", { name: /House cleaning/ }).check();
  await m.getByLabel("Or pick another date").fill(day);
  await m.getByRole("radio", { name: "1:00 PM", exact: true }).check();
  await expect(m.getByText("This visit is by phone or video.")).toBeVisible();
  await expect(m.getByLabel("Address of the job")).toHaveCount(0);
  await m.getByLabel("Your name").fill("Nina New");
  await m.getByLabel("Email").fill(nina);
  await m.getByLabel("Phone", { exact: true }).fill("555-010-0303");
  const agree = m.getByRole("checkbox", { name: /cancel/i });
  if (await agree.count()) await agree.first().check();
  await check(m, "booking a phone call online");
  await snap(m, info, "online-phone");
  await m.getByRole("button", { name: /^(Book|Confirm|Request)/ }).click();
  await expect(m.getByRole("heading", { name: "You're booked!" })).toBeVisible();
  await expect(m.getByText("This visit is by phone or video.")).toBeVisible();
  await check(m, "booked a phone call online");
  await expect.poll(() => mailTo(nina).filter((x) => x.includes("Where: By phone or video")).length).toBe(1);
  // The client's portal.
  await m.goto(`/portal/${t.slug}`);
  await signIn(m, t.email);
  await expect(m.getByText("By phone or video", { exact: true })).toBeVisible();
  await expect(m.getByText(`At ${HOME}`)).toBeVisible();
  await check(m, "the portal with a phone call");
  await m.context().close();
});
