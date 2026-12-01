import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import QRCode from "qrcode";
import { z } from "zod";
import {
  brandPalette,
  fromDay,
  isSlug,
  openSlots,
  slugify,
  toDay,
  utcToZoned,
  type HoursRange,
  type Recurrence,
  type Schedule,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { appointmentEmail, mailSettings, sendMail } from "../email.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { emailFormsLink } from "../intake-links.js";
import { grantProvider, visibleSql } from "../client-access.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type CreateAppointment = (
  m: { businessId: string; userId: string },
  b: { staffUserId: string; clientId: string; serviceId?: string | null; date: string; startMinute: number; durationMinutes: number; recurrence?: null; allowOutsideHours?: boolean },
  ip: string,
  source?: "staff" | "online",
) => Promise<{ id: string; summary: string }>;

export function registerBooking(
  app: FastifyInstance,
  deps: { db: Db; crypto: FieldCrypto; createAppointment: CreateAppointment; conflictsFor: unknown; inTransaction: unknown; publicUrl?: string; bookingLimit?: number },
): void {
  const { db, crypto, createAppointment, publicUrl, bookingLimit = 5 } = deps;

  // ---- Owner settings ------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/booking/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (
      await db.query("SELECT name, display_name, booking_enabled, booking_slug, booking_days_ahead, booking_notice_hours, booking_buffer_minutes FROM businesses WHERE id = $1", [m.businessId])
    ).rows[0];
    const withHours = (await db.query("SELECT COUNT(DISTINCT user_id) AS n FROM staff_hours WHERE business_id = $1", [m.businessId])).rows[0].n;
    return {
      enabled: b.booking_enabled,
      slug: b.booking_slug ?? slugify(b.display_name || b.name),
      daysAhead: b.booking_days_ahead,
      noticeHours: b.booking_notice_hours,
      bufferMinutes: b.booking_buffer_minutes,
      staffWithHours: Number(withHours),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/booking/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z
      .object({
        enabled: z.boolean(),
        slug: z.string().trim().toLowerCase().refine(isSlug, "Use 3 to 50 lowercase letters, numbers and dashes, like healing-hands."),
        daysAhead: z.number().int().min(1).max(365),
        noticeHours: z.number().int().min(0).max(168),
        bufferMinutes: z.number().int().min(0).max(120),
        bookableServiceIds: z.array(z.uuid()).optional(),
      })
      .parse(req.body);
    if ((await db.query("SELECT 1 FROM businesses WHERE booking_slug = $1 AND id <> $2", [b.slug, m.businessId])).rowCount) {
      throw new HttpError(409, "slug_taken", "That booking page name is taken. Try another.");
    }
    await db.query(
      "UPDATE businesses SET booking_enabled = $2, booking_slug = $3, booking_days_ahead = $4, booking_notice_hours = $5, booking_buffer_minutes = $6 WHERE id = $1",
      [m.businessId, b.enabled, b.slug, b.daysAhead, b.noticeHours, b.bufferMinutes],
    );
    if (b.bookableServiceIds) {
      await db.query("UPDATE services SET bookable = (id = ANY($2)) WHERE business_id = $1", [m.businessId, b.bookableServiceIds]);
    }
    await recordAudit(db, { action: "booking.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { enabled: b.enabled } });
    return { ok: true };
  });

  /** A QR code of the booking page's address, for a sign at the front desk. */
  app.get<{ Params: { id: string }; Querystring: { url?: string } }>("/api/businesses/:id/booking/qr", async (req) => {
    await requireMembership(db, req, req.params.id, "business:manage");
    const url = z.url().max(300).parse(req.query.url);
    return { svg: await QRCode.toString(url, { type: "svg", margin: 1 }) };
  });

  // ---- Public booking page ----------------------------------------------------------
  async function bookingBusiness(slug: string) {
    const b = (
      await db.query(
        `SELECT id, name, display_name, brand_color, logo_mime, logo_version, timezone, booking_days_ahead, booking_notice_hours, booking_buffer_minutes, contact_phone
           FROM businesses WHERE booking_slug = $1 AND booking_enabled`,
        [slug],
      )
    ).rows[0];
    if (!b) throw new HttpError(404, "not_found", "This booking page is not available.");
    return b;
  }

  /** Staff who take online bookings: those with working hours set. */
  /** Staff who take online bookings (working hours set); with a specialty, only people of that specialty. */
  async function bookableStaff(businessId: string, specialty: string | null = null): Promise<Array<{ id: string; name: string; hours: HoursRange[] }>> {
    const rows = (
      await db.query(
        `SELECT u.id, u.name_enc, h.weekday, h.start_minute, h.end_minute, m.specialty FROM staff_hours h JOIN users u ON u.id = h.user_id
           JOIN memberships m ON m.user_id = u.id AND m.business_id = h.business_id
          WHERE h.business_id = $1 AND m.role NOT IN ('bookkeeper','front_desk') ORDER BY m.created_at`,
        [businessId],
      )
    ).rows;
    const map = new Map<string, { id: string; name: string; hours: HoursRange[] }>();
    for (const r of rows) {
      if (specialty && r.specialty !== specialty) continue;
      if (!map.has(r.id)) map.set(r.id, { id: r.id, name: crypto.decrypt(r.name_enc).split(" ")[0] ?? "", hours: [] });
      map.get(r.id)!.hours.push({ weekday: r.weekday, startMinute: r.start_minute, endMinute: r.end_minute });
    }
    return [...map.values()];
  }

  async function slotsFor(b: { id: string; timezone: string; booking_days_ahead: number; booking_notice_hours: number; booking_buffer_minutes: number }, staff: { id: string; hours: HoursRange[] }, day: string, duration: number) {
    const now = Date.now();
    const today = utcToZoned(now, b.timezone).date;
    if (day < today || toDay(day) > toDay(today) + b.booking_days_ahead) return [];
    // Earliest start: now plus the minimum notice, in the business's time zone.
    const earliest = utcToZoned(now + b.booking_notice_hours * 3_600_000, b.timezone);
    if (earliest.date > day) return [];
    const earliestMinute = earliest.date === day ? earliest.minute : null;
    const booked = (
      await db.query<{ start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
        `SELECT start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments
          WHERE business_id = $1 AND staff_user_id = $2 AND cancelled_at IS NULL AND start_date <= $3 AND ${mayOccurOnOrAfter("", 4)}`,
        [b.id, staff.id, fromDay(toDay(day) + 1), fromDay(toDay(day) - 1)],
      )
    ).rows.map((a): Schedule => ({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }));
    const timeOff = (
      await db.query<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM staff_time_off WHERE business_id = $1 AND user_id = $2 AND start_date <= $3 AND end_date >= $3", [b.id, staff.id, day])
    ).rows.map((t) => ({ startDate: t.start_date, endDate: t.end_date }));
    return openSlots({ date: day, durationMinutes: duration, hours: staff.hours, booked, timeOff, bufferMinutes: b.booking_buffer_minutes, earliestMinute });
  }

  app.get<{ Params: { slug: string } }>("/api/book/:slug", async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const services = (await db.query("SELECT id, name, duration_minutes, price_cents FROM services WHERE business_id = $1 AND active AND bookable ORDER BY duration_minutes, name", [b.id])).rows;
    const staff = await bookableStaff(b.id);
    return {
      name: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime ? `/api/book/${req.params.slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      today: utcToZoned(Date.now(), b.timezone).date,
      daysAhead: b.booking_days_ahead,
      services: services.map((s) => ({ id: s.id, name: s.name, durationMinutes: s.duration_minutes, priceCents: s.price_cents })),
      staff: staff.map((s) => ({ id: s.id, name: s.name })),
    };
  });

  app.get<{ Params: { slug: string } }>("/api/book/:slug/logo", async (req, reply) => {
    const b = await bookingBusiness(req.params.slug);
    const logo = (await db.query("SELECT logo, logo_mime FROM businesses WHERE id = $1", [b.id])).rows[0];
    if (!logo?.logo) throw new HttpError(404, "not_found");
    return reply.header("Content-Type", logo.logo_mime).send(logo.logo);
  });

  app.get<{ Params: { slug: string }; Querystring: { serviceId?: string; date?: string; staffId?: string } }>("/api/book/:slug/slots", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const q = z.object({ serviceId: z.uuid(), date, staffId: z.uuid().optional() }).parse(req.query);
    const svc = (await db.query("SELECT duration_minutes, specialty FROM services WHERE id = $1 AND business_id = $2 AND active AND bookable", [q.serviceId, b.id])).rows[0];
    if (!svc) throw new HttpError(404, "not_found", "That service cannot be booked online.");
    const staff = (await bookableStaff(b.id, svc.specialty)).filter((s) => !q.staffId || s.id === q.staffId);
    const times = new Set<number>();
    for (const s of staff) for (const t of await slotsFor(b, s, q.date, svc.duration_minutes)) times.add(t);
    return { date: q.date, times: [...times].sort((x, y) => x - y) };
  });

  app.post<{ Params: { slug: string } }>("/api/book/:slug", { config: { rateLimit: { max: bookingLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = await bookingBusiness(req.params.slug);
    const body = z
      .object({
        serviceId: z.uuid(),
        date,
        startMinute: z.number().int().min(0).max(1439),
        staffId: z.uuid().optional(),
        name: z.string().trim().min(2, "Enter your name.").max(120),
        email: z.email("Enter a valid email.").max(254),
        phone: z.string().trim().min(7, "Enter a phone number.").max(40),
        /** Left empty by people; filled in by spam robots. */
        website: z.string().max(200).optional(),
      })
      .parse(req.body);
    if (body.website) throw new HttpError(400, "invalid_input", "This booking could not be accepted.");
    const svc = (await db.query("SELECT id, duration_minutes, specialty FROM services WHERE id = $1 AND business_id = $2 AND active AND bookable", [body.serviceId, b.id])).rows[0];
    if (!svc) throw new HttpError(404, "not_found", "That service cannot be booked online.");

    // Recheck the time is still open (someone may have just taken it), then pick who is free
    // (only people of the service's specialty).
    const staff = (await bookableStaff(b.id, svc.specialty)).filter((s) => !body.staffId || s.id === body.staffId);
    let chosen: string | null = null;
    for (const s of staff) {
      if ((await slotsFor(b, s, body.date, svc.duration_minutes)).includes(body.startMinute)) {
        chosen = s.id;
        break;
      }
    }
    if (!chosen) throw new HttpError(409, "slot_taken", "Sorry, that time was just taken. Please choose another.");

    // Find the client by email or phone, or add them.
    const email = body.email.trim().toLowerCase();
    const digits = body.phone.replace(/\D/g, "");
    // Only among the chosen provider's own clients (and those shared with them): another provider's client record
    // is not handed over without the client's OK, so a new record is made for this provider instead.
    const existing = (
      await db.query(`SELECT c.id, c.email_enc, c.phone_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`, [b.id, chosen])
    ).rows.find(
      (c) => (c.email_enc && crypto.decrypt(c.email_enc).toLowerCase() === email) || (c.phone_enc && digits.length >= 7 && crypto.decrypt(c.phone_enc).replace(/\D/g, "").endsWith(digits.slice(-10))),
    );
    let clientId: string;
    if (existing) {
      clientId = existing.id;
      if (!existing.email_enc) await db.query("UPDATE clients SET email_enc = $2 WHERE id = $1", [clientId, crypto.encrypt(email)]);
    } else {
      clientId = (
        await db.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, phone_enc, email_enc) VALUES ($1,$2,$3,$4) RETURNING id", [
          b.id, crypto.encrypt(body.name), crypto.encrypt(body.phone), crypto.encrypt(email),
        ])
      ).rows[0]!.id;
      await grantProvider(db, b.id, clientId, chosen, "booking", null);
      await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { source: "online" } });
    }

    // Book with the normal checks: double-booking (all future dates) and working hours.
    let result: { id: string };
    try {
      result = await createAppointment(
        { businessId: b.id, userId: chosen },
        { staffUserId: chosen, clientId, serviceId: svc.id, date: body.date, startMinute: body.startMinute, durationMinutes: svc.duration_minutes, recurrence: null },
        req.ip,
        "online",
      );
    } catch (err) {
      if (err instanceof HttpError && (err.code === "conflict" || err.code === "outside_hours" || err.code === "time_off")) {
        throw new HttpError(409, "slot_taken", "Sorry, that time is no longer available. Please choose another.");
      }
      throw err;
    }

    // Confirmation email (best effort; the booking stands either way).
    let emailed = false;
    const mail = await mailSettings(db, crypto, b.id);
    if (mail) {
      const log = (
        await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,'confirmation',$2,$3,$4,'sending',1) RETURNING id", [
          b.id, clientId, result.id, body.date,
        ])
      ).rows[0]!.id;
      // The forms link when the client still needs forms. Its address never comes from this public request.
      const formsLink = await emailFormsLink(db, { businessId: b.id, clientId, visitDate: body.date, source: "booking", publicUrl }).catch(() => null);
      const msg = appointmentEmail("confirmation", { clientName: body.name, business: b.display_name || b.name, date: body.date, minute: body.startMinute, phone: b.contact_phone, formsLink });
      try {
        await sendMail(mail, email, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
        emailed = true;
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'confirmation could not be sent' WHERE id = $1", [log]);
      }
    }
    return reply.status(201).send({ ok: true, date: body.date, startMinute: body.startMinute, emailed });
  });
}

export type { PoolClient };
