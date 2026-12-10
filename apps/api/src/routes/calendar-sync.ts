import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  buildIcsCalendar,
  can,
  feedEventTitle,
  fromDay,
  normalizeCalendarUrl,
  occurrenceDays,
  toDay,
  utcToZoned,
  type FeedDetail,
  type FeedEvent,
  type Recurrence,
  type Role,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { refreshCalendarLink } from "../calendar-refresh.js";
import { visibleClientIds } from "../client-access.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { publicBase } from "../intake-links.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";

/** Roles that may subscribe to the whole business's appointments (owner, 2026-12-10). */
const WHOLE_BUSINESS: readonly Role[] = ["owner", "front_desk"];
const FEED_DAYS_BACK = 30;
const FEED_DAYS_AHEAD = 365;
const MAX_LINKS = 3;

const LABELS: Array<[RegExp, string]> = [
  [/google\.com$/i, "Google Calendar"],
  [/icloud\.com$/i, "Apple iCloud Calendar"],
  [/outlook\.|office/i, "Outlook Calendar"],
];
const labelFor = (url: string) => LABELS.find(([re]) => re.test(new URL(url).hostname))?.[1] ?? "Calendar";

/**
 * Calendar sync (owner, 2026-12-10). Out: private subscribe addresses (only the token's hash is stored);
 * events say "Appointment" unless the owner confirmed a BAA. In: a person's own calendar's secret address
 * (encrypted); its events become Busy times that block online booking and warn staff.
 */
export async function registerCalendarSync(app: FastifyInstance, { db, crypto, publicUrl }: { db: Db; crypto: FieldCrypto; publicUrl?: string }): Promise<void> {
  // The app's online address; on a home install without one, the address this person is using now
  // (it works for a phone that reaches the install, such as over a private network).
  const feedAddress = async (businessId: string, token: string, origin: string | undefined) => {
    let base = await publicBase(db, businessId, publicUrl);
    if (!base && origin && /^https?:\/\/[^/]+$/.test(origin)) base = origin;
    if (!base) throw new HttpError(409, "no_address", "Calendar sync needs the app's online address, so outside calendars can reach it.");
    return `${base}/api/cal/${token}.ics`;
  };

  app.get<{ Params: { id: string } }>("/api/businesses/:id/calendar-sync", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const feeds = (
      await db.query<{ id: string; scope: string; detail: FeedDetail; created_at: Date; last_read_at: Date | null }>(
        "SELECT id, scope, detail, created_at, last_read_at FROM calendar_feeds WHERE business_id = $1 AND user_id = $2 AND revoked_at IS NULL ORDER BY scope",
        [m.businessId, m.userId],
      )
    ).rows.map((f) => ({ id: f.id, scope: f.scope, detail: f.detail, createdAt: f.created_at, lastReadAt: f.last_read_at }));
    const links = (
      await db.query<{ id: string; label: string; created_at: Date; checked_at: Date | null; ok_at: Date | null; error: string | null; busy_count: number }>(
        "SELECT id, label, created_at, checked_at, ok_at, error, busy_count FROM calendar_links WHERE business_id = $1 AND user_id = $2 ORDER BY created_at",
        [m.businessId, m.userId],
      )
    ).rows.map((l) => ({ id: l.id, label: l.label, createdAt: l.created_at, checkedAt: l.checked_at, okAt: l.ok_at, error: l.error, busyCount: l.busy_count }));
    return {
      feeds,
      links,
      /** Providers get their own appointments; the owner and front desk can also get everyone's. */
      canMine: m.role !== "front_desk",
      canBusiness: WHOLE_BUSINESS.includes(m.role),
      /** Client initials or names go out only on the owner's word that a BAA covers their calendar. */
      canChooseDetail: can(m.role, "business:manage"),
      canAddBusy: m.role !== "front_desk",
    };
  });

  const feedBody = z.object({ detail: z.enum(["none", "initials", "full"]).default("none"), baaConfirmed: z.boolean().optional() });
  function checkDetail(role: Role, detail: FeedDetail, baaConfirmed?: boolean) {
    if (detail === "none") return;
    if (!can(role, "business:manage")) throw new HttpError(403, "forbidden", "Only the owner can choose to show client details in an outside calendar.");
    if (!baaConfirmed) throw new HttpError(400, "baa_required", "Confirm that a business associate agreement (BAA) covers this calendar first.");
  }

  /** Makes a new address (any earlier one for the same calendar stops working). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/calendar-sync/feeds", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const b = feedBody.extend({ scope: z.enum(["mine", "business"]) }).parse(req.body);
    if (b.scope === "business" && !WHOLE_BUSINESS.includes(m.role)) throw new HttpError(403, "forbidden", "Only the owner and front desk can sync the whole business's appointments.");
    if (b.scope === "mine" && m.role === "front_desk") throw new HttpError(400, "invalid_input", "Front desk staff have no appointments of their own; sync the whole business instead.");
    checkDetail(m.role, b.detail, b.baaConfirmed);
    const token = randomToken(32);
    const url = await feedAddress(m.businessId, token, typeof req.headers.origin === "string" ? req.headers.origin : undefined);
    const id = await (async () => {
      await db.query("UPDATE calendar_feeds SET revoked_at = now() WHERE business_id = $1 AND user_id = $2 AND scope = $3 AND revoked_at IS NULL", [m.businessId, m.userId, b.scope]);
      return (
        await db.query<{ id: string }>(
          "INSERT INTO calendar_feeds (business_id, user_id, scope, detail, baa_confirmed_at, token_hash) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
          [m.businessId, m.userId, b.scope, b.detail, b.detail === "none" ? null : new Date(), sha256(token)],
        )
      ).rows[0]!.id;
    })();
    await recordAudit(db, {
      action: "calendar_feed.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "calendar_feed", resourceId: id, ip: req.ip,
      metadata: { scope: b.scope, detail: b.detail, baaConfirmed: b.detail !== "none" },
    });
    return reply.status(201).send({ id, url });
  });

  app.put<{ Params: { id: string; feedId: string } }>("/api/businesses/:id/calendar-sync/feeds/:feedId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const b = feedBody.parse(req.body);
    checkDetail(m.role, b.detail, b.baaConfirmed);
    const r = await db.query("UPDATE calendar_feeds SET detail = $4, baa_confirmed_at = CASE WHEN $4 = 'none' THEN baa_confirmed_at ELSE now() END WHERE id = $1 AND business_id = $2 AND user_id = $3 AND revoked_at IS NULL", [
      req.params.feedId, m.businessId, m.userId, b.detail,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found", "That calendar address was not found.");
    await recordAudit(db, { action: "calendar_feed.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "calendar_feed", resourceId: req.params.feedId, ip: req.ip, metadata: { detail: b.detail } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; feedId: string } }>("/api/businesses/:id/calendar-sync/feeds/:feedId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const r = await db.query("UPDATE calendar_feeds SET revoked_at = now() WHERE id = $1 AND business_id = $2 AND user_id = $3 AND revoked_at IS NULL", [req.params.feedId, m.businessId, m.userId]);
    if (!r.rowCount) throw new HttpError(404, "not_found", "That calendar address was not found.");
    await recordAudit(db, { action: "calendar_feed.revoke", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "calendar_feed", resourceId: req.params.feedId, ip: req.ip });
    return { ok: true };
  });

  // ---- The feed itself (read by Google, Apple and Outlook; no sign-in, the address is the key) ----
  app.get<{ Params: { file: string } }>("/api/cal/:file", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const token = req.params.file.replace(/\.ics$/i, "");
    const gone = () => reply.status(404).header("cache-control", "no-store").type("text/plain").send("This calendar address no longer works.");
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return gone();
    const feed = (
      await db.query<{ id: string; business_id: string; user_id: string; scope: "mine" | "business"; detail: FeedDetail; role: Role | null; timezone: string; name: string; display_name: string | null; closed: boolean }>(
        `SELECT f.id, f.business_id, f.user_id, f.scope, f.detail, ms.role, b.timezone, b.name, b.display_name, (b.closed_at IS NOT NULL) AS closed
           FROM calendar_feeds f JOIN businesses b ON b.id = f.business_id
           LEFT JOIN memberships ms ON ms.business_id = f.business_id AND ms.user_id = f.user_id
          WHERE f.token_hash = $1 AND f.revoked_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    // Someone who left the business, or lost the role, gets nothing.
    if (!feed || !feed.role || feed.closed || (feed.scope === "business" && !WHOLE_BUSINESS.includes(feed.role)) || !can(feed.role, "schedule:read")) return gone();

    const today = utcToZoned(Date.now(), feed.timezone).date;
    const fromN = toDay(today) - FEED_DAYS_BACK;
    const toN = toDay(today) + FEED_DAYS_AHEAD;
    const rows = (
      await db.query<{ id: string; staff_user_id: string; client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; client_name_enc: string; service_name: string | null; staff_name_enc: string }>(
        `SELECT a.id, a.staff_user_id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates,
                c.name_enc AS client_name_enc, s.name AS service_name, u.name_enc AS staff_name_enc
           FROM appointments a JOIN clients c ON c.id = a.client_id LEFT JOIN services s ON s.id = a.service_id JOIN users u ON u.id = a.staff_user_id
          WHERE a.business_id = $1 AND a.cancelled_at IS NULL AND a.start_date <= $2 AND ${mayOccurOnOrAfter("a", 3)} ${feed.scope === "mine" ? "AND a.staff_user_id = $4" : ""}`,
        feed.scope === "mine" ? [feed.business_id, fromDay(toN), fromDay(fromN), feed.user_id] : [feed.business_id, fromDay(toN), fromDay(fromN)],
      )
    ).rows;
    // Client details only for clients this person may see, and only if the owner chose to show them.
    const visible = feed.detail !== "none" && can(feed.role, "phi:read") ? await visibleClientIds(db, feed.business_id, feed.user_id) : new Set<string>();
    const base = await publicBase(db, feed.business_id, publicUrl);
    const events: FeedEvent[] = [];
    for (const r of rows) {
      const schedule = { startDate: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, recurrence: r.recurrence, skipDates: r.skip_dates };
      const staffName = feed.scope === "business" ? crypto.decrypt(r.staff_name_enc).split(/\s+/)[0] ?? null : null;
      const client = visible.has(r.client_id) ? { name: crypto.decrypt(r.client_name_enc), service: r.service_name } : null;
      const title = feedEventTitle(feed.detail, { client, staffName });
      for (const d of occurrenceDays(schedule, fromN, toN + 1)) {
        const date = fromDay(d);
        events.push({ uid: `${r.id}-${date}@nosasbusiness.com`, date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, title, url: base ? `${base}/schedule?date=${date}` : null });
      }
    }
    events.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
    const business = feed.display_name || feed.name;
    const text = buildIcsCalendar({ name: feed.scope === "business" ? `${business}: all appointments` : `${business}: my appointments`, timezone: feed.timezone, events });
    await db.query("UPDATE calendar_feeds SET last_read_at = now() WHERE id = $1", [feed.id]);
    await recordAudit(db, {
      action: "calendar_feed.read", outcome: "success", actorUserId: null, businessId: feed.business_id, resourceType: "calendar_feed", resourceId: feed.id, ip: req.ip,
      metadata: { events: events.length, detail: feed.detail },
    });
    return reply.header("cache-control", "private, no-store").type("text/calendar; charset=utf-8").send(text);
  });

  // ---- Busy times in ----------------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/calendar-sync/links", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    if (m.role === "front_desk") throw new HttpError(400, "invalid_input", "Busy times are for people who see clients.");
    const { url: typed } = z.object({ url: z.string().max(2000) }).parse(req.body);
    const n = normalizeCalendarUrl(typed);
    if ("error" in n) throw new HttpError(400, "invalid_input", n.error);
    const count = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM calendar_links WHERE business_id = $1 AND user_id = $2", [m.businessId, m.userId])).rows[0]!.n;
    if (count >= MAX_LINKS) throw new HttpError(400, "invalid_input", `You can add up to ${MAX_LINKS} calendars.`);
    const id = (
      await db.query<{ id: string }>("INSERT INTO calendar_links (business_id, user_id, url_enc, label) VALUES ($1,$2,$3,$4) RETURNING id", [m.businessId, m.userId, crypto.encrypt(n.url), labelFor(n.url)])
    ).rows[0]!.id;
    const r = await refreshCalendarLink(db, crypto, id);
    if (!r.ok) {
      // A first read that fails isn't kept: the person fixes the address and tries again.
      await db.query("DELETE FROM calendar_links WHERE id = $1", [id]);
      throw new HttpError(400, "calendar_unreadable", r.error ?? "This calendar couldn't be read.");
    }
    await recordAudit(db, { action: "calendar_link.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "calendar_link", resourceId: id, ip: req.ip, metadata: { busy: r.busyCount } });
    return reply.status(201).send({ id, label: labelFor(n.url), busyCount: r.busyCount, unreadable: r.unreadable });
  });

  app.post<{ Params: { id: string; linkId: string } }>("/api/businesses/:id/calendar-sync/links/:linkId/refresh", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const own = await db.query("SELECT 1 FROM calendar_links WHERE id = $1 AND business_id = $2 AND user_id = $3", [req.params.linkId, m.businessId, m.userId]);
    if (!own.rowCount) throw new HttpError(404, "not_found", "That calendar was not found.");
    const r = await refreshCalendarLink(db, crypto, req.params.linkId);
    return { ok: r.ok, busyCount: r.busyCount, error: r.error };
  });

  app.delete<{ Params: { id: string; linkId: string } }>("/api/businesses/:id/calendar-sync/links/:linkId", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const r = await db.query("DELETE FROM calendar_links WHERE id = $1 AND business_id = $2 AND user_id = $3", [req.params.linkId, m.businessId, m.userId]);
    if (!r.rowCount) throw new HttpError(404, "not_found", "That calendar was not found.");
    await recordAudit(db, { action: "calendar_link.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "calendar_link", resourceId: req.params.linkId, ip: req.ip });
    return { ok: true };
  });
}
