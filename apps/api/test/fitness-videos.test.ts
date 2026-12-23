import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { deleteBusiness } from "../src/closing.js";
import { rekeyStatus } from "../src/rekey.js";
import { rekeyVideos, tidyVideos, videoFolder } from "../src/videos.js";
import { H, lastPortalCode, setupApp, signUp, uniqueEmail } from "./helpers.js";

let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let good: Buffer;
let long: Buffer;
const dir = mkdtempSync(path.join(tmpdir(), "sas-video-test-"));
const files = path.join(dir, "store");
const store = videoFolder(files);
const stored = () => { try { return readdirSync(files); } catch { return []; } };
const mail: string[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS"],
  onData(stream, _s, cb) {
    let raw = "";
    stream.on("data", (c) => (raw += c.toString()));
    stream.on("end", () => (mail.push(raw), cb()));
  },
});

/** A made-up video, with a place in it as a phone's camera writes. */
function film(name: string, seconds: number): Buffer {
  const f = path.join(dir, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=320x240:rate=10:duration=${seconds}`, "-f", "lavfi", "-i", `sine=duration=${seconds}`, "-metadata", "location=+39.1836-096.5717/", "-metadata", "title=Jamie squat", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", f]);
  return readFileSync(f);
}
beforeAll(async () => {
  good = film("good.mov", 2);
  long = film("long.mp4", 70);
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  ({ app, db, crypto } = await setupApp({ PUBLIC_URL: "https://app.example.com", RATE_LIMIT_PER_MINUTE: "2000", VIDEO_DIR: files }));
}, 60_000);
afterAll(async () => {
  await app.close();
  await db.end();
  await new Promise<void>((r) => smtp.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

type M = "GET" | "POST" | "PUT" | "DELETE";
const video = { "content-type": "video/mp4" };
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("waited too long");
}

async function gym() {
  const { cookie } = await signUp(app);
  const id = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Iron Oak Gym", templateId: "salon", timezone: "UTC" } })).json().id as string;
  const call = (method: M, url: string, payload?: object | Buffer, c = cookie) =>
    app.inject({ method, url: `/api/businesses/${id}/fitness${url}`, headers: { ...H, cookie: c, ...(Buffer.isBuffer(payload) ? video : {}) }, ...(payload ? { payload } : {}) });
  const staff = async (role: string) => {
    const u = await signUp(app);
    const userId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: u.cookie } })).json().user.id as string;
    await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,$3)", [id, userId, role]);
    return { cookie: u.cookie, userId };
  };
  await call("PUT", "", { on: true });
  await call("POST", "/exercises/starter", {});
  const home = (await call("GET", "")).json();
  const code = home.link.split("/").pop() as string;
  const press = home.exercises.find((e: { name: string }) => e.name === "Leg press") as { id: string; code: string };
  const pub = (method: M, url: string, payload?: object | Buffer, c = "") =>
    app.inject({ method, url: `/api/workouts/${code}${url}`, headers: { ...H, cookie: c, ...(Buffer.isBuffer(payload) ? video : {}) }, ...(payload ? { payload } : {}) });
  /** A client with a trainer, signed in on their phone, who said they're an adult. */
  const member = async (trainers: string[], adult: boolean | null = true) => {
    const email = uniqueEmail();
    const clientId = (await app.inject({ method: "POST", url: `/api/businesses/${id}/clients`, headers: { ...H, cookie }, payload: { name: "Jamie Rivera", email } })).json().id as string;
    await call("PUT", `/clients/${clientId}/trainers`, { trainers });
    await pub("POST", "/code", { email });
    const r = await pub("POST", "/login", { email, code: lastPortalCode(email) });
    const phone = `sas_workout=${r.cookies.find((x) => x.name === "sas_workout")!.value}`;
    const mine = (method: M, url: string, payload?: object | Buffer) => pub(method, `/people/${clientId}${url}`, payload, phone);
    if (adult !== null) await mine("POST", "/age", { adult });
    const send = async (trainerId: string, bytes = good, note = "Is my back flat?") => {
      const k = await mine("POST", "/form-checks", { trainerId, exerciseId: press.id, note });
      expect(k.statusCode, k.body).toBe(201);
      const checkId = k.json().id as string;
      const up = await mine("PUT", `/form-checks/${checkId}/video`, bytes);
      return { checkId, up };
    };
    const settled = () => until(async () => (await mine("GET", "/form-checks")).json().checks.every((k: { video: string }) => k.video !== "processing"));
    return { clientId, email, mine, send, settled };
  };
  return { id, cookie, call, staff, press, code, pub, member };
}

describe("exercise clips", () => {
  it("a provider adds one, it's made smaller with where it was filmed taken out, anyone at the machine plays it, and a new one replaces it", async () => {
    const t = await gym();
    const clip = `/exercises/${t.press.id}/clip`;
    const desk = await t.staff("front_desk");
    expect((await t.call("PUT", clip, good, desk.cookie)).statusCode).toBe(403);
    expect((await t.pub("GET", `/exercises/${t.press.code}/clip`)).statusCode).toBe(404);
    const up = await t.call("PUT", clip, good);
    expect(up.statusCode, up.body).toBe(200);
    const shown = async () => (await t.call("GET", "")).json().exercises.find((e: { id: string }) => e.id === t.press.id) as { clipUrl: string; clipState: string };
    await until(async () => (await shown()).clipState === "ready");
    const first = await shown();
    const url = (await t.pub("GET", "")).json().exercises.find((e: { id: string }) => e.id === t.press.id).clipUrl as string;
    const got = await app.inject({ method: "GET", url });
    expect(got.headers["content-type"]).toBe("video/mp4");
    expect(got.headers["content-security-policy"]).toContain("media-src 'self' blob:");
    const f = path.join(dir, "got.mp4");
    writeFileSync(f, got.rawPayload);
    const tags = execFileSync("ffprobe", ["-v", "error", "-show_format", "-show_streams", f]).toString();
    expect(tags).toContain("codec_name=h264");
    expect(tags).not.toMatch(/TAG:location|39\.18|Jamie/);
    expect(good.includes("39.18")).toBe(true);
    // In storage it can't be read.
    const id = url.split("v=")[1]!;
    expect(readFileSync(path.join(files, id)).toString("latin1")).not.toContain("ftyp");
    expect((await t.call("GET", "")).json().videos.used).toBe(got.rawPayload.length);

    // One that isn't a video, or points somewhere else, changes nothing.
    for (const bad of [Buffer.from("not a video"), Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"), Buffer.from("ffconcat version 1.0\nfile /etc/passwd\n")]) {
      const r = await t.call("PUT", clip, bad);
      expect(r.statusCode).toBe(400);
      expect(r.json().message).toContain("couldn't be read");
    }
    const tooLong = await t.call("PUT", clip, long);
    expect(tooLong.json().message).toContain("longer than 1 minute");
    expect((await shown()).clipUrl).toBe(first.clipUrl);

    await t.call("PUT", clip, good);
    await until(async () => (await shown()).clipUrl !== first.clipUrl);
    await until(async () => (await db.query("SELECT 1 FROM video_trash WHERE id = $1", [id])).rowCount === 1);
    await tidyVideos(db, store);
    expect(stored()).not.toContain(id);
    // Another gym can't touch it; off the list, it goes.
    const other = await gym();
    expect((await other.call("GET", clip)).statusCode).toBe(404);
    expect((await other.call("DELETE", clip)).statusCode).toBe(404);
    await t.call("DELETE", `/exercises/${t.press.id}`);
    expect((await db.query("SELECT 1 FROM fitness_videos WHERE business_id = $1", [t.id])).rowCount).toBe(0);
  }, 60_000);

  it("stops at the business's space, and closing the business deletes the files", async () => {
    const t = await gym();
    await t.call("PUT", `/exercises/${t.press.id}/clip`, good);
    await until(async () => (await db.query("SELECT 1 FROM fitness_videos WHERE business_id = $1 AND state = 'ready'", [t.id])).rowCount === 1);
    const { id, size_bytes } = (await db.query("SELECT id, size_bytes FROM fitness_videos WHERE business_id = $1", [t.id])).rows[0];
    await db.query("UPDATE fitness_videos SET size_bytes = $2 WHERE id = $1", [id, 10 * 1024 ** 3]);
    const full = await t.call("PUT", `/exercises/${t.press.id}/clip`, good);
    expect(full.json()).toMatchObject({ error: "video_space_full" });
    await db.query("UPDATE fitness_videos SET size_bytes = $2 WHERE id = $1", [id, size_bytes]);
    expect(stored()).toContain(id);
    await db.query("UPDATE businesses SET closed_at = now(), delete_after = now() WHERE id = $1", [t.id]);
    await deleteBusiness(db, t.id);
    await tidyVideos(db, store);
    expect(stored()).not.toContain(id);
  }, 60_000);
});

describe("form checks", () => {
  it("only the person and the trainer they picked see it, not the owner; the answer is emailed without its words", async () => {
    const t = await gym();
    const kim = await t.staff("staff");
    const lee = await t.staff("staff");
    const m = await t.member([kim.userId, lee.userId]);
    await db.query("UPDATE businesses SET smtp_host = '127.0.0.1', smtp_port = $2, smtp_secure = false, smtp_user = NULL, email_from_address = 'hi@example.com' WHERE id = $1", [t.id, (smtp.server.address() as AddressInfo).port]);
    const page = (await m.mine("GET", "/form-checks")).json();
    expect(page).toMatchObject({ on: true, age: "ok", canAdd: true, checks: [] });
    expect(page.people).toHaveLength(3);
    const stranger = await t.staff("staff");
    expect((await m.mine("POST", "/form-checks", { trainerId: stranger.userId })).statusCode).toBe(400);
    const { checkId, up } = await m.send(kim.userId);
    expect(up.statusCode, up.body).toBe(200);
    await m.settled();
    const row = (await db.query("SELECT note_enc FROM fitness_form_checks WHERE id = $1", [checkId])).rows[0];
    expect(row.note_enc).not.toContain("back");

    const kims = (await t.call("GET", "/form-checks", undefined, kim.cookie)).json().checks;
    expect(kims).toMatchObject([{ id: checkId, name: "Jamie Rivera", exercise: "Leg press", note: "Is my back flat?", video: "ready" }]);
    expect((await t.call("GET", `/form-checks/${checkId}/video`, undefined, kim.cookie)).headers["content-type"]).toBe("video/mp4");
    for (const c of [lee.cookie, stranger.cookie, t.cookie]) {
      expect((await t.call("GET", "/form-checks", undefined, c)).json().checks).toEqual([]);
      expect((await t.call("GET", `/form-checks?client=${m.clientId}`, undefined, c)).json().checks).toEqual([]);
      expect((await t.call("GET", `/form-checks/${checkId}/video`, undefined, c)).statusCode).toBe(404);
      expect((await t.call("POST", `/form-checks/${checkId}/reply`, { text: "Hi" }, c)).statusCode).toBe(404);
    }
    // Another member's phone can't open it either.
    const other = await t.member([kim.userId]);
    expect((await other.mine("GET", `/form-checks/${checkId}/video`)).statusCode).toBe(404);
    expect((await t.pub("GET", `/people/${m.clientId}/form-checks/${checkId}/video`)).statusCode).toBe(401);

    const r = await t.call("POST", `/form-checks/${checkId}/reply`, { text: "Keep your knees out" }, kim.cookie);
    expect(r.json()).toEqual({ emailed: true, problem: null });
    expect((await t.call("POST", `/form-checks/${checkId}/reply`, { text: "Again" }, kim.cookie)).statusCode).toBe(409);
    const sent = mail.filter((x) => x.includes(m.email)).at(-1)!.replace(/=\r?\n/g, "");
    expect(sent).toContain("You have a reply from Iron Oak Gym");
    expect(sent).toContain(`/workout/${t.code}/videos`);
    expect(sent).not.toMatch(/knees|Leg press|video of|trainer/i);
    // The client portal says there's a new answer until it's opened.
    const slug = `videos-${t.code}`;
    await db.query("UPDATE businesses SET booking_slug = $2, portal_enabled = true WHERE id = $1", [t.id, slug]);
    const portal = (method: "GET" | "POST", url: string, payload?: object, cookie = "") => app.inject({ method, url: `/api/portal/${slug}${url}`, headers: { ...H, cookie }, ...(payload ? { payload } : {}) });
    await portal("POST", "/code", { email: m.email });
    const inPortal = `sas_portal=${(await portal("POST", "/login", { email: m.email, code: lastPortalCode(m.email) })).cookies.find((c) => c.name === "sas_portal")!.value}`;
    const answers = async () => (await portal("GET", "/workouts", undefined, inPortal)).json().people[0].answers;
    expect(await answers()).toBe(1);
    expect((await m.mine("GET", "/form-checks")).json().checks).toMatchObject([{ reply: "Keep your knees out", video: "ready" }]);
    expect(await answers()).toBe(0);
    // Each viewing is in the activity log, by ids only.
    const log = (await db.query("SELECT action, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'fitness.form_check%'", [t.id])).rows;
    expect(log.map((x) => x.action)).toEqual(expect.arrayContaining(["fitness.form_check_add", "fitness.form_check_video_view", "fitness.form_check_reply"]));
    expect(JSON.stringify(log)).not.toMatch(/knees|flat|Jamie/);

    // The member deletes the video: the words stay.
    expect((await m.mine("DELETE", `/form-checks/${checkId}`)).statusCode).toBe(200);
    expect((await m.mine("GET", "/form-checks")).json().checks).toMatchObject([{ reply: "Keep your knees out", video: "gone" }]);
    expect((await t.call("GET", `/form-checks/${checkId}/video`, undefined, kim.cookie)).statusCode).toBe(404);

    // Kim stops being their trainer: a new one closes to her at once, and Jamie is told.
    const second = await m.send(kim.userId);
    await m.settled();
    await t.call("PUT", `/clients/${m.clientId}/trainers`, { trainers: [lee.userId] });
    expect((await t.call("GET", `/form-checks/${second.checkId}/video`, undefined, kim.cookie)).statusCode).toBe(404);
    expect((await m.mine("GET", "/form-checks")).json().checks[0]).toMatchObject({ id: second.checkId, closed: true });
    // Without an answer, deleting takes all of it.
    await m.mine("DELETE", `/form-checks/${second.checkId}`);
    expect((await m.mine("GET", "/form-checks")).json().checks).toHaveLength(1);
  }, 60_000);

  it("18 or older only; marking someone under 18 deletes the videos", async () => {
    const t = await gym();
    const owner = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: t.cookie } })).json().user.id as string;
    const unasked = await t.member([owner], null);
    expect((await unasked.mine("GET", "/form-checks")).json().age).toBe("ask");
    expect((await unasked.mine("POST", "/form-checks", { trainerId: owner })).statusCode).toBe(403);
    const teen = await t.member([owner], false);
    expect((await teen.mine("POST", "/form-checks", { trainerId: owner })).json().error).toBe("adults_only");
    const m = await t.member([owner]);
    const { checkId } = await m.send(owner);
    await m.settled();
    const vid = (await db.query("SELECT id FROM fitness_videos WHERE check_id = $1", [checkId])).rows[0].id;
    await t.call("PUT", `/clients/${m.clientId}/minor`, { minor: true });
    expect((await t.call("GET", `/form-checks/${checkId}/video`)).statusCode).toBe(404);
    await tidyVideos(db, store);
    expect(stored()).not.toContain(vid);
  }, 60_000);

  it("bad files, five waiting at most, and 90 days", async () => {
    const t = await gym();
    const kim = await t.staff("staff");
    const m = await t.member([kim.userId]);
    const bad = await m.send(kim.userId, Buffer.from("nope"));
    expect(bad.up.statusCode).toBe(400);
    expect((await m.send(kim.userId, long)).up.json().error).toBe("video_too_long");
    // Nothing shows for ones that never arrived.
    expect((await m.mine("GET", "/form-checks")).json().checks).toEqual([]);
    const { checkId } = await m.send(kim.userId);
    for (let i = 0; i < 4; i++) {
      const id = (await db.query("INSERT INTO fitness_form_checks (business_id, client_id, trainer_id, sent_at) VALUES ($1,$2,$3,now()) RETURNING id", [t.id, m.clientId, kim.userId])).rows[0].id;
      await db.query("INSERT INTO fitness_videos (business_id, check_id, state) VALUES ($1,$2,'ready')", [t.id, id]);
    }
    expect((await m.mine("POST", "/form-checks", { trainerId: kim.userId })).json().error).toBe("too_many");
    await m.settled();
    await t.call("POST", `/form-checks/${checkId}/reply`, { text: "Good depth" }, kim.cookie);
    const vid = (await db.query("UPDATE fitness_videos SET created_at = now() - interval '91 days' WHERE check_id = $1 RETURNING id", [checkId])).rows[0].id;
    // Closed on the day, before the job has even run.
    expect((await t.call("GET", `/form-checks/${checkId}/video`, undefined, kim.cookie)).statusCode).toBe(404);
    expect((await tidyVideos(db, store)).expired).toBeGreaterThanOrEqual(1);
    expect(stored()).not.toContain(vid);
    expect((await m.mine("GET", "/form-checks")).json().checks.find((k: { id: string }) => k.id === checkId)).toMatchObject({ reply: "Good depth", video: "gone" });
  }, 60_000);

  it("a data key change encrypts stored videos again, and a file that's missing doesn't hold it up", async () => {
    const t = await gym();
    await t.call("PUT", `/exercises/${t.press.id}/clip`, good);
    const ready = async () => (await db.query("SELECT id FROM fitness_videos WHERE business_id = $1 AND state = 'ready'", [t.id])).rows[0]?.id as string | undefined;
    await until(async () => !!(await ready()));
    const id = (await ready())!;
    const plain = crypto.openFile(await store.get(id));
    // On copies of the rows only: the other tests' files stay on their key.
    const q = { query: (sql: string, v?: unknown[]) => db.query(sql.replace("WHERE state = 'ready' AND", `WHERE business_id = '${t.id}' AND state = 'ready' AND`), v) } as unknown as Db;
    const next = new FieldCrypto(randomBytes(32).toString("base64"));
    expect((await rekeyStatus(db, next)).byTable.fitness_videos).toBeGreaterThanOrEqual(1);
    const missing = (await db.query("INSERT INTO fitness_videos (business_id, exercise_id, state, key_id) VALUES ($1,$2,'ready','old') RETURNING id", [t.id, t.press.id])).rows[0].id;
    // The new key with the old one loaded, as during a change.
    const both = Object.assign(Object.create(next), { openFile: (b: Buffer) => crypto.openFile(b) }) as FieldCrypto;
    expect(await rekeyVideos(q, both, store)).toBe(1);
    expect(next.openFile(await store.get(id)).equals(plain)).toBe(true);
    expect((await db.query("SELECT state FROM fitness_videos WHERE id = $1", [missing])).rows[0].state).toBe("failed");
  }, 60_000);
});

it("without a place to keep videos, nothing about them shows and none are taken", async () => {
  const off = await setupApp();
  try {
    const { cookie } = await signUp(off.app);
    const id = (await off.app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie }, payload: { name: "Quiet Gym", templateId: "salon", timezone: "UTC" } })).json().id;
    const f = `/api/businesses/${id}/fitness`;
    await off.app.inject({ method: "POST", url: `${f}/exercises/starter`, headers: { ...H, cookie }, payload: {} });
    const home = (await off.app.inject({ method: "GET", url: f, headers: { cookie } })).json();
    expect(home.videos).toBeNull();
    const r = await off.app.inject({ method: "PUT", url: `${f}/exercises/${home.exercises[0].id}/clip`, headers: { ...H, cookie, ...video }, payload: good });
    expect(r.json().error).toBe("videos_off");
  } finally {
    await off.app.close();
    await off.db.end();
  }
});
