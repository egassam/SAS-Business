import { firstName, greeting, parentNameSql } from "../family.js";
import { requireOpenToClients } from "../hipaa-agreement.js";
import { addressesOn, addressRows, findOrAddAddress, visitAddress, visitWhere } from "../addresses.js";
import { lessonsOn, moveMakeup } from "../lessons.js";
import { videoBlocks } from "../video-times.js";
import { recordAdBooking } from "./ads.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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
  addressProblem,
  clientMayChange,
  occurrenceDays,
  timesWithARoom, reachBy, type TextingStatus } from "@sas/core";
import { OFFERS_TEXTS } from "../texting.js";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { cancelPolicyFor } from "../cancel-policy.js";
import { owesFee } from "../owed-fees.js";
import { portalUrl } from "../portal-link.js";
import { loadSurcharge } from "../surcharge.js";
import { acceptsReplies, appointmentEmail, bookingNotMadeEmail, businessNoticeEmail, mailSettings, sendMail, type MailSettings, sendClientMail } from "../email.js";
import { changeLinkPossible, emailChangeLink, visitStartsAt } from "../visit-links.js";
import { sha256 } from "../crypto.js";
import type * as S from "./scheduling.js";
import { mayOccurOnOrAfter } from "../appointment-range.js";
import { emailFormsLink } from "../intake-links.js";
import { canSeeClient, grantProvider, visibleSql } from "../client-access.js";
import { portalSessions, sameDigits, sameEmail, type PortalClient } from "../portal-session.js";
import { assignRoom, roomCalendars } from "../rooms.js";
import { classBlocks } from "../class-times.js";
import { registerWaitlist, type NotifyOpening } from "./waitlist.js";
import { depositCents, keepDeposit, moveDeposit, recordDepositPaid, refundDeposit } from "../deposits.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { publicBase } from "../intake-links.js";
import { businessAddress, calendarNote, emailCalendarFile, visitUid } from "../visit-calendar.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type CreateAppointment = (
  m: { businessId: string; userId: string },
  b: { staffUserId: string; clientId: string; serviceId?: string | null; date: string; startMinute: number; durationMinutes: number; recurrence?: null; allowOutsideHours?: boolean; addressId?: string | null },
  ip: string,
  source?: "staff" | "online",
) => Promise<{ id: string; summary: string }>;

export function registerBooking(
  app: FastifyInstance,
  deps: {
    db: Db;
    crypto: FieldCrypto;
    stripe: StripeApi;
    createAppointment: CreateAppointment;
    conflictsFor: typeof S.conflictsFor;
    conflictError: typeof S.conflictError;
    availabilityProblem: typeof S.availabilityProblem;
    inTransaction: typeof S.inTransaction;
    publicUrl?: string;
    bookingLimit?: number;
    /** Texts are being sent (SMS_PROVIDER). */
    textingAvailable?: boolean;
  },
): NotifyOpening {
  const { db, crypto, stripe, createAppointment, conflictsFor, conflictError, availabilityProblem, inTransaction, publicUrl, bookingLimit = 5, textingAvailable = false } = deps;

  // ---- Owner settings ------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/booking/settings", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = (
      await db.query("SELECT name, display_name, booking_enabled, portal_enabled, portal_testing, booking_slug, booking_days_ahead, booking_notice_hours, booking_buffer_minutes FROM businesses WHERE id = $1", [m.businessId])
    ).rows[0];
    const withHours = (await db.query("SELECT COUNT(DISTINCT user_id) AS n FROM staff_hours WHERE business_id = $1", [m.businessId])).rows[0].n;
    return {
      enabled: b.booking_enabled,
      portalEnabled: b.portal_enabled,
      /** Only invited clients can sign in; other emails and pages leave the portal out. */
      portalTesting: b.portal_testing,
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
        /** The client portal (/portal/<slug>); left out keeps it as it is. */
        portalEnabled: z.boolean().optional(),
        /** Testing: only invited clients can sign in (owner, 2026-12-14); left out keeps it as it is. */
        portalTesting: z.boolean().optional(),
      })
      .parse(req.body);
    if ((await db.query("SELECT 1 FROM businesses WHERE booking_slug = $1 AND id <> $2", [b.slug, m.businessId])).rowCount) {
      throw new HttpError(409, "slug_taken", "That booking page name is taken. Try another.");
    }
    await db.query(
      "UPDATE businesses SET booking_enabled = $2, booking_slug = $3, booking_days_ahead = $4, booking_notice_hours = $5, booking_buffer_minutes = $6 WHERE id = $1",
      [m.businessId, b.enabled, b.slug, b.daysAhead, b.noticeHours, b.bufferMinutes],
    );
    if (b.portalEnabled !== undefined) await db.query("UPDATE businesses SET portal_enabled = $2 WHERE id = $1", [m.businessId, b.portalEnabled]);
    if (b.portalTesting !== undefined) await db.query("UPDATE businesses SET portal_testing = $2 WHERE id = $1", [m.businessId, b.portalTesting]);
    if (b.bookableServiceIds) {
      await db.query("UPDATE services SET bookable = (id = ANY($2)) WHERE business_id = $1", [m.businessId, b.bookableServiceIds]);
    }
    await recordAudit(db, { action: "booking.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { enabled: b.enabled, ...(b.portalEnabled !== undefined ? { portal: b.portalEnabled } : {}), ...(b.portalTesting !== undefined ? { portalTesting: b.portalTesting } : {}) } });
    return { ok: true };
  });

  /** A QR code of the booking page's address, for a sign at the front desk. */
  app.get<{ Params: { id: string }; Querystring: { url?: string } }>("/api/businesses/:id/booking/qr", async (req) => {
    await requireMembership(db, req, req.params.id, "business:manage");
    const url = z.url().max(300).parse(req.query.url);
    return { svg: await QRCode.toString(url, { type: "svg", margin: 4 }) };
  });

  async function recordTextConsent(businessId: string, clientId: string, ip: string) {
    await db.query("UPDATE clients SET text_ok = true, text_ok_at = now(), text_ok_source = 'booking' WHERE id = $1", [clientId]);
    await recordAudit(db, { action: "client.text_consent", outcome: "success", actorUserId: null, businessId, resourceType: "client", resourceId: clientId, ip, metadata: { source: "booking", ok: true } });
  }

  /** An unpaid no-show or late-cancel charge: nothing is booked, and why is told by email, only at the address on file. */
  async function refusedForFee(
    b: { id: string; name: string; display_name: string | null; contact_phone: string | null; phone_contact: string },
    clientId: string,
    /** Their email on file ("" when there is none). */
    onFile: string,
    visitDate: string,
    startMinute: number,
    ip: string,
  ): Promise<boolean> {
    if (!(await owesFee(db, b.id, clientId))) return false;
    await recordAudit(db, { action: "booking.refused", outcome: "denied", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: ip, metadata: { reason: "fee_owed" } });
    const mail = await mailSettings(db, crypto, b.id);
    if (mail && onFile) {
      const msg = bookingNotMadeEmail({ business: b.display_name || b.name, date: visitDate, minute: startMinute, phone: b.contact_phone, phoneVia: b.phone_contact, canReply: acceptsReplies(mail) });
      const log = (
        await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, visit_date, status, attempts) VALUES ($1,'booking_refused',$2,$3,'sending',1) RETURNING id", [b.id, clientId, visitDate])
      ).rows[0]!.id;
      try {
        await sendClientMail(mail, onFile, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
      }
    }
    return true;
  }

  /**
   * Finds the client by email or phone among the provider's own clients, or adds them (online booking and
   * waitlist bookings). With an unpaid no-show or late-cancel charge nothing is booked: the client is told by
   * email at the address on file, and `refused` is the answer the page shows: "couldn't be booked online",
   * never the reason (the match may come from a phone number anyone can type).
   */
  async function matchClient(
    b: { id: string; name: string; display_name: string | null; timezone: string; contact_phone: string | null; phone_contact: string; text_reminders?: boolean; text_number_id?: string | null; texting_status?: TextingStatus | null },
    chosen: string,
    who: { name: string; email: string; phone: string; textOk?: boolean },
    ip: string,
    visitDate: string,
    startMinute: number,
  ): Promise<{ refused: { status: "not_booked"; ok: false }; clientId?: undefined; existing?: undefined; byEmail?: undefined } | { refused?: undefined; clientId: string; existing: boolean; byEmail: boolean }> {
    const body = { ...who, date: visitDate, startMinute };
    // Find the client by email or phone, or add them.
    const email = body.email.trim().toLowerCase();
    const digits = body.phone.replace(/\D/g, "");
    // Only among the chosen provider's own clients (and those shared with them): another provider's client record
    // is not handed over without the client's OK, so a new record is made for this provider instead.
    const existingRows = (
      await db.query(`SELECT c.id, c.email_enc, c.phone_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)} ORDER BY c.parent_id IS NOT NULL, c.created_at`, [b.id, chosen])
    ).rows;
    // A match by email is the person on file (the confirmation goes to that address). A match by phone alone is
    // not proof: anyone can type a phone number, so it books on that record but never writes the typed email onto
    // it and never sends that record's forms link to the typed address. A full 10-digit number is needed.
    const byEmail = existingRows.find((c) => c.email_enc && crypto.decrypt(c.email_enc).toLowerCase() === email);
    const existing =
      byEmail ?? existingRows.find((c) => c.phone_enc && digits.length >= 10 && crypto.decrypt(c.phone_enc).replace(/\D/g, "").slice(-10) === digits.slice(-10));
    // The cancellation policy: an unpaid no-show or late-cancel charge is paid before booking again.
    // The answer stays general, so it says nothing about whether this person is a client.
    // The page says it couldn't be booked online (owner, 2026-12-20: "Show the true result"), without the reason:
    // a match can come from a phone number anyone can type. Why is told by email, only at the address on file.
    if (existing && (await refusedForFee(b, existing.id, existing.email_enc ? crypto.decrypt(existing.email_enc) : "", visitDate, startMinute, ip))) return { refused: { status: "not_booked", ok: false } };
    let clientId: string;
    if (existing) {
      clientId = existing.id;
      // Consent counts for the number on file only when it's the number they typed, on a record matched by email.
      const onFilePhone = existing.phone_enc ? crypto.decrypt(existing.phone_enc).replace(/\D/g, "").slice(-10) : "";
      if (body.textOk && offersTexts(b) && byEmail && digits.length >= 10 && onFilePhone === digits.slice(-10)) await recordTextConsent(b.id, clientId, ip);
    } else {
      clientId = (
        await db.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, phone_enc, email_enc) VALUES ($1,$2,$3,$4) RETURNING id", [
          b.id, crypto.encrypt(body.name), crypto.encrypt(body.phone), crypto.encrypt(email),
        ])
      ).rows[0]!.id;
      if (body.textOk && offersTexts(b)) await recordTextConsent(b.id, clientId, ip);
      await grantProvider(db, b.id, clientId, chosen, "booking", null);
      await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: ip, metadata: { source: "online" } });
    }

    return { clientId, existing: !!existing, byEmail: !!byEmail };
  }

  const normal = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");
  /**
   * The parent's student with this name (owner, 2026-12-24: the parent books, each student has their own record), or a new
   * one under them. Only among the chosen provider's own clients, as for the parent.
   */
  async function studentOf(b: { id: string }, clientId: string, chosen: string, name: string, ip: string): Promise<{ id: string; existing: boolean; email: string }> {
    const c = (await db.query<{ parent_id: string | null; name_enc: string }>("SELECT parent_id, name_enc FROM clients WHERE id = $1", [clientId])).rows[0]!;
    if (normal(crypto.decrypt(c.name_enc)) === normal(name)) return { id: clientId, existing: true, email: "" };
    const parentId = c.parent_id ?? clientId;
    const students = (await db.query<{ id: string; name_enc: string; email_enc: string | null }>(`SELECT c.id, c.name_enc, c.email_enc FROM clients c WHERE c.parent_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`, [parentId, chosen])).rows;
    const have = students.find((s) => normal(crypto.decrypt(s.name_enc)) === normal(name));
    if (have) return { id: have.id, existing: true, email: have.email_enc ? crypto.decrypt(have.email_enc) : "" };
    if (students.length >= 20) throw new HttpError(409, "too_many", "Please contact the business to add another student.");
    const id = (await db.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, parent_id) VALUES ($1,$2,$3) RETURNING id", [b.id, crypto.encrypt(name), parentId])).rows[0]!.id;
    await grantProvider(db, b.id, id, chosen, "booking", null);
    await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: id, ip, metadata: { source: "online", parentId } });
    return { id, existing: false, email: "" };
  }

  /**
   * After a booking (online, or an opening from the waitlist): the notice to the business's own mailbox and the
   * client's confirmation. Best effort; the booking stands either way.
   */
  async function sendBookedEmails(
    b: { id: string; name: string; display_name: string | null; timezone: string; contact_phone: string | null; phone_contact: string },
    v: {
      kind: "booked" | "waitlist"; clientId: string; appointmentId: string; date: string; startMinute: number; durationMinutes: number; name: string; email: string; staffName: string; formsOk: boolean;
      /** The student, when a parent books for them. */
      forName?: string;
      /** The forms link is also shown on the booking screen: only for a client record made by this booking. */
      showForms?: boolean;
    },
  ): Promise<{ emailed: boolean; changeByLink: boolean; formsLink: string | null }> {
    const body = { date: v.date, startMinute: v.startMinute, name: v.name };
    const result = { id: v.appointmentId };
    const { clientId, email } = v;
    // Confirmation email (best effort; the booking stands either way).
    let emailed = false;
    let changeByLink = false;
    const mail = await mailSettings(db, crypto, b.id);
    const where = await visitWhere(db, crypto, result.id);
    // The forms link when the client still needs forms. Its address never comes from this public request.
    // Not for a phone-only match: that record's forms would go to an address it doesn't have on file.
    const formsLink = !v.formsOk || (!mail && !v.showForms) ? null : await emailFormsLink(db, { businessId: b.id, clientId, visitDate: body.date, source: "booking", publicUrl }).catch(() => null);
    if (mail) {
      // Tell the business (its own mailbox): the date, time and who it's with, no client name.
      const notice = businessNoticeEmail({ kind: v.kind, staffName: v.staffName, date: body.date, minute: body.startMinute });
      const noticeLog = (
        await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,'business_notice',$2,$3,$4,'sending',1) RETURNING id", [
          b.id, clientId, result.id, body.date,
        ])
      ).rows[0]!.id;
      try {
        await sendMail(mail, mail.fromAddress, notice.subject, notice.text, notice.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [noticeLog]);
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [noticeLog]);
      }
      const log = (
        await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,'confirmation',$2,$3,$4,'sending',1) RETURNING id", [
          b.id, clientId, result.id, body.date,
        ])
      ).rows[0]!.id;
      const changeLink = await emailChangeLink(db, { businessId: b.id, appointmentId: result.id, visitDate: body.date, startMinute: body.startMinute, timezone: b.timezone, publicUrl }).catch(() => null);
      const msg = appointmentEmail("confirmation", { where, clientName: body.name, ...(v.forName ? { forName: v.forName } : {}), business: b.display_name || b.name, date: body.date, minute: body.startMinute, phone: b.contact_phone, phoneVia: b.phone_contact, formsLink, changeLink, canReply: acceptsReplies(mail), policy: await cancelPolicyFor(db, b.id), surcharge: (await loadSurcharge(db, b.id)).notice, portalLink: await portalUrl(db, b.id, publicUrl).catch(() => null) });
      try {
        // Add to calendar (owner, 2026-12-20): the provider and time, never the service.
        const ics = emailCalendarFile({
          uid: visitUid(result.id, body.date), date: body.date, startMinute: body.startMinute, durationMinutes: v.durationMinutes, timezone: b.timezone,
          business: b.display_name || b.name, staffName: v.staffName === "your team" ? null : v.staffName, address: where ?? (await businessAddress(db, b.id)), note: calendarNote(b.contact_phone),
        });
        await sendClientMail(mail, email, msg.subject, msg.text, msg.html, [ics]);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
        emailed = true;
        changeByLink = changeLink !== null;
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'confirmation could not be sent' WHERE id = $1", [log]);
      }
    }
    return { emailed, changeByLink, formsLink: v.showForms ? formsLink : null };
  }

  /** How many openings "Soonest openings" shows. */
  const SOONEST_COUNT = 5;

  /** Clients can agree to reminder texts: the owner turned them on and the business has its own number. */
  const offersTexts = (b: { text_reminders?: boolean; text_number_id?: string | null; texting_status?: TextingStatus | null }) => !!b.text_reminders && !!b.text_number_id && !!b.texting_status && OFFERS_TEXTS.includes(b.texting_status);

  // ---- Public booking page ----------------------------------------------------------
  async function bookingBusiness(slug: string) {
    const b = (
      await db.query(
        `SELECT id, name, display_name, brand_color, logo_mime, logo_version, timezone, booking_days_ahead, booking_notice_hours, booking_buffer_minutes, contact_phone, phone_contact, portal_enabled, portal_testing, text_reminders, text_number_id, (SELECT t.status FROM texting_addons t WHERE t.business_id = businesses.id) AS texting_status,
                stripe_secret_enc, stripe_publishable_key, (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL) AS takes_cards,
                (online_gifts_enabled AND stripe_secret_enc IS NOT NULL) AS gifts_online, waitlist_enabled,
                (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND EXISTS (SELECT 1 FROM membership_plans mp WHERE mp.business_id = businesses.id AND mp.active AND mp.online)) AS join_online
           FROM businesses WHERE booking_slug = $1 AND booking_enabled AND closed_at IS NULL`,
        [slug],
      )
    ).rows[0];
    if (!b) throw new HttpError(404, "not_found", "This booking page is not available.");
    await requireOpenToClients(db, b.id);
    return b;
  }

  /** Staff who take online bookings: those with working hours set. */
  /** Staff who take online bookings (working hours set); with a specialty, only people of that specialty. */
  async function bookableStaff(businessId: string, specialty: string | null = null): Promise<Array<{ id: string; name: string; hours: HoursRange[] }>> {
    const rows = (
      await db.query(
        `SELECT u.id, u.name_enc, h.weekday, h.start_minute, h.end_minute, m.specialty FROM staff_hours h JOIN users u ON u.id = h.user_id
           JOIN memberships m ON m.user_id = u.id AND m.business_id = h.business_id
          WHERE h.business_id = $1 AND m.role NOT IN ('bookkeeper','accountant','front_desk') ORDER BY m.created_at`,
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

  /** Open start times for one person on a day. `exclude`: a visit being moved, so its own time counts as free. */
  async function slotsFor(
    b: { id: string; timezone: string; booking_days_ahead: number; booking_notice_hours: number; booking_buffer_minutes: number },
    staff: { id: string; hours: HoursRange[] },
    day: string,
    duration: number,
    exclude?: { appointmentId: string; date: string },
  ) {
    const now = Date.now();
    const today = utcToZoned(now, b.timezone).date;
    if (day < today || toDay(day) > toDay(today) + b.booking_days_ahead) return [];
    // Earliest start: now plus the minimum notice, in the business's time zone.
    const earliest = utcToZoned(now + b.booking_notice_hours * 3_600_000, b.timezone);
    if (earliest.date > day) return [];
    const earliestMinute = earliest.date === day ? earliest.minute : null;
    const booked = (
      await db.query<{ id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
        `SELECT id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments
          WHERE business_id = $1 AND staff_user_id = $2 AND cancelled_at IS NULL AND start_date <= $3 AND ${mayOccurOnOrAfter("", 4)}`,
        [b.id, staff.id, fromDay(toDay(day) + 1), fromDay(toDay(day) - 1)],
      )
    ).rows
      .filter((a) => !(exclude && a.id === exclude.appointmentId && !a.recurrence))
      .map((a): Schedule => ({
        startDate: a.start_date,
        startMinute: a.start_minute,
        durationMinutes: a.duration_minutes,
        recurrence: a.recurrence,
        skipDates: exclude && a.id === exclude.appointmentId ? [...a.skip_dates, exclude.date] : a.skip_dates,
      }));
    const timeOff = (
      await db.query<{ start_date: string; end_date: string }>("SELECT start_date, end_date FROM staff_time_off WHERE business_id = $1 AND user_id = $2 AND start_date <= $3 AND end_date >= $3", [b.id, staff.id, day])
    ).rows.map((t) => ({ startDate: t.start_date, endDate: t.end_date }));
    // Busy times from the person's own calendar (calendar sync) are never offered online.
    for (const r of (
      await db.query<{ start_date: string; start_minute: number; duration_minutes: number }>(
        "SELECT start_date, start_minute, duration_minutes FROM calendar_busy WHERE business_id = $1 AND user_id = $2 AND start_date BETWEEN $3 AND $4",
        [b.id, staff.id, fromDay(toDay(day) - 1), day],
      )
    ).rows) booked.push({ startDate: r.start_date, startMinute: r.start_minute, durationMinutes: r.duration_minutes, recurrence: null });
    // Neither is the time they set aside to answer form-check videos (owner, 2026-12-23).
    for (const v of await videoBlocks(db, b.id, fromDay(toDay(day) - 1), day, staff.id)) booked.push({ startDate: v.date, startMinute: v.startMinute, durationMinutes: v.durationMinutes, recurrence: null });
    // Group classes this person teaches are never offered for online booking.
    for (const blk of await classBlocks(db, b.id, fromDay(toDay(day) - 1), { staffUserId: staff.id })) booked.push(blk.schedule);
    return openSlots({ date: day, durationMinutes: duration, hours: staff.hours, booked, timeOff, bufferMinutes: b.booking_buffer_minutes, earliestMinute });
  }

  const portal = portalSessions({ db, crypto });
  const notifyOpening = registerWaitlist(app, { db, crypto, publicUrl, bookingLimit, bookingBusiness, bookableStaff, slotsFor, matchClient, sendBookedEmails, createAppointment, portal });

  app.get<{ Params: { slug: string } }>("/api/book/:slug", async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const services = (await db.query("SELECT id, name, duration_minutes, price_cents, deposit_kind, deposit_value, specialty, place FROM services WHERE business_id = $1 AND active AND bookable ORDER BY duration_minutes, name", [b.id])).rows;
    // Deposits only when the business takes cards online (Stripe connected).
    const deposit = (s: { price_cents: number; deposit_kind: string | null; deposit_value: number | null }) => (b.takes_cards ? depositCents(s) : 0);
    const staff = await bookableStaff(b.id);
    const withPlaces = await addressesOn(db, b.id);
    // Who offers each service (people of its specialty), for "Who would you like?".
    const bySpecialty = new Map<string, string[]>();
    for (const s of services) {
      const key = s.specialty ?? "";
      if (!bySpecialty.has(key)) bySpecialty.set(key, (await bookableStaff(b.id, s.specialty)).map((p) => p.id));
    }
    return {
      name: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime ? `/api/book/${req.params.slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      phoneVia: b.phone_contact,
      today: utcToZoned(Date.now(), b.timezone).date,
      daysAhead: b.booking_days_ahead,
      services: services.map((s) => ({ id: s.id, name: s.name, durationMinutes: s.duration_minutes, priceCents: s.price_cents, depositCents: deposit(s), /** Where it happens; null where the business doesn't use job addresses. */ place: withPlaces ? s.place : null, staffIds: bySpecialty.get(s.specialty ?? "") ?? [] })),
      /** Stripe's public key, for the card form, when a service takes a deposit. */
      publishableKey: services.some((s) => deposit(s) > 0) ? b.stripe_publishable_key : null,
      staff: staff.map((s) => ({ id: s.id, name: s.name })),
      // In testing (only invited clients) the booking page doesn't link to the portal.
      portalPath: b.portal_enabled && !b.portal_testing ? `/portal/${req.params.slug}` : null,
      giftPath: b.gifts_online ? `/gift/${req.params.slug}` : null,
      /** The membership Join page, when plans are offered online. */
      joinPath: b.join_online ? `/join/${req.params.slug}` : null,
      /** The page offers "Text me reminders" (the client agrees by ticking it). */
      textReminders: offersTexts(b),
      /** Clients can agree now; texts start once the carriers approve the number. */
      textsSoon: !textingAvailable || b.texting_status !== "on",
      /** Shown before booking; the client agrees to it to book. */
      cancelPolicy: await cancelPolicyFor(db, b.id),
      /** The credit card surcharge notice (told in advance), or null when there is none. */
      surchargeNotice: (await loadSurcharge(db, b.id)).notice,
      /** "Join the waitlist" when no time fits. */
      waitlist: b.waitlist_enabled,
      /** Lessons: a parent can book for their child. */
      students: await lessonsOn(db, b.id),
      /** The business comes to the client: booking asks for the address of the job (for services with place "client"). */
      askAddress: withPlaces,
      /** The business page's address, for Directions after booking (owner, 2026-12-20), or null. */
      address: await businessAddress(db, b.id),
    };
  });

  /**
   * The cancellation policy alone, for the business's own website (another address), so it
   * always matches the settings. Public information only; no cookies, read-only.
   */
  app.get<{ Params: { slug: string } }>("/api/book/:slug/policy", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = await bookingBusiness(req.params.slug);
    reply.header("Access-Control-Allow-Origin", "*").header("Cache-Control", "public, max-age=300");
    return { business: b.display_name || b.name, lines: await cancelPolicyFor(db, b.id) };
  });

  app.get<{ Params: { slug: string } }>("/api/book/:slug/logo", async (req, reply) => {
    const b = await bookingBusiness(req.params.slug);
    const logo = (await db.query("SELECT logo, logo_mime FROM businesses WHERE id = $1", [b.id])).rows[0];
    if (!logo?.logo) throw new HttpError(404, "not_found");
    return reply.header("Content-Type", logo.logo_mime).send(logo.logo);
  });

  /** Open start times on one day for a service, with anyone who offers it (or only `staffId`), where a room is free too. */
  async function openTimes(b: Awaited<ReturnType<typeof bookingBusiness>>, serviceId: string, day: string, staffId?: string) {
    const svc = (await db.query("SELECT duration_minutes, specialty FROM services WHERE id = $1 AND business_id = $2 AND active AND bookable", [serviceId, b.id])).rows[0];
    if (!svc) throw new HttpError(404, "not_found", "That service cannot be booked online.");
    const staff = (await bookableStaff(b.id, svc.specialty)).filter((s) => !staffId || s.id === staffId);
    const times = new Set<number>();
    for (const s of staff) for (const t of await slotsFor(b, s, day, svc.duration_minutes)) times.add(t);
    if (!times.size) return [];
    // Only times when a room the service uses is free too.
    const rooms = await roomCalendars(db, b.id, serviceId, day);
    return timesWithARoom([...times].sort((x, y) => x - y), rooms, day, svc.duration_minutes);
  }

  app.get<{ Params: { slug: string }; Querystring: { serviceId?: string; date?: string; staffId?: string } }>("/api/book/:slug/slots", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const q = z.object({ serviceId: z.uuid(), date, staffId: z.uuid().optional() }).parse(req.query);
    return { date: q.date, times: await openTimes(b, q.serviceId, q.date, q.staffId) };
  });

  /**
   * Soonest openings (owner, 2026-12-20: "next available booking"): the next 5 open times for a service,
   * any day within the booking window, with anyone who offers it or only the chosen person.
   */
  app.get<{ Params: { slug: string }; Querystring: { serviceId?: string; staffId?: string } }>("/api/book/:slug/soonest", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const q = z.object({ serviceId: z.uuid(), staffId: z.uuid().optional() }).parse(req.query);
    const today = utcToZoned(Date.now(), b.timezone).date;
    const openings: Array<{ date: string; startMinute: number }> = [];
    for (let i = 0; i <= b.booking_days_ahead && openings.length < SOONEST_COUNT; i++) {
      const d = fromDay(toDay(today) + i);
      for (const t of await openTimes(b, q.serviceId, d, q.staffId)) {
        if (openings.length >= SOONEST_COUNT) break;
        openings.push({ date: d, startMinute: t });
      }
    }
    return { openings };
  });

  app.post<{ Params: { slug: string } }>("/api/book/:slug", { config: { rateLimit: { max: bookingLimit, timeWindow: "1 minute" } } }, (req, reply) => bookOnline(req, reply, false));

  /**
   * The same booking by a client signed in to the portal (owner, 2026-12-23): always on their own record, whatever
   * email or phone they type. Under /api/portal, the only place the portal's cookie is sent.
   */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/book", { config: { rateLimit: { max: bookingLimit, timeWindow: "1 minute" } } }, (req, reply) => bookOnline(req, reply, true));

  async function bookOnline(req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply, signedIn: boolean) {
    const b = await bookingBusiness(req.params.slug);
    const own = signedIn
      ? z.object({ clientId: z.uuid(), /** The provider the client agreed may see their record. */ shareWith: z.uuid().optional(), savePhone: z.boolean().optional() }).parse(req.body)
      : null;
    let me: PortalClient | null = own ? await portal.bookingClient(req, req.params.slug, b.id, own.clientId) : null;
    const body = z
      .object({
        serviceId: z.uuid(),
        date,
        startMinute: z.number().int().min(0).max(1439),
        staffId: z.uuid().optional(),
        name: z.string().trim().min(2, "Enter your name.").max(120),
        email: z.email("Enter a valid email.").max(254),
        phone: z.string().trim().min(7, "Enter a phone number.").max(40),
        /** A parent booking for their child (businesses that give lessons). */
        studentName: z.string().trim().max(120).optional(),
        /** Where the job is (businesses that use job addresses): typed, or one of the signed-in client's own. */
        address: z.string().max(2000).optional(),
        addressId: z.uuid().optional(),
        /** Left empty by people; filled in by spam robots. */
        website: z.string().max(200).optional(),
        /** The code of the ad whose link brought them here (counted for that ad; never sent anywhere). */
        ad: z.string().max(40).optional(),
        /** The client agreed to the cancellation policy shown on the page. */
        agreePolicy: z.literal(true, { error: "Please agree to the cancellation policy to book." }),
        /** The client ticked "Text me appointment reminders" (consent, kept with when and how). */
        textOk: z.boolean().optional(),
        /** The card for the deposit (Stripe's confirmation token), when the service takes one. */
        confirmationTokenId: z.string().regex(/^ctoken_\w{1,200}$/).optional(),
      })
      .parse(req.body);
    if (body.website) throw new HttpError(400, "invalid_input", "This booking could not be accepted.");
    const svc = (await db.query("SELECT id, duration_minutes, specialty, price_cents, deposit_kind, deposit_value, place FROM services WHERE id = $1 AND business_id = $2 AND active AND bookable", [body.serviceId, b.id])).rows[0];
    if (!svc) throw new HttpError(404, "not_found", "That service cannot be booked online.");
    const depositDue = b.takes_cards ? depositCents(svc) : 0;
    if (depositDue > 0 && !body.confirmationTokenId) throw new HttpError(400, "invalid_input", "Enter your card to pay the deposit.");

    const forStudent = body.studentName && normal(body.studentName) !== normal(body.name) && (await lessonsOn(db, b.id)) ? body.studentName : "";
    // A child already on file here is that child, not a second record.
    if (me && forStudent) me = (await portal.session(req, await portal.business(req.params.slug))).clients.find((c) => normal(c.name) === normal(forStudent)) ?? me;

    // Where the job is: always asked when the business goes to the client, before anything is booked or charged.
    let jobAddress: string | null = null;
    if (svc.place === "client" && (await addressesOn(db, b.id))) {
      if (me && body.addressId) {
        const row = (await addressRows(db, me.id)).find((a) => a.id === body.addressId);
        if (!row) throw new HttpError(400, "invalid_input", "Choose one of your addresses, or type a new one.");
        jobAddress = crypto.decrypt(row.address_enc);
      } else {
        const problem = addressProblem(body.address ?? "");
        if (problem) throw new HttpError(400, "invalid_input", problem);
        jobAddress = body.address!.trim();
      }
    }

    // Recheck the time is still open (someone may have just taken it), then pick who is free
    // (only people of the service's specialty).
    const staff = (await bookableStaff(b.id, svc.specialty)).filter((s) => !body.staffId || s.id === body.staffId);
    // A signed-in client who chose "Anyone" goes first to someone who already sees their record.
    const knows = new Set<string>();
    if (me) for (const s of staff) if (await canSeeClient(db, b.id, s.id, me.id)) knows.add(s.id);
    if (me) staff.sort((x, y) => Number(knows.has(y.id)) - Number(knows.has(x.id)));
    let chosen: string | null = null;
    for (const s of staff) {
      if ((await slotsFor(b, s, body.date, svc.duration_minutes)).includes(body.startMinute)) {
        chosen = s.id;
        break;
      }
    }
    if (!chosen || !timesWithARoom([body.startMinute], await roomCalendars(db, b.id, svc.id, body.date), body.date, svc.duration_minutes).length) {
      throw new HttpError(409, "slot_taken", "Sorry, that time was just taken. Please choose another.");
    }

    const email = body.email.trim().toLowerCase();
    // Their record isn't handed to a provider who can't see it without their OK, so they're asked first.
    const share = !!me && !knows.has(chosen);
    if (share && own?.shareWith !== chosen) {
      return reply.status(200).send({ status: "share_needed", staffId: chosen, staffName: staff.find((s) => s.id === chosen)!.name });
    }
    let matched: Awaited<ReturnType<typeof matchClient>>;
    if (me) {
      if (await refusedForFee(b, me.id, me.email, body.date, body.startMinute, req.ip)) return reply.status(200).send({ status: "not_booked", ok: false });
      // Their forms link goes only to the address on file, as for anyone else.
      matched = { clientId: me.id, existing: true, byEmail: sameEmail(me.email, email) };
    } else {
      matched = await matchClient(b, chosen, body, req.ip, body.date, body.startMinute);
    }
    if (matched.refused) return reply.status(200).send(matched.refused);
    const { byEmail } = matched;
    let { clientId, existing } = matched;
    if (forStudent) {
      const student = await studentOf(b, clientId, chosen, forStudent, req.ip);
      if (student.id !== clientId) {
        if (student.existing && (await refusedForFee(b, student.id, student.email, body.date, body.startMinute, req.ip))) return reply.status(200).send({ status: "not_booked", ok: false });
        ({ id: clientId, existing } = student);
      }
    }
    // Who the emails greet, and whose lesson it is. Someone not signed in only ever sees the names they typed.
    const names = me && !forStudent ? greeting(crypto, (await db.query(`SELECT c.name_enc, ${parentNameSql("c")} FROM clients c WHERE c.id = $1`, [clientId])).rows[0]) : { clientName: body.name, ...(forStudent ? { forName: firstName(forStudent) } : {}) };
    if (!names.forName) names.clientName = body.name;

    let addressId: string | null = null;
    if (jobAddress) {
      const a = await findOrAddAddress(db, crypto, { businessId: b.id, clientId, address: jobAddress, label: "From online booking", userId: null });
      addressId = a.id;
      if (a.added) await recordAudit(db, { action: "client.address_add", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { addressId, source: "online" } });
    }

    // Book with the normal checks: double-booking (all future dates) and working hours.
    let result: { id: string };
    try {
      result = await createAppointment(
        { businessId: b.id, userId: chosen },
        { staffUserId: chosen, clientId, serviceId: svc.id, date: body.date, startMinute: body.startMinute, durationMinutes: svc.duration_minutes, recurrence: null, addressId },
        req.ip,
        "online",
      );
    } catch (err) {
      if (err instanceof HttpError && (err.code === "conflict" || err.code === "room_conflict" || err.code === "outside_hours" || err.code === "time_off" || err.code === "busy_personal")) {
        throw new HttpError(409, "slot_taken", "Sorry, that time is no longer available. Please choose another.");
      }
      throw err;
    }
    if (me) {
      if (share) await portal.shareWithProvider(b.id, me.id, chosen, req.ip);
      if (own?.savePhone) await portal.savePhone(b.id, me, body.phone, req.ip);
      if (body.textOk && offersTexts(b) && body.phone.replace(/\D/g, "").length >= 10 && (own?.savePhone || sameDigits(body.phone, me.phone))) await recordTextConsent(b.id, me.id, req.ip);
    }
    await recordAdBooking(db, b.id, body.ad, result.id, !existing).catch(() => undefined);
    // Kept as proof the client agreed to the cancellation policy (ids only).
    await recordAudit(db, { action: "booking.policy_agreed", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "appointment", resourceId: result.id, ip: req.ip, metadata: { clientId } });

    const formsOk = !(existing && !byEmail);
    if (depositDue > 0) {
      // The time is held while the card is charged; let go after 30 minutes unpaid (background jobs).
      const depositId = (
        await db.query<{ id: string }>(
          "INSERT INTO booking_deposits (business_id, client_id, appointment_id, visit_date, amount_cents, forms_ok) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
          [b.id, clientId, result.id, body.date, depositDue, formsOk],
        )
      ).rows[0]!.id;
      let intent: StripeIntent;
      try {
        intent = await stripe.charge(crypto.decrypt(b.stripe_secret_enc), {
          amountCents: depositDue, confirmationTokenId: body.confirmationTokenId!, orderId: depositId, idempotencyKey: `deposit-${depositId}`,
          returnUrl: `${(await publicBase(db, b.id, publicUrl)) ?? ""}/book/${req.params.slug}?deposit=${depositId}`,
        });
      } catch (err) {
        await letGo(depositId);
        if (err instanceof StripeError && err.type === "card_error") return reply.status(201).send({ status: "failed", message: err.message || "The card was declined. Nothing was charged." });
        throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Nothing was charged. Please try again.");
      }
      await db.query("UPDATE booking_deposits SET payment_intent_id = $2 WHERE id = $1", [depositId, intent.id]);
      return reply.status(201).send(await settleDeposit(depositId, intent, { name: names.clientName, forName: names.forName, email, isNew: !existing }));
    }
    const staffName = staff.find((s) => s.id === chosen)?.name ?? "your team";
    const { emailed, changeByLink, formsLink } = await sendBookedEmails(b, {
      kind: "booked", clientId, appointmentId: result.id, date: body.date, startMinute: body.startMinute, durationMinutes: svc.duration_minutes, name: names.clientName, ...(names.forName ? { forName: names.forName } : {}), email,
      staffName, formsOk, showForms: !existing,
    });
    return reply.status(201).send({
      status: "booked", ok: true, date: body.date, startMinute: body.startMinute, emailed, changeByLink, depositCents: 0,
      ...bookedExtras({ appointmentId: result.id, date: body.date, timezone: b.timezone, durationMinutes: svc.duration_minutes, staffName, formsLink, jobAddress: await visitAddress(db, crypto, result.id), remote: svc.place === "remote" && (await addressesOn(db, b.id)) }),
    });
  }

  /** What the "You're booked" screen needs beyond the time: who, the calendar file's id, and the forms link for a new client. */
  function bookedExtras(v: { appointmentId: string; date: string; timezone: string; durationMinutes: number; staffName: string; formsLink: string | null; jobAddress: string | null; remote: boolean }) {
    return {
      staffName: v.staffName === "your team" ? null : v.staffName,
      formsLink: v.formsLink,
      /** Where the job is, for the screen and the calendar file. */
      jobAddress: v.jobAddress,
      remote: v.remote,
      calendar: { uid: visitUid(v.appointmentId, v.date), timezone: v.timezone, durationMinutes: v.durationMinutes },
    };
  }

  /** A deposit that wasn't paid: the held time is let go. */
  async function letGo(depositId: string) {
    const d = (await db.query<{ appointment_id: string }>("UPDATE booking_deposits SET status = 'failed', settled_at = now() WHERE id = $1 AND status = 'paying' RETURNING appointment_id", [depositId])).rows[0];
    if (d) await db.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1 AND cancelled_at IS NULL AND recurrence IS NULL", [d.appointment_id]);
  }

  type Booked =
    | ({ status: "booked"; ok: true; date: string; startMinute: number; emailed: boolean; changeByLink: boolean; depositCents: number } & Partial<ReturnType<typeof bookedExtras>>)
    | { status: "action"; depositId: string; clientSecret: string }
    | { status: "failed"; message: string };

  /** Finishes a booking from Stripe's answer for its deposit: on the client's account, then the emails. */
  async function settleDeposit(depositId: string, intent: StripeIntent, contact?: { name: string; forName?: string; email: string; isNew: boolean }): Promise<Booked> {
    if (intent.status === "requires_action" || intent.status === "processing") return { status: "action", depositId, clientSecret: intent.client_secret ?? "" };
    if (intent.status !== "succeeded") {
      await letGo(depositId);
      return { status: "failed", message: intent.last_payment_error?.message ?? "The card didn't go through. Nothing was charged, and the time wasn't booked." };
    }
    const d = (
      await db.query(
        `SELECT d.id, d.business_id, d.client_id, d.appointment_id, d.visit_date, d.amount_cents, d.forms_ok, a.start_minute, a.staff_user_id, a.duration_minutes, a.place, b.timezone
           FROM booking_deposits d JOIN appointments a ON a.id = d.appointment_id JOIN businesses b ON b.id = d.business_id WHERE d.id = $1`,
        [depositId],
      )
    ).rows[0];
    const today = utcToZoned(Date.now(), d.timezone).date;
    const r = await recordDepositPaid(db, depositId, intent, today);
    if (r === "cancelled") {
      // The hold ran out while the bank checked: the money goes straight back.
      await refundDeposit(db, crypto, stripe, { appointmentId: d.appointment_id, visitDate: d.visit_date, userId: null, today });
      return { status: "failed", message: "The time was let go while your bank checked the card, so the deposit is being refunded. Please book again." };
    }
    await recordAudit(db, { action: "booking.deposit_paid", outcome: "success", actorUserId: null, businessId: d.business_id, resourceType: "appointment", resourceId: d.appointment_id, metadata: { depositId, amountCents: d.amount_cents } });
    let emailed = false;
    let changeByLink = false;
    let formsLink: string | null = null;
    let staffName = "your team";
    if (r === "paid") {
      const biz = (await db.query("SELECT id, name, display_name, timezone, contact_phone, phone_contact FROM businesses WHERE id = $1", [d.business_id])).rows[0];
      const client = (await db.query<{ name_enc: string; parent_name_enc: string | null; email_enc: string | null }>(`SELECT c.name_enc, ${parentNameSql("c")}, c.email_enc FROM clients c WHERE c.id = $1`, [d.client_id])).rows[0]!;
      const known = greeting(crypto, client);
      staffName = (await bookableStaff(d.business_id)).find((s) => s.id === d.staff_user_id)?.name ?? "your team";
      // The address typed on the page; after the bank's check, the one on file.
      const to = contact ?? (client.email_enc ? { name: known.clientName, forName: known.forName, email: crypto.decrypt(client.email_enc) } : null);
      if (to) {
        ({ emailed, changeByLink, formsLink } = await sendBookedEmails(biz, {
          kind: "booked", clientId: d.client_id, appointmentId: d.appointment_id, date: d.visit_date, startMinute: d.start_minute, durationMinutes: d.duration_minutes,
          name: to.name, ...(to.forName ? { forName: to.forName } : {}), email: to.email, staffName, formsOk: d.forms_ok, showForms: !!contact?.isNew,
        }));
      }
    }
    return {
      status: "booked", ok: true, date: d.visit_date, startMinute: d.start_minute, emailed, changeByLink, depositCents: d.amount_cents,
      ...bookedExtras({ appointmentId: d.appointment_id, date: d.visit_date, timezone: d.timezone, durationMinutes: d.duration_minutes, staffName, formsLink, jobAddress: await visitAddress(db, crypto, d.appointment_id), remote: d.place === "remote" && (await addressesOn(db, d.business_id)) }),
    };
  }

  /** After the bank's check (3-D Secure): finishes the booking from Stripe's answer. */
  app.post<{ Params: { slug: string } }>("/api/book/:slug/deposit/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = await bookingBusiness(req.params.slug);
    const { depositId } = z.object({ depositId: z.uuid() }).parse(req.body);
    const d = (await db.query<{ payment_intent_id: string | null }>("SELECT payment_intent_id FROM booking_deposits WHERE id = $1 AND business_id = $2", [depositId, b.id])).rows[0];
    if (!d?.payment_intent_id || !b.stripe_secret_enc) throw new HttpError(404, "not_found");
    return settleDeposit(depositId, await stripe.intent(crypto.decrypt(b.stripe_secret_enc), d.payment_intent_id));
  });

  // ---- Clients cancel or reschedule one visit from the link in their email -------------------
  // The token travels in request bodies (the page keeps it after "#"), never in a URL.
  const tokenBody = z.object({ token: z.string().min(20).max(100) });
  const gone = () => new HttpError(404, "not_found", "This link no longer works. Your appointment may have been changed already. Please contact the business.");

  interface OpenVisit {
    linkId: string;
    appointment: S.AppointmentRow;
    date: string;
    startsAt: number;
    business: {
      id: string; name: string; display_name: string | null; brand_color: string | null; logo_mime: string | null; logo_version: number; booking_slug: string | null; booking_enabled: boolean;
      timezone: string; booking_days_ahead: number; booking_notice_hours: number; booking_buffer_minutes: number; contact_phone: string | null; phone_contact: string;
    };
    staff: { id: string; name: string; hours: HoursRange[] };
  }

  async function openVisit(token: string): Promise<OpenVisit> {
    const row = (
      await db.query(
        `SELECT l.id AS link_id, l.visit_date, a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, a.room_id, a.address_id, a.place,
                b.id AS business_id, b.name, b.display_name, b.brand_color, b.logo_mime, b.logo_version, b.booking_slug, b.booking_enabled, b.timezone,
                b.booking_days_ahead, b.booking_notice_hours, b.booking_buffer_minutes, b.contact_phone, b.phone_contact, u.name_enc AS staff_name_enc
           FROM visit_links l JOIN appointments a ON a.id = l.appointment_id JOIN businesses b ON b.id = l.business_id JOIN users u ON u.id = a.staff_user_id
          WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND a.cancelled_at IS NULL AND b.closed_at IS NULL`,
        [sha256(token)],
      )
    ).rows[0];
    if (!row) throw gone();
    const appointment: S.AppointmentRow = {
      id: row.id, staff_user_id: row.staff_user_id, client_id: row.client_id, service_id: row.service_id, start_date: row.start_date,
      start_minute: row.start_minute, duration_minutes: row.duration_minutes, recurrence: row.recurrence, skip_dates: row.skip_dates, room_id: row.room_id, address_id: row.address_id, place: row.place,
    };
    // The visit must still be on the schedule on that date (staff may have moved or cancelled it).
    const schedule: Schedule = { startDate: row.start_date, startMinute: row.start_minute, durationMinutes: row.duration_minutes, recurrence: row.recurrence, skipDates: row.skip_dates };
    if (!occurrenceDays(schedule, toDay(row.visit_date), toDay(row.visit_date) + 1).length) throw gone();
    const hours = (
      await db.query<{ weekday: number; start_minute: number; end_minute: number }>("SELECT weekday, start_minute, end_minute FROM staff_hours WHERE business_id = $1 AND user_id = $2", [
        row.business_id, row.staff_user_id,
      ])
    ).rows.map((h): HoursRange => ({ weekday: h.weekday as HoursRange["weekday"], startMinute: h.start_minute, endMinute: h.end_minute }));
    return {
      linkId: row.link_id,
      appointment,
      date: row.visit_date,
      startsAt: visitStartsAt(row.visit_date, row.start_minute, row.timezone),
      business: { ...row, id: row.business_id },
      staff: { id: row.staff_user_id, name: crypto.decrypt(row.staff_name_enc).split(" ")[0] ?? "", hours },
    };
  }

  function tooLate(v: OpenVisit): HttpError {
    const phone = v.business.contact_phone;
    return new HttpError(409, "too_late", `It is less than 24 hours before your appointment, so it can't be changed online. Please ${phone ? reachBy(v.business.phone_contact, phone) : "contact the business"}.`);
  }

  /** Emails the client and the business after a change (best effort; the change stands either way). */
  async function sendChangeEmails(v: OpenVisit, change: { kind: "cancelled" } | { kind: "moved"; appointmentId: string; date: string; minute: number }) {
    const mail = await mailSettings(db, crypto, v.business.id);
    if (!mail) return;
    const business = v.business.display_name || v.business.name;
    const client = (await db.query<{ name_enc: string; parent_name_enc: string | null; email_enc: string | null }>(`SELECT c.name_enc, ${parentNameSql("c")}, c.email_enc FROM clients c WHERE c.id = $1`, [v.appointment.client_id])).rows[0];
    const send = async (kind: "client_change" | "business_notice", to: string, msg: { subject: string; text: string; html: string }, visitDate: string, appointmentId: string) => {
      const log = (
        await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,$2,$3,$4,$5,'sending',1) RETURNING id", [
          v.business.id, kind, v.appointment.client_id, appointmentId, visitDate,
        ])
      ).rows[0]!.id;
      try {
        await (kind === "client_change" ? sendClientMail : sendMail)(mail as MailSettings, to, msg.subject, msg.text, msg.html);
        await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      } catch {
        await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
      }
    };
    if (client?.email_enc) {
      const base = { ...greeting(crypto, client), business, phone: v.business.contact_phone, phoneVia: v.business.phone_contact, canReply: acceptsReplies(mail as MailSettings) };
      const msg =
        change.kind === "cancelled"
          ? appointmentEmail("cancelled", { ...base, date: v.date, minute: v.appointment.start_minute })
          : appointmentEmail("moved", {
              ...base,
              where: await visitWhere(db, crypto, change.appointmentId),
              portalLink: await portalUrl(db, v.business.id, publicUrl).catch(() => null),
              policy: await cancelPolicyFor(db, v.business.id),
              date: change.date,
              minute: change.minute,
              changeLink: await emailChangeLink(db, { businessId: v.business.id, appointmentId: change.appointmentId, visitDate: change.date, startMinute: change.minute, timezone: v.business.timezone, publicUrl }).catch(() => null),
            });
      await send("client_change", crypto.decrypt(client.email_enc), msg, change.kind === "moved" ? change.date : v.date, change.kind === "moved" ? change.appointmentId : v.appointment.id);
    }
    const notice = businessNoticeEmail(
      change.kind === "cancelled"
        ? { kind: "cancelled", staffName: v.staff.name, date: v.date, minute: v.appointment.start_minute }
        : { kind: "moved", staffName: v.staff.name, date: v.date, minute: v.appointment.start_minute, newDate: change.date, newMinute: change.minute },
    );
    await send("business_notice", mail.fromAddress, notice, v.date, v.appointment.id);
  }

  app.post("/api/visit/open", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const v = await openVisit(tokenBody.parse(req.body).token);
    const b = v.business;
    return {
      business: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime && b.booking_enabled && b.booking_slug ? `/api/book/${b.booking_slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      phoneVia: b.phone_contact,
      date: v.date,
      startMinute: v.appointment.start_minute,
      durationMinutes: v.appointment.duration_minutes,
      staffName: v.staff.name,
      canChange: clientMayChange(v.startsAt, Date.now()),
      canReschedule: v.staff.hours.length > 0,
      today: utcToZoned(Date.now(), b.timezone).date,
      daysAhead: b.booking_days_ahead,
      cancelPolicy: await cancelPolicyFor(db, b.id),
    };
  });

  app.post("/api/visit/slots", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const body = tokenBody.extend({ date }).parse(req.body);
    const v = await openVisit(body.token);
    if (!clientMayChange(v.startsAt, Date.now())) throw tooLate(v);
    const exclude = { appointmentId: v.appointment.id, date: v.date };
    const staffTimes = await slotsFor(v.business, v.staff, body.date, v.appointment.duration_minutes, exclude);
    const times = timesWithARoom(staffTimes, await roomCalendars(db, v.business.id, v.appointment.service_id, body.date, exclude), body.date, v.appointment.duration_minutes);
    // The visit's own time is not a change.
    return { date: body.date, times: times.filter((t) => !(body.date === v.date && t === v.appointment.start_minute)) };
  });

  app.post("/api/visit/cancel", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const v = await openVisit(tokenBody.parse(req.body).token);
    if (!clientMayChange(v.startsAt, Date.now())) throw tooLate(v);
    const today = utcToZoned(Date.now(), v.business.timezone).date;
    // Only a visit with an online deposit counts the policy's window here (a fee stays the business's call).
    const hours = (await db.query<{ h: number }>("SELECT late_cancel_hours AS h FROM businesses WHERE id = $1", [v.business.id])).rows[0]!.h;
    const hasDeposit = (await db.query("SELECT 1 FROM booking_deposits WHERE appointment_id = $1 AND visit_date = $2 AND status = 'paid'", [v.appointment.id, v.date])).rowCount! > 0;
    const late = hasDeposit && v.startsAt - Date.now() < hours * 3_600_000;
    let kept = 0;
    await inTransaction(db, async (c) => {
      const used = await c.query("UPDATE visit_links SET used_at = now() WHERE id = $1 AND used_at IS NULL", [v.linkId]);
      if (!used.rowCount) throw gone();
      // Only this visit: a repeating series keeps going (stopping it stays with the business).
      if (v.appointment.recurrence) await c.query("UPDATE appointments SET skip_dates = array_append(skip_dates, $2) WHERE id = $1", [v.appointment.id, v.date]);
      else await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [v.appointment.id]);
      // An online deposit is kept inside the cancellation policy's window (recorded as a late
      // cancellation, by the owner's rules); before it, it goes back to the card below.
      if (late) {
        const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [v.business.id])).rows[0]!.user_id;
        await c.query(
          `INSERT INTO visit_outcomes (business_id, appointment_id, client_id, visit_date, kind, created_by, fee_cents, fee_status)
           VALUES ($1,$2,$3,$4,'late_cancel',$5,0,'none') ON CONFLICT (appointment_id, visit_date) DO NOTHING`,
          [v.business.id, v.appointment.id, v.appointment.client_id, v.date, owner],
        );
        kept = await keepDeposit(c, crypto, { businessId: v.business.id, appointmentId: v.appointment.id, visitDate: v.date, userId: owner, today, reason: "late_cancel" });
      }
    });
    const refunded = late ? 0 : await refundDeposit(db, crypto, stripe, { appointmentId: v.appointment.id, visitDate: v.date, userId: null, today });
    await recordAudit(db, {
      action: "appointment.client_cancel", outcome: "success", actorUserId: null, businessId: v.business.id, resourceType: "appointment", resourceId: v.appointment.id, ip: req.ip,
      metadata: { date: v.date, source: "email_link", depositKeptCents: kept, depositRefundedCents: refunded ?? 0 },
    });
    await sendChangeEmails(v, { kind: "cancelled" });
    await notifyOpening({ businessId: v.business.id, staffUserId: v.staff.id, date: v.date, startMinute: v.appointment.start_minute, durationMinutes: v.appointment.duration_minutes }).catch(() => 0);
    return { ok: true, date: v.date, startMinute: v.appointment.start_minute, depositKeptCents: kept, depositRefundedCents: refunded ?? 0 };
  });

  app.post("/api/visit/move", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const body = tokenBody.extend({ date, startMinute: z.number().int().min(0).max(1439) }).parse(req.body);
    const v = await openVisit(body.token);
    if (!clientMayChange(v.startsAt, Date.now())) throw tooLate(v);
    const open = await slotsFor(v.business, v.staff, body.date, v.appointment.duration_minutes, { appointmentId: v.appointment.id, date: v.date });
    if (!open.includes(body.startMinute) || (body.date === v.date && body.startMinute === v.appointment.start_minute)) {
      throw new HttpError(409, "slot_taken", "Sorry, that time is not available. Please choose another.");
    }
    const moved: Schedule = { startDate: body.date, startMinute: body.startMinute, durationMinutes: v.appointment.duration_minutes, recurrence: null };
    let newId: string;
    try {
      newId = await inTransaction(db, async (c) => {
        const used = await c.query("UPDATE visit_links SET used_at = now() WHERE id = $1 AND used_at IS NULL", [v.linkId]);
        if (!used.rowCount) throw gone();
        // Free the old time first (same as a move by staff), then book the new one with the full checks.
        if (v.appointment.recurrence) await c.query("UPDATE appointments SET skip_dates = array_append(skip_dates, $2) WHERE id = $1", [v.appointment.id, v.date]);
        else await c.query("UPDATE appointments SET cancelled_at = now() WHERE id = $1", [v.appointment.id]);
        const conflicts = await conflictsFor(c, v.business.id, v.staff.id, v.appointment.client_id, moved, undefined, { online: true });
        if (conflicts.length) throw conflictError(conflicts);
        const problem = await availabilityProblem(c, v.business.id, v.staff.id, moved);
        if (problem) throw problem;
        const roomId = await assignRoom(c, v.business.id, { serviceId: v.appointment.service_id, schedule: moved, prefer: v.appointment.room_id });
        const id = (
          await c.query<{ id: string }>(
            `INSERT INTO appointments (business_id, staff_user_id, client_id, service_id, start_date, start_minute, duration_minutes, created_by, source, room_id, address_id, place)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$2,'online',$8,$9,$10) RETURNING id`,
            [v.business.id, v.staff.id, v.appointment.client_id, v.appointment.service_id, body.date, body.startMinute, v.appointment.duration_minutes, roomId, v.appointment.address_id, v.appointment.place],
          )
        ).rows[0]!.id;
        await moveDeposit(c, { appointmentId: v.appointment.id, date: v.date }, { appointmentId: id, date: body.date });
        await moveMakeup(c, { appointmentId: v.appointment.id }, { appointmentId: id, date: body.date });
        return id;
      });
    } catch (err) {
      if (err instanceof HttpError && (err.code === "conflict" || err.code === "room_conflict" || err.code === "outside_hours" || err.code === "time_off" || err.code === "busy_personal")) {
        throw new HttpError(409, "slot_taken", "Sorry, that time is no longer available. Please choose another.");
      }
      throw err;
    }
    await recordAudit(db, {
      action: "appointment.client_move", outcome: "success", actorUserId: null, businessId: v.business.id, resourceType: "appointment", resourceId: v.appointment.id, ip: req.ip,
      metadata: { date: v.date, newAppointmentId: newId, source: "email_link" },
    });
    await sendChangeEmails(v, { kind: "moved", appointmentId: newId, date: body.date, minute: body.startMinute });
    await notifyOpening({ businessId: v.business.id, staffUserId: v.staff.id, date: v.date, startMinute: v.appointment.start_minute, durationMinutes: v.appointment.duration_minutes }).catch(() => 0);
    return { ok: true, date: body.date, startMinute: body.startMinute };
  });

  return notifyOpening;
}

export type { PoolClient };
