import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import { sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { isPlatformAdmin } from "../platform-billing.js";
import {
  SOCIAL_IMAGE_MAX_BYTES,
  SOCIAL_NETWORKS,
  SOCIAL_SCOPES,
  SocialError,
  deleteFacebookUserData,
  dialogUrl,
  facebookUserFromSignedRequest,
  graph,
  imageFor,
  isMetaCrawler,
  linkCard,
  linkCardHtml,
  linkCardUrl,
  saveLinkCard,
  instagramShapeOk,
  jpegSize,
  metaSettings,
  pagesFromCode,
  publishClaimed,
  saveAccount,
  saveImage,
  socialAccount,
  type PageChoice,
  type SocialDeps,
} from "../social.js";

const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const STATE_MINUTES = 10;

/**
 * Posting straight to Facebook and Instagram. Each business's owner connects their own Facebook Page (and the
 * Instagram account linked to it); anyone with marketing:write (owner, admins, managers) posts or schedules.
 */
export function registerSocial(app: FastifyInstance, { db, crypto, metaApiBase, publicUrl }: { db: Db; crypto: FieldCrypto; metaApiBase?: string; publicUrl?: string }): void {
  const originOf = (req: FastifyRequest) => (publicUrl ?? `${req.protocol}://${req.host}`).replace(/\/$/, "");
  const deps = (req: FastifyRequest): SocialDeps => ({ metaApiBase, publicUrl: originOf(req) });
  const marketing = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "marketing:write");
  const owner = async (req: FastifyRequest, id: string) => {
    const m = await marketing(req, id);
    if (m.role !== "owner") throw new HttpError(403, "owner_only", "Only the owner can connect or disconnect Facebook and Instagram.");
    return m;
  };
  const pendingPages = async (businessId: string, userId: string): Promise<{ hash: string; pages: PageChoice[] } | null> => {
    const r = (
      await db.query(
        `SELECT state_hash, pages_enc FROM social_connect_states WHERE business_id = $1 AND user_id = $2 AND pages_enc IS NOT NULL
           AND created_at > now() - $3 * interval '1 minute' ORDER BY created_at DESC LIMIT 1`,
        [businessId, userId, STATE_MINUTES],
      )
    ).rows[0];
    return r ? { hash: r.state_hash, pages: JSON.parse(crypto.decrypt(r.pages_enc)) as PageChoice[] } : null;
  };

  /**
   * Meta's data deletion request (owner, 2026-12-17): sent when someone removes No SAS Business in their Facebook
   * settings. Its signed_request (form data, signed with the app secret) names the person; every business
   * connection they made is deleted. Meta shows them the returned code and status page. Under /api/webhooks/ as
   * it comes from Meta's servers, not a browser; a form parser for this route only.
   */
  app.register(async (scope) => {
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16_384 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });
    scope.post("/api/webhooks/meta/data-deletion", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      const body = z.object({ signed_request: z.string().min(3).max(8000) }).safeParse(req.body ?? {});
      const s = await metaSettings(db, crypto);
      const fbUserId = body.success && s.appSecret ? facebookUserFromSignedRequest(body.data.signed_request, s.appSecret) : null;
      if (!fbUserId) {
        await recordAudit(db, { action: "social.data_deletion", outcome: "failure", ip: req.ip, metadata: { reason: "bad_signed_request" } });
        return reply.code(400).send({ error: "invalid_request" });
      }
      const removed = await deleteFacebookUserData(db, crypto, fbUserId);
      const code = randomBytes(10).toString("hex").toUpperCase();
      await db.query("INSERT INTO social_deletion_requests (code_hash, completed_at, removed) VALUES ($1, now(), $2)", [sha256(code), removed.length]);
      for (const r of removed) {
        await recordAudit(db, { action: "social.data_deletion", outcome: "success", businessId: r.businessId, ip: req.ip, metadata: { stopped: r.stopped } });
      }
      if (!removed.length) await recordAudit(db, { action: "social.data_deletion", outcome: "success", ip: req.ip, metadata: { removed: 0 } });
      return { url: `${originOf(req)}/data-deletion?code=${code}`, confirmation_code: code };
    });
  });

  /** The status of a data deletion request, by its confirmation code (public: the page Meta links to). */
  app.get("/api/social/data-deletion", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { code } = z.object({ code: z.string().trim().max(64).default("") }).parse(req.query ?? {});
    if (!/^[0-9A-Fa-f]{20}$/.test(code)) return { found: false };
    const r = (await db.query("SELECT requested_at, completed_at, removed FROM social_deletion_requests WHERE code_hash = $1", [sha256(code.toUpperCase())])).rows[0];
    if (!r) return { found: false };
    return { found: true, requestedAt: (r.requested_at as Date).toISOString(), completedAt: r.completed_at ? (r.completed_at as Date).toISOString() : null, removed: r.removed as number };
  });

  /** Whether posting is available, and what's connected. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/social", async (req) => {
    const m = await marketing(req, req.params.id);
    const s = await metaSettings(db, crypto);
    const a = await socialAccount(db, crypto, m.businessId);
    const choose = m.role === "owner" ? await pendingPages(m.businessId, m.userId) : null;
    return {
      ready: s.ready,
      isOwner: m.role === "owner",
      account: a
        ? { pageName: a.pageName, instagram: a.igUsername !== null ? { username: a.igUsername } : null, status: a.status, connectedAt: a.connectedAt.toISOString() }
        : null,
      choosePages: choose ? choose.pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram ? p.instagram.username : null })) : null,
    };
  });

  /** Starts Facebook's sign-in window. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/social/connect", async (req) => {
    const m = await owner(req, req.params.id);
    const s = await metaSettings(db, crypto);
    if (!s.ready) throw new HttpError(400, "not_ready", "Posting to Facebook and Instagram isn't available yet.");
    const state = randomBytes(24).toString("base64url");
    const redirectUri = `${originOf(req)}/marketing/social/return`;
    await db.query("DELETE FROM social_connect_states WHERE created_at < now() - $1 * interval '1 minute'", [STATE_MINUTES]);
    await db.query("INSERT INTO social_connect_states (state_hash, business_id, user_id, redirect_uri) VALUES ($1,$2,$3,$4)", [crypto.lookup(state), m.businessId, m.userId, redirectUri]);
    const url = `${dialogUrl({ metaApiBase })}?${new URLSearchParams({ client_id: s.appId, redirect_uri: redirectUri, state, response_type: "code", scope: SOCIAL_SCOPES.join(",") })}`;
    return { url };
  });

  /**
   * Facebook sends the owner back to the app's page /marketing/social/return, which passes on what Facebook gave
   * it (the sign-in cookie isn't sent on a visit that comes from another site, so the page does this step).
   */
  app.post("/api/social/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const auth = requireAuth(req);
    const q = z.object({ state: z.string().max(100).default(""), code: z.string().max(2000).default(""), error: z.string().max(200).default("") }).parse(req.body ?? {});
    const st = q.state
      ? (
          await db.query(
            "DELETE FROM social_connect_states WHERE state_hash = ANY($1) AND user_id = $2 AND created_at > now() - $3 * interval '1 minute' AND pages_enc IS NULL RETURNING business_id, redirect_uri",
            [crypto.lookups(q.state), auth.userId, STATE_MINUTES],
          )
        ).rows[0]
      : null;
    if (!st) return { result: "expired" as const };
    const businessId = st.business_id as string;
    if (q.error || !q.code) return { result: "cancelled" as const, businessId };
    // Still the owner?
    const role = (await db.query("SELECT role FROM memberships WHERE business_id = $1 AND user_id = $2", [businessId, auth.userId])).rows[0]?.role;
    if (role !== "owner") return { result: "expired" as const };
    let pages: PageChoice[];
    try {
      pages = await pagesFromCode({ metaApiBase }, await metaSettings(db, crypto), q.code, st.redirect_uri);
    } catch (err) {
      req.log.warn({ err: { name: (err as Error).name } }, "facebook sign-in could not finish");
      return { result: "refused" as const, businessId };
    }
    if (!pages.length) return { result: "no_pages" as const, businessId };
    if (pages.length === 1) {
      await saveAccount(db, crypto, businessId, auth.userId, pages[0]!);
      await recordAudit(db, { action: "social.connect", outcome: "success", actorUserId: auth.userId, businessId, ip: req.ip, metadata: { instagram: !!pages[0]!.instagram } });
      return { result: "connected" as const, businessId };
    }
    // Several Pages: the owner picks one (kept 10 minutes, encrypted).
    await db.query("INSERT INTO social_connect_states (state_hash, business_id, user_id, redirect_uri, pages_enc) VALUES ($1,$2,$3,$4,$5)", [
      crypto.lookup(randomBytes(24).toString("base64url")),
      businessId,
      auth.userId,
      st.redirect_uri,
      crypto.encrypt(JSON.stringify(pages)),
    ]);
    return { result: "choose" as const, businessId };
  });

  /** The owner picks which of their Pages to post to. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/social/page", async (req) => {
    const m = await owner(req, req.params.id);
    const { pageId } = z.object({ pageId: z.string().min(1).max(100) }).parse(req.body);
    const pending = await pendingPages(m.businessId, m.userId);
    if (!pending) throw new HttpError(400, "expired", "That took too long. Press Connect Facebook and Instagram again.");
    const page = pending.pages.find((p) => p.id === pageId);
    if (!page) throw new HttpError(400, "invalid_input", "Choose one of your Pages.");
    await saveAccount(db, crypto, m.businessId, m.userId, page);
    await db.query("DELETE FROM social_connect_states WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId]);
    await recordAudit(db, { action: "social.connect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { instagram: !!page.instagram } });
    return { ok: true };
  });

  /** Disconnects; posts waiting to go out are stopped (marked Failed, no email). */
  app.delete<{ Params: { id: string } }>("/api/businesses/:id/social", async (req) => {
    const m = await owner(req, req.params.id);
    await db.query("DELETE FROM social_accounts WHERE business_id = $1", [m.businessId]);
    await db.query("DELETE FROM social_connect_states WHERE business_id = $1", [m.businessId]);
    const stopped = (
      await db.query("UPDATE marketing_posts SET publish_status = 'failed', publish_error_enc = $2 WHERE business_id = $1 AND publish_status = 'scheduled'", [
        m.businessId,
        crypto.encrypt("Facebook was disconnected, so this didn't go out. Connect again, then try again."),
      ])
    ).rowCount;
    await recordAudit(db, { action: "social.disconnect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { stopped } });
    return { ok: true, stopped };
  });

  const publishBody = z.object({
    to: z.array(z.enum(SOCIAL_NETWORKS)).min(1, "Choose Facebook, Instagram or both.").max(2),
    /** "now", or the business's local date and time to post it. */
    when: z.union([z.literal("now"), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Choose the date and time.")]),
    /** The design as a JPEG (data URL), or null for a post without a picture (Facebook only). */
    image: z.string().max(12_000_000).nullable().default(null),
    /** Facebook only: make the picture the link. The page it opens, a title, and the design drawn wide (JPEG data URL). */
    fbCard: z
      .object({
        url: z.string().trim().max(600).regex(/^https?:\/\/[^\s<>"]+$/i, "Choose the link for the picture."),
        title: z.string().trim().min(1).max(120),
        image: z.string().max(6_000_000),
      })
      .nullable()
      .default(null),
  });

  /** Posts a planner post now, or schedules it. */
  app.post<{ Params: { id: string; postId: string } }>("/api/businesses/:id/posts/:postId/publish", { bodyLimit: 12_500_000, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await marketing(req, req.params.id);
    const postId = uuid(req.params.postId);
    const b = publishBody.parse(req.body);
    const to: string[] = [...new Set(b.to)];
    const post = (await db.query("SELECT caption_enc, publish_status FROM marketing_posts WHERE id = $1 AND business_id = $2", [postId, m.businessId])).rows[0];
    if (!post) throw new HttpError(404, "not_found");
    if (post.publish_status === "publishing") throw new HttpError(409, "busy", "This post is going out right now.");
    if (post.publish_status === "published") throw new HttpError(409, "posted", "This post has already gone out.");
    const a = await socialAccount(db, crypto, m.businessId);
    if (!a) throw new HttpError(400, "not_connected", "Connect Facebook and Instagram first (Marketing, Facebook and Instagram).");
    if (a.status === "needs_login") throw new HttpError(400, "needs_login", "Facebook asked to sign in again. The owner can do that in Marketing, Facebook and Instagram.");
    if (to.includes("instagram") && !a.igUserId) throw new HttpError(400, "no_instagram", "No Instagram account is linked to your Facebook Page.");
    const caption = crypto.decrypt(post.caption_enc) as string;
    if (to.includes("instagram") && (caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > 30) throw new HttpError(400, "invalid_input", "Instagram allows up to 30 hashtags. Remove a few.");
    let jpeg: Buffer | null = null;
    if (b.image) {
      const mt = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(b.image);
      jpeg = mt ? Buffer.from(mt[1]!, "base64") : null;
      const size = jpeg ? jpegSize(jpeg) : null;
      if (!jpeg || !size) throw new HttpError(400, "invalid_input", "The picture couldn't be read. Open the design and try again.");
      if (jpeg.length > SOCIAL_IMAGE_MAX_BYTES) throw new HttpError(400, "invalid_input", "The picture is too large (8 MB at most).");
      if (to.includes("instagram") && !instagramShapeOk(size)) throw new HttpError(400, "invalid_input", "Instagram needs a square picture. Choose a social post design, or post this one to Facebook only.");
    }
    if (to.includes("instagram") && !jpeg) throw new HttpError(400, "invalid_input", "Instagram posts need a picture. Choose a design for this post.");
    let card: { url: string; title: string; jpeg: Buffer } | null = null;
    if (b.fbCard && to.includes("facebook")) {
      const mt = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(b.fbCard.image);
      const cj = mt ? Buffer.from(mt[1]!, "base64") : null;
      if (!cj || !jpegSize(cj)) throw new HttpError(400, "invalid_input", "The picture couldn't be read. Open the design and try again.");
      card = { url: b.fbCard.url, title: b.fbCard.title, jpeg: cj };
    }
    if (!jpeg && !caption.trim()) throw new HttpError(400, "invalid_input", "Write a caption or choose a picture first.");
    let at: Date | null = null;
    const tz = (await db.query("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0].timezone as string;
    if (b.when !== "now") {
      at = (await db.query<{ t: Date }>("SELECT ($1::timestamp AT TIME ZONE $2) AS t", [b.when, tz])).rows[0]!.t;
      if (at.getTime() < Date.now() + 60_000) throw new HttpError(400, "invalid_input", "Choose a time at least a minute from now, or post it now.");
      if (at.getTime() > Date.now() + 366 * 86_400_000) throw new HttpError(400, "invalid_input", "Choose a time within the next year.");
    }
    const cardId = card ? await saveLinkCard(db, crypto, m.businessId, { ...card, origin: originOf(req) }) : null;
    await db.query("UPDATE marketing_posts SET fb_card_id = $2 WHERE id = $1", [postId, cardId]);
    if (jpeg) await saveImage(db, crypto, postId, jpeg, originOf(req));
    else await db.query("DELETE FROM social_post_images WHERE post_id = $1", [postId]);
    // A fresh post starts clean; Try again (below) keeps what already went out.
    await db.query(
      `UPDATE marketing_posts SET publish_to = $3, publish_at = $4, publish_status = $5, publish_started_at = $6, publish_error_enc = NULL, publish_by = $7,
              fb_post_id = NULL, ig_media_id = NULL, published_at = NULL, updated_at = now()${at ? ", post_date = to_char($4::timestamptz AT TIME ZONE $8, 'YYYY-MM-DD')" : ""}
        WHERE id = $1 AND business_id = $2`,
      (at ? [postId, m.businessId, to, at, "scheduled", null, m.userId, tz] : [postId, m.businessId, to, new Date(), "publishing", new Date(), m.userId]) as unknown[],
    );
    await recordAudit(db, { action: at ? "post.schedule" : "post.publish", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: postId, ip: req.ip, metadata: { facebook: to.includes("facebook"), instagram: to.includes("instagram"), linkCard: !!cardId } });
    if (at) return { status: "scheduled", publishAt: at.toISOString() };
    // The person who pressed Post now sees the reason; the owner is emailed when it's someone else.
    return publishClaimed(db, crypto, deps(req), postId, { notifyOwners: m.role !== "owner" });
  });

  /** Posts a failed post again, only where it's missing. */
  app.post<{ Params: { id: string; postId: string } }>("/api/businesses/:id/posts/:postId/publish/retry", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await marketing(req, req.params.id);
    const postId = uuid(req.params.postId);
    const r = await db.query(
      "UPDATE marketing_posts SET publish_status = 'publishing', publish_started_at = now(), publish_error_enc = NULL WHERE id = $1 AND business_id = $2 AND publish_status = 'failed' RETURNING id",
      [postId, m.businessId],
    );
    if (!r.rowCount) throw new HttpError(409, "not_failed", "This post isn't waiting to be tried again.");
    await recordAudit(db, { action: "post.publish", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: postId, ip: req.ip, metadata: { retry: true } });
    return publishClaimed(db, crypto, deps(req), postId, { notifyOwners: m.role !== "owner" });
  });

  /** Stops a scheduled post (it stays in the planner). */
  app.post<{ Params: { id: string; postId: string } }>("/api/businesses/:id/posts/:postId/publish/cancel", async (req) => {
    const m = await marketing(req, req.params.id);
    const postId = uuid(req.params.postId);
    const r = await db.query(
      "UPDATE marketing_posts SET publish_status = NULL, publish_at = NULL, publish_error_enc = NULL WHERE id = $1 AND business_id = $2 AND publish_status IN ('scheduled','failed') RETURNING id",
      [postId, m.businessId],
    );
    if (!r.rowCount) throw new HttpError(409, "not_scheduled", "This post isn't scheduled.");
    await db.query("DELETE FROM social_post_images WHERE post_id = $1", [postId]);
    await recordAudit(db, { action: "post.unschedule", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: postId, ip: req.ip });
    return { ok: true };
  });

  /** The picture, for Meta to fetch while a post goes out (no sign-in; the link holds a secret). */
  app.get<{ Params: { postId: string; file: string } }>("/api/social-image/:postId/:file", async (req, reply) => {
    const postId = uuid(req.params.postId);
    const token = /^([A-Za-z0-9_-]{20,64})\.jpg$/.exec(req.params.file)?.[1];
    const img = token ? await imageFor(db, crypto, postId, token) : null;
    if (!img) throw new HttpError(404, "not_found");
    return reply.header("cache-control", "private, no-store").header("x-robots-tag", "noindex").type("image/jpeg").send(img);
  });

  /** A Facebook link card (no sign-in; the link holds a secret): Facebook reads the page, people go on to the business's page. */
  app.get<{ Params: { cardId: string; token: string } }>("/api/social-link/:cardId/:token", async (req, reply) => {
    const id = uuid(req.params.cardId);
    const token = /^[A-Za-z0-9_-]{20,64}$/.exec(req.params.token)?.[0];
    const c = token ? await linkCard(db, crypto, id, token) : null;
    if (!c) throw new HttpError(404, "not_found");
    if (!isMetaCrawler(req.headers["user-agent"])) return reply.header("cache-control", "no-store").redirect(c.url, 302);
    return reply.header("cache-control", "no-store").header("x-robots-tag", "noindex").type("text/html; charset=utf-8").send(linkCardHtml(c, linkCardUrl(c.origin, id, token!)));
  });
  app.get<{ Params: { cardId: string; token: string } }>("/api/social-link/:cardId/:token/image.jpg", async (req, reply) => {
    const id = uuid(req.params.cardId);
    const token = /^[A-Za-z0-9_-]{20,64}$/.exec(req.params.token)?.[0];
    const c = token ? await linkCard(db, crypto, id, token) : null;
    if (!c) throw new HttpError(404, "not_found");
    // The picture is on Facebook for everyone to see; Facebook may read it again later.
    return reply.header("cache-control", "public, max-age=86400").header("x-robots-tag", "noindex").type("image/jpeg").send(c.jpeg());
  });

  // ---- No SAS Business admin: the Meta app's keys ----
  async function admin(req: FastifyRequest) {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  }

  app.get("/api/platform/social", async (req) => {
    await admin(req);
    const s = await metaSettings(db, crypto);
    const n = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM social_accounts")).rows[0]!.n;
    return { appId: s.appId, secretSaved: !!s.appSecret, ready: s.ready, connected: n };
  });

  app.put("/api/platform/social", async (req) => {
    const auth = await admin(req);
    const b = z
      .object({
        appId: z.string().trim().regex(/^\d{0,30}$/, "The App ID is a number from Meta's app dashboard.").default(""),
        /** Empty keeps the saved secret. */
        appSecret: z.string().trim().regex(/^[A-Za-z0-9]{0,64}$/, "The App Secret is letters and numbers from Meta's app dashboard.").default(""),
      })
      .parse(req.body);
    const s = await metaSettings(db, crypto);
    const secret = b.appSecret || (b.appId ? s.appSecret : null) || null;
    if (b.appId && secret && (b.appSecret || b.appId !== s.appId)) {
      // Check the keys with Meta (an app token).
      try {
        await graph({ metaApiBase }, "GET", "/oauth/access_token", { client_id: b.appId, client_secret: secret, grant_type: "client_credentials" });
      } catch (err) {
        throw new HttpError(400, "meta_refused", err instanceof SocialError ? `Meta didn't accept these keys. ${err.message}` : "Meta couldn't be reached. Please try again.");
      }
    }
    await db.query("UPDATE platform_settings SET meta_app_id = NULLIF($1, ''), meta_app_secret_enc = $2, updated_at = now()", [b.appId, b.appId && secret ? crypto.encrypt(secret) : null]);
    await recordAudit(db, { action: "platform.social_settings", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { on: !!(b.appId && secret) } });
    return { ok: true };
  });
}
