import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FORM_CHECK_KEEP_DAYS, VIDEO_MAX_SECONDS, VIDEO_SPACE_BYTES, VIDEO_TOO_BIG, VIDEO_TOO_LONG, VIDEO_UPLOAD_MAX_BYTES } from "@sas/core";
import { HttpError } from "./auth.js";
import type { Config } from "./config.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * Video files in Workouts (owner, 2026-12-23). A video from a phone is written to a private temporary file, checked, made
 * smaller (at most 1280 pixels, about 20 MB a minute) with everything about where and how it was filmed taken out, then
 * encrypted with the app's data key and stored: an S3 bucket online, a folder in development and tests.
 *
 * The files are only ever served through the app, which checks who is asking each time; nothing in storage has an
 * address anyone can open. Stored files are named by the video's random id. When a video's row goes, for any reason, a
 * database trigger lists the file in video_trash and `tidy` deletes it.
 */
export interface VideoStore {
  put(name: string, data: Buffer): Promise<void>;
  get(name: string): Promise<Buffer>;
  /** Fine when it's already gone. */
  remove(name: string): Promise<void>;
}

export function videoFolder(dir: string): VideoStore {
  return {
    async put(name, data) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, name), data, { mode: 0o600 });
    },
    get: (name) => readFile(path.join(dir, name)),
    remove: (name) => rm(path.join(dir, name), { force: true }),
  };
}

export function videoBucket(opts: { bucket: string; kmsKeyId?: string; region: string }): VideoStore {
  const load = import("@aws-sdk/client-s3").then((s3) => ({ s3, client: new s3.S3Client({ region: opts.region }) }));
  load.catch(() => undefined);
  const Key = (name: string) => `videos/${name}`;
  return {
    async put(name, data) {
      const { s3, client } = await load;
      await client.send(
        new s3.PutObjectCommand({ Bucket: opts.bucket, Key: Key(name), Body: data, ContentType: "application/octet-stream", ServerSideEncryption: "aws:kms", ...(opts.kmsKeyId ? { SSEKMSKeyId: opts.kmsKeyId } : {}) }),
      );
    },
    async get(name) {
      const { s3, client } = await load;
      return Buffer.from(await (await client.send(new s3.GetObjectCommand({ Bucket: opts.bucket, Key: Key(name) }))).Body!.transformToByteArray());
    },
    async remove(name) {
      const { s3, client } = await load;
      await client.send(new s3.DeleteObjectCommand({ Bucket: opts.bucket, Key: Key(name) }));
    },
  };
}

/** The file isn't in storage (with ListBucket allowed, S3 says so instead of "access denied"). */
const isMissing = (err: unknown) => (err as { name?: string }).name === "NoSuchKey" || (err as { code?: string }).code === "ENOENT";

/** Where videos go, or null: then nothing about videos shows anywhere. */
export function videoStoreFromConfig(config: Config): VideoStore | null {
  if (config.VIDEO_S3_BUCKET) return videoBucket({ bucket: config.VIDEO_S3_BUCKET, kmsKeyId: config.VIDEO_KMS_KEY_ID, region: config.AWS_REGION });
  return config.VIDEO_DIR ? videoFolder(config.VIDEO_DIR) : null;
}

// ---- Reading and shrinking ------------------------------------------------------------------
/** Files come from anyone's phone: only ordinary video files are opened, and nothing they point to. */
const SAFE = ["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"];
const UNREADABLE = "That video couldn't be read. Try filming it again, or choose another one.";
const WORK_DIR = path.join(tmpdir(), "sas-videos");
const CONVERT_MAX_MS = 6 * 60_000;

function run(command: string, args: string[], maxMs: number, started?: (p: ChildProcess) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    // Its messages can quote the file's own details, so they're never logged.
    const p = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    started?.(p);
    const timer = setTimeout(() => p.kill("SIGKILL"), maxMs);
    let out = "";
    p.stdout!.on("data", (d: Buffer) => {
      if (out.length < 100_000) out += d.toString();
    });
    p.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error("video tool failed"));
    });
  });
}

/** How long it is in seconds (null when the file doesn't say), or throws when it isn't a video. */
async function lengthOf(file: string): Promise<number | null> {
  const out = JSON.parse(await run("ffprobe", ["-v", "error", ...SAFE, "-select_streams", "v:0", "-show_entries", "stream=codec_name,width:format=duration", "-of", "json", file], 30_000)) as {
    streams?: Array<{ width?: number }>; format?: { duration?: string };
  };
  if (!out.streams?.[0]?.width) throw new Error("no picture");
  const s = Number(out.format?.duration);
  return Number.isFinite(s) && s > 0 ? s : null;
}

const convertArgs = (from: string, to: string) => [
  "-n", "15", "ffmpeg", "-nostdin", "-v", "error", "-y", ...SAFE, "-i", from, "-t", String(VIDEO_MAX_SECONDS + 2),
  "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
  "-vf", "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", "-fpsmax", "30",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-maxrate", "2500k", "-bufsize", "5000k", "-pix_fmt", "yuv420p", "-threads", "2",
  "-c:a", "aac", "-b:a", "96k", "-ac", "1", "-movflags", "+faststart", "-f", "mp4", to,
];

/** SQL: an exercise's clip that plays (its id), and how the newest one sent is doing. For fitness_exercises "e". */
export const CLIP_COLUMNS = `(SELECT v.id FROM fitness_videos v WHERE v.exercise_id = e.id AND v.state = 'ready' ORDER BY v.created_at DESC LIMIT 1) AS clip_id,
  (SELECT v.state FROM fitness_videos v WHERE v.exercise_id = e.id ORDER BY v.created_at DESC LIMIT 1) AS clip_state`;

export interface Videos {
  on: boolean;
  /** Space a business's videos take. */
  used(businessId: string): Promise<number>;
  /** Throws (in words for the person) when a video can't be taken right now: before they send a big file. */
  ready(businessId: string): Promise<void>;
  /** Takes a video in. It's checked here; making it smaller goes on afterwards (state "processing", then "ready" or "failed"). */
  receive(body: Readable, declaredBytes: number | null, to: { businessId: string } & ({ exerciseId: string } | { checkId: string })): Promise<string>;
  /** The video itself (MP4). */
  read(id: string): Promise<Buffer>;
  /** When nothing is being made smaller any more (tests). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

/** Uploads and conversions going on at once in this copy of the app: each may hold a big file on the server's disk. */
const BUSY_MAX = 6;

export function createVideos({ db, crypto, store }: { db: Db; crypto: FieldCrypto; store: VideoStore | null }): Videos {
  let busy = 0;
  let closing = false;
  let child: ChildProcess | null = null;
  let queue: Promise<void> = Promise.resolve();

  const used = async (businessId: string) => Number((await db.query<{ n: string }>("SELECT COALESCE(sum(size_bytes), 0) AS n FROM fitness_videos WHERE business_id = $1", [businessId])).rows[0]!.n);
  async function ready(businessId: string): Promise<void> {
    if (!store) throw new HttpError(409, "videos_off", "Videos aren't available yet.");
    if (busy >= BUSY_MAX || closing) throw new HttpError(503, "videos_busy", "A lot of videos are being sent right now. Please try again in a few minutes.");
    if ((await used(businessId)) >= VIDEO_SPACE_BYTES) throw new HttpError(409, "video_space_full", "The space for videos is full. Older videos have to be deleted first.");
  }

  /** One at a time, behind the rest of the app (nice), so a video never slows the front desk. */
  async function convert(id: string, dir: string, from: string): Promise<void> {
    const done = path.join(dir, "out.mp4");
    let stored = false;
    try {
      if (closing) throw new Error("closing");
      await run("nice", convertArgs(from, done), CONVERT_MAX_MS, (p) => (child = p));
      child = null;
      const seconds = await lengthOf(done);
      if (seconds !== null && seconds > VIDEO_MAX_SECONDS + 1.5) throw new Error("too long");
      const bytes = await readFile(done);
      await store!.put(id, crypto.sealFile(bytes));
      stored = true;
      const r = await db.query<{ exercise_id: string | null }>("UPDATE fitness_videos SET state = 'ready', size_bytes = $2, key_id = $3 WHERE id = $1 AND state = 'processing' RETURNING exercise_id", [id, bytes.length, crypto.keyId]);
      // Deleted meanwhile (or given up on): the file goes too.
      if (!r.rowCount) await store!.remove(id);
      // A machine has one clip: the new one takes the old one's place only now that it plays.
      else if (r.rows[0]!.exercise_id) await db.query("DELETE FROM fitness_videos WHERE exercise_id = $1 AND id <> $2 AND created_at <= (SELECT created_at FROM fitness_videos WHERE id = $2)", [r.rows[0]!.exercise_id, id]);
    } catch {
      child = null;
      if (stored) await store!.remove(id).catch(() => undefined);
      await db.query("UPDATE fitness_videos SET state = 'failed' WHERE id = $1 AND state = 'processing'", [id]).catch(() => undefined);
    }
  }

  return {
    on: !!store,
    used,
    ready,
    async receive(body, declaredBytes, to) {
      await ready(to.businessId);
      if (declaredBytes !== null && declaredBytes > VIDEO_UPLOAD_MAX_BYTES) throw new HttpError(413, "video_too_big", VIDEO_TOO_BIG);
      busy++;
      let queued = false;
      let dir: string | null = null;
      const clear = async () => {
        busy--;
        if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      };
      try {
        await mkdir(WORK_DIR, { recursive: true, mode: 0o700 });
        dir = await mkdtemp(path.join(WORK_DIR, "v-"));
        const file = path.join(dir, "in");
        let bytes = 0;
        const limit = new Transform({
          transform(chunk: Buffer, _enc, next) {
            bytes += chunk.length;
            if (bytes > VIDEO_UPLOAD_MAX_BYTES) next(new HttpError(413, "video_too_big", VIDEO_TOO_BIG));
            else next(null, chunk);
          },
        });
        await pipeline(body, limit, createWriteStream(file, { mode: 0o600 }));
        const seconds = await lengthOf(file).catch(() => {
          throw new HttpError(400, "invalid_input", UNREADABLE);
        });
        if (seconds !== null && seconds > VIDEO_MAX_SECONDS + 1.5) throw new HttpError(400, "video_too_long", VIDEO_TOO_LONG);
        const [exerciseId, checkId] = "exerciseId" in to ? [to.exerciseId, null] : [null, to.checkId];
        // One that didn't work, or is still being made smaller, is replaced by this one.
        await db.query("DELETE FROM fitness_videos WHERE (exercise_id = $1 OR check_id = $2) AND state <> 'ready'", [exerciseId, checkId]);
        const id = (await db.query<{ id: string }>("INSERT INTO fitness_videos (business_id, exercise_id, check_id) VALUES ($1,$2,$3) RETURNING id", [to.businessId, exerciseId, checkId])).rows[0]!.id;
        queued = true;
        const from = dir;
        queue = queue.then(() => convert(id, from, file)).finally(clear);
        return id;
      } finally {
        if (!queued) await clear();
      }
    },
    async read(id) {
      if (!store) throw new HttpError(404, "not_found");
      const sealed = await store.get(id).catch((err) => {
        throw isMissing(err) ? new HttpError(404, "not_found", "That video isn't there any more.") : err;
      });
      return crypto.openFile(sealed);
    },
    idle: () => queue,
    async close() {
      closing = true;
      child?.kill("SIGKILL");
      await queue;
    },
  };
}

// ---- Upkeep (jobs.ts) --------------------------------------------------------------------------
/** SQL: a form check's video past its 90 days, whether or not the job has run yet. */
export const FORM_VIDEO_OPEN = `v.created_at > now() - interval '${FORM_CHECK_KEEP_DAYS} days'`;

/**
 * Form-check videos past 90 days go (the trainer's words stay), forms whose video never arrived go, ones stuck when the
 * app restarted are marked as not worked, and files of deleted videos leave storage.
 */
export async function tidyVideos(db: Db, store: VideoStore): Promise<{ expired: number; files: number }> {
  const expired = (await db.query(`DELETE FROM fitness_videos v WHERE v.check_id IS NOT NULL AND NOT ${FORM_VIDEO_OPEN}`)).rowCount ?? 0;
  await db.query("DELETE FROM fitness_form_checks WHERE sent_at IS NULL AND created_at < now() - interval '1 day'");
  await db.query("UPDATE fitness_videos SET state = 'failed' WHERE state = 'processing' AND created_at < now() - interval '45 minutes'");
  let files = 0;
  for (const { id } of (await db.query<{ id: string }>("SELECT id FROM video_trash ORDER BY created_at LIMIT 500")).rows) {
    await store.remove(id);
    await db.query("DELETE FROM video_trash WHERE id = $1", [id]);
    files++;
  }
  // Left by a copy of the app that was stopped in the middle.
  for (const name of await readdir(WORK_DIR).catch(() => [] as string[])) {
    const dir = path.join(WORK_DIR, name);
    const s = await stat(dir).catch(() => null);
    if (s && s.mtimeMs < Date.now() - 2 * 60 * 60_000) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { expired, files };
}

/** Changing the data key: stored videos encrypted again with the new one. Returns how many. */
export async function rekeyVideos(db: Db, crypto: FieldCrypto, store: VideoStore): Promise<number> {
  let done = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const v = (await db.query<{ id: string }>("SELECT id FROM fitness_videos WHERE state = 'ready' AND key_id <> $1 AND id > $2 ORDER BY id LIMIT 1", [crypto.keyId, after])).rows[0];
    if (!v) return done;
    after = v.id;
    const old = await store.get(v.id).catch((err) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (!old) {
      // Nothing to encrypt again (an older database put back, say): it must not hold up the key change.
      await db.query("UPDATE fitness_videos SET state = 'failed', size_bytes = 0 WHERE id = $1", [v.id]);
      continue;
    }
    await store.put(v.id, crypto.sealFile(crypto.openFile(old)));
    // Deleted while it was being done: the file goes again.
    if ((await db.query("UPDATE fitness_videos SET key_id = $2 WHERE id = $1", [v.id, crypto.keyId])).rowCount) done++;
    else await store.remove(v.id);
  }
}
