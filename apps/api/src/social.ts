import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { instagramCaption } from "@sas/core";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";
import { takeLease } from "./jobs.js";

/**
 * Posting straight to Facebook and Instagram (owner, 2026-12-17). No SAS Business has one Meta app (its keys
 * set by the platform admin); each business's owner signs in with Facebook and picks their own Page, and the
 * Instagram Business or Creator account linked to it. Posts hold business marketing only, never client details:
 * Meta has no BAA with us. Tokens, ids and names are encrypted.
 */

export const GRAPH_VERSION = "v23.0";
export const SOCIAL_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management", "instagram_basic", "instagram_content_publish"];
export const SOCIAL_NETWORKS = ["facebook", "instagram"] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export interface SocialDeps {
  /** Tests only: a fake Meta (graph calls at its root, the sign-in window at /dialog/oauth). */
  metaApiBase?: string;
  publicUrl?: string;
  fetchFn?: typeof fetch;
  /** Waits between checks on Instagram's picture (shorter in tests). */
  waitMs?: number;
}

export const graphBase = (d: SocialDeps) => d.metaApiBase?.replace(/\/$/, "") ?? `https://graph.facebook.com/${GRAPH_VERSION}`;
export const dialogUrl = (d: SocialDeps) => (d.metaApiBase ? `${d.metaApiBase.replace(/\/$/, "")}/dialog/oauth` : `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);

export class SocialError extends Error {
  constructor(
    message: string,
    /** Meta's error code: 190 (and 102) mean the sign-in no longer works. */
    readonly code?: number,
  ) {
    super(message);
  }
  get needsLogin(): boolean {
    return this.code === 190 || this.code === 102;
  }
}

export interface MetaSettings {
  appId: string;
  appSecret: string | null;
  ready: boolean;
}

export async function metaSettings(db: Pick<Db, "query">, crypto: FieldCrypto): Promise<MetaSettings> {
  const r = (await db.query("SELECT meta_app_id, meta_app_secret_enc FROM platform_settings")).rows[0] ?? {};
  const appSecret = r.meta_app_secret_enc ? crypto.decrypt(r.meta_app_secret_enc) : null;
  return { appId: r.meta_app_id ?? "", appSecret, ready: !!(r.meta_app_id && appSecret) };
}

/** One call to Meta's Graph API. Meta's own error message is kept (it says what to fix); never a token. */
export async function graph<T = Record<string, unknown>>(
  d: SocialDeps,
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Record<string, string>,
  appSecret?: string | null,
): Promise<T> {
  const p = { ...params };
  // Proves the call comes from our server (Meta's "app secret proof").
  if (p.access_token && appSecret) p.appsecret_proof = createHmac("sha256", appSecret).update(p.access_token).digest("hex");
  const qs = new URLSearchParams(p).toString();
  const url = `${graphBase(d)}${path}`;
  const call = () =>
    (d.fetchFn ?? fetch)(method === "GET" ? `${url}?${qs}` : url, {
      method,
      headers: method === "GET" ? {} : { "content-type": "application/x-www-form-urlencoded" },
      body: method === "GET" ? undefined : qs,
      signal: AbortSignal.timeout(30_000),
    });
  let res: Response;
  try {
    // A read is tried twice (a dropped connection); a post isn't, so nothing goes out twice.
    res = await call().catch((err) => (method === "GET" ? call() : Promise.reject(err)));
  } catch {
    throw new SocialError("Facebook couldn't be reached. Please try again in a few minutes.");
  }
  const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number; error_user_msg?: string } } & T;
  if (!res.ok || data.error) {
    const e = data.error ?? {};
    const said = (e.error_user_msg || e.message || `error ${res.status}`).replace(/\s+/g, " ").slice(0, 300);
    throw new SocialError(`Facebook said: ${said}`, e.code);
  }
  return data;
}

// ---- Connecting ----------------------------------------------------------------------------------

export interface PageChoice {
  id: string;
  name: string;
  token: string;
  instagram: { id: string; username: string } | null;
  /** The Facebook person who signed in (app-scoped id), for Meta's data deletion requests. */
  fbUserId?: string | null;
}

/** After Facebook's sign-in: a long-lived sign-in, then the Pages this person manages (each with its own token). */
export async function pagesFromCode(d: SocialDeps, s: MetaSettings, code: string, redirectUri: string): Promise<PageChoice[]> {
  const short = await graph<{ access_token: string }>(d, "GET", "/oauth/access_token", { client_id: s.appId, client_secret: s.appSecret!, redirect_uri: redirectUri, code });
  const long = await graph<{ access_token: string }>(d, "GET", "/oauth/access_token", {
    grant_type: "fb_exchange_token",
    client_id: s.appId,
    client_secret: s.appSecret!,
    fb_exchange_token: short.access_token,
  });
  const pages = await graph<{ data?: Array<{ id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } }> }>(
    d,
    "GET",
    "/me/accounts",
    { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", access_token: long.access_token },
    s.appSecret,
  );
  // Who signed in, so a later deletion request from Meta finds this connection. Not having it never stops a connection.
  const me = await graph<{ id?: string }>(d, "GET", "/me", { fields: "id", access_token: long.access_token }, s.appSecret).catch(() => ({ id: undefined }));
  const fbUserId = typeof me.id === "string" && me.id ? me.id : null;
  return (pages.data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    token: p.access_token,
    instagram: p.instagram_business_account ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username ?? "" } : null,
    fbUserId,
  }));
}

export async function saveAccount(db: Db, crypto: FieldCrypto, businessId: string, userId: string, p: PageChoice): Promise<void> {
  await db.query(
    `INSERT INTO social_accounts (business_id, page_id_enc, page_name_enc, page_token_enc, ig_user_id_enc, ig_username_enc, status, connected_by, connected_at, fb_user_enc, fb_user_lookup)
     VALUES ($1,$2,$3,$4,$5,$6,'active',$7,now(),$8,$9)
     ON CONFLICT (business_id) DO UPDATE SET page_id_enc = EXCLUDED.page_id_enc, page_name_enc = EXCLUDED.page_name_enc, page_token_enc = EXCLUDED.page_token_enc,
       ig_user_id_enc = EXCLUDED.ig_user_id_enc, ig_username_enc = EXCLUDED.ig_username_enc, status = 'active', connected_by = EXCLUDED.connected_by, connected_at = now(),
       fb_user_enc = EXCLUDED.fb_user_enc, fb_user_lookup = EXCLUDED.fb_user_lookup`,
    [
      businessId,
      crypto.encrypt(p.id),
      crypto.encrypt(p.name),
      crypto.encrypt(p.token),
      p.instagram ? crypto.encrypt(p.instagram.id) : null,
      p.instagram ? crypto.encrypt(p.instagram.username) : null,
      userId,
      p.fbUserId ? crypto.encrypt(p.fbUserId) : null,
      p.fbUserId ? crypto.lookup(p.fbUserId) : null,
    ],
  );
}

export interface SocialAccount {
  pageId: string;
  pageName: string;
  token: string;
  igUserId: string | null;
  igUsername: string | null;
  status: "active" | "needs_login";
  connectedAt: Date;
}

export async function socialAccount(db: Pick<Db, "query">, crypto: FieldCrypto, businessId: string): Promise<SocialAccount | null> {
  const r = (await db.query("SELECT * FROM social_accounts WHERE business_id = $1", [businessId])).rows[0];
  if (!r) return null;
  return {
    pageId: crypto.decrypt(r.page_id_enc),
    pageName: crypto.decrypt(r.page_name_enc),
    token: crypto.decrypt(r.page_token_enc),
    igUserId: r.ig_user_id_enc ? crypto.decrypt(r.ig_user_id_enc) : null,
    igUsername: r.ig_username_enc ? crypto.decrypt(r.ig_username_enc) : null,
    status: r.status,
    connectedAt: r.connected_at,
  };
}

// ---- Pictures --------------------------------------------------------------------------------------

/** Width and height of a JPEG (from its frame header), or null if it isn't one. */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    // Start-of-frame markers (not DHT C4, JPG C8 or DAC CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

export const SOCIAL_IMAGE_MAX_BYTES = 8 * 1024 * 1024; // Instagram's limit

/** Instagram takes pictures from 4:5 (tall) to 1.91:1 (wide). */
export const instagramShapeOk = (s: { width: number; height: number }) => s.width / s.height >= 0.8 - 0.005 && s.width / s.height <= 1.91 + 0.005;

/** Keeps the post's picture until it's posted; Meta fetches it from a link with a secret only Meta is given. */
export async function saveImage(db: Pick<Db, "query">, crypto: FieldCrypto, postId: string, jpeg: Buffer, origin: string): Promise<void> {
  const token = randomBytes(24).toString("base64url");
  await db.query(
    `INSERT INTO social_post_images (post_id, token_enc, origin, jpeg_enc) VALUES ($1,$2,$3,$4)
     ON CONFLICT (post_id) DO UPDATE SET token_enc = EXCLUDED.token_enc, origin = EXCLUDED.origin, jpeg_enc = EXCLUDED.jpeg_enc, created_at = now()`,
    [postId, crypto.encrypt(token), origin.replace(/\/$/, ""), crypto.sealFile(jpeg)],
  );
}

/** The picture for Meta's fetch, if the post id and secret match. */
export async function imageFor(db: Pick<Db, "query">, crypto: FieldCrypto, postId: string, token: string): Promise<Buffer | null> {
  const r = (await db.query("SELECT token_enc, jpeg_enc FROM social_post_images WHERE post_id = $1", [postId])).rows[0];
  if (!r) return null;
  const want = Buffer.from(crypto.decrypt(r.token_enc));
  const got = Buffer.from(token);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return crypto.openFile(r.jpeg_enc);
}

// ---- Facebook link cards (owner, 2026-12-18) ----------------------------------------------------------

/** Where a link card lives: Facebook reads the picture and title there; people are sent on to the business's page. */
export const linkCardUrl = (origin: string, id: string, token: string) => `${origin.replace(/\/$/, "")}/api/social-link/${id}/${token}`;

/** Keeps a link card for a post: the page it opens, its title and the wide picture. */
export async function saveLinkCard(db: Pick<Db, "query">, crypto: FieldCrypto, businessId: string, c: { url: string; title: string; jpeg: Buffer; origin: string }): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  return (
    await db.query<{ id: string }>(
      "INSERT INTO social_link_cards (business_id, token_enc, target_enc, title_enc, origin, jpeg_enc) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [businessId, crypto.encrypt(token), crypto.encrypt(c.url), crypto.encrypt(c.title), c.origin.replace(/\/$/, ""), crypto.sealFile(c.jpeg)],
    )
  ).rows[0]!.id;
}

/** A link card, if the id and secret match. */
export async function linkCard(db: Pick<Db, "query">, crypto: FieldCrypto, id: string, token: string): Promise<{ url: string; title: string; origin: string; jpeg: () => Buffer } | null> {
  const r = (await db.query("SELECT token_enc, target_enc, title_enc, origin, jpeg_enc FROM social_link_cards WHERE id = $1", [id])).rows[0];
  if (!r) return null;
  const want = Buffer.from(crypto.decrypt(r.token_enc));
  const got = Buffer.from(token);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { url: crypto.decrypt(r.target_enc), title: crypto.decrypt(r.title_enc), origin: r.origin, jpeg: () => crypto.openFile(r.jpeg_enc) };
}

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** The card's page for Facebook: the title and wide picture, and a link on to the business's page. */
export function linkCardHtml(c: { url: string; title: string }, self: string): string {
  const host = (() => {
    try {
      return new URL(c.url).host;
    } catch {
      return "";
    }
  })();
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(c.title)}</title>
<meta name="robots" content="noindex">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(c.title)}">
<meta property="og:description" content="${esc(host)}">
<meta property="og:url" content="${esc(self)}">
<meta property="og:image" content="${esc(self)}/image.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta http-equiv="refresh" content="0; url=${esc(c.url)}">
</head><body><p><a href="${esc(c.url)}">${esc(c.title)}</a></p></body></html>`;
}

/** Facebook's page reader (which needs the card's page itself; everyone else goes straight on). */
export const isMetaCrawler = (ua: string | undefined) => /facebookexternalhit|facebot|meta-externalagent|meta-externalfetcher/i.test(ua ?? "");

// ---- Posting ---------------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PublishResult {
  status: "published" | "failed";
  error?: string;
}

/**
 * Posts one planner post that was claimed (publish_status 'publishing') to its networks, skipping any it
 * already reached (so Try again never posts twice). Marks it Posted, or Failed with the reason, and on a
 * failure emails the owners (unless the person who pressed Post now is the only one to tell).
 */
export async function publishClaimed(db: Db, crypto: FieldCrypto, d: SocialDeps, postId: string, opts: { notifyOwners: boolean }): Promise<PublishResult> {
  const p = (await db.query("SELECT * FROM marketing_posts WHERE id = $1 AND publish_status = 'publishing'", [postId])).rows[0];
  if (!p) return { status: "failed", error: "This post was changed or removed." };
  const businessId = p.business_id as string;
  const to = p.publish_to as SocialNetwork[];
  let fbId = (p.fb_post_id as string | null) ?? null;
  let igId = (p.ig_media_id as string | null) ?? null;
  let appUrl = d.publicUrl;
  try {
    const acct = await socialAccount(db, crypto, businessId);
    if (!acct) throw new SocialError("Facebook isn't connected any more. The owner can connect it in Marketing, Facebook and Instagram.");
    if (acct.status === "needs_login") throw new SocialError("Facebook asked to sign in again. The owner can do that in Marketing, Facebook and Instagram.", 190);
    const s = await metaSettings(db, crypto);
    const caption = crypto.decrypt(p.caption_enc);
    const img = (await db.query("SELECT token_enc, origin FROM social_post_images WHERE post_id = $1", [postId])).rows[0];
    appUrl ??= img?.origin;
    const imageUrl = img ? `${img.origin}/api/social-image/${postId}/${crypto.decrypt(img.token_enc)}.jpg` : null;
    if (to.includes("facebook") && !fbId) {
      // "Make the picture the link on Facebook": a link post, whose card (the design, wide) opens the business's page.
      const card = p.fb_card_id ? (await db.query("SELECT id, token_enc, origin FROM social_link_cards WHERE id = $1", [p.fb_card_id])).rows[0] : null;
      const r = card
        ? await graph<{ id: string; post_id?: string }>(d, "POST", `/${acct.pageId}/feed`, { message: caption, link: linkCardUrl(card.origin, card.id, crypto.decrypt(card.token_enc)), access_token: acct.token }, s.appSecret)
        : imageUrl
        ? await graph<{ id: string; post_id?: string }>(d, "POST", `/${acct.pageId}/photos`, { url: imageUrl, caption, published: "true", access_token: acct.token }, s.appSecret)
        : await graph<{ id: string; post_id?: string }>(d, "POST", `/${acct.pageId}/feed`, { message: caption, access_token: acct.token }, s.appSecret);
      fbId = r.post_id || r.id;
      await db.query("UPDATE marketing_posts SET fb_post_id = $2 WHERE id = $1", [postId, fbId]);
    }
    if (to.includes("instagram") && !igId) {
      if (!acct.igUserId) throw new SocialError("No Instagram account is linked to your Facebook Page. Link a Business or Creator account to the Page, then connect again.");
      if (!imageUrl) throw new SocialError("Instagram posts need a picture. Choose a social post design.");
      // Instagram doesn't open links in captions: each web address becomes "link in bio" (owner, 2026-12-17).
      const container = await graph<{ id: string }>(d, "POST", `/${acct.igUserId}/media`, { image_url: imageUrl, caption: instagramCaption(caption), access_token: acct.token }, s.appSecret);
      // Instagram fetches the picture first; wait until it's ready (a few seconds at most).
      for (let i = 0; i < 10; i++) {
        const st = await graph<{ status_code?: string }>(d, "GET", `/${container.id}`, { fields: "status_code", access_token: acct.token }, s.appSecret);
        if (st.status_code === "FINISHED" || !st.status_code) break;
        if (st.status_code === "ERROR" || st.status_code === "EXPIRED") throw new SocialError("Instagram couldn't use the picture. Try again, or choose another design.");
        await sleep(d.waitMs ?? 2000);
      }
      igId = (await graph<{ id: string }>(d, "POST", `/${acct.igUserId}/media_publish`, { creation_id: container.id, access_token: acct.token }, s.appSecret)).id;
      await db.query("UPDATE marketing_posts SET ig_media_id = $2 WHERE id = $1", [postId, igId]);
    }
    await db.query(
      "UPDATE marketing_posts SET publish_status = 'published', published_at = now(), status = 'posted', publish_error_enc = NULL, updated_at = now() WHERE id = $1 AND publish_status = 'publishing'",
      [postId],
    );
    await db.query("DELETE FROM social_post_images WHERE post_id = $1", [postId]);
    await recordAudit(db, { action: "post.published", outcome: "success", businessId, resourceType: "post", resourceId: postId, metadata: { facebook: !!fbId, instagram: !!igId } });
    return { status: "published" };
  } catch (err) {
    const message = err instanceof SocialError ? err.message : "Something went wrong while posting. Please try again.";
    if (err instanceof SocialError && err.needsLogin) await db.query("UPDATE social_accounts SET status = 'needs_login' WHERE business_id = $1", [businessId]);
    await failPost(db, crypto, businessId, postId, message, { ...opts, appUrl, posted: { facebook: !!fbId, instagram: !!igId } });
    return { status: "failed", error: message };
  }
}

async function failPost(db: Db, crypto: FieldCrypto, businessId: string, postId: string, message: string, o: { notifyOwners: boolean; posted: Record<SocialNetwork, boolean>; appUrl?: string }) {
  await db.query("UPDATE marketing_posts SET publish_status = 'failed', publish_error_enc = $2, updated_at = now() WHERE id = $1", [postId, crypto.encrypt(message)]);
  await recordAudit(db, { action: "post.published", outcome: "failure", businessId, resourceType: "post", resourceId: postId, metadata: o.posted });
  if (o.notifyOwners && o.appUrl) await emailOwners(db, crypto, businessId, message, o.posted, o.appUrl).catch(() => {});
}

export function socialFailedEmail(v: { business: string; reason: string; posted: Record<SocialNetwork, boolean>; link: string }) {
  const done = SOCIAL_NETWORKS.filter((n) => v.posted[n]).map((n) => (n === "facebook" ? "Facebook" : "Instagram"));
  const subject = `${v.business}: a post didn't go out`;
  const lines = [
    "A post you scheduled in the post planner couldn't be posted.",
    done.length ? `It did go out on ${done.join(" and ")}; Try again only posts where it's missing.` : "",
    `Reason: ${v.reason}`,
    `See it and try again: ${v.link}`,
  ].filter(Boolean);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return {
    subject,
    text: `${lines.join("\n\n")}\n\nSAS Business`,
    html: `${lines.slice(0, -1).map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${esc(v.link)}">See it and try again</a></p><p>SAS Business</p>`,
  };
}

async function emailOwners(db: Db, crypto: FieldCrypto, businessId: string, reason: string, posted: Record<SocialNetwork, boolean>, appUrl: string) {
  const mail = await mailSettings(db, crypto, businessId);
  if (!mail) return;
  const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
  const msg = socialFailedEmail({ business: b.display_name || b.name, reason, posted, link: `${appUrl.replace(/\/$/, "")}/marketing/planner` });
  const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
  for (const o of owners) await sendMail(mail, crypto.decrypt(o.email_enc), msg.subject, msg.text, msg.html).catch(() => {});
}

/**
 * Background: posts that are due. A post left "posting" for 15 minutes (the app stopped mid-post) is marked
 * Failed rather than sent again, so nothing is ever posted twice; Try again then posts only where it's missing.
 */
export async function publishDuePosts(db: Db, crypto: FieldCrypto, d: SocialDeps, limit = 10): Promise<{ published: number; failed: number }> {
  const holder = `social:${randomBytes(6).toString("hex")}`;
  if (!(await takeLease(db, holder, 600, "social-poster"))) return { published: 0, failed: 0 };
  let published = 0;
  let failed = 0;
  try {
    const stuck = (
      await db.query<{ id: string; business_id: string; fb: boolean; ig: boolean }>(
        `SELECT id, business_id, fb_post_id IS NOT NULL AS fb, ig_media_id IS NOT NULL AS ig FROM marketing_posts
          WHERE publish_status = 'publishing' AND publish_started_at < now() - interval '15 minutes'`,
      )
    ).rows;
    for (const s of stuck) {
      await failPost(db, crypto, s.business_id, s.id, "We couldn't tell whether this went out. Check your Page and Instagram, then try again if it isn't there.", {
        notifyOwners: true,
        appUrl: d.publicUrl,
        posted: { facebook: s.fb, instagram: s.ig },
      });
      failed++;
    }
    const due = (
      await db.query<{ id: string }>(
        `UPDATE marketing_posts SET publish_status = 'publishing', publish_started_at = now()
          WHERE id IN (SELECT id FROM marketing_posts WHERE publish_status = 'scheduled' AND publish_at <= now() ORDER BY publish_at LIMIT $1 FOR UPDATE SKIP LOCKED)
          RETURNING id`,
        [limit],
      )
    ).rows;
    for (const p of due) {
      const r = await publishClaimed(db, crypto, d, p.id, { notifyOwners: true });
      if (r.status === "published") published++;
      else failed++;
    }
    return { published, failed };
  } finally {
    await db.query("DELETE FROM job_leases WHERE name = 'social-poster' AND holder = $1", [holder]);
  }
}

// ---- Data deletion (Meta's request when someone removes the app in their Facebook settings) -------------

/**
 * Reads Meta's signed_request: "<signature>.<payload>", both base64url, the signature an HMAC-SHA256 of the payload
 * text with the app secret. Returns the app-scoped Facebook id, or null if anything doesn't check out.
 */
export function facebookUserFromSignedRequest(signedRequest: string, appSecret: string): string | null {
  const parts = signedRequest.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [sig, payload] = parts as [string, string];
  const want = createHmac("sha256", appSecret).update(payload).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { algorithm?: string; user_id?: unknown };
    if (String(data.algorithm ?? "").toUpperCase() !== "HMAC-SHA256") return null;
    return typeof data.user_id === "string" && /^\d{1,40}$/.test(data.user_id) ? data.user_id : null;
  } catch {
    return null;
  }
}

/**
 * Deletes what No SAS Business keeps from Facebook for this person: each business connection they made (the Page's
 * sign-in key, Page and Instagram names and ids). Posts waiting to go out are stopped, as with Disconnect; the
 * business's own posts stay. Returns the businesses whose connection was removed.
 */
export async function deleteFacebookUserData(db: Db, crypto: FieldCrypto, fbUserId: string): Promise<{ businessId: string; stopped: number }[]> {
  const gone = (await db.query("DELETE FROM social_accounts WHERE fb_user_lookup = ANY($1) RETURNING business_id", [crypto.lookups(fbUserId)])).rows.map((r) => r.business_id as string);
  const out: { businessId: string; stopped: number }[] = [];
  for (const businessId of gone) {
    await db.query("DELETE FROM social_connect_states WHERE business_id = $1", [businessId]);
    const stopped =
      (
        await db.query("UPDATE marketing_posts SET publish_status = 'failed', publish_error_enc = $2 WHERE business_id = $1 AND publish_status = 'scheduled'", [
          businessId,
          crypto.encrypt("Facebook was disconnected, so this didn't go out. Connect again, then try again."),
        ])
      ).rowCount ?? 0;
    out.push({ businessId, stopped });
  }
  return out;
}
