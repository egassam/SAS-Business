import { randomInt } from "node:crypto";
import { PORTAL_COOKIE } from "../practice-view.js";
import { portalSessions, type PortalBusiness, type PortalClient } from "../portal-session.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { visitWhereText, brandPalette, clientMayChange, fromDay, occurrenceDays, toDay, utcToZoned, type Schedule, reachBy } from "@sas/core";
import { addressesOn, addressesOnSql, addressRows } from "../addresses.js";
import { businessAddress } from "../visit-calendar.js";
import { recordAudit } from "../audit.js";
import { HttpError, maskEmail } from "../auth.js";
import { systemMailSettings } from "../code-mail.js";
import { cookieSecure, type Config } from "../config.js";
import { randomToken, sha256, type FieldCrypto } from "../crypto.js";
import { storedName } from "../encrypt-names.js";
import type { Db } from "../db.js";
import { mailSettings, sendClientMail } from "../email.js";
import { formsNeeded } from "../intake-links.js";
import { newVisitToken, visitStartsAt } from "../visit-links.js";
import type { StripeApi } from "../stripe.js";
import { onMembership } from "./memberships.js";
import { portalOwed, registerPortalExtras } from "./portal-pay.js";
import { registerPortalWorkouts } from "./portal-workouts.js";
import { registerPortalStatements } from "./statements.js";

/**
 * The client portal. A business's clients sign in with a 6-digit code emailed to the
 * address the business has on file, then see their own visits (and change or cancel
 * them through the same private links as in emails), fill in forms that are due, see
 * receipts, and choose which emails they get.
 *
 * HIPAA: a session sees only the clients of that business whose email matches the one
 * that received the code. Only keyed hashes of the email and code are stored; the
 * session cookie is httpOnly and sent only to /api/portal. Every sign-in, view and
 * change is in the activity log with ids only.
 */

export { PORTAL_COOKIE };
const CODE_MINUTES = 10;
const CODE_MAX_TRIES = 5;
const CODE_RESEND_SECONDS = 30;
const MAX_HOURS = 8;

/** Emails a 6-digit code: to sign in, or (purpose "email_change") to confirm a new email address. */
export type PortalMailer = (to: string, business: { id: string; name: string }, code: string, purpose?: "sign_in" | "email_change" | "workouts") => Promise<void>;

/** Sends codes from the business's own email, or the app's when it has none. */
export function defaultPortalMailer(db: Db, crypto: FieldCrypto, config: Config): PortalMailer {
  return async (to, business, code, purpose = "sign_in") => {
    const settings = (await mailSettings(db, crypto, business.id)) ?? systemMailSettings(config);
    if (!settings) throw new HttpError(503, "email_not_set_up", "Codes can't be emailed yet. Please contact the business.");
    const what =
      purpose === "email_change" ? `to confirm this as your new email address at ${business.name}` : purpose === "workouts" ? `to sign this phone in at ${business.name}` : `to sign in to ${business.name}'s client portal`;
    const text = `${code} is your code ${what}. It works for ${CODE_MINUTES} minutes.\n\nIf you didn't ask for it, you can ignore this email.`;
    const html = `<p><strong style="font-size:1.4em;letter-spacing:0.1em">${code}</strong></p><p>Your code ${escapeHtml(what)}. It works for ${CODE_MINUTES} minutes.</p><p>If you didn't ask for it, you can ignore this email.</p>`;
    await sendClientMail(settings, to, purpose === "email_change" ? `${code} is your code to confirm your email` : `${code} is your sign-in code`, text, html);
  };
}

const slugParam = z.object({ slug: z.string().min(1).max(60) });
const emailBody = z.object({ email: z.email("Enter your email address, like name@example.com.").max(254) });

export type { PortalBusiness, PortalClient };

export function registerPortal(app: FastifyInstance, deps: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi; mailer?: PortalMailer; /** Videos in workouts are set up. */ videosOn: boolean }): void {
  const { db, crypto, config } = deps;

  const mailer = deps.mailer ?? defaultPortalMailer(db, crypto, config);

  const { emailHash, business, clientsFor, signInClients, session } = portalSessions({ db, crypto });
  const codeHash = (businessId: string, hash: string, code: string) => crypto.lookup(`portal-code:${businessId}:${hash}:${code}`);

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(PORTAL_COOKIE, token, { path: "/api/portal", httpOnly: true, sameSite: "strict", secure: cookieSecure(config), maxAge: MAX_HOURS * 3600 });

  // ---- Public: the portal's front page --------------------------------------------
  app.get<{ Params: { slug: string } }>("/api/portal/:slug", async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    return {
      business: b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime && b.booking_enabled ? `/api/book/${b.booking_slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      phoneVia: b.phone_contact,
      bookingPath: b.booking_enabled ? `/book/${b.booking_slug}` : null,
      classesPath: b.classes_online ? `/book-class/${b.booking_slug}` : null,
      joinPath: b.join_online ? `/join/${b.booking_slug}` : null,
      giftsPath: b.gifts_online ? `/gift/${b.booking_slug}` : null,
    };
  });

  /** Emails a code. The answer is the same whether or not the email is on file. */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/code", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    const { email } = emailBody.parse(req.body);
    const hash = emailHash(b.id, email);
    const sameAnswer = { sentTo: maskEmail(email.trim()) };
    const clients = await signInClients(b, hash);
    if (!clients.length) {
      await recordAudit(db, { action: "portal.code_sent", outcome: "denied", businessId: b.id, ip: req.ip, metadata: { reason: "no_match" } });
      return sameAnswer;
    }
    const recent = await db.query("SELECT 1 FROM portal_codes WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND created_at > now() - $3 * interval '1 second'", [
      b.id, hash, CODE_RESEND_SECONDS,
    ]);
    if (recent.rowCount) return sameAnswer;
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    try {
      await mailer(clients[0]!.email, { id: b.id, name: b.name }, code);
    } catch (err) {
      await recordAudit(db, { action: "portal.code_sent", outcome: "failure", businessId: b.id, resourceType: "client", resourceId: clients[0]!.id, ip: req.ip });
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, "code_email_failed", "The code couldn't be emailed just now. Please try again in a minute.");
    }
    await db.query("UPDATE portal_codes SET expires_at = now() WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND expires_at > now()", [b.id, hash]);
    await db.query("INSERT INTO portal_codes (business_id, email_hash, code_hash, expires_at) VALUES ($1,$2,$3, now() + $4 * interval '1 minute')", [
      b.id, hash, codeHash(b.id, hash, code), CODE_MINUTES,
    ]);
    await db.query("DELETE FROM portal_codes WHERE expires_at < now() - interval '1 day'");
    await recordAudit(db, { action: "portal.code_sent", outcome: "success", businessId: b.id, resourceType: "client", resourceId: clients[0]!.id, ip: req.ip });
    return sameAnswer;
  });

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/login", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = await business(slugParam.parse(req.params).slug);
    const { email, code } = emailBody.extend({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from the email.") }).parse(req.body);
    const hash = emailHash(b.id, email);
    const row = (
      await db.query<{ id: string; code_hash: string }>(
        `UPDATE portal_codes SET attempts = attempts + 1
          WHERE id = (SELECT id FROM portal_codes WHERE business_id = $1 AND email_hash = $2 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1)
            AND attempts < $3
          RETURNING id, code_hash`,
        [b.id, hash, CODE_MAX_TRIES],
      )
    ).rows[0];
    if (!row || row.code_hash !== codeHash(b.id, hash, code)) {
      await recordAudit(db, { action: "portal.login", outcome: "failure", businessId: b.id, ip: req.ip });
      throw new HttpError(401, "code_wrong", "That code didn't work. Check the newest email, or send a new code.");
    }
    await db.query("UPDATE portal_codes SET used_at = now() WHERE id = $1", [row.id]);
    const clients = await signInClients(b, hash);
    if (!clients.length) throw new HttpError(401, "code_wrong", "That code didn't work. Check the newest email, or send a new code.");
    const token = randomToken(32);
    const id = (
      await db.query<{ id: string }>("INSERT INTO portal_sessions (business_id, email_hash, token_hash, expires_at) VALUES ($1,$2,$3, now() + $4 * interval '1 hour') RETURNING id", [
        b.id, hash, sha256(token), MAX_HOURS,
      ])
    ).rows[0]!.id;
    await db.query("DELETE FROM portal_sessions WHERE expires_at < now() OR last_seen_at < now() - interval '1 day'");
    await recordAudit(db, { action: "portal.login", outcome: "success", businessId: b.id, resourceType: "client", resourceId: clients[0]!.id, ip: req.ip, metadata: { session: id } });
    setCookie(reply, token);
    return { ok: true };
  });

  app.post<{ Params: { slug: string } }>("/api/portal/:slug/logout", async (req, reply) => {
    const token = req.cookies[PORTAL_COOKIE];
    if (token) await db.query("DELETE FROM portal_sessions WHERE token_hash = $1", [sha256(token)]);
    reply.clearCookie(PORTAL_COOKIE, { path: "/api/portal" });
    return { ok: true };
  });

  // ---- Signed in -------------------------------------------------------------------
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/me", async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    const s = await session(req, b);
    const ids = s.clients.map((c) => c.id);
    const names = new Map(s.clients.map((c) => [c.id, c.name]));
    const now = Date.now();
    const today = utcToZoned(now, b.timezone).date;
    const todayN = toDay(today);

    const appts = (
      await db.query(
        `SELECT a.id, a.client_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, sv.name AS service, u.name_enc AS staff_name_enc, ca.address_enc AS job_address_enc, a.place, ${addressesOnSql("ab")} AS places_on
           FROM appointments a LEFT JOIN services sv ON sv.id = a.service_id JOIN users u ON u.id = a.staff_user_id JOIN businesses ab ON ab.id = a.business_id
           LEFT JOIN client_addresses ca ON ca.id = a.address_id AND ${addressesOnSql("ab")}
          WHERE a.business_id = $1 AND a.client_id = ANY($2) AND a.cancelled_at IS NULL`,
        [b.id, ids],
      )
    ).rows;
    const ourAddress = await businessAddress(db, b.id);
    type Visit = { appointmentId: string; clientId: string; date: string; startMinute: number; durationMinutes: number; service: string; staffName: string; clientName: string; canChange: boolean; /** Where it is: the job's address or the business's. */ address: string | null; /** By phone or video. */ remote: boolean };
    const upcoming: Visit[] = [];
    const past: Visit[] = [];
    for (const a of appts) {
      const schedule: Schedule = { startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates };
      const staffName = crypto.decrypt(a.staff_name_enc).split(" ")[0] ?? "";
      const visit = (d: number): Visit => {
        const date = fromDay(d);
        return {
          appointmentId: a.id, clientId: a.client_id, date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, service: a.service ?? "Appointment", staffName,
          address: a.places_on && (a.job_address_enc || a.place !== "remote") ? visitWhereText({ place: a.place, address: a.job_address_enc ? crypto.decrypt(a.job_address_enc) : null, business: b.name, businessAddress: ourAddress }) : null,
          remote: a.places_on && !a.job_address_enc && a.place === "remote",
          clientName: names.get(a.client_id) ?? "", canChange: clientMayChange(visitStartsAt(date, a.start_minute, b.timezone), now),
        };
      };
      for (const d of occurrenceDays(schedule, todayN, todayN + 180)) {
        const v = visit(d);
        if (visitStartsAt(v.date, v.startMinute + v.durationMinutes, b.timezone) > now) upcoming.push(v);
        else past.push({ ...v, canChange: false });
      }
      for (const d of occurrenceDays(schedule, todayN - 730, todayN)) past.push({ ...visit(d), canChange: false });
    }
    upcoming.sort((x, y) => x.date.localeCompare(y.date) || x.startMinute - y.startMinute);
    past.sort((x, y) => y.date.localeCompare(x.date) || y.startMinute - x.startMinute);

    const forms: Array<{ clientId: string; clientName: string; kinds: string[] }> = [];
    for (const c of s.clients) {
      const next = upcoming.find((v) => v.clientId === c.id)?.date ?? today;
      const kinds = await formsNeeded(db, b.id, c.id, next);
      if (kinds.length) forms.push({ clientId: c.id, clientName: c.name, kinds });
    }

    const sales = (
      await db.query(
        `SELECT s.id, s.client_id, s.receipt_number, s.sale_date, s.total_cents,
                COALESCE((SELECT sum(r.amount_cents) FROM sale_refunds r WHERE r.sale_id = s.id), 0)::int AS refunded_cents,
                COALESCE((SELECT json_agg(json_build_object('name_enc', l.name_enc) ORDER BY l.position) FROM sale_lines l WHERE l.sale_id = s.id), '[]') AS items
           FROM sales s WHERE s.business_id = $1 AND s.client_id = ANY($2) AND s.sale_date >= $3
          ORDER BY s.sale_date DESC, s.receipt_number DESC LIMIT 50`,
        [b.id, ids, fromDay(todayN - 730)],
      )
    ).rows;

    const owed = await portalOwed(db, b.id, s.clients);
    await recordAudit(db, { action: "portal.view", outcome: "success", businessId: b.id, resourceType: "client", resourceId: ids[0]!, ip: req.ip, metadata: { clients: ids.length } });
    return {
      owed,
      /** Whether to offer statements to send to insurance (More, Modules). */
      statements: !(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND 'statements' = ANY(menu_off)", [b.id])).rowCount,
      business: b.name,
      phone: b.contact_phone ?? "",
      phoneVia: b.phone_contact,
      bookingPath: b.booking_enabled ? `/book/${b.booking_slug}` : null,
      clients: s.clients,
      upcoming: upcoming.slice(0, 30),
      past: past.slice(0, 30),
      forms,
      receipts: sales.map((r) => ({
        id: r.id, number: r.receipt_number, date: r.sale_date, totalCents: r.total_cents, refundedCents: r.refunded_cents, items: (r.items as Array<{ name_enc: string | null }>).map((l) => storedName(crypto, l)), clientName: names.get(r.client_id) ?? "",
      })),
    };
  });

  /**
   * The booking, class, Join and gift certificate pages fill in who it is from here (owner, 2026-12-23). Signed out, or no portal: nobody, not an
   * error, because everyone who opens those pages asks.
   */
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/booking-details", async (req) => {
    if (!req.cookies[PORTAL_COOKIE]) return { clients: [] };
    try {
      const b = await business(slugParam.parse(req.params).slug);
      const s = await session(req, b);
      await recordAudit(db, { action: "portal.booking_details", outcome: "success", businessId: b.id, resourceType: "client", resourceId: s.clients[0]!.id, ip: req.ip, metadata: { clients: s.clients.length } });
      const today = utcToZoned(Date.now(), b.timezone).date;
      const withAddresses = await addressesOn(db, b.id);
      const clients = [];
      for (const c of s.clients) {
        // The membership page is for whoever pays; it opens from here only when that person is signed in.
        const paidHere = await db.query<{ id: string }>(
          `SELECT a.id FROM membership_members mm JOIN member_accounts a ON a.id = mm.account_id
            WHERE mm.business_id = $1 AND mm.client_id = $2 AND mm.removed_at IS NULL AND (a.ends_on IS NULL OR a.ends_on >= $3) AND a.client_id = ANY($4) LIMIT 1`,
          [b.id, c.id, today, s.clients.map((x) => x.id)],
        );
        const addresses = withAddresses ? (await addressRows(db, c.id)).map((a) => ({ id: a.id, label: crypto.decrypt(a.label_enc), address: crypto.decrypt(a.address_enc) })) : undefined;
        clients.push({ ...(addresses ? { addresses } : {}), id: c.id, name: c.name, email: c.email, phone: c.phone, student: !!c.parentId, member: await onMembership(db, b.id, c.id, today), membershipId: paidHere.rows[0]?.id ?? null });
      }
      return { clients };
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 404)) return { clients: [] };
      throw err;
    }
  });

  /** A change-or-cancel link for one upcoming visit (the same page as the email link). */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/visit-link", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    const s = await session(req, b);
    const body = z.object({ appointmentId: z.uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.body);
    const a = (
      await db.query("SELECT id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments WHERE id = $1 AND business_id = $2 AND client_id = ANY($3) AND cancelled_at IS NULL", [
        body.appointmentId, b.id, s.clients.map((c) => c.id),
      ])
    ).rows[0];
    const d = toDay(body.date);
    if (!a || !occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, d, d + 1).length) {
      throw new HttpError(404, "not_found", "That visit isn't on the schedule any more.");
    }
    const startsAt = visitStartsAt(body.date, a.start_minute, b.timezone);
    if (!clientMayChange(startsAt, Date.now())) {
      throw new HttpError(409, "too_late", `It is less than 24 hours before your appointment, so it can't be changed online. Please ${b.contact_phone ? reachBy(b.phone_contact, b.contact_phone) : "contact the business"}.`);
    }
    const token = await newVisitToken(db, { businessId: b.id, appointmentId: a.id, visitDate: body.date, startsAt, source: "portal" });
    return { token };
  });

  /** A forms link for forms that are due (consent, or a yearly health history). */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/forms-link", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    const s = await session(req, b);
    const { clientId } = z.object({ clientId: z.uuid() }).parse(req.body);
    if (!s.clients.some((c) => c.id === clientId)) throw new HttpError(404, "not_found");
    const today = utcToZoned(Date.now(), b.timezone).date;
    const kinds = await formsNeeded(db, b.id, clientId, today);
    if (!kinds.length) throw new HttpError(409, "no_forms", "Your forms are all done.");
    const token = randomToken(32);
    const id = (
      await db.query<{ id: string }>(
        `WITH old AS (UPDATE intake_requests SET expires_at = now() WHERE business_id = $1 AND client_id = $2 AND source <> 'staff' AND completed_at IS NULL AND expires_at > now())
         INSERT INTO intake_requests (business_id, client_id, kinds, token_hash, mode, expires_at, source) VALUES ($1,$2,$3,$4,'link', now() + interval '1 day','portal') RETURNING id`,
        [b.id, clientId, kinds, sha256(token)],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "intake.request", outcome: "success", businessId: b.id, resourceType: "intake_request", resourceId: id, ip: req.ip, metadata: { mode: "link", kinds: kinds.join(","), source: "portal" } });
    return { token };
  });

  /** The client's phone number and which emails they get. */
  app.put<{ Params: { slug: string } }>("/api/portal/:slug/contact", async (req) => {
    const b = await business(slugParam.parse(req.params).slug);
    const s = await session(req, b);
    const body = z
      .object({ clientId: z.uuid(), phone: z.string().trim().max(40).optional(), emailReminders: z.boolean(), marketingEmails: z.boolean() })
      .parse(req.body);
    if (!s.clients.some((c) => c.id === body.clientId)) throw new HttpError(404, "not_found");
    // Agreeing to texts was for the old number: a new number needs the client's OK again.
    const before = (await db.query<{ phone_enc: string | null }>("SELECT phone_enc FROM clients WHERE id = $1 AND business_id = $2", [body.clientId, b.id])).rows[0];
    const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(-10);
    // Left out for a student: their phone is their parent's.
    if (body.phone !== undefined && before && digits(before.phone_enc ? crypto.decrypt(before.phone_enc) : "") !== digits(body.phone)) {
      await db.query("UPDATE clients SET text_ok = false WHERE id = $1", [body.clientId]);
    }
    await db.query("UPDATE clients SET phone_enc = CASE WHEN $6 THEN $3 ELSE phone_enc END, email_reminders = $4, marketing_emails = $5 WHERE id = $2 AND business_id = $1", [
      b.id, body.clientId, body.phone ? crypto.encrypt(body.phone) : null, body.emailReminders, body.marketingEmails, body.phone !== undefined,
    ]);
    await recordAudit(db, {
      action: "portal.contact_update", outcome: "success", businessId: b.id, resourceType: "client", resourceId: body.clientId, ip: req.ip,
      metadata: { reminders: body.emailReminders, marketing: body.marketingEmails },
    });
    return { ok: true };
  });

  registerPortalWorkouts(app, { db, crypto, config, videosOn: deps.videosOn, portal: { business, session } });
  registerPortalExtras(app, { db, crypto, config, stripe: deps.stripe, mailer, business, session, clientsFor, emailHash });
  registerPortalStatements(app, { db, crypto, config, stripe: deps.stripe, mailer, business, session, clientsFor, emailHash });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
