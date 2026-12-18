import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FieldCrypto } from "../src/crypto.js";
import type { Db } from "../src/db.js";
import { jpegSize, publishDuePosts } from "../src/social.js";
import { H, setupApp, signUp } from "./helpers.js";

// A stand-in for Meta's Graph API. Fake keys, fake Pages and fake posts only.
const APP_ID = "1234567890";
const APP_SECRET = "fakesecret123";
const meta = {
  calls: [] as Array<{ method: string; path: string; params: URLSearchParams }>,
  pages: [] as object[],
  failNext: null as null | { path: RegExp; code: number; message: string },
  /** The Facebook person who signs in (app-scoped id); null makes /me fail. */
  userId: "10001" as string | null,
};
let metaServer: Server;
let metaBase = "";
let app: FastifyInstance;
let db: Db;
let crypto: FieldCrypto;
let smtp: SMTPServer;
let smtpPort = 0;
const inbox: Array<{ to: string; raw: string }> = [];

/** The smallest file jpegSize reads as a JPEG of this size (enough for the checks; Meta's stand-in doesn't decode it). */
function fakeJpeg(width: number, height: number): string {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  return `data:image/jpeg;base64,${b.toString("base64")}`;
}

beforeAll(async () => {
  metaServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const params = req.method === "GET" ? url.searchParams : new URLSearchParams(raw);
      meta.calls.push({ method: req.method!, path: url.pathname, params });
      const send = (status: number, json: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const fail = meta.failNext;
      if (fail && fail.path.test(url.pathname)) {
        meta.failNext = null;
        return send(400, { error: { message: fail.message, code: fail.code } });
      }
      if (url.pathname === "/oauth/access_token") {
        if (params.get("client_id") !== APP_ID || params.get("client_secret") !== APP_SECRET) return send(400, { error: { message: "Error validating client secret.", code: 1 } });
        if (params.get("grant_type") === "client_credentials") return send(200, { access_token: "app-token" });
        if (params.get("grant_type") === "fb_exchange_token") return send(200, { access_token: "long-user-token" });
        return send(200, { access_token: "short-user-token" });
      }
      if (url.pathname === "/me/accounts") return send(200, { data: meta.pages });
      if (url.pathname === "/me") return meta.userId ? send(200, { id: meta.userId }) : send(400, { error: { message: "Unsupported get request.", code: 100 } });
      if (!params.get("access_token")?.startsWith("page-token")) return send(400, { error: { message: "Invalid OAuth access token.", code: 190 } });
      if (/^\/page-\d+\/photos$/.test(url.pathname)) return send(200, { id: "photo-1", post_id: "page_post-photo" });
      if (/^\/page-\d+\/feed$/.test(url.pathname)) return send(200, { id: "page_post-text" });
      if (/^\/ig-\d+\/media$/.test(url.pathname)) return send(200, { id: "container-1" });
      if (url.pathname === "/container-1") return send(200, { status_code: "FINISHED" });
      if (/^\/ig-\d+\/media_publish$/.test(url.pathname)) return send(200, { id: "ig-media-1" });
      send(404, { error: { message: "Unknown path", code: 803 } });
    });
  });
  await new Promise<void>((r) => metaServer.listen(0, "127.0.0.1", r));
  metaBase = `http://127.0.0.1:${(metaServer.address() as AddressInfo).port}`;
  ({ app, db, crypto } = await setupApp({ META_API_BASE: metaBase }));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "test" }),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString()));
      stream.on("end", () => {
        inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), raw });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  smtpPort = (smtp.server.address() as AddressInfo).port;
});
afterAll(async () => {
  await db.query("UPDATE platform_settings SET meta_app_id = NULL, meta_app_secret_enc = NULL");
  await new Promise<void>((r) => smtp.close(r));
  await new Promise<void>((r) => metaServer.close(() => r()));
  await app.close();
  await db.end();
});

let n = 0;
async function setup() {
  const owner = await signUp(app);
  const businessId = (await app.inject({ method: "POST", url: "/api/businesses", headers: { ...H, cookie: owner.cookie }, payload: { name: "BCS Wellness", templateId: "massage", timezone: "America/Chicago" } })).json().id as string;
  await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [businessId]);
  const ip = `10.7.0.${++n}`;
  const as = (cookie: string) => (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, remoteAddress: ip, headers: method === "GET" ? { cookie } : { ...H, cookie }, ...(payload ? { payload } : {}) });
  const req = as(owner.cookie);
  const manager = await signUp(app);
  const managerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: manager.cookie } })).json().user.id as string;
  await db.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'manager')", [businessId, managerId]);
  await req("PUT", `/api/businesses/${businessId}/email/settings`, { host: "127.0.0.1", port: smtpPort, secure: false, user: "", password: "", fromName: "BCS Wellness", fromAddress: "info@example.com", contactPhone: "", remindersEnabled: false, reminderHours: 24 });
  const post = async (caption: string) => (await req("POST", `/api/businesses/${businessId}/posts`, { date: "2027-01-05", channels: ["facebook", "instagram"], status: "planned", caption })).json().id as string;
  const list = async () => (await req("GET", `/api/businesses/${businessId}/posts?from=2026-01-01&to=2028-12-31`)).json().posts as Array<{ id: string; status: string; publish: null | { status: string; error: string | null; facebookDone: boolean; instagramDone: boolean; at: string | null } }>;
  return { businessId, req, mgr: as(manager.cookie), owner, post, list, base: `/api/businesses/${businessId}` };
}

/** Connects the business's Page the way the screens do: Connect, Facebook's window, then back to the app. */
async function connect(t: Awaited<ReturnType<typeof setup>>, pages: object[]) {
  meta.pages = pages;
  const start = await t.req("POST", `${t.base}/social/connect`, {});
  expect(start.statusCode).toBe(200);
  const url = new URL(start.json().url);
  expect(url.origin + url.pathname).toBe(`${metaBase}/dialog/oauth`);
  expect(url.searchParams.get("client_id")).toBe(APP_ID);
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/marketing\/social\/return$/);
  expect(url.searchParams.get("scope")).toContain("instagram_content_publish");
  return (await t.req("POST", "/api/social/finish", { state: url.searchParams.get("state"), code: "fake-code" })).json();
}

const page1 = { id: "page-1", name: "BCS Wellness", access_token: "page-token-1", instagram_business_account: { id: "ig-1", username: "bcswellness" } };
const page2 = { id: "page-2", name: "BCS Side Page", access_token: "page-token-2" };
const owners = (to: string) => inbox.filter((m) => m.to === to);

describe("posting straight to Facebook and Instagram (owner, 2026-12-17)", () => {
  it("the platform admin sets the Meta app's keys, checked with Meta; until then it isn't available", async () => {
    const t = await setup();
    await db.query("UPDATE platform_settings SET meta_app_id = NULL, meta_app_secret_enc = NULL");
    expect((await t.req("GET", `${t.base}/social`)).json()).toMatchObject({ ready: false, isOwner: true, account: null });
    expect((await t.req("POST", `${t.base}/social/connect`, {})).json().error).toBe("not_ready");
    // Only the platform admin.
    const nobody = await signUp(app);
    expect((await app.inject({ method: "PUT", url: "/api/platform/social", headers: { ...H, cookie: nobody.cookie }, payload: { appId: APP_ID, appSecret: APP_SECRET } })).statusCode).toBe(403);
    await db.query("UPDATE businesses SET plan_status = 'comped' WHERE id = $1", [t.businessId]);
    const bad = await t.req("PUT", "/api/platform/social", { appId: APP_ID, appSecret: "wrongsecret" });
    expect(bad.json()).toMatchObject({ error: "meta_refused" });
    expect((await t.req("PUT", "/api/platform/social", { appId: APP_ID, appSecret: APP_SECRET })).statusCode).toBe(200);
    expect((await t.req("GET", "/api/platform/social")).json()).toMatchObject({ appId: APP_ID, secretSaved: true, ready: true });
    // The secret is stored encrypted, and never shown.
    const row = (await db.query("SELECT meta_app_secret_enc FROM platform_settings")).rows[0];
    expect(row.meta_app_secret_enc).not.toContain(APP_SECRET);
    expect(JSON.stringify((await t.req("GET", "/api/platform/social")).json())).not.toContain(APP_SECRET);
    expect((await t.req("GET", `${t.base}/social`)).json().ready).toBe(true);
  });

  it("the owner connects their own Page (choosing one of several); managers post but can't connect", async () => {
    const t = await setup();
    expect((await t.mgr("POST", `${t.base}/social/connect`, {})).statusCode).toBe(403);
    expect(await connect(t, [page1, page2])).toEqual({ result: "choose", businessId: t.businessId });
    const choosing = (await t.req("GET", `${t.base}/social`)).json();
    expect(choosing.choosePages).toEqual([
      { id: "page-1", name: "BCS Wellness", instagram: "bcswellness" },
      { id: "page-2", name: "BCS Side Page", instagram: null },
    ]);
    expect(JSON.stringify(choosing)).not.toContain("page-token");
    expect((await t.req("POST", `${t.base}/social/page`, { pageId: "page-9" })).statusCode).toBe(400);
    expect((await t.req("POST", `${t.base}/social/page`, { pageId: "page-1" })).statusCode).toBe(200);
    const s = (await t.mgr("GET", `${t.base}/social`)).json();
    expect(s).toMatchObject({ isOwner: false, account: { pageName: "BCS Wellness", instagram: { username: "bcswellness" }, status: "active" }, choosePages: null });
    // The Page's token is encrypted and the secret proof is sent with each call.
    expect((await db.query("SELECT page_token_enc FROM social_accounts WHERE business_id = $1", [t.businessId])).rows[0].page_token_enc).not.toContain("page-token");
    // A sign-in link can be used once.
    const again = await t.req("POST", "/api/social/finish", { state: "made-up-state", code: "x" });
    expect(again.json()).toEqual({ result: "expired" });
  });

  it("one Page connects straight away; cancelling or no Pages says so", async () => {
    const t = await setup();
    expect((await connect(t, [])).result).toBe("no_pages");
    const start = new URL((await t.req("POST", `${t.base}/social/connect`, {})).json().url);
    expect((await t.req("POST", "/api/social/finish", { state: start.searchParams.get("state"), error: "access_denied" })).json().result).toBe("cancelled");
    expect((await connect(t, [page1])).result).toBe("connected");
    expect((await t.req("GET", `${t.base}/social`)).json().account.pageName).toBe("BCS Wellness");
  });

  it("posts now to Facebook and Instagram with the picture; the planner marks it Posted", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("New year, new you. Book your first massage. #massage #selfcare\nBook online: https://app.example/book/bcs.");
    meta.calls = [];
    const r = await t.mgr("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook", "instagram"], when: "now", image: fakeJpeg(1080, 1080) });
    expect(r.json()).toEqual({ status: "published" });
    const photo = meta.calls.find((c) => c.path === "/page-1/photos")!;
    expect(photo.params.get("caption")).toContain("New year, new you.");
    // The link stays on Facebook; Instagram, which doesn't open links in captions, says "link in bio" (owner, 2026-12-17).
    expect(photo.params.get("caption")).toContain("Book online: https://app.example/book/bcs.");
    expect(meta.calls.find((c) => c.path === "/ig-1/media")!.params.get("caption")).toBe("New year, new you. Book your first massage. #massage #selfcare\nBook online: link in bio.");
    expect(photo.params.get("appsecret_proof")).toMatch(/^[0-9a-f]{64}$/);
    const imageUrl = photo.params.get("url")!;
    expect(imageUrl).toMatch(new RegExp(`/api/social-image/${id}/[A-Za-z0-9_-]+\\.jpg$`));
    expect(meta.calls.find((c) => c.path === "/ig-1/media")!.params.get("image_url")).toBe(imageUrl);
    expect(meta.calls.some((c) => c.path === "/ig-1/media_publish" && c.params.get("creation_id") === "container-1")).toBe(true);
    const p = (await t.list()).find((x) => x.id === id)!;
    expect(p).toMatchObject({ status: "posted", publish: { status: "published", facebookDone: true, instagramDone: true, error: null } });
    // The picture is deleted once posted.
    expect((await app.inject({ method: "GET", url: new URL(imageUrl).pathname })).statusCode).toBe(404);
    // And can't go out twice.
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "now", image: null })).statusCode).toBe(409);
    const audit = (await db.query("SELECT action, outcome, metadata FROM audit_events WHERE business_id = $1 AND action LIKE 'post.publish%' ORDER BY seq", [t.businessId])).rows;
    expect(audit.map((a) => `${a.action}:${a.outcome}`)).toEqual(["post.publish:success", "post.published:success"]);
    expect(JSON.stringify(audit)).not.toContain("New year");
  });

  it("makes the picture the link on Facebook: a link post whose card opens the business's page; Instagram is unchanged (owner, 2026-12-18)", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Give the gift of relaxation.\nGift certificates: https://app.example/gift/bcs");
    meta.calls = [];
    const fbCard = { url: "https://app.example/gift/bcs", title: "Give the gift of relaxation", image: fakeJpeg(1200, 630) };
    const r = await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook", "instagram"], when: "now", image: fakeJpeg(1080, 1080), fbCard });
    expect(r.json()).toEqual({ status: "published" });
    // Facebook gets a link post (no photo post); Instagram still gets the square picture.
    expect(meta.calls.some((c) => c.path === "/page-1/photos")).toBe(false);
    const feed = meta.calls.find((c) => c.path === "/page-1/feed")!;
    expect(feed.params.get("message")).toContain("Give the gift of relaxation.");
    const cardUrl = new URL(feed.params.get("link")!);
    expect(cardUrl.pathname).toMatch(/^\/api\/social-link\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{20,64}$/);
    expect(meta.calls.find((c) => c.path === "/ig-1/media")!.params.get("image_url")).toMatch(/\/api\/social-image\//);
    // Facebook's reader gets the title and the wide picture; people are sent on to the gift page.
    const crawl = await app.inject({ method: "GET", url: cardUrl.pathname, headers: { "user-agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)" } });
    expect(crawl.statusCode).toBe(200);
    expect(crawl.headers["content-type"]).toContain("text/html");
    expect(crawl.body).toContain('<meta property="og:title" content="Give the gift of relaxation">');
    expect(crawl.body).toContain(`${cardUrl.pathname}/image.jpg`);
    expect(crawl.body).toContain('content="0; url=https://app.example/gift/bcs"');
    const person = await app.inject({ method: "GET", url: cardUrl.pathname, headers: { "user-agent": "Mozilla/5.0 (iPhone)" } });
    expect(person.statusCode).toBe(302);
    expect(person.headers.location).toBe("https://app.example/gift/bcs");
    const img = await app.inject({ method: "GET", url: `${cardUrl.pathname}/image.jpg` });
    expect(img.statusCode).toBe(200);
    expect(jpegSize(img.rawPayload)).toEqual({ width: 1200, height: 630 });
    // The card stays after posting (the Facebook post keeps pointing to it); a wrong secret finds nothing.
    expect((await app.inject({ method: "GET", url: cardUrl.pathname.replace(/\/[^/]+$/, "/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") })).statusCode).toBe(404);
    const stored = (await db.query("SELECT target_enc, title_enc FROM social_link_cards WHERE business_id = $1", [t.businessId])).rows[0];
    expect(stored.target_enc).not.toContain("app.example");
    expect(stored.title_enc).not.toContain("gift");
    const audit = (await db.query("SELECT metadata FROM audit_events WHERE business_id = $1 AND action = 'post.publish'", [t.businessId])).rows[0];
    expect(audit.metadata).toMatchObject({ linkCard: true });
    // Only http(s) links, and only for Facebook.
    const id2 = await t.post("Another one");
    expect((await t.req("POST", `${t.base}/posts/${id2}/publish`, { to: ["facebook"], when: "now", image: fakeJpeg(1080, 1080), fbCard: { ...fbCard, url: "javascript:alert(1)" } })).statusCode).toBe(400);
    meta.calls = [];
    expect((await t.req("POST", `${t.base}/posts/${id2}/publish`, { to: ["instagram"], when: "now", image: fakeJpeg(1080, 1080), fbCard })).json()).toEqual({ status: "published" });
    expect(meta.calls.some((c) => c.path === "/page-1/feed")).toBe(false);
  });

  it("checks: Instagram needs a square picture and 30 hashtags at most; Facebook can post words alone", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Open spots this Thursday.");
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["instagram"], when: "now", image: null })).json().message).toMatch(/Instagram posts need a picture/);
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["instagram"], when: "now", image: fakeJpeg(1275, 1650) })).json().message).toMatch(/Instagram needs a square picture/);
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "now", image: "data:image/png;base64,AAAA" })).json().message).toMatch(/couldn't be read/);
    const tags = await t.post(Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" "));
    expect((await t.req("POST", `${t.base}/posts/${tags}/publish`, { to: ["instagram"], when: "now", image: fakeJpeg(1080, 1080) })).json().message).toMatch(/30 hashtags/);
    meta.calls = [];
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "now", image: null })).json()).toEqual({ status: "published" });
    expect(meta.calls.find((c) => c.path === "/page-1/feed")!.params.get("message")).toBe("Open spots this Thursday.");
    expect(jpegSize(Buffer.from(fakeJpeg(1080, 1350).split(",")[1]!, "base64"))).toEqual({ width: 1080, height: 1350 });
  });

  it("schedules a post: the picture waits behind a secret link, then the background job posts it on time", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Weekend special: 20% off.");
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "2020-01-01T09:00", image: null })).json().message).toMatch(/at least a minute from now/);
    const when = new Date(Date.now() + 3 * 86400_000).toLocaleString("sv-SE", { timeZone: "America/Chicago" }).slice(0, 16).replace(" ", "T");
    const r = (await t.mgr("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook", "instagram"], when, image: fakeJpeg(1080, 1080) })).json();
    expect(r.status).toBe("scheduled");
    let p = (await t.list()).find((x) => x.id === id)!;
    expect(p).toMatchObject({ status: "planned", publish: { status: "scheduled" } });
    // The picture's link works with its secret only, and holds the picture encrypted.
    const img = (await db.query("SELECT token_enc, jpeg_enc FROM social_post_images WHERE post_id = $1", [id])).rows[0];
    const token = crypto.decrypt(img.token_enc);
    const ok = await app.inject({ method: "GET", url: `/api/social-image/${id}/${token}.jpg` });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toBe("image/jpeg");
    expect((await app.inject({ method: "GET", url: `/api/social-image/${id}/${"x".repeat(32)}.jpg` })).statusCode).toBe(404);
    // Not due yet: nothing goes out.
    meta.calls = [];
    await publishDuePosts(db, crypto, { metaApiBase: metaBase, waitMs: 1 });
    expect(meta.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    await db.query("UPDATE marketing_posts SET publish_at = now() - interval '1 minute' WHERE id = $1", [id]);
    expect(await publishDuePosts(db, crypto, { metaApiBase: metaBase, waitMs: 1 })).toMatchObject({ published: 1 });
    p = (await t.list()).find((x) => x.id === id)!;
    expect(p).toMatchObject({ status: "posted", publish: { status: "published", facebookDone: true, instagramDone: true } });
    // Stopping a scheduled post: cancel puts it back to plain planned.
    const other = await t.post("Holiday gift cards.");
    await t.req("POST", `${t.base}/posts/${other}/publish`, { to: ["facebook"], when, image: null });
    expect((await t.req("POST", `${t.base}/posts/${other}/publish/cancel`, {})).statusCode).toBe(200);
    expect((await t.list()).find((x) => x.id === other)!.publish).toBeNull();
  });

  it("a failure shows the reason and emails the owner; Try again posts only where it's missing", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Book now.");
    const when = new Date(Date.now() + 86400_000).toLocaleString("sv-SE", { timeZone: "America/Chicago" }).slice(0, 16).replace(" ", "T");
    await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook", "instagram"], when, image: fakeJpeg(1080, 1080) });
    await db.query("UPDATE marketing_posts SET publish_at = now() WHERE id = $1", [id]);
    meta.failNext = { path: /media_publish$/, code: 9007, message: "Media is not ready to be published." };
    await publishDuePosts(db, crypto, { metaApiBase: metaBase, publicUrl: "https://app.example.com", waitMs: 1 });
    const p = (await t.list()).find((x) => x.id === id)!;
    expect(p).toMatchObject({ status: "planned", publish: { status: "failed", facebookDone: true, instagramDone: false, error: "Facebook said: Media is not ready to be published." } });
    const ownerMail = owners(t.owner.email);
    expect(ownerMail).toHaveLength(1);
    expect(ownerMail[0]!.raw).toContain("a post didn't go out");
    expect(ownerMail[0]!.raw).toContain("It did go out on Facebook");
    expect(ownerMail[0]!.raw).not.toContain("Book now");
    meta.calls = [];
    expect((await t.mgr("POST", `${t.base}/posts/${id}/publish/retry`, {})).json()).toEqual({ status: "published" });
    expect(meta.calls.some((c) => c.path.endsWith("/photos"))).toBe(false);
    expect(meta.calls.some((c) => c.path === "/ig-1/media_publish")).toBe(true);
    // Retrying by a manager: the manager sees the result; the owner was already told of the failure.
    expect((await t.list()).find((x) => x.id === id)!).toMatchObject({ status: "posted", publish: { status: "published" } });
  });

  it("an expired sign-in asks the owner to sign in again; a post stuck mid-way is never sent twice", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Tip Tuesday.");
    meta.failNext = { path: /feed$/, code: 190, message: "Error validating access token: The session has been invalidated." };
    const r = (await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "now", image: null })).json();
    expect(r).toMatchObject({ status: "failed" });
    expect((await t.req("GET", `${t.base}/social`)).json().account.status).toBe("needs_login");
    expect((await t.req("POST", `${t.base}/posts/${id}/publish/retry`, {})).json()).toMatchObject({ status: "failed", error: expect.stringMatching(/sign in again/) });
    // Signing in again fixes it.
    await connect(t, [page1]);
    expect((await t.req("POST", `${t.base}/posts/${id}/publish/retry`, {})).json()).toEqual({ status: "published" });

    const stuck = await t.post("Stuck one.");
    await db.query("UPDATE marketing_posts SET publish_status = 'publishing', publish_to = '{facebook}', publish_started_at = now() - interval '20 minutes' WHERE id = $1", [stuck]);
    meta.calls = [];
    await publishDuePosts(db, crypto, { metaApiBase: metaBase, waitMs: 1 });
    expect(meta.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect((await t.list()).find((x) => x.id === stuck)!.publish).toMatchObject({ status: "failed", error: expect.stringMatching(/couldn't tell whether this went out/) });
  });

  it("disconnecting stops scheduled posts; only the owner disconnects; strangers see nothing", async () => {
    const t = await setup();
    await connect(t, [page1]);
    const id = await t.post("Later.");
    const when = new Date(Date.now() + 86400_000).toLocaleString("sv-SE", { timeZone: "America/Chicago" }).slice(0, 16).replace(" ", "T");
    await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when, image: null });
    const stranger = await signUp(app);
    expect([403, 404]).toContain((await app.inject({ method: "GET", url: `${t.base}/social`, headers: { cookie: stranger.cookie } })).statusCode);
    expect([403, 404]).toContain((await app.inject({ method: "POST", url: `${t.base}/posts/${id}/publish`, headers: { ...H, cookie: stranger.cookie }, payload: { to: ["facebook"], when: "now" } })).statusCode);
    expect((await t.mgr("DELETE", `${t.base}/social`)).statusCode).toBe(403);
    expect((await t.req("DELETE", `${t.base}/social`)).json()).toEqual({ ok: true, stopped: 1 });
    expect((await t.req("GET", `${t.base}/social`)).json().account).toBeNull();
    expect((await t.list()).find((x) => x.id === id)!.publish).toMatchObject({ status: "failed", error: expect.stringMatching(/disconnected/) });
    expect((await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when: "now", image: null })).json().error).toBe("not_connected");
  });
});

/** Meta's signed_request for this person: base64url(HMAC-SHA256 of the payload text).base64url(payload). */
function signedRequest(userId: string, secret = APP_SECRET, algorithm = "HMAC-SHA256"): string {
  const payload = Buffer.from(JSON.stringify({ algorithm, issued_at: Math.floor(Date.now() / 1000), user_id: userId })).toString("base64url");
  return `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
}
const deletionRequest = (sr: string) =>
  app.inject({ method: "POST", url: "/api/webhooks/meta/data-deletion", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: `signed_request=${encodeURIComponent(sr)}` });
const status = async (code: string) => (await app.inject({ method: "GET", url: `/api/social/data-deletion?code=${encodeURIComponent(code)}` })).json();

describe("Meta's data deletion requests (owner, 2026-12-17)", () => {
  const keys = () => db.query("UPDATE platform_settings SET meta_app_id = $1, meta_app_secret_enc = $2", [APP_ID, crypto.encrypt(APP_SECRET)]);

  it("connecting keeps who signed in on Facebook, encrypted with a lookup hash; without it, connecting still works", async () => {
    await keys();
    const t = await setup();
    meta.userId = "20001";
    expect(await connect(t, [page1])).toMatchObject({ result: "connected" });
    const row = (await db.query("SELECT fb_user_enc, fb_user_lookup FROM social_accounts WHERE business_id = $1", [t.businessId])).rows[0];
    expect(row.fb_user_enc).not.toContain("20001");
    expect(crypto.decrypt(row.fb_user_enc)).toBe("20001");
    expect(row.fb_user_lookup).toBe(crypto.lookup("20001"));
    const u = await setup();
    meta.userId = null;
    expect(await connect(u, [page1])).toMatchObject({ result: "connected" });
    expect((await db.query("SELECT fb_user_enc FROM social_accounts WHERE business_id = $1", [u.businessId])).rows[0].fb_user_enc).toBeNull();
    meta.userId = "10001";
  });

  it("a signed request deletes that person's connections (stopping scheduled posts), returns a code and a status page; others stay", async () => {
    await keys();
    const t = await setup();
    meta.userId = "30001";
    await connect(t, [page1]);
    const id = await t.post("Later.");
    const when = new Date(Date.now() + 86400_000).toLocaleString("sv-SE", { timeZone: "America/Chicago" }).slice(0, 16).replace(" ", "T");
    await t.req("POST", `${t.base}/posts/${id}/publish`, { to: ["facebook"], when, image: null });
    const other = await setup();
    meta.userId = "30002";
    await connect(other, [page1]);
    meta.userId = "10001";

    const res = await deletionRequest(signedRequest("30001"));
    expect(res.statusCode).toBe(200);
    const { url, confirmation_code: code } = res.json() as { url: string; confirmation_code: string };
    expect(code).toMatch(/^[0-9A-F]{20}$/);
    expect(url).toMatch(new RegExp(`/data-deletion\\?code=${code}$`));
    expect((await t.req("GET", `${t.base}/social`)).json().account).toBeNull();
    expect((await t.list()).find((x) => x.id === id)!.publish).toMatchObject({ status: "failed", error: expect.stringMatching(/disconnected/) });
    expect((await other.req("GET", `${other.base}/social`)).json().account).not.toBeNull();
    // The post itself stays in the planner (the business's own).
    expect((await t.list()).some((x) => x.id === id)).toBe(true);

    expect(await status(code)).toMatchObject({ found: true, removed: 1, completedAt: expect.any(String) });
    expect(await status(code.toLowerCase())).toMatchObject({ found: true });
    // Only the code's hash is kept, never the Facebook id or the business.
    const kept = (await db.query("SELECT * FROM social_deletion_requests WHERE code_hash = encode(sha256($1::bytea), 'hex')", [code])).rows[0];
    expect(Object.keys(kept).sort()).toEqual(["code_hash", "completed_at", "removed", "requested_at"]);
    const audit = (await db.query("SELECT outcome, metadata::text AS m FROM audit_events WHERE action = 'social.data_deletion' AND business_id = $1", [t.businessId])).rows;
    expect(audit).toEqual([{ outcome: "success", m: expect.stringContaining('"stopped": 1') }]);
    expect(audit[0].m).not.toContain("30001");
  });

  it("refuses a request that isn't signed with the app secret or uses another algorithm; an unknown person gets a code with nothing removed", async () => {
    await keys();
    const t = await setup();
    meta.userId = "40001";
    await connect(t, [page1]);
    meta.userId = "10001";
    expect((await deletionRequest(signedRequest("40001", "not-the-secret"))).statusCode).toBe(400);
    expect((await deletionRequest(signedRequest("40001", APP_SECRET, "HMAC-MD5"))).statusCode).toBe(400);
    expect((await deletionRequest("garbage")).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/webhooks/meta/data-deletion", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: "" })).statusCode).toBe(400);
    expect((await t.req("GET", `${t.base}/social`)).json().account).not.toBeNull();

    const res = await deletionRequest(signedRequest("49999"));
    expect(res.statusCode).toBe(200);
    expect(await status(res.json().confirmation_code)).toMatchObject({ found: true, removed: 0 });
    expect(await status("0000000000000000000A")).toEqual({ found: false });
    expect(await status("not a code")).toEqual({ found: false });
  });
});
