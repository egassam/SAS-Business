import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { mailTo } from "./helpers";
import { H, check, gym, signIn, sql } from "./workout-helpers";

const dir = mkdtempSync(path.join(tmpdir(), "sas-e2e-film-"));
const good = path.join(dir, "set.mp4");
const long = path.join(dir, "long.webm");
test.beforeAll(() => {
  const film = (seconds: number, codec: string, to: string) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=160x120:rate=5:duration=${seconds}`, "-c:v", codec, "-pix_fmt", "yuv420p", to]);
  film(2, "libx264", good);
  film(70, "libvpx", long);
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("videos: a machine's own clip, and a form check sent, answered, emailed and deleted", async ({ page, browser }, info) => {
  test.setTimeout(150_000);
  page.setDefaultTimeout(15_000);
  const { base, email, clientId, businessId } = await gym(page);
  await page.request.put(`${base}/fitness`, { headers: H, data: { on: true } });
  await page.request.post(`${base}/fitness/exercises/starter`, { headers: H, data: {} });
  await sql("UPDATE businesses SET smtp_host = '127.0.0.1', smtp_port = 2526, smtp_secure = false, email_from_address = 'gym@example.com' WHERE id = $1", [businessId]);
  const me = await (await page.request.get("/api/auth/me")).json();
  expect((await page.request.put(`${base}/fitness/clients/${clientId}/trainers`, { headers: H, data: { trainers: [me.user.id] } })).ok()).toBe(true);
  const home = await (await page.request.get(`${base}/fitness`)).json();
  const press = home.exercises.find((e: { name: string }) => e.name === "Leg press") as { id: string; code: string };
  const gymPath = new URL(home.link).pathname;

  // The owner puts their own video on a machine; one that's too long is refused before it's sent.
  await page.goto(`/workouts/exercises/${press.id}`);
  const card = page.getByRole("region", { name: "Your own video" });
  await card.getByLabel("Choose a video").setInputFiles(long);
  await expect(card.getByRole("alert")).toContainText("longer than 1 minute");
  await card.getByLabel("Choose a video").setInputFiles(good);
  await expect(card.getByRole("button", { name: /Play the video/ })).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/of 10.0 GB/)).toBeVisible();
  await check(page, "exercise with its own video");

  // A member scans the machine and plays it without signing in.
  const phone = await browser.newContext({ ...info.project.use, baseURL: info.project.use.baseURL ?? "http://localhost:5174" });
  const m = await phone.newPage();
  m.setDefaultTimeout(15_000);
  await m.goto(`${gymPath}/${press.code}`);
  await m.getByRole("button", { name: /Play the video ?: How to use: Leg press/ }).click();
  await expect(m.locator("video")).toBeFocused();
  await check(m, "machine page with the video open");

  // Signed in, they film a set. First: 18 or older.
  await m.goto(gymPath);
  await signIn(m, email);
  await m.getByRole("link", { name: "Form checks" }).click();
  await expect(m.getByRole("heading", { level: 1, name: "Form checks" })).toBeVisible();
  await check(m, "form checks, before the age question");
  await m.getByRole("button", { name: "I'm 18 or older" }).click();
  await m.getByRole("button", { name: "Send a video" }).click();
  await m.getByRole("button", { name: "Send", exact: true }).click();
  await expect(m.getByText("Choose or film a video.")).toBeVisible();
  await check(m, "form check, being sent, with an error");
  await m.getByLabel("Choose a video").setInputFiles(long);
  await expect(m.getByText(/longer than 1 minute/)).toBeVisible();
  await m.getByLabel("Exercise (optional)").selectOption({ label: "Leg press" });
  await m.getByLabel("What should they look at? (optional)").fill("Is my back flat?");
  await m.getByLabel("Choose a video").setInputFiles(good);
  await expect(m.getByText("Video chosen.")).toBeVisible();
  await m.getByRole("button", { name: "Send", exact: true }).click();
  await expect(m.getByText(/^Sent to .+ You'll get an email when they answer/)).toBeVisible();
  await expect(m.getByRole("button", { name: /Play the video ?: Leg press/ })).toBeVisible({ timeout: 30_000 });
  await check(m, "form check sent");

  // The one it was sent to sees it on Home and on Workouts, watches it and answers.
  await page.goto("/");
  await expect(page.getByText("One video is waiting for your answer")).toBeVisible();
  await page.goto("/workouts");
  const todo = page.getByRole("region", { name: "Videos to answer" });
  await todo.getByRole("button", { name: /Play the video ?: Jamie Rivera/ }).click();
  await expect(todo.locator("video")).toBeVisible();
  await todo.getByRole("button", { name: "Send answer" }).click();
  await expect(todo.getByText("Write your answer first.")).toBeVisible();
  await check(page, "videos to answer");
  await todo.getByLabel("Your answer").fill("Keep your knees out.");
  await todo.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByText("Sent. Jamie got an email that you answered.")).toBeVisible();
  await expect.poll(() => mailTo(email).filter((x) => x.includes("You have a reply from")).length).toBe(1);
  expect(mailTo(email).find((x) => x.includes("You have a reply from"))).not.toMatch(/knees|Leg press/);
  await page.goto(`/workouts/people/${clientId}`);
  await expect(page.getByRole("region", { name: "Videos sent to you" }).getByText("You: “Keep your knees out.”")).toBeVisible();
  await check(page, "one person, with an answered video");

  // The member reads it, and deletes the video: the words stay.
  await m.reload();
  await expect(m.getByText(/Keep your knees out/)).toBeVisible();
  m.on("dialog", (d) => void d.accept());
  await m.getByRole("button", { name: /^Delete video: Leg press/ }).click();
  await expect(m.getByText("The video was deleted.")).toBeVisible();
  await expect(m.getByText(/Keep your knees out/)).toBeVisible();
  await check(m, "form check answered, video deleted");

  // Marked under 18: no more videos.
  expect((await page.request.put(`${base}/fitness/clients/${clientId}/minor`, { headers: H, data: { minor: true } })).ok()).toBe(true);
  await m.reload();
  await expect(m.getByText(/only for people 18 or older/)).toBeVisible();
  await expect(m.getByRole("button", { name: "Send a video" })).toHaveCount(0);
  await phone.close();
});
