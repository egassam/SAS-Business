import { cancelPolicyFor } from "./cancel-policy.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { acceptsReplies, appointmentEmail, businessNoticeEmail, mailSettings, sendMail } from "./email.js";
import { emailFormsLink } from "./intake-links.js";
import { portalUrl } from "./portal-link.js";
import { loadSurcharge } from "./surcharge.js";
import { emailChangeLink } from "./visit-links.js";

export type BookedBusiness = { id: string; name: string; display_name: string | null; timezone: string; contact_phone: string | null; phone_contact: string };
export type BookedVisit = {
  kind: "booked" | "waitlist";
  clientId: string;
  appointmentId: string;
  date: string;
  startMinute: number;
  name: string;
  email: string;
  staffName: string;
  formsOk: boolean;
  /** A line about the deposit paid when booking online. */
  deposit?: string | null;
};
export type BookedEmails = (b: BookedBusiness, v: BookedVisit) => Promise<{ emailed: boolean; changeByLink: boolean }>;

/**
 * After a booking (online, or an opening from the waitlist): the notice to the business's own mailbox and the
 * client's confirmation. Best effort; the booking stands either way.
 */
export async function bookedEmails(ctx: { db: Db; crypto: FieldCrypto; publicUrl?: string }, b: BookedBusiness, v: BookedVisit): Promise<{ emailed: boolean; changeByLink: boolean }> {
  const { db, crypto, publicUrl } = ctx;
  const { clientId, email } = v;
  let emailed = false;
  let changeByLink = false;
  const mail = await mailSettings(db, crypto, b.id);
  if (!mail) return { emailed, changeByLink };
  // Tell the business (its own mailbox): the date, time and who it's with, no client name.
  const notice = businessNoticeEmail({ kind: v.kind, staffName: v.staffName, date: v.date, minute: v.startMinute });
  const noticeLog = (
    await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, appointment_id, visit_date, status, attempts) VALUES ($1,'business_notice',$2,$3,$4,'sending',1) RETURNING id", [
      b.id, clientId, v.appointmentId, v.date,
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
      b.id, clientId, v.appointmentId, v.date,
    ])
  ).rows[0]!.id;
  // The forms link when the client still needs forms. Its address never comes from this public request.
  // Not for a phone-only match: that record's forms would go to an address it doesn't have on file.
  const formsLink = !v.formsOk ? null : await emailFormsLink(db, { businessId: b.id, clientId, visitDate: v.date, source: "booking", publicUrl }).catch(() => null);
  const changeLink = await emailChangeLink(db, { businessId: b.id, appointmentId: v.appointmentId, visitDate: v.date, startMinute: v.startMinute, timezone: b.timezone, publicUrl }).catch(() => null);
  const msg = appointmentEmail("confirmation", {
    clientName: v.name, business: b.display_name || b.name, date: v.date, minute: v.startMinute, phone: b.contact_phone, phoneVia: b.phone_contact, formsLink, changeLink,
    canReply: acceptsReplies(mail), policy: await cancelPolicyFor(db, b.id), surcharge: (await loadSurcharge(db, b.id)).notice, portalLink: await portalUrl(db, b.id, publicUrl).catch(() => null),
    deposit: v.deposit ?? null,
  });
  try {
    await sendMail(mail, email, msg.subject, msg.text, msg.html);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    emailed = true;
    changeByLink = changeLink !== null;
  } catch {
    await db.query("UPDATE email_log SET status = 'failed', error = 'confirmation could not be sent' WHERE id = $1", [log]);
  }
  return { emailed, changeByLink };
}
