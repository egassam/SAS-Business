import { portalUrl } from "./portal-link.js";
import { randomUUID } from "node:crypto";
import { loadSurcharge } from "./surcharge.js";
import { invoicePayLink } from "./routes/invoice-pay.js";
import { addDays, daysOverdue, nextRepeatDate, reminderStepDue, utcToZoned, type InvoiceRepeat } from "@sas/core";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailErrorText, mailSettings, sendClientMail } from "./email.js";
import { invoiceEmail } from "./invoice-email.js";
import { takeLease } from "./jobs.js";
import { invoiceCore } from "./routes/invoices.js";

/** Emails to clients go out between 9 AM and 8 PM, business time. */
const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 20;
const LEASE = "invoice-follow-ups";

/**
 * Makes a copy of one repeating invoice for its next date, and, in email mode,
 * numbers it and emails it. The copy is made once per date (a unique index), and the
 * schedule moves to its next date in the same transaction.
 */
export async function runSchedule(db: Db, crypto: FieldCrypto, s: { id: string; business_id: string; invoice_id: string; every: InvoiceRepeat; anchor_day: number; next_date: string; mode: "draft" | "email"; email_to_enc: string | null; created_by: string | null }, publicUrl?: string): Promise<{ made: boolean; sent: boolean; failed: boolean }> {
  const core = invoiceCore(db, crypto);
  const job = { businessId: s.business_id, userId: null };
  const from = await core.load(db, job, s.invoice_id);
  if (from.state === "void") {
    await db.query("UPDATE invoice_schedules SET active = false, last_error = $2, updated_at = now() WHERE id = $1", [s.id, "The invoice it copies was voided, so it stopped."]);
    return { made: false, sent: false, failed: true };
  }
  const shift = Math.round((Date.parse(`${s.next_date}T00:00:00Z`) - Date.parse(`${from.invoice_date}T00:00:00Z`)) / 86_400_000);
  const lines = (await db.query("SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position", [from.id])).rows.map((l) => ({
    serviceDate: l.service_date ? addDays(l.service_date, shift) : null,
    serviceId: l.service_id as string | null,
    description: crypto.decrypt(l.description_enc), quantityHundredths: l.quantity_hundredths, unitCents: l.unit_cents, taxable: l.taxable,
    privateNote: core.dec(l.private_note_enc),
  }));
  const rate = (await core.settingsRow(s.business_id)).tax_rate_bps as number;
  const id = await core.tx(async (q) => {
    // Only the copy that still has this date moves the schedule on (two runs never both do).
    const moved = await q.query("UPDATE invoice_schedules SET next_date = $3, last_error = NULL, updated_at = now() WHERE id = $1 AND next_date = $2 AND active", [s.id, s.next_date, nextRepeatDate(s.next_date, s.every, s.anchor_day)]);
    if (!moved.rowCount) return null;
    const made = (
      await q.query<{ id: string }>(
        `INSERT INTO invoices (business_id, client_id, invoice_date, terms_days, due_date, bill_to_enc, note_enc, subtotal_cents, taxable_cents, tax_cents, total_cents, copied_from, schedule_id, created_by, work_address_enc)
         VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8,$9,$10,$11)
         ON CONFLICT (schedule_id, invoice_date) WHERE schedule_id IS NOT NULL DO NOTHING RETURNING id`,
        [s.business_id, from.client_id, s.next_date, from.terms_days, addDays(s.next_date, from.terms_days), from.bill_to_enc, from.note_enc, from.id, s.id, s.created_by, from.work_address_enc],
      )
    ).rows[0];
    if (!made) return null;
    await core.writeLines(q, made.id, lines, rate);
    return made.id;
  });
  if (!id) return { made: false, sent: false, failed: false };
  await recordAudit(db, { action: "invoice.create", outcome: "success", businessId: s.business_id, resourceType: "invoice", resourceId: id, metadata: { copiedFrom: from.id, scheduleId: s.id } });
  if (s.mode !== "email" || !s.email_to_enc) return { made: true, sent: false, failed: false };

  const settings = await mailSettings(db, crypto, s.business_id).catch(() => null);
  if (!settings) {
    await db.query("UPDATE invoice_schedules SET last_error = $2 WHERE id = $1", [s.id, "Email isn't set up, so the new invoice was left as a draft."]);
    return { made: true, sent: false, failed: true };
  }
  const total = (await db.query<{ total_cents: number }>("SELECT total_cents FROM invoices WHERE id = $1", [id])).rows[0]!.total_cents;
  if (total === 0) {
    await db.query("UPDATE invoice_schedules SET last_error = $2 WHERE id = $1", [s.id, "The new invoice is for $0.00, so it was left as a draft."]);
    return { made: true, sent: false, failed: true };
  }
  const number = await core.tx((q) => core.assignNumber(q, s.business_id, id));
  const to = crypto.decrypt(s.email_to_enc);
  const v = await core.view(job, id);
  const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, invoice_id, status, attempts) VALUES ($1,'invoice',$2,$3,'sending',1) RETURNING id", [s.business_id, v.clientId, id])).rows[0]!.id;
  try {
    const msg = invoiceEmail({ ...core.clientCopy(v), number }, undefined, await invoicePayLink(db, crypto, s.business_id, id, publicUrl), (await loadSurcharge(db, s.business_id)).notice, await portalUrl(db, s.business_id, publicUrl).catch(() => null));
    await sendClientMail(settings, to, msg.subject, msg.text, msg.html, [{ filename: core.pdfName({ number }), content: await core.pdfOf(s.business_id, v), contentType: "application/pdf" }]);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    await db.query("UPDATE invoices SET sent_by_email = true, email_to_enc = $2 WHERE id = $1", [id, s.email_to_enc]);
    await recordAudit(db, { action: "invoice.send", outcome: "success", businessId: s.business_id, resourceType: "invoice", resourceId: id, metadata: { how: "email", number, scheduleId: s.id } });
    return { made: true, sent: true, failed: false };
  } catch (err) {
    const error = mailErrorText(err).slice(0, 300);
    await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [log, error]);
    await db.query("UPDATE invoice_schedules SET last_error = $2 WHERE id = $1", [s.id, "The new invoice is numbered, but the email did not go out. Open it and choose Send again."]);
    await recordAudit(db, { action: "invoice.send", outcome: "failure", businessId: s.business_id, resourceType: "invoice", resourceId: id, metadata: { how: "email", number, scheduleId: s.id } });
    return { made: true, sent: false, failed: true };
  }
}

/**
 * Repeating invoices and overdue reminders, for every business. Runs in the
 * background-jobs tick; a lease keeps two copies of the app from doing it at once.
 * Emails go out only between 9 AM and 8 PM business time. One business's problem
 * never stops the others.
 */
export async function runInvoiceFollowUps(db: Db, crypto: FieldCrypto, now = Date.now(), limit = 40, opts: { publicUrl?: string } = {}): Promise<{ made: number; sent: number; failed: number }> {
  const holder = `${LEASE}:${randomUUID()}`;
  const out = { made: 0, sent: 0, failed: 0 };
  if (!(await takeLease(db, holder, 300, LEASE))) return out;
  try {
    // A reminder left "sending" by a sender that stopped part-way can be tried again.
    await db.query("UPDATE email_log SET status = 'failed', error = 'Stopped before it was sent.' WHERE kind = 'invoice_reminder' AND status = 'sending' AND created_at < now() - interval '10 minutes'");
    const businesses = (
      await db.query<{ id: string; timezone: string; invoice_reminder_days: number[]; has_schedules: boolean }>(
        `SELECT b.id, b.timezone, b.invoice_reminder_days,
                EXISTS (SELECT 1 FROM invoice_schedules s WHERE s.business_id = b.id AND s.active) AS has_schedules
           FROM businesses b
          WHERE b.closed_at IS NULL AND (cardinality(b.invoice_reminder_days) > 0 OR EXISTS (SELECT 1 FROM invoice_schedules s WHERE s.business_id = b.id AND s.active))`,
      )
    ).rows;
    for (const b of businesses) {
      if (out.made + out.sent + out.failed >= limit) break;
      const local = utcToZoned(now, b.timezone);
      const hour = Math.floor(local.minute / 60);
      if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) continue;
      if (b.has_schedules) {
        const due = (
          await db.query("SELECT * FROM invoice_schedules WHERE business_id = $1 AND active AND next_date <= $2 ORDER BY next_date LIMIT $3", [b.id, local.date, limit])
        ).rows;
        for (const s of due) {
          try {
            const r = await runSchedule(db, crypto, s, opts.publicUrl);
            if (r.made) out.made++;
            if (r.sent) out.sent++;
            if (r.failed) out.failed++;
          } catch {
            out.failed++;
            await db.query("UPDATE invoice_schedules SET last_error = 'Something went wrong making this invoice. It will try again.' WHERE id = $1", [s.id]).catch(() => undefined);
          }
        }
      }
      if (b.invoice_reminder_days.length) {
        try {
          const r = await sendOverdueReminders(db, crypto, b.id, local.date, b.invoice_reminder_days, limit - out.sent - out.failed, opts.publicUrl);
          out.sent += r.sent;
          out.failed += r.failed;
        } catch {
          out.failed++;
        }
      }
    }
  } finally {
    await db.query("DELETE FROM job_leases WHERE name = $1 AND holder = $2", [LEASE, holder]);
  }
  return out;
}

/** The address a reminder goes to: where the invoice was emailed, else the client's email. */
function reminderAddress(crypto: FieldCrypto, row: { email_to_enc: string | null; client_email_enc: string | null }): string | null {
  if (row.email_to_enc) return crypto.decrypt(row.email_to_enc);
  if (row.client_email_enc) return crypto.decrypt(row.client_email_enc);
  return null;
}

/** Sends one reminder email for an invoice and logs it. step is null for "Send a reminder now". */
export async function sendReminder(
  db: Db,
  crypto: FieldCrypto,
  businessId: string,
  invoiceId: string,
  opts: { step: number | null; to?: string; actorUserId?: string | null; ip?: string; publicUrl?: string },
): Promise<"sent" | "skipped"> {
  const core = invoiceCore(db, crypto);
  const settings = await mailSettings(db, crypto, businessId);
  if (!settings) throw new Error("email_not_set_up");
  const v = await core.view({ businessId, userId: null }, invoiceId);
  const row = (await db.query("SELECT i.email_to_enc, c.email_enc AS client_email_enc FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1", [invoiceId])).rows[0]!;
  const to = opts.to ?? reminderAddress(crypto, row);
  if (!to) return "skipped";
  const claim = (
    await db.query<{ id: string }>(
      opts.step === null
        ? "INSERT INTO email_log (business_id, kind, client_id, invoice_id, status, attempts) VALUES ($1,'invoice_reminder',$2,$3,'sending',1) RETURNING id"
        : `INSERT INTO email_log (business_id, kind, client_id, invoice_id, reminder_step, status, attempts) VALUES ($1,'invoice_reminder',$2,$3,$4,'sending',1)
           ON CONFLICT (invoice_id, reminder_step) WHERE kind = 'invoice_reminder' AND reminder_step IS NOT NULL
           DO UPDATE SET status = 'sending', attempts = email_log.attempts + 1, created_at = now()
             WHERE email_log.status = 'failed' AND email_log.attempts < 3
           RETURNING id`,
      opts.step === null ? [businessId, v.clientId, invoiceId] : [businessId, v.clientId, invoiceId, opts.step],
    )
  ).rows[0];
  if (!claim) return "skipped";
  try {
    const msg = invoiceEmail(core.clientCopy(v), { daysPastDue: v.daysOverdue }, await invoicePayLink(db, crypto, businessId, invoiceId, opts.publicUrl), (await loadSurcharge(db, businessId)).notice, await portalUrl(db, businessId, opts.publicUrl).catch(() => null));
    await sendClientMail(settings, to, msg.subject, msg.text, msg.html, [{ filename: core.pdfName(v), content: await core.pdfOf(businessId, v), contentType: "application/pdf" }]);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1", [claim.id]);
    await recordAudit(db, { action: "invoice.reminder", outcome: "success", actorUserId: opts.actorUserId ?? null, businessId, resourceType: "invoice", resourceId: invoiceId, ip: opts.ip, metadata: { step: opts.step ?? "now", daysPastDue: v.daysOverdue } });
    return "sent";
  } catch (err) {
    await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [claim.id, mailErrorText(err).slice(0, 300)]);
    await recordAudit(db, { action: "invoice.reminder", outcome: "failure", actorUserId: opts.actorUserId ?? null, businessId, resourceType: "invoice", resourceId: invoiceId, ip: opts.ip, metadata: { step: opts.step ?? "now", daysPastDue: v.daysOverdue } });
    throw err;
  }
}

/**
 * Automatic reminders for one business: invoices emailed from the app, past due with
 * money owed, and not stopped. Each step (days past due) goes out once.
 */
async function sendOverdueReminders(db: Db, crypto: FieldCrypto, businessId: string, today: string, steps: number[], limit: number, publicUrl?: string): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  if (limit <= 0) return { sent, failed };
  if (!(await mailSettings(db, crypto, businessId).catch(() => null))) return { sent, failed };
  const rows = (
    await db.query<{ id: string; due_date: string; sent_steps: number[] }>(
      `SELECT i.id, i.due_date,
              COALESCE(ARRAY(SELECT e.reminder_step FROM email_log e
                              WHERE e.invoice_id = i.id AND e.kind = 'invoice_reminder' AND e.reminder_step IS NOT NULL
                                AND (e.status = 'sent' OR e.attempts >= 3)), '{}') AS sent_steps
         FROM invoices i
        WHERE i.business_id = $1 AND i.state = 'sent' AND i.sent_by_email AND NOT i.reminders_off AND NOT i.opening
          AND i.due_date < $2
          AND i.total_cents > COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)
        ORDER BY i.due_date`,
      [businessId, today],
    )
  ).rows;
  for (const r of rows) {
    if (sent + failed >= limit) break;
    const step = reminderStepDue(daysOverdue(r.due_date, today), steps, r.sent_steps);
    if (step === null) continue;
    try {
      if ((await sendReminder(db, crypto, businessId, r.id, { step, publicUrl })) === "sent") sent++;
    } catch {
      failed++;
    }
  }
  return { sent, failed };
}
