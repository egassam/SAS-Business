import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { POST_CHANNEL_IDS, POST_LIMITS, POST_STATUS_IDS, monthIdeas, postProblem } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date.");
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const postBody = z.object({
  date,
  channels: z.array(z.enum(POST_CHANNEL_IDS as [string, ...string[]])).max(4),
  status: z.enum(POST_STATUS_IDS as [string, ...string[]]).default("planned"),
  caption: z.string().trim().max(POST_LIMITS.caption),
  notes: z.string().trim().max(POST_LIMITS.notes).default(""),
  designId: z.uuid().nullable().default(null),
  /** Make the picture the link on Facebook, and the caption's link it opens. Left out: unchanged. */
  fbLinkCard: z.boolean().optional(),
  fbLinkUrl: z.string().trim().max(600).regex(/^https?:\/\/[^\s<>"]+$/i, "Choose the link for the picture.").nullable().optional(),
});

/** The post planner. For marketing:write (owner, admins, managers); changes are audited. */
export async function registerPlanner(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = (req: FastifyRequest, id: string) => requireMembership(db, req, id, "marketing:write");
  const row = (r: Record<string, unknown>) => ({
    id: r.id as string,
    date: r.post_date as string,
    channels: r.channels as string[],
    status: r.status as string,
    caption: crypto.decrypt(r.caption_enc as string),
    notes: r.notes_enc ? crypto.decrypt(r.notes_enc as string) : "",
    designId: (r.design_id as string | null) ?? null,
    designKind: (r.design_kind as string | null) ?? null,
    fbLinkCard: !!r.fb_link_card,
    fbLinkUrl: r.fb_link_url_enc ? crypto.decrypt(r.fb_link_url_enc as string) : null,
    /** Posting straight to Facebook and Instagram: scheduled, publishing, published or failed (null: not set up). */
    publish: r.publish_status
      ? {
          status: r.publish_status as string,
          to: r.publish_to as string[],
          at: r.publish_at ? (r.publish_at as Date).toISOString() : null,
          publishedAt: r.published_at ? (r.published_at as Date).toISOString() : null,
          error: r.publish_error_enc ? crypto.decrypt(r.publish_error_enc as string) : null,
          facebookDone: !!r.fb_post_id,
          instagramDone: !!r.ig_media_id,
        }
      : null,
  });
  const check = async (businessId: string, b: z.infer<typeof postBody>) => {
    const problem = postProblem(b);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (b.designId && !(await db.query("SELECT 1 FROM marketing_designs WHERE id = $1 AND business_id = $2", [b.designId, businessId])).rowCount) {
      throw new HttpError(400, "invalid_input", "That design was not found.");
    }
  };

  /**
   * The business's own public pages a post can link to (owner, 2026-12-17): the booking page, gift certificates,
   * group classes and memberships, each with whether it's turned on now (a link to a page that's off opens a closed page).
   */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/posts/links", async (req) => {
    const m = await member(req, req.params.id);
    const b = (
      await db.query(
        `SELECT booking_slug, booking_enabled, classes_online,
                (online_gifts_enabled AND stripe_secret_enc IS NOT NULL) AS gifts_online,
                (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND EXISTS (SELECT 1 FROM membership_plans mp WHERE mp.business_id = businesses.id AND mp.active AND mp.online)) AS join_online
           FROM businesses WHERE id = $1`,
        [m.businessId],
      )
    ).rows[0]!;
    const slug = b.booking_slug as string | null;
    const link = (id: string, prefix: string, on: boolean) => ({ id, path: slug ? `/${prefix}/${slug}` : null, on: !!slug && on });
    return {
      links: [link("booking", "book", b.booking_enabled), link("gift", "gift", b.gifts_online), link("classes", "book-class", b.classes_online), link("join", "join", b.join_online)],
    };
  });

  /** Posts between two dates (a month on screen). */
  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/posts", async (req) => {
    const m = await member(req, req.params.id);
    const q = z.object({ from: date, to: date }).parse(req.query);
    const rows = (await db.query("SELECT * FROM marketing_posts WHERE business_id = $1 AND post_date BETWEEN $2 AND $3 ORDER BY post_date, created_at", [m.businessId, q.from, q.to])).rows;
    return { posts: rows.map(row) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/posts", async (req, reply) => {
    const m = await member(req, req.params.id);
    const b = postBody.parse(req.body);
    await check(m.businessId, b);
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO marketing_posts (business_id, post_date, channels, status, caption_enc, notes_enc, design_id, created_by, fb_link_card, fb_link_url_enc) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
        [m.businessId, b.date, b.channels, b.status, crypto.encrypt(b.caption), b.notes ? crypto.encrypt(b.notes) : null, b.designId, m.userId, b.fbLinkCard ?? false, b.fbLinkUrl ? crypto.encrypt(b.fbLinkUrl) : null],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "post.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; postId: string } }>("/api/businesses/:id/posts/:postId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.postId);
    const b = postBody.parse(req.body);
    await check(m.businessId, b);
    const r = await db.query(
      `UPDATE marketing_posts SET post_date = $3, channels = $4, status = $5, caption_enc = $6, notes_enc = $7, design_id = $8, updated_at = now()
              ${b.fbLinkCard === undefined ? "" : ", fb_link_card = $9, fb_link_url_enc = $10"}
        WHERE id = $1 AND business_id = $2`,
      [id, m.businessId, b.date, b.channels, b.status, crypto.encrypt(b.caption), b.notes ? crypto.encrypt(b.notes) : null, b.designId, ...(b.fbLinkCard === undefined ? [] : [b.fbLinkCard, b.fbLinkUrl ? crypto.encrypt(b.fbLinkUrl) : null])],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "post.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: id, ip: req.ip, metadata: { status: b.status } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; postId: string } }>("/api/businesses/:id/posts/:postId", async (req) => {
    const m = await member(req, req.params.id);
    const id = uuidParam(req.params.postId);
    const r = await db.query("DELETE FROM marketing_posts WHERE id = $1 AND business_id = $2", [id, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "post.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /**
   * Fills a month with ready-written ideas (holidays and a weekly rhythm), as "Idea"
   * posts to edit or delete. Days that already have a post are left alone, so it can
   * be used again without doubling up.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/posts/fill", async (req) => {
    const m = await member(req, req.params.id);
    const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, "Choose the month.") }).parse(req.body);
    const [y, mo] = month.split("-").map(Number) as [number, number];
    if (mo < 1 || mo > 12) throw new HttpError(400, "invalid_input", "Choose the month.");
    const b = (await db.query("SELECT name, display_name, template_id FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const ideas = monthIdeas(y, mo, b.template_id, b.display_name || b.name);
    const busy = new Set(
      (await db.query<{ d: string }>("SELECT DISTINCT post_date AS d FROM marketing_posts WHERE business_id = $1 AND post_date LIKE $2", [m.businessId, `${month}-%`])).rows.map((r) => r.d),
    );
    let added = 0;
    for (const i of ideas) {
      if (busy.has(i.date)) continue;
      await db.query("INSERT INTO marketing_posts (business_id, post_date, channels, status, caption_enc, design_kind, created_by) VALUES ($1,$2,$3,'idea',$4,$5,$6)", [
        m.businessId, i.date, i.channels, crypto.encrypt(i.caption), i.designKind, m.userId,
      ]);
      added++;
    }
    await recordAudit(db, { action: "post.fill", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "post", ip: req.ip, metadata: { month, added } });
    return { added, skipped: ideas.length - added };
  });
}
