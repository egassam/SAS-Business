import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { EMPTY_PAGE, PAGE_LIMITS, brandPalette, isSlug, openingHours, pageProblem, slugify, type BusinessPageContent } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { Db } from "../db.js";
import { cancelPolicyFor } from "../cancel-policy.js";

const text = (max: number) => z.string().trim().max(max).default("");
const pageBody = z.object({
  enabled: z.boolean(),
  slug: z.string().trim().toLowerCase(),
  tagline: text(PAGE_LIMITS.tagline),
  about: text(PAGE_LIMITS.about),
  address: text(PAGE_LIMITS.address),
  phone: text(PAGE_LIMITS.phone),
  email: text(PAGE_LIMITS.email),
  website: text(PAGE_LIMITS.link),
  instagram: text(PAGE_LIMITS.link),
  facebook: text(PAGE_LIMITS.link),
  tiktok: text(PAGE_LIMITS.link),
  reviewUrl: text(PAGE_LIMITS.link),
  hoursText: text(PAGE_LIMITS.hoursText),
  showPrices: z.boolean().default(true),
  serviceIds: z.array(z.uuid()).max(200).default([]),
});

/**
 * The business page. Settings: marketing:write (owner, admins, managers). The page
 * itself is public (no sign-in) and holds business information only.
 */
export async function registerBusinessPage(app: FastifyInstance, { db }: { db: Db }): Promise<void> {
  const content = (raw: unknown): BusinessPageContent => ({ ...EMPTY_PAGE, ...((raw as Partial<BusinessPageContent>) ?? {}) });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/page", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const b = (await db.query("SELECT name, display_name, contact_phone, page_enabled, page_slug, page, booking_enabled, booking_slug FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const page = content(b.page);
    return {
      enabled: b.page_enabled as boolean,
      slug: (b.page_slug as string | null) ?? b.booking_slug ?? slugify(b.display_name || b.name),
      ...page,
      // Suggestions for a new page: the phone from Email and reminders.
      phone: page.phone || (b.page_slug ? "" : (b.contact_phone ?? "")),
      bookingOn: Boolean(b.booking_enabled && b.booking_slug),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/page", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const b = pageBody.parse(req.body);
    if (!isSlug(b.slug)) throw new HttpError(400, "invalid_input", "Use 3 to 50 lowercase letters, numbers and dashes for the page address, like healing-hands.");
    const { enabled, slug, ...page } = b;
    const problem = pageProblem(page);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    if (page.serviceIds.length) {
      const n = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM services WHERE business_id = $1 AND id = ANY($2)", [m.businessId, page.serviceIds])).rows[0]!.n;
      if (n !== new Set(page.serviceIds).size) throw new HttpError(400, "invalid_input", "One of the services was not found.");
    }
    try {
      await db.query("UPDATE businesses SET page_enabled = $2, page_slug = $3, page = $4 WHERE id = $1", [m.businessId, enabled, slug, JSON.stringify(page)]);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new HttpError(409, "slug_taken", "That page address is taken. Try another, like adding your town.");
      throw err;
    }
    await recordAudit(db, { action: "business.page_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { enabled } });
    return { ok: true, slug };
  });

  async function published(slug: string) {
    const b = (
      await db.query(
        `SELECT id, name, display_name, brand_color, logo_mime, logo_version, page, booking_enabled, booking_slug, portal_enabled, portal_testing, phone_contact,
                (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND EXISTS (SELECT 1 FROM membership_plans mp WHERE mp.business_id = businesses.id AND mp.active AND mp.online)) AS join_online
           FROM businesses WHERE page_slug = $1 AND page_enabled AND closed_at IS NULL`,
        [slug],
      )
    ).rows[0];
    if (!b) throw new HttpError(404, "not_found", "This page is not available.");
    return b;
  }

  /** The public page: no sign-in. Business information only. */
  app.get<{ Params: { slug: string } }>("/api/page/:slug", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const b = await published(req.params.slug);
    const page = content(b.page);
    const services = (
      await db.query(
        `SELECT id, name, duration_minutes, price_cents FROM services WHERE business_id = $1 AND active
           AND ${page.serviceIds.length ? "id = ANY($2)" : "bookable"} ORDER BY duration_minutes, name`,
        page.serviceIds.length ? [b.id, page.serviceIds] : [b.id],
      )
    ).rows;
    const hours = (
      await db.query(
        `SELECT h.weekday, h.start_minute, h.end_minute FROM staff_hours h JOIN memberships m ON m.user_id = h.user_id AND m.business_id = h.business_id
          WHERE h.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk')`,
        [b.id],
      )
    ).rows;
    return {
      name: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime ? `/api/page/${req.params.slug}/logo?v=${b.logo_version}` : null,
      ...page,
      serviceIds: undefined,
      services: services.map((s) => ({ name: s.name, durationMinutes: s.duration_minutes, priceCents: page.showPrices ? s.price_cents : null })),
      hours: page.hoursText ? null : hours.length ? openingHours(hours.map((h) => ({ weekday: h.weekday, startMinute: h.start_minute, endMinute: h.end_minute }))) : null,
      bookingPath: b.booking_enabled && b.booking_slug ? `/book/${b.booking_slug}` : null,
      portalPath: b.portal_enabled && !b.portal_testing && b.booking_slug ? `/portal/${b.booking_slug}` : null,
      /** The membership Join page, when plans are offered online. */
      joinPath: b.join_online && b.booking_slug ? `/join/${b.booking_slug}` : null,
      /** Call, text only, or call or text (from Email and reminders). */
      phoneVia: b.phone_contact,
      cancelPolicy: await cancelPolicyFor(db, b.id),
    };
  });

  app.get<{ Params: { slug: string } }>("/api/page/:slug/logo", async (req, reply) => {
    const b = await published(req.params.slug);
    const logo = (await db.query("SELECT logo, logo_mime FROM businesses WHERE id = $1", [b.id])).rows[0];
    if (!logo?.logo) throw new HttpError(404, "not_found");
    return reply.header("Content-Type", logo.logo_mime).header("Cache-Control", "public, max-age=86400").send(logo.logo);
  });
}
