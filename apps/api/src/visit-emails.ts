import { occurrenceDays, toDay, fromDay, utcToZoned, visitEmailNote, type Recurrence, type VisitEmailResult } from "@sas/core";
import { visitWhere } from "./addresses.js";
import { cancelPolicyFor } from "./cancel-policy.js";
import { greeting, parentNameSql } from "./family.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { acceptsReplies, appointmentEmail, mailSettings, sendClientMail } from "./email.js";
import { emailFormsLink } from "./intake-links.js";
import { portalUrl } from "./portal-link.js";
import { loadSurcharge } from "./surcharge.js";
import { businessAddress, calendarNote, emailCalendarFile, visitUid } from "./visit-calendar.js";
import { emailChangeLink } from "./visit-links.js";

/**
 * Emails a client when the business books, moves or cancels a visit in the app (owner, 2026-12-21, after a
 * client booked in the app got no email: "This is a big mistake that could cost business so make sure it never
 * happens again"). On unless the person booking unchecks "Email the client". The same words as online booking:
 * the business, date and time, never the service. The result always says whether it went, and why not.
 */

export { visitEmailNote, type VisitEmailResult };

/** The first date a schedule actually has, from its start (a skipped first date moves it on). */
export function firstVisitDate(startDate: string, startMinute: number, durationMinutes: number, recurrence: Recurrence | null, skipDates: string[] = []): string {
  if (!recurrence) return startDate;
  const from = toDay(startDate);
  const days = occurrenceDays({ startDate, startMinute, durationMinutes, recurrence, skipDates }, from, from + 400);
  return days.length ? fromDay(days[0]!) : startDate;
}

export async function emailClientAboutVisit(
  db: Db,
  crypto: FieldCrypto,
  v: {
    kind: "confirmation" | "moved" | "cancelled";
    businessId: string;
    appointmentId: string;
    clientId: string | null;
    staffUserId: string;
    date: string;
    minute: number;
    durationMinutes: number;
    /** The visit got longer or shorter: the email says how long it is now, never the service (owner, 2026-12-25). */
    lengthChanged?: boolean;
    publicUrl?: string;
    send: boolean;
  },
): Promise<VisitEmailResult> {
  if (!v.send) return { emailed: false, reason: "unchecked" };
  if (!v.clientId) return { emailed: false, reason: "no_email" };
  const b = (
    await db.query<{ name: string; display_name: string | null; contact_phone: string | null; phone_contact: string | null; timezone: string }>(
      "SELECT name, display_name, contact_phone, phone_contact, timezone FROM businesses WHERE id = $1",
      [v.businessId],
    )
  ).rows[0]!;
  // A visit entered after the fact (an earlier day) isn't emailed.
  if (v.date < utcToZoned(Date.now(), b.timezone).date) return { emailed: false, reason: "past" };
  const client = (await db.query<{ name_enc: string; parent_name_enc: string | null; email_enc: string | null }>(`SELECT c.name_enc, ${parentNameSql("c")}, c.email_enc FROM clients c WHERE c.id = $1 AND c.business_id = $2`, [v.clientId, v.businessId])).rows[0];
  const to = client?.email_enc ? crypto.decrypt(client.email_enc).trim() : "";
  if (!client || !to) return { emailed: false, reason: "no_email" };
  const mail = await mailSettings(db, crypto, v.businessId);
  if (!mail) return { emailed: false, reason: "email_not_set_up" };
  const business = b.display_name || b.name;
  const log = (
    await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,$2,$3,$4,$5,'sending',1) RETURNING id", [
      v.businessId, v.kind === "confirmation" ? "confirmation" : "client_change", v.clientId, v.appointmentId, v.date,
    ])
  ).rows[0]!.id;
  try {
    const upcoming = v.kind !== "cancelled";
    const changeLink = upcoming ? await emailChangeLink(db, { businessId: v.businessId, appointmentId: v.appointmentId, visitDate: v.date, startMinute: v.minute, timezone: b.timezone, publicUrl: v.publicUrl }).catch(() => null) : null;
    const formsLink = v.kind === "confirmation" ? await emailFormsLink(db, { businessId: v.businessId, clientId: v.clientId, visitDate: v.date, source: "booking", publicUrl: v.publicUrl }).catch(() => null) : null;
    const where = upcoming ? await visitWhere(db, crypto, v.appointmentId) : null;
    const msg = appointmentEmail(v.kind, {
      where,
      ...greeting(crypto, client),
      business,
      date: v.date,
      minute: v.minute,
      newLength: v.lengthChanged ? v.durationMinutes : null,
      phone: b.contact_phone,
      phoneVia: b.phone_contact,
      canReply: acceptsReplies(mail),
      ...(upcoming
        ? {
            changeLink,
            formsLink,
            policy: await cancelPolicyFor(db, v.businessId),
            portalLink: await portalUrl(db, v.businessId, v.publicUrl).catch(() => null),
            ...(v.kind === "confirmation" ? { surcharge: (await loadSurcharge(db, v.businessId)).notice } : {}),
          }
        : {}),
    });
    const attachments = [];
    if (upcoming) {
      const staff = (await db.query<{ name_enc: string }>("SELECT name_enc FROM users WHERE id = $1", [v.staffUserId])).rows[0];
      attachments.push(
        emailCalendarFile({
          uid: visitUid(v.appointmentId, v.date), date: v.date, startMinute: v.minute, durationMinutes: v.durationMinutes, timezone: b.timezone, business,
          staffName: staff ? (crypto.decrypt(staff.name_enc).split(" ")[0] ?? null) : null, address: where ?? (await businessAddress(db, v.businessId)), note: calendarNote(b.contact_phone),
        }),
      );
    }
    await sendClientMail(mail, to, msg.subject, msg.text, msg.html, attachments);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    return { emailed: true, to: "client" };
  } catch {
    await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
    return { emailed: false, reason: "failed" };
  }
}
