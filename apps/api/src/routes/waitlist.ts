import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  WAITLIST_TIME_IDS,
  can,
  fromDay,
  offerStart,
  timesWithARoom,
  toDay,
  utcToZoned,
  brandPalette,
  type HoursRange,
  addressProblem,
  type ServicePlace,
  type TextingStatus,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { cancelPolicyFor } from "../cancel-policy.js";
import { canSeeClient, requireClient, visibleSql } from "../client-access.js";
import { sameEmail, type PortalClient, type PortalSessions } from "../portal-session.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { acceptsReplies, mailSettings, waitlistJoinedEmail, waitlistOfferEmail, sendClientMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import { owesFee } from "../owed-fees.js";
import { roomCalendars } from "../rooms.js";
import { addressesOn, findOrAddAddress, mainAddress, visitWhere } from "../addresses.js";
import { businessAddress, visitUid } from "../visit-calendar.js";
import { visitStartsAt } from "../visit-links.js";

/**
 * Waitlist that fills cancellations, and last-minute openings (owner, 2026-12-11).
 *
 * Clients join from the booking page when no time fits (what they type is kept encrypted on the entry until
 * they book), or staff add one of their clients. When a visit is cancelled or moved, everyone waiting who
 * fits is emailed at once with a private link (the token after "#", only its SHA-256 stored); the first to
 * book it gets it, with the same checks, policy agreement and unpaid-fee rule as an online booking. Openings
 * are offered up to the owner's cutoff before they start. Email only (texting waits for a provider with a BAA).
 *
 * Who sees an entry: one for a client record follows the client privacy rules; one from the booking page,
 * which has no client record yet, is seen by the provider it asked for (everyone who books, if it asked for
 * anyone) and the front desk. Audited with ids only.
 *
 * A client signed in to the portal joins on their own record (owner, 2026-12-23), so that entry follows the client
 * privacy rules too. An opening with a provider who can't see their record asks for the client's OK before booking.
 */

type Business = {
  id: string; name: string; display_name: string | null; timezone: string; contact_phone: string | null; phone_contact: string; text_reminders?: boolean; text_number_id?: string | null; texting_status?: TextingStatus | null;
  booking_days_ahead: number; booking_notice_hours: number; booking_buffer_minutes: number;
};

export interface WaitlistDeps {
  db: Db;
  crypto: FieldCrypto;
  publicUrl?: string;
  /** Requests a minute from one address for the public join (as for bookings). */
  bookingLimit?: number;
  bookingBusiness: (slug: string) => Promise<Business & { brand_color: string | null; logo_mime: string | null; logo_version: number; waitlist_enabled: boolean }>;
  bookableStaff: (businessId: string, specialty?: string | null) => Promise<Array<{ id: string; name: string; hours: HoursRange[] }>>;
  slotsFor: (b: Business, staff: { id: string; hours: HoursRange[] }, day: string, duration: number) => Promise<number[]>;
  matchClient: (
    b: Business,
    chosen: string,
    who: { name: string; email: string; phone: string },
    ip: string,
    date: string,
    startMinute: number,
  ) => Promise<{ refused: object; clientId?: undefined; existing?: undefined; byEmail?: undefined } | { refused?: undefined; clientId: string; existing: boolean; byEmail: boolean }>;
  sendBookedEmails: (
    b: Business,
    v: { kind: "booked" | "waitlist"; clientId: string; appointmentId: string; date: string; startMinute: number; durationMinutes: number; name: string; email: string; staffName: string; formsOk: boolean },
  ) => Promise<{ emailed: boolean; changeByLink: boolean }>;
  createAppointment: (
    m: { businessId: string; userId: string },
    b: { staffUserId: string; clientId: string; serviceId?: string | null; date: string; startMinute: number; durationMinutes: number; recurrence?: null; addressId?: string | null },
    ip: string,
    source?: "staff" | "online",
  ) => Promise<{ id: string }>;
  portal: PortalSessions;
}

/** Called when time on someone's schedule is freed (a visit cancelled or moved). */
export type NotifyOpening = (o: { businessId: string; staffUserId: string; date: string; startMinute: number; durationMinutes: number }) => Promise<number>;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const times = z.array(z.enum(WAITLIST_TIME_IDS as [string, ...string[]])).max(3).default([]);
/** The longest range of days one entry can ask for. */
const MAX_DAYS = 60;

const BUSINESS_COLS = `b.id, b.name, b.display_name, b.timezone, b.contact_phone, b.phone_contact, b.text_reminders, b.text_number_id, (SELECT t.status FROM texting_addons t WHERE t.business_id = b.id) AS texting_status, b.booking_days_ahead, b.booking_notice_hours,
  b.booking_buffer_minutes, b.waitlist_enabled, b.waitlist_cutoff_hours, b.booking_enabled, b.booking_slug, b.brand_color, b.logo_mime, b.logo_version`;

export function registerWaitlist(app: FastifyInstance, deps: WaitlistDeps): NotifyOpening {
  const { db, crypto, publicUrl, bookingLimit = 5, bookingBusiness, bookableStaff, slotsFor, matchClient, sendBookedEmails, createAppointment, portal } = deps;
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  const todayIn = (tz: string) => utcToZoned(Date.now(), tz).date;
  /** Business settings as the slot finder needs them, with the waitlist cutoff as the minimum notice. */
  const withCutoff = (b: Business & { waitlist_cutoff_hours: number }): Business => ({ ...b, booking_notice_hours: b.waitlist_cutoff_hours });

  function checkRange(from: string, to: string, today: string, daysAhead: number) {
    if (to < from) throw new HttpError(400, "invalid_input", "The last day can't be before the first day.");
    if (to < today) throw new HttpError(400, "invalid_input", "Choose days from today on.");
    if (toDay(to) - toDay(from) > MAX_DAYS) throw new HttpError(400, "invalid_input", `Choose up to ${MAX_DAYS} days.`);
    if (toDay(from) > toDay(today) + daysAhead) throw new HttpError(400, "invalid_input", `Choose days within the next ${daysAhead} days.`);
  }

  async function sendLogged(businessId: string, kind: "waitlist_offer" | "waitlist_joined", clientId: string | null, visitDate: string | null, send: () => Promise<void>): Promise<boolean> {
    const log = (
      await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, visit_date, status, attempts) VALUES ($1,$2,$3,$4,'sending',1) RETURNING id", [businessId, kind, clientId, visitDate])
    ).rows[0]!.id;
    try {
      await send();
      await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      return true;
    } catch {
      await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
      return false;
    }
  }

  // ---- Settings ------------------------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/waitlist/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:read");
    const b = (await db.query("SELECT waitlist_enabled, waitlist_cutoff_hours, booking_enabled FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return { enabled: b.waitlist_enabled, cutoffHours: b.waitlist_cutoff_hours, bookingEnabled: b.booking_enabled, canManage: can(m.role, "business:manage") };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/waitlist/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z.object({ enabled: z.boolean(), cutoffHours: z.number().int().min(0).max(72) }).parse(req.body);
    await db.query("UPDATE businesses SET waitlist_enabled = $2, waitlist_cutoff_hours = $3 WHERE id = $1", [m.businessId, b.enabled, b.cutoffHours]);
    await recordAudit(db, { action: "waitlist.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { enabled: b.enabled, cutoffHours: b.cutoffHours } });
    return { ok: true };
  });

  // ---- Staff: the list, adding and removing -------------------------------------------------
  /**
   * SQL: entry `w` is visible to the user in parameter $n (see the note at the top). Where the owner says HIPAA
   * doesn't apply, everyone who takes bookings sees every entry (owner, 2026-12-11).
   */
  const entryVisible = (n: number) =>
    `(NOT EXISTS (SELECT 1 FROM businesses hb WHERE hb.id = w.business_id AND hb.hipaa)
      OR (w.client_id IS NOT NULL AND EXISTS (SELECT 1 FROM clients c WHERE c.id = w.client_id AND ${visibleSql("c", n)}))
      OR (w.client_id IS NULL AND (w.staff_user_id IS NULL OR w.staff_user_id = $${n}
        OR EXISTS (SELECT 1 FROM memberships fm WHERE fm.business_id = w.business_id AND fm.user_id = $${n} AND fm.role = 'front_desk' AND fm.agreement_signed_at IS NOT NULL))))`;

  app.get<{ Params: { id: string } }>("/api/businesses/:id/waitlist", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "phi:read");
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    const rows = (
      await db.query(
        `SELECT w.id, w.client_id, w.name_enc, w.email_enc, w.phone_enc, w.service_id, s.name AS service_name, w.staff_user_id, u.name_enc AS staff_name_enc,
                w.from_date::text AS from_date, w.to_date::text AS to_date, w.times, w.source, w.status, w.created_at, c.name_enc AS client_name_enc, c.email_enc AS client_email_enc,
                (SELECT count(*)::int FROM waitlist_offers o WHERE o.entry_id = w.id) AS offers,
                (w.client_id IS NOT NULL AND EXISTS (SELECT 1 FROM clients vc WHERE vc.id = w.client_id AND ${visibleSql("vc", 2)})) AS client_visible
           FROM waitlist_entries w JOIN services s ON s.id = w.service_id LEFT JOIN users u ON u.id = w.staff_user_id LEFT JOIN clients c ON c.id = w.client_id
          WHERE w.business_id = $1 AND w.status = 'waiting' AND w.to_date >= $3 AND ${entryVisible(2)}
          ORDER BY w.from_date, w.created_at`,
        [m.businessId, m.userId, todayIn(tz)],
      )
    ).rows;
    await recordAudit(db, { action: "waitlist.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: rows.length } });
    return {
      entries: rows.map((r) => ({
        id: r.id,
        clientId: r.client_id,
        /** Whether this person may open the client's page (with HIPAA off, others' clients are listed by name only). */
        clientVisible: r.client_visible,
        name: r.client_id ? dec(r.client_name_enc) : dec(r.name_enc),
        hasEmail: r.client_id ? !!(r.email_enc || r.client_email_enc) : true,
        email: r.client_id ? null : dec(r.email_enc),
        phone: r.client_id ? null : dec(r.phone_enc),
        serviceId: r.service_id,
        serviceName: r.service_name,
        staffUserId: r.staff_user_id,
        staffName: r.staff_name_enc ? dec(r.staff_name_enc).split(" ")[0] : null,
        fromDate: r.from_date,
        toDate: r.to_date,
        times: r.times,
        source: r.source,
        offers: r.offers,
        createdAt: r.created_at,
      })),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/waitlist", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    if (!can(m.role, "phi:read")) throw new HttpError(403, "forbidden");
    const body = z.object({ clientId: z.uuid(), serviceId: z.uuid(), staffUserId: z.uuid().nullable().default(null), fromDate: date, toDate: date, times }).parse(req.body);
    await requireClient(db, m, body.clientId);
    const b = (await db.query("SELECT timezone, booking_days_ahead FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    checkRange(body.fromDate, body.toDate, todayIn(b.timezone), Math.max(b.booking_days_ahead, 365));
    if (!(await db.query("SELECT 1 FROM services WHERE id = $1 AND business_id = $2 AND active", [body.serviceId, m.businessId])).rowCount) throw new HttpError(404, "not_found", "Choose a service.");
    if (body.staffUserId && !(await db.query("SELECT 1 FROM memberships WHERE business_id = $1 AND user_id = $2", [m.businessId, body.staffUserId])).rowCount) {
      throw new HttpError(404, "not_found", "Choose who it's with.");
    }
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO waitlist_entries (business_id, client_id, service_id, staff_user_id, from_date, to_date, times, source, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'staff',$8) RETURNING id`,
        [m.businessId, body.clientId, body.serviceId, body.staffUserId, body.fromDate, body.toDate, body.times, m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "waitlist.add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "waitlist_entry", resourceId: id, ip: req.ip, metadata: { clientId: body.clientId } });
    return reply.status(201).send({ id });
  });

  app.post<{ Params: { id: string; entryId: string } }>("/api/businesses/:id/waitlist/:entryId/remove", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "schedule:write");
    const entryId = z.uuid().safeParse(req.params.entryId);
    if (!entryId.success) throw new HttpError(404, "not_found");
    const r = await db.query(`UPDATE waitlist_entries w SET status = 'removed', ended_at = now() WHERE w.id = $3 AND w.business_id = $1 AND w.status = 'waiting' AND ${entryVisible(2)}`, [
      m.businessId, m.userId, entryId.data,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "waitlist.remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "waitlist_entry", resourceId: entryId.data, ip: req.ip });
    return { ok: true };
  });

  // ---- Public: joining from the booking page ---------------------------------------------------
  app.post<{ Params: { slug: string } }>("/api/book/:slug/waitlist", { config: { rateLimit: { max: bookingLimit, timeWindow: "1 minute" } } }, (req, reply) => join(req, reply, false));
  /** By a client signed in to the portal: on their own record. */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/waitlist", { config: { rateLimit: { max: bookingLimit, timeWindow: "1 minute" } } }, (req, reply) => join(req, reply, true));

  async function join(req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply, signedIn: boolean) {
    const b = await bookingBusiness(req.params.slug);
    const own = signedIn ? z.object({ clientId: z.uuid(), savePhone: z.boolean().optional() }).parse(req.body) : null;
    const me: PortalClient | null = own ? await portal.bookingClient(req, req.params.slug, b.id, own.clientId) : null;
    if (!b.waitlist_enabled) throw new HttpError(404, "not_found", "This business doesn't have a waitlist.");
    const body = z
      .object({
        serviceId: z.uuid(),
        staffId: z.uuid().optional(),
        fromDate: date,
        toDate: date,
        times,
        name: z.string().trim().min(2, "Enter your name.").max(120),
        email: z.email("Enter a valid email.").max(254),
        phone: z.string().trim().min(7, "Enter a phone number.").max(40),
        /** Left empty by people; filled in by spam robots. */
        website: z.string().max(200).optional(),
      })
      .parse(req.body);
    if (body.website) throw new HttpError(400, "invalid_input", "This request could not be accepted.");
    checkRange(body.fromDate, body.toDate, todayIn(b.timezone), b.booking_days_ahead);
    const svc = (await db.query("SELECT id, specialty FROM services WHERE id = $1 AND business_id = $2 AND active AND bookable", [body.serviceId, b.id])).rows[0];
    if (!svc) throw new HttpError(404, "not_found", "That service cannot be booked online.");
    if (body.staffId && !(await bookableStaff(b.id, svc.specialty)).some((s) => s.id === body.staffId)) throw new HttpError(404, "not_found", "Choose who it's with.");
    const email = body.email.trim().toLowerCase();
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO waitlist_entries (business_id, name_enc, email_enc, phone_enc, service_id, staff_user_id, from_date, to_date, times, source, client_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'online',$10) RETURNING id`,
        [b.id, crypto.encrypt(body.name), crypto.encrypt(email), crypto.encrypt(body.phone), svc.id, body.staffId ?? null, body.fromDate, body.toDate, body.times, me?.id ?? null],
      )
    ).rows[0]!.id;
    if (me && own?.savePhone) await portal.savePhone(b.id, me, body.phone, req.ip);
    await recordAudit(db, { action: "waitlist.join", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "waitlist_entry", resourceId: id, ip: req.ip, metadata: { source: "online" } });
    const mail = await mailSettings(db, crypto, b.id);
    let emailed = false;
    if (mail) {
      const msg = waitlistJoinedEmail({ name: body.name, business: b.display_name || b.name, fromDate: body.fromDate, toDate: body.toDate });
      emailed = await sendLogged(b.id, "waitlist_joined", me?.id ?? null, null, () => sendClientMail(mail, email, msg.subject, msg.text, msg.html));
    }
    // An opening that is already free now is offered right away.
    await offerFreeTimesFor(id).catch(() => 0);
    return reply.status(201).send({ ok: true, emailed });
  }

  // ---- Offering openings -----------------------------------------------------------------------
  interface Candidate {
    id: string; client_id: string | null; name_enc: string | null; email_enc: string | null; service_id: string; duration_minutes: number; specialty: string | null;
    staff_user_id: string | null; times: string[]; client_name_enc: string | null; client_email_enc: string | null;
  }

  async function loadBusiness(businessId: string) {
    return (await db.query(`SELECT ${BUSINESS_COLS} FROM businesses b WHERE b.id = $1 AND b.closed_at IS NULL`, [businessId])).rows[0] as
      | (Business & { waitlist_enabled: boolean; waitlist_cutoff_hours: number; booking_enabled: boolean; booking_slug: string | null })
      | undefined;
  }

  /** Emails one offer; returns whether an offer was made (never twice for the same entry and time). */
  async function makeOffer(b: Business & { waitlist_cutoff_hours: number }, c: Candidate, staffUserId: string, day: string, minute: number): Promise<boolean> {
    // What they typed when they joined, or (added by staff) the client's record.
    const to = dec(c.email_enc ?? c.client_email_enc);
    const name = dec(c.name_enc ?? c.client_name_enc);
    if (!to) return false;
    const base = await publicBase(db, b.id, publicUrl);
    const mail = await mailSettings(db, crypto, b.id);
    if (!base || !mail) return false;
    const token = randomToken(32);
    const expires = new Date(visitStartsAt(day, minute, b.timezone) - b.waitlist_cutoff_hours * 3_600_000);
    const offer = (
      await db.query<{ id: string }>(
        `INSERT INTO waitlist_offers (business_id, entry_id, staff_user_id, visit_date, start_minute, token_hash, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (entry_id, staff_user_id, visit_date, start_minute) DO NOTHING RETURNING id`,
        [b.id, c.id, staffUserId, day, minute, sha256(token), expires],
      )
    ).rows[0];
    if (!offer) return false;
    await recordAudit(db, { action: "waitlist.offer", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "waitlist_entry", resourceId: c.id, metadata: { offerId: offer.id } });
    const msg = waitlistOfferEmail({ name, business: b.display_name || b.name, date: day, minute, link: `${base}/waitlist#${token}` });
    await sendLogged(b.id, "waitlist_offer", c.client_id, day, () => sendClientMail(mail, to, msg.subject, msg.text, msg.html));
    return true;
  }

  /** Waiting entries that could take a time with this person on this day. */
  async function candidates(businessId: string, staffUserId: string, day: string, entryId?: string): Promise<Candidate[]> {
    return (
      await db.query<Candidate>(
        `SELECT w.id, w.client_id, w.name_enc, w.email_enc, w.service_id, s.duration_minutes, s.specialty, w.staff_user_id, w.times, c.name_enc AS client_name_enc, c.email_enc AS client_email_enc
           FROM waitlist_entries w JOIN services s ON s.id = w.service_id AND s.active LEFT JOIN clients c ON c.id = w.client_id
          WHERE w.business_id = $1 AND w.status = 'waiting' AND w.from_date <= $3 AND w.to_date >= $3 AND (w.staff_user_id IS NULL OR w.staff_user_id = $2)
            AND (w.client_id IS NULL OR (c.archived_at IS NULL AND (w.source = 'online' OR ${visibleSql("c", 2)}))) ${entryId ? "AND w.id = $4" : ""}
          ORDER BY w.created_at`,
        entryId ? [businessId, staffUserId, day, entryId] : [businessId, staffUserId, day],
      )
    ).rows;
  }

  /** The open times a waiting entry could take with this person on this day (cutoff, rooms and all). */
  async function openTimes(b: Business & { waitlist_cutoff_hours: number }, staff: { id: string; hours: HoursRange[] }, c: Candidate, day: string) {
    const t = await slotsFor(withCutoff(b), staff, day, c.duration_minutes);
    return timesWithARoom(t, await roomCalendars(db, b.id, c.service_id, day), day, c.duration_minutes);
  }

  const notifyOpening: NotifyOpening = async (o) => {
    const b = await loadBusiness(o.businessId);
    if (!b || !b.waitlist_enabled || !b.booking_enabled) return 0;
    let sent = 0;
    const staffBySpecialty = new Map<string, Awaited<ReturnType<typeof bookableStaff>>>();
    for (const c of await candidates(b.id, o.staffUserId, o.date)) {
      const key = c.specialty ?? "";
      if (!staffBySpecialty.has(key)) staffBySpecialty.set(key, await bookableStaff(b.id, c.specialty));
      const staff = staffBySpecialty.get(key)!.find((s) => s.id === o.staffUserId);
      if (!staff) continue;
      const start = offerStart(o, await openTimes(b, staff, c, o.date), c.duration_minutes, c.times);
      if (start !== null && (await makeOffer(b, c, staff.id, o.date, start))) sent += 1;
    }
    return sent;
  };

  /**
   * For a new entry: if a fitting time is already open (a cancellation came first), offer the earliest one
   * on each day of the range, up to three offers.
   */
  async function offerFreeTimesFor(entryId: string): Promise<number> {
    const e = (await db.query("SELECT business_id, from_date::text AS from_date, to_date::text AS to_date FROM waitlist_entries WHERE id = $1", [entryId])).rows[0];
    const b = e && (await loadBusiness(e.business_id));
    if (!b || !b.waitlist_enabled || !b.booking_enabled) return 0;
    let sent = 0;
    const first = Math.max(toDay(e.from_date), toDay(todayIn(b.timezone)));
    for (let d = first; d <= toDay(e.to_date) && sent < 3; d++) {
      const day = fromDay(d);
      for (const staff of await bookableStaff(b.id)) {
        const [c] = await candidates(b.id, staff.id, day, entryId);
        if (!c || !(await bookableStaff(b.id, c.specialty)).some((s) => s.id === staff.id)) continue;
        const open = (await openTimes(b, staff, c, day)).filter((t) => offerStart({ startMinute: t, durationMinutes: c.duration_minutes }, [t], c.duration_minutes, c.times) !== null);
        if (open.length && (await makeOffer(b, c, staff.id, day, open[0]!))) {
          sent += 1;
          break;
        }
      }
    }
    return sent;
  }

  // ---- Public: the offer link ------------------------------------------------------------------
  const tokenBody = z.object({ token: z.string().min(20).max(100) });
  const gone = () => new HttpError(404, "not_found", "This link no longer works. The opening may have been booked already, or it's too close to the time.");

  async function openOffer(token: string) {
    const row = (
      await db.query(
        `SELECT o.id AS offer_id, o.staff_user_id, o.visit_date::text AS visit_date, o.start_minute, o.expires_at, o.used_at, w.id AS entry_id, w.status, w.client_id, w.name_enc, w.email_enc, w.phone_enc,
                w.service_id, s.duration_minutes, s.specialty, s.place, u.name_enc AS staff_name_enc, ${BUSINESS_COLS}
           FROM waitlist_offers o JOIN waitlist_entries w ON w.id = o.entry_id JOIN services s ON s.id = w.service_id JOIN users u ON u.id = o.staff_user_id
           JOIN businesses b ON b.id = o.business_id
          WHERE o.token_hash = $1 AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!row || row.used_at || row.status !== "waiting" || new Date(row.expires_at).getTime() <= Date.now() || !row.waitlist_enabled || !row.booking_enabled) throw gone();
    return row;
  }

  /** Whether the offered time is still free (someone else may have booked it first). */
  async function stillOpen(row: Awaited<ReturnType<typeof openOffer>>): Promise<boolean> {
    const staff = (await bookableStaff(row.id, row.specialty)).find((s) => s.id === row.staff_user_id);
    if (!staff) return false;
    const c = { service_id: row.service_id, duration_minutes: row.duration_minutes } as Candidate;
    return (await openTimes(row, staff, c, row.visit_date)).includes(row.start_minute);
  }

  const needsShare = async (row: Awaited<ReturnType<typeof openOffer>>): Promise<boolean> => !!row.client_id && !(await canSeeClient(db, row.id, row.staff_user_id, row.client_id));

  /** The address of the job is asked for unless the client on the list has a main one (never shown here: this page has no sign-in). */
  const goesToClient = async (row: { id: string; place: ServicePlace }) => row.place === "client" && (await addressesOn(db, row.id));
  const askAddress = async (row: { id: string; client_id: string | null; place: ServicePlace }) => (await goesToClient(row)) && !(row.client_id && (await mainAddress(db, row.client_id)));

  app.post("/api/waitlist-offer/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const row = await openOffer(tokenBody.parse(req.body).token);
    return {
      business: row.display_name || row.name,
      palette: row.brand_color ? brandPalette(row.brand_color) : null,
      logoUrl: row.logo_mime && row.booking_slug ? `/api/book/${row.booking_slug}/logo?v=${row.logo_version}` : null,
      phone: row.contact_phone ?? "",
      phoneVia: row.phone_contact,
      date: row.visit_date,
      startMinute: row.start_minute,
      durationMinutes: row.duration_minutes,
      staffName: dec(row.staff_name_enc).split(" ")[0] ?? "",
      available: await stillOpen(row),
      /** This provider can't see the client's record yet: the page asks for the client's OK. */
      shareNeeded: await needsShare(row),
      askAddress: await askAddress(row),
      /** The job is at the main address already on their record. */
      addressOnFile: (await goesToClient(row)) && !(await askAddress(row)),
      /** By phone or video: said on the page, before and after booking. */
      remote: row.place === "remote" && (await addressesOn(db, row.id)),
      cancelPolicy: await cancelPolicyFor(db, row.id),
    };
  });

  app.post("/api/waitlist-offer/book", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = tokenBody.extend({ agreePolicy: z.literal(true, { error: "Please agree to the cancellation policy to book." }), shareOk: z.boolean().optional(), address: z.string().max(2000).optional() }).parse(req.body);
    const row = await openOffer(body.token);
    const newAddress = await askAddress(row);
    const wrong = newAddress ? addressProblem(body.address ?? "") : null;
    if (wrong) throw new HttpError(400, "invalid_input", wrong);
    const taken = () => new HttpError(409, "slot_taken", "Sorry, someone else booked this opening first. You're still on the waitlist.");
    if (!(await stillOpen(row))) throw taken();
    const b = row as Business & { id: string };
    const staffName = dec(row.staff_name_enc).split(" ")[0] ?? "";
    // The client: the record staff chose, or matched from what they typed, as for an online booking.
    let clientId: string;
    let name: string;
    let email: string;
    let formsOk = true;
    const share = await needsShare(row);
    if (share && !body.shareOk) throw new HttpError(409, "share_needed", `Please say ${staffName} may see your record, or leave this opening for someone else.`);
    if (row.client_id) {
      clientId = row.client_id;
      const c = (await db.query("SELECT name_enc, email_enc FROM clients WHERE id = $1", [clientId])).rows[0];
      name = dec(row.name_enc ?? c.name_enc);
      email = dec(row.email_enc ?? c.email_enc);
      // The forms link goes only to the address on file.
      formsOk = sameEmail(email, dec(c.email_enc));
      if (await owesFee(db, b.id, clientId)) {
        await recordAudit(db, { action: "booking.refused", outcome: "denied", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { reason: "fee_owed", source: "waitlist" } });
        throw new HttpError(409, "fee_owed", `This opening can't be booked online. Please ${b.contact_phone ? `contact ${b.display_name || b.name} at ${b.contact_phone}` : `contact ${b.display_name || b.name}`}.`);
      }
    } else {
      name = dec(row.name_enc);
      email = dec(row.email_enc);
      const matched = await matchClient(b, row.staff_user_id, { name, email, phone: dec(row.phone_enc) }, req.ip, row.visit_date, row.start_minute);
      if (matched.refused) {
        // Told by email at the address on file, as for an online booking; the page says the same as for any refusal.
        throw new HttpError(409, "not_booked", `This opening couldn't be booked online. Please check your email, or ${b.contact_phone ? `contact ${b.display_name || b.name} at ${b.contact_phone}` : `contact ${b.display_name || b.name}`}.`);
      }
      clientId = matched.clientId;
      formsOk = !(matched.existing && !matched.byEmail);
    }
    // First to book wins: the offer is claimed before booking, and released if the booking fails.
    const claimed = await db.query("UPDATE waitlist_offers SET used_at = now() WHERE id = $1 AND used_at IS NULL", [row.offer_id]);
    if (!claimed.rowCount) throw gone();
    let appointmentId: string;
    try {
      const at = newAddress ? await findOrAddAddress(db, crypto, { businessId: b.id, clientId, address: body.address!, label: "From online booking", userId: null }) : null;
      if (at?.added) await recordAudit(db, { action: "client.address_add", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { addressId: at.id, source: "waitlist" } });
      appointmentId = (
        await createAppointment(
          { businessId: b.id, userId: row.staff_user_id },
          { staffUserId: row.staff_user_id, clientId, serviceId: row.service_id, date: row.visit_date, startMinute: row.start_minute, durationMinutes: row.duration_minutes, recurrence: null, ...(at ? { addressId: at.id } : {}) },
          req.ip,
          "online",
        )
      ).id;
    } catch (err) {
      await db.query("UPDATE waitlist_offers SET used_at = NULL WHERE id = $1", [row.offer_id]);
      if (err instanceof HttpError && ["conflict", "room_conflict", "outside_hours", "time_off", "busy_personal", "fee_owed"].includes(err.code)) throw taken();
      throw err;
    }
    if (share) await portal.shareWithProvider(b.id, clientId, row.staff_user_id, req.ip);
    await db.query("UPDATE waitlist_entries SET status = 'booked', appointment_id = $2, client_id = COALESCE(client_id, $3), ended_at = now() WHERE id = $1", [row.entry_id, appointmentId, clientId]);
    // The entry's other offers stop working; it got its time.
    await db.query("UPDATE waitlist_offers SET used_at = now() WHERE entry_id = $1 AND used_at IS NULL", [row.entry_id]);
    await recordAudit(db, { action: "waitlist.book", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "appointment", resourceId: appointmentId, ip: req.ip, metadata: { entryId: row.entry_id, clientId } });
    await recordAudit(db, { action: "booking.policy_agreed", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "appointment", resourceId: appointmentId, ip: req.ip, metadata: { clientId } });
    const sent = email
      ? await sendBookedEmails(b, { kind: "waitlist", clientId, appointmentId, date: row.visit_date, startMinute: row.start_minute, durationMinutes: row.duration_minutes, name, email, staffName, formsOk })
      : { emailed: false, changeByLink: false };
    return reply.status(201).send({ ok: true, date: row.visit_date, startMinute: row.start_minute, emailed: sent.emailed, changeByLink: sent.changeByLink,
      // Add to calendar, as on the online booking screen.
      calendar: { uid: visitUid(appointmentId, row.visit_date), timezone: row.timezone, address: newAddress || !(await goesToClient(row)) ? ((await visitWhere(db, crypto, appointmentId)) ?? (await businessAddress(db, b.id))) : null } });
  });

  app.post("/api/waitlist-offer/leave", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const row = (
      await db.query(
        `SELECT w.id, w.business_id FROM waitlist_offers o JOIN waitlist_entries w ON w.id = o.entry_id WHERE o.token_hash = $1 AND w.status = 'waiting'`,
        [sha256(tokenBody.parse(req.body).token)],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, "not_found", "You're no longer on this waitlist.");
    await db.query("UPDATE waitlist_entries SET status = 'removed', ended_at = now() WHERE id = $1", [row.id]);
    await db.query("UPDATE waitlist_offers SET used_at = now() WHERE entry_id = $1 AND used_at IS NULL", [row.id]);
    await recordAudit(db, { action: "waitlist.leave", outcome: "success", actorUserId: null, businessId: row.business_id, resourceType: "waitlist_entry", resourceId: row.id, ip: req.ip });
    return { ok: true };
  });

  // ---- Last-minute openings (for a social post or an email) ----------------------------------
  app.get<{ Params: { id: string }; Querystring: { date?: string } }>("/api/businesses/:id/openings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const day = date.parse(req.query.date);
    const b = await loadBusiness(m.businessId);
    if (!b) throw new HttpError(404, "not_found");
    if (!b.booking_enabled) return { date: day, bookingOff: true, bookingPath: null, services: [] };
    const services = (
      await db.query<{ id: string; name: string; duration_minutes: number; specialty: string | null }>(
        "SELECT id, name, duration_minutes, specialty FROM services WHERE business_id = $1 AND active AND bookable ORDER BY duration_minutes, name",
        [m.businessId],
      )
    ).rows;
    const out: Array<{ id: string; name: string; durationMinutes: number; times: number[] }> = [];
    for (const s of services) {
      const set = new Set<number>();
      for (const staff of await bookableStaff(b.id, s.specialty)) for (const t of await slotsFor(b, staff, day, s.duration_minutes)) set.add(t);
      const open = timesWithARoom([...set].sort((x, y) => x - y), await roomCalendars(db, b.id, s.id, day), day, s.duration_minutes);
      out.push({ id: s.id, name: s.name, durationMinutes: s.duration_minutes, times: open });
    }
    await recordAudit(db, { action: "openings.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { date: day } });
    return { date: day, bookingOff: false, bookingPath: `/book/${b.booking_slug}`, services: out };
  });

  return notifyOpening;
}
