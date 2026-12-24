import { portalUrl } from "../portal-link.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { loadSurcharge } from "../surcharge.js";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  ADDRESS_MAX,
  INVOICE_PAYMENT_METHODS,
  INVOICE_REMINDER_DAY_CHOICES,
  INVOICE_REPEATS,
  INVOICE_REPEAT_MODES,
  INVOICE_TERM_DAYS,
  MAX_INVOICE_REMINDER_STEPS,
  invoiceAging,
  addDays,
  can,
  daysOverdue,
  formatCents,
  formatInvoiceNumber,
  invoiceLinesProblem,
  invoiceStatus,
  invoiceTotals,
  redactPhi,
  utcToZoned,
  type InvoicePaymentMethod,
  type InvoiceState,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { returnCredit, useCredit } from "../credit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireFullClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import { applyEstimateDeposit } from "../estimates.js";
import { syncInvoice } from "../ledger.js";
import type { Db } from "../db.js";
import { mailErrorText, mailSettings, sendClientMail } from "../email.js";
import { invoiceEmail, type InvoiceEmailData } from "../invoice-email.js";
import { invoicePdf } from "../invoice-pdf.js";
import { sendReminder } from "../invoice-jobs.js";
import { invoicePayLink } from "./invoice-pay.js";
import { invoicePaymentPhotos } from "./payment-photos.js";

/**
 * Keeps no-show and late-cancel fees in step with invoices: a fee on an invoice that
 * stands is "invoiced" (collected there, not at checkout); taken off, or the invoice
 * voided or deleted, it is owed again.
 */
export async function syncInvoicedFees(q: Pick<PoolClient, "query">, businessId: string): Promise<void> {
  await q.query(
    `UPDATE visit_outcomes o SET fee_status = 'owed' WHERE o.business_id = $1 AND o.fee_status = 'invoiced'
        AND NOT EXISTS (SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.visit_outcome_id = o.id AND i.state <> 'void')`,
    [businessId],
  );
  await q.query(
    `UPDATE visit_outcomes o SET fee_status = 'invoiced' WHERE o.business_id = $1 AND o.fee_status = 'owed'
        AND EXISTS (SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.visit_outcome_id = o.id AND i.state <> 'void')`,
    [businessId],
  );
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const terms = z.number().int().refine((d) => INVOICE_TERM_DAYS.includes(d), "Choose payment terms.");

const lineBody = z.object({
  serviceDate: date.nullable().default(null),
  serviceId: z.uuid().nullable().default(null),
  description: z.string().trim().min(1, "Describe what you are charging for.").max(300),
  quantityHundredths: z.number().int().min(1).max(1_000_000),
  unitCents: z.number().int().min(0).max(100_000_000),
  taxable: z.boolean().default(false),
  privateNote: z.string().trim().max(1000).default(""),
  /** The visit this line bills (monthly billing), or the no-show or late-cancel fee. */
  appointmentId: z.uuid().nullable().optional(),
  visitDate: date.nullable().optional(),
  visitOutcomeId: z.uuid().nullable().optional(),
});
const invoiceBody = z.object({
  clientId: z.uuid({ message: "Choose who the invoice is for." }),
  invoiceDate: date,
  termsDays: terms,
  billTo: z.string().trim().max(400).default(""),
  /** Where the work is done (businesses that use job addresses). Left out: stays as it was. */
  workAddress: z.string().trim().max(ADDRESS_MAX).optional(),
  note: z.string().trim().max(1000).default(""),
  lines: z.array(lineBody).max(100),
});

/**
 * Invoices: bills to a client (a person or an organization), paid later. Seeing them
 * needs finance:read and client details (phi:read); making, sending and recording
 * payments needs finance:write and phi:read. Each person sees only invoices for
 * clients they may see. Every read and change is audited with ids and amounts only.
 */
/**
 * Invoice helpers shared by the routes and the background jobs (repeating invoices,
 * overdue reminders). With a userId, only invoices of clients that user may see are
 * found; the background jobs pass null.
 */
export function invoiceCore(db: Db, crypto: FieldCrypto) {
  const today = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };
  const dec = (v: string | null | undefined) => (v ? crypto.decrypt(v) : "");
  const enc = (v: string) => (v ? crypto.encrypt(v) : null);

  /** The invoice row, if this user may see its client; otherwise "not found". */
  async function load(q: Pick<Db, "query"> | PoolClient, m: { businessId: string; userId: string | null }, invoiceId: string, lock = false) {
    const row = (
      await q.query(
        `SELECT i.*, c.name_enc AS client_name_enc, c.email_enc AS client_email_enc,
                COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)::int AS paid_cents
           FROM invoices i JOIN clients c ON c.id = i.client_id
          WHERE i.id = $1 AND i.business_id = $2 ${m.userId ? `AND ${visibleSql("c", 3)}` : ""} ${lock ? "FOR UPDATE OF i" : ""}`,
        m.userId ? [invoiceId, m.businessId, m.userId] : [invoiceId, m.businessId],
      )
    ).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    return row;
  }

  async function settingsRow(businessId: string) {
    return (
      await db.query(
        `SELECT name, display_name, contact_phone, phone_contact, logo_mime, logo_version, tax_rate_bps, invoice_next_number, invoice_terms_days,
                invoice_from_enc, invoice_how_to_pay_enc, invoice_footer_enc, invoice_reminder_days, smtp_host,
                invoice_card_payments, stripe_secret_enc, stripe_publishable_key
           FROM businesses WHERE id = $1`,
        [businessId],
      )
    ).rows[0]!;
  }

  async function checkLines(businessId: string, lines: z.infer<typeof lineBody>[], clientId?: string, invoiceId?: string) {
    // A line for a visit or a fee belongs to this client, and is on no other invoice that stands.
    for (const l of lines) {
      if (!l.appointmentId !== !l.visitDate) throw new HttpError(400, "invalid_input", "A visit line needs its visit and its date.");
    }
    const visits = lines.filter((l) => l.appointmentId && l.visitDate);
    const fees = lines.filter((l) => l.visitOutcomeId);
    if (visits.length || fees.length) {
      if (!clientId) throw new HttpError(400, "invalid_input", "Choose who the invoice is for.");
      const apptIds = [...new Set(visits.map((l) => l.appointmentId!))];
      if (apptIds.length) {
        const n = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM appointments WHERE business_id = $1 AND client_id = $2 AND id = ANY($3)", [businessId, clientId, apptIds])).rows[0]!.n;
        if (n !== apptIds.length) throw new HttpError(400, "invalid_input", "One of the visits is not this client's. Take that line off, or choose the right client.");
      }
      const feeIds = [...new Set(fees.map((l) => l.visitOutcomeId!))];
      if (feeIds.length) {
        const n = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM visit_outcomes WHERE business_id = $1 AND client_id = $2 AND id = ANY($3) AND fee_status IN ('owed','invoiced')", [businessId, clientId, feeIds])).rows[0]!.n;
        if (n !== feeIds.length) throw new HttpError(400, "invalid_input", "One of the fees is no longer owed, or is not this client's. Take that line off.");
      }
      const taken = (
        await db.query<{ number: number | null }>(
          `SELECT i.number FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
            WHERE i.business_id = $1 AND i.state <> 'void' AND i.id <> $2
              AND ((l.appointment_id, l.visit_date) IN (SELECT * FROM unnest($3::uuid[], $4::text[])) OR l.visit_outcome_id = ANY($5))
            LIMIT 1`,
          [businessId, invoiceId ?? "00000000-0000-0000-0000-000000000000", visits.map((l) => l.appointmentId!), visits.map((l) => l.visitDate!), feeIds],
        )
      ).rows[0];
      if (taken) throw new HttpError(409, "visit_invoiced", `One of these visits or fees is already on ${taken.number ? formatInvoiceNumber(taken.number) : "a draft invoice"}. Take that line off here, or off the other invoice first.`);
    }
    const ids = [...new Set(lines.map((l) => l.serviceId).filter((v): v is string => Boolean(v)))];
    if (ids.length) {
      const found = (await db.query("SELECT COUNT(*)::int AS n FROM services WHERE business_id = $1 AND id = ANY($2)", [businessId, ids])).rows[0]!.n;
      if (found !== ids.length) throw new HttpError(400, "invalid_input", "One of the services was not found. Choose it again.");
    }
    const problem = invoiceLinesProblem(lines);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const t = invoiceTotals(lines, 0);
    if (t.subtotalCents > 100_000_000) throw new HttpError(400, "invalid_input", "An invoice can be up to $1,000,000.");
  }

  async function writeLines(q: PoolClient, invoiceId: string, lines: z.infer<typeof lineBody>[], taxRateBps: number) {
    const t = invoiceTotals(lines, taxRateBps);
    await q.query("DELETE FROM invoice_lines WHERE invoice_id = $1", [invoiceId]);
    for (const [i, l] of lines.entries()) {
      await q.query(
        "INSERT INTO invoice_lines (invoice_id, position, description_enc, quantity_hundredths, unit_cents, amount_cents, taxable, service_id, service_date, private_note_enc, appointment_id, visit_date, visit_outcome_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        [invoiceId, i, crypto.encrypt(l.description), l.quantityHundredths, l.unitCents, t.lineCents[i], l.taxable, l.serviceId ?? null, l.serviceDate ?? null, enc(l.privateNote ?? ""), l.appointmentId ?? null, l.appointmentId ? (l.visitDate ?? null) : null, l.visitOutcomeId ?? null],
      );
    }
    await syncInvoicedFees(q, (await q.query<{ business_id: string }>("SELECT business_id FROM invoices WHERE id = $1", [invoiceId])).rows[0]!.business_id);
    const biz = (await q.query("UPDATE invoices SET subtotal_cents = $2, taxable_cents = $3, tax_cents = $4, total_cents = $5, tax_rate_bps = $6, updated_at = now() WHERE id = $1 RETURNING business_id", [
      invoiceId, t.subtotalCents, t.taxableCents, t.taxCents, t.totalCents, taxRateBps,
    ])).rows[0]!.business_id as string;
    await syncInvoice(q, crypto, biz, invoiceId);
    return t;
  }

  async function tx<T>(fn: (q: PoolClient) => Promise<T>): Promise<T> {
    const q = await db.connect();
    try {
      await q.query("BEGIN");
      const out = await fn(q);
      await q.query("COMMIT");
      return out;
    } catch (err) {
      await q.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      q.release();
    }
  }

  async function view(m: { businessId: string; userId: string | null }, invoiceId: string) {
    const i = await load(db, m, invoiceId);
    const t = await today(m.businessId);
    const b = await settingsRow(m.businessId);
    const lines = (await db.query("SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position", [i.id])).rows;
    const payments = (await db.query("SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY paid_date, created_at", [i.id])).rows;
    const emails = (await db.query("SELECT kind, status, created_at, sent_at FROM email_log WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 10", [i.id])).rows;
    const sched = (await db.query("SELECT * FROM invoice_schedules WHERE invoice_id = $1", [i.id])).rows[0];
    const bankPending = (await db.query<{ cents: number }>("SELECT COALESCE(SUM(amount_cents), 0)::int AS cents FROM invoice_card_attempts WHERE invoice_id = $1 AND status = 'pending' AND processing_at IS NOT NULL", [i.id])).rows[0]!.cents;
    const status = invoiceStatus({ state: i.state, totalCents: i.total_cents, paidCents: i.paid_cents, dueDate: i.due_date }, t);
    const est = i.estimate_id
      ? (await db.query<{ number: number | null; deposit: number | null }>("SELECT number, (SELECT amount_cents FROM estimate_deposits d WHERE d.estimate_id = e.id AND d.status = 'paid') AS deposit FROM estimates e WHERE e.id = $1", [i.estimate_id])).rows[0]
      : undefined;
    return {
      /** The estimate it was made from, and the deposit paid on that (it comes off when the invoice is first sent). */
      estimate: est ? { id: i.estimate_id as string, number: est.number, depositCents: est.deposit ?? 0 } : null,
      id: i.id,
      state: i.state as InvoiceState,
      status,
      number: i.number as number | null,
      clientId: i.client_id,
      clientName: crypto.decrypt(i.client_name_enc),
      clientEmail: dec(i.client_email_enc),
      invoiceDate: i.invoice_date,
      termsDays: i.terms_days,
      dueDate: i.due_date,
      daysOverdue: status === "overdue" ? daysOverdue(i.due_date, t) : 0,
      billTo: dec(i.bill_to_enc),
      /** Where the work is done, as printed on the invoice. */
      workAddress: dec(i.work_address_enc),
      note: dec(i.note_enc),
      taxRateBps: i.tax_rate_bps,
      subtotalCents: i.subtotal_cents,
      taxCents: i.tax_cents,
      totalCents: i.total_cents,
      paidCents: i.paid_cents,
      balanceCents: i.state === "sent" ? Math.max(0, i.total_cents - i.paid_cents) : 0,
      /** A bank payment (ACH) sent online and still clearing: not counted as paid until it clears. */
      bankPendingCents: bankPending,
      opening: i.opening as boolean,
      sentAt: i.sent_at,
      voidedDate: i.voided_date,
      lines: lines.map((l) => ({
        serviceDate: l.service_date as string | null, serviceId: l.service_id as string | null, description: crypto.decrypt(l.description_enc), quantityHundredths: l.quantity_hundredths, unitCents: l.unit_cents, amountCents: l.amount_cents, taxable: l.taxable, privateNote: dec(l.private_note_enc),
        appointmentId: l.appointment_id as string | null, visitDate: l.visit_date as string | null, visitOutcomeId: l.visit_outcome_id as string | null,
      })),
      billingMonth: i.billing_month as string | null,
      payments: payments.map((p) => ({ id: p.id, date: p.paid_date, method: p.method as InvoicePaymentMethod, amountCents: p.amount_cents, feeCents: p.fee_cents as number, reference: dec(p.reference_enc), removed: Boolean(p.removed_at), onlineType: (p.online_type ?? null) as string | null })),
      emails: emails.map((e) => ({ kind: (e.kind === "invoice_reminder" ? "reminder" : "invoice") as "invoice" | "reminder", status: e.status as "sending" | "sent" | "failed", at: e.sent_at ?? e.created_at })),
      emailTo: dec(i.email_to_enc),
      sentByEmail: i.sent_by_email as boolean,
      remindersOff: i.reminders_off as boolean,
      reminderDays: b.invoice_reminder_days as number[],
      madeBySchedule: Boolean(i.schedule_id),
      repeat: sched
        ? { every: sched.every as (typeof INVOICE_REPEATS)[number], nextDate: sched.next_date as string, mode: sched.mode as (typeof INVOICE_REPEAT_MODES)[number], emailTo: dec(sched.email_to_enc), active: sched.active as boolean, lastError: sched.last_error as string | null }
        : null,
      business: {
        name: b.display_name || b.name,
        phone: b.contact_phone as string | null,
        phoneVia: b.phone_contact as string,
        logoUrl: b.logo_mime ? `/api/businesses/${m.businessId}/logo?v=${b.logo_version}` : null,
        from: dec(b.invoice_from_enc),
        howToPay: dec(b.invoice_how_to_pay_enc),
        footer: dec(b.invoice_footer_enc),
        emailReady: Boolean(b.smtp_host),
      },
      today: t,
    };
  }

  /** What the client sees on the invoice (email and PDF): never the private notes. */
  function clientCopy(v: Awaited<ReturnType<typeof view>>): InvoiceEmailData {
    return {
      business: v.business.name, phone: v.business.phone, phoneVia: v.business.phoneVia, from: v.business.from, howToPay: v.business.howToPay, footer: v.business.footer,
      number: v.number ?? 0, invoiceDate: v.invoiceDate, dueDate: v.dueDate, termsDays: v.termsDays, clientName: v.clientName, billTo: v.billTo, workAddress: v.workAddress, note: v.note,
      lines: v.lines.map((l) => ({ serviceDate: l.serviceDate, description: l.description, quantityHundredths: l.quantityHundredths, unitCents: l.unitCents, amountCents: l.amountCents })),
      subtotalCents: v.subtotalCents, taxCents: v.taxCents, taxRateBps: v.taxRateBps, totalCents: v.totalCents,
      payments: v.payments.filter((p) => !p.removed), balanceCents: v.balanceCents,
    };
  }
  async function pdfOf(businessId: string, v: Awaited<ReturnType<typeof view>>): Promise<Buffer> {
    const logo = (await db.query<{ logo: Buffer | null; logo_mime: string | null }>("SELECT logo, logo_mime FROM businesses WHERE id = $1", [businessId])).rows[0];
    return invoicePdf({ ...clientCopy(v), state: v.state, logo: logo?.logo && logo.logo_mime ? { bytes: logo.logo, mime: logo.logo_mime } : null });
  }
  const pdfName = (v: { number: number | null }) => `${v.number ? formatInvoiceNumber(v.number) : "Draft-invoice"}.pdf`;


  /** Numbers go up by one, with no gaps; the business row is locked so two sends can't take the same number. Marks the invoice sent. */
  async function assignNumber(q: PoolClient, businessId: string, id: string): Promise<number> {
    const used = (await q.query<{ n: number | null }>("SELECT MAX(number) AS n FROM invoices WHERE business_id = $1", [businessId])).rows[0]!.n ?? 0;
    const next = (await q.query<{ n: number }>("SELECT invoice_next_number AS n FROM businesses WHERE id = $1 FOR UPDATE", [businessId])).rows[0]!.n;
    const n = Math.max(next, used + 1);
    await q.query("UPDATE businesses SET invoice_next_number = $2 WHERE id = $1", [businessId, n + 1]);
    await q.query("UPDATE invoices SET state = 'sent', number = $2, sent_at = now(), updated_at = now() WHERE id = $1", [id, n]);
    // Made from an estimate: its deposit comes off now.
    await applyEstimateDeposit(q, businessId, id);
    await syncInvoice(q, crypto, businessId, id);
    return n;
  }

  return { today, dec, enc, load, settingsRow, checkLines, writeLines, tx, view, clientCopy, pdfOf, pdfName, assignNumber };
}

export async function registerInvoices(app: FastifyInstance, { db, crypto, publicUrl }: { db: Db; crypto: FieldCrypto; publicUrl?: string }): Promise<void> {
  const member = async (req: FastifyRequest, businessId: string, need: "read" | "write") => {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "phi:read") || !can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden", "Your role can't use invoices.");
    return m;
  };
  const { today, dec, enc, load, settingsRow, checkLines, writeLines, tx, view, clientCopy, pdfOf, pdfName, assignNumber } = invoiceCore(db, crypto);
  // ---- Settings ---------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/invoice-settings", async (req) => {
    const m = await member(req, req.params.id, "read");
    const b = await settingsRow(m.businessId);
    const used = (await db.query<{ n: number | null }>("SELECT MAX(number) AS n FROM invoices WHERE business_id = $1", [m.businessId])).rows[0]!.n;
    return {
      nextNumber: b.invoice_next_number,
      lowestNextNumber: (used ?? 0) + 1,
      termsDays: b.invoice_terms_days,
      from: dec(b.invoice_from_enc),
      howToPay: dec(b.invoice_how_to_pay_enc),
      footer: dec(b.invoice_footer_enc),
      taxRateBps: b.tax_rate_bps,
      emailReady: Boolean(b.smtp_host),
      reminderDays: b.invoice_reminder_days as number[],
      /** A "Pay by card" link in invoice emails, through the business's Stripe account. */
      cardPayments: b.invoice_card_payments as boolean,
      stripeConnected: Boolean(b.stripe_secret_enc && b.stripe_publishable_key),
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/invoice-settings", async (req) => {
    const m = await member(req, req.params.id, "write");
    const b = z
      .object({
        nextNumber: z.number().int().min(1, "Start at 1 or more.").max(99_999_999),
        termsDays: terms,
        from: z.string().trim().max(400).default(""),
        howToPay: z.string().trim().max(1000).default(""),
        footer: z.string().trim().max(400).default(""),
        reminderDays: z
          .array(z.number().int().refine((d) => (INVOICE_REMINDER_DAY_CHOICES as readonly number[]).includes(d), "Choose reminder days from the list."))
          .max(MAX_INVOICE_REMINDER_STEPS, `Choose up to ${MAX_INVOICE_REMINDER_STEPS} reminders.`)
          .optional(),
        cardPayments: z.boolean().optional(),
      })
      .parse(req.body);
    const used = (await db.query<{ n: number | null }>("SELECT MAX(number) AS n FROM invoices WHERE business_id = $1", [m.businessId])).rows[0]!.n ?? 0;
    if (b.nextNumber <= used) throw new HttpError(400, "invalid_input", `The next number must be more than ${formatInvoiceNumber(used)}, the last one used.`);
    await db.query(
      "UPDATE businesses SET invoice_next_number = $2, invoice_terms_days = $3, invoice_from_enc = $4, invoice_how_to_pay_enc = $5, invoice_footer_enc = $6 WHERE id = $1",
      [m.businessId, b.nextNumber, b.termsDays, enc(b.from), enc(b.howToPay), enc(b.footer)],
    );
    if (b.cardPayments !== undefined) await db.query("UPDATE businesses SET invoice_card_payments = $2 WHERE id = $1", [m.businessId, b.cardPayments]);
    if (b.reminderDays) {
      if (b.reminderDays.length && !(await settingsRow(m.businessId)).smtp_host) throw new HttpError(400, "email_not_set_up", "Set up email first (More, then Email and reminders), then turn on reminders.");
      await db.query("UPDATE businesses SET invoice_reminder_days = $2 WHERE id = $1", [m.businessId, [...new Set(b.reminderDays)].sort((x, y) => x - y)]);
    }
    await recordAudit(db, { action: "invoice_settings.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { nextNumber: b.nextNumber, termsDays: b.termsDays, ...(b.reminderDays ? { reminderDays: b.reminderDays.join(",") } : {}) } });
    return { ok: true };
  });

  // ---- List ---------------------------------------------------------------------------------

  app.get<{ Params: { id: string }; Querystring: { show?: string; client?: string } }>("/api/businesses/:id/invoices", async (req) => {
    const m = await member(req, req.params.id, "read");
    const t = await today(m.businessId);
    const clientId = req.query.client ? uuidParam(req.query.client) : null;
    const rows = (
      await db.query(
        `SELECT i.id, i.state, i.number, i.client_id, i.invoice_date, i.due_date, i.total_cents, i.sent_by_email, i.opening, c.name_enc,
                COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)::int AS paid_cents
           FROM invoices i JOIN clients c ON c.id = i.client_id
          WHERE i.business_id = $1 AND ${visibleSql("c", 2)} ${clientId ? "AND i.client_id = $3" : ""}
          ORDER BY i.state = 'draft' DESC, i.invoice_date DESC, i.number DESC NULLS FIRST, i.created_at DESC`,
        clientId ? [m.businessId, m.userId, clientId] : [m.businessId, m.userId],
      )
    ).rows;
    const all = rows.map((r) => {
      const status = invoiceStatus({ state: r.state as InvoiceState, totalCents: r.total_cents, paidCents: r.paid_cents, dueDate: r.due_date }, t);
      return {
        id: r.id,
        number: r.number as number | null,
        clientId: r.client_id,
        clientName: crypto.decrypt(r.name_enc),
        invoiceDate: r.invoice_date,
        dueDate: r.due_date,
        totalCents: r.total_cents,
        paidCents: r.paid_cents,
        balanceCents: r.state === "sent" ? Math.max(0, r.total_cents - r.paid_cents) : 0,
        opening: r.opening as boolean,
        status,
        daysOverdue: status === "overdue" ? daysOverdue(r.due_date, t) : 0,
      };
    });
    const open = all.filter((i) => ["unpaid", "partly_paid", "overdue"].includes(i.status));
    const show = req.query.show ?? "open";
    const invoices =
      show === "all" ? all : show === "draft" ? all.filter((i) => i.status === "draft") : show === "paid" ? all.filter((i) => i.status === "paid" || i.status === "void") : open;
    await recordAudit(db, { action: "invoice.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", ip: req.ip, metadata: { count: invoices.length, ...(clientId ? { clientId } : {}) } });
    return {
      today: t,
      summary: {
        openCents: open.reduce((s, i) => s + i.balanceCents, 0),
        openCount: open.length,
        overdueCents: open.filter((i) => i.status === "overdue").reduce((s, i) => s + i.balanceCents, 0),
        overdueCount: open.filter((i) => i.status === "overdue").length,
        draftCount: all.filter((i) => i.status === "draft").length,
      },
      invoices,
    };
  });

  // ---- One invoice ----------------------------------------------------------------------------

  app.get<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId", async (req) => {
    const m = await member(req, req.params.id, "read");
    const v = await view(m, uuidParam(req.params.invoiceId));
    await recordAudit(db, { action: "invoice.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: v.id, ip: req.ip });
    // Pictures of payments are for the business only, so they are added here and not in view(), which the client's copy is made from.
    const photos = await invoicePaymentPhotos(db, v.id);
    return { ...v, payments: v.payments.map((p) => ({ ...p, photos: photos.get(p.id) ?? [] })) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/invoices", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const b = invoiceBody.parse(req.body);
    await requireFullClient(db, m, b.clientId);
    await checkLines(m.businessId, b.lines, b.clientId);
    const rate = (await settingsRow(m.businessId)).tax_rate_bps as number;
    const id = await tx(async (q) => {
      const id = (
        await q.query<{ id: string }>(
          `INSERT INTO invoices (business_id, client_id, invoice_date, terms_days, due_date, bill_to_enc, note_enc, subtotal_cents, taxable_cents, tax_cents, total_cents, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8) RETURNING id`,
          [m.businessId, b.clientId, b.invoiceDate, b.termsDays, addDays(b.invoiceDate, b.termsDays), enc(b.billTo), enc(b.note), m.userId],
        )
      ).rows[0]!.id;
      if (b.workAddress) await q.query("UPDATE invoices SET work_address_enc = $2 WHERE id = $1", [id, enc(b.workAddress)]);
      const t = await writeLines(q, id, b.lines, rate);
      await recordAudit(db, { action: "invoice.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { clientId: b.clientId, totalCents: t.totalCents, lines: b.lines.length } });
      return id;
    });
    return reply.status(201).send({ id });
  });

  /** Changes a draft, or a sent invoice that has no payments yet (send it again afterwards). */
  app.put<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = invoiceBody.parse(req.body);
    await requireFullClient(db, m, b.clientId);
    await checkLines(m.businessId, b.lines, b.clientId, id);
    const rate = (await settingsRow(m.businessId)).tax_rate_bps as number;
    await tx(async (q) => {
      const i = await load(q, m, id, true);
      if (i.state === "void") throw new HttpError(409, "invoice_void", "This invoice is void. Copy it to make a new one.");
      if (i.opening) throw new HttpError(409, "invoice_opening", "This is a balance brought over from QuickBooks, so it can't be changed. If it's wrong, void it and import the balance again.");
      if (i.paid_cents > 0) throw new HttpError(409, "invoice_paid", "This invoice has payments, so it can't be changed. Remove the payments first, or void it and make a new one.");
      await q.query("UPDATE invoices SET client_id = $2, invoice_date = $3, terms_days = $4, due_date = $5, bill_to_enc = $6, note_enc = $7 WHERE id = $1", [
        id, b.clientId, b.invoiceDate, b.termsDays, addDays(b.invoiceDate, b.termsDays), enc(b.billTo), enc(b.note),
      ]);
      if (b.workAddress !== undefined) await q.query("UPDATE invoices SET work_address_enc = $2 WHERE id = $1", [id, enc(b.workAddress)]);
      await syncInvoice(q, crypto, m.businessId, id, m.userId);
      const t = await writeLines(q, id, b.lines, rate);
      await recordAudit(db, { action: "invoice.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { clientId: b.clientId, totalCents: t.totalCents, lines: b.lines.length } });
    });
    return { ok: true };
  });

  /** Only drafts can be deleted; a numbered invoice is voided instead, so numbers have no gaps. */
  app.delete<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const i = await load(db, m, id);
    if (i.state !== "draft") throw new HttpError(409, "invoice_sent", "Only drafts can be deleted. Void a sent invoice instead.");
    await tx(async (q) => {
      await q.query("DELETE FROM invoices WHERE id = $1 AND state = 'draft'", [id]);
      await syncInvoicedFees(q, m.businessId);
    });
    await recordAudit(db, { action: "invoice.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** A new draft with the same client, lines, address and note, dated today (for weekly invoices). */
  app.post<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/copy", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const from = await load(db, m, uuidParam(req.params.invoiceId));
    await requireFullClient(db, m, from.client_id);
    const t = await today(m.businessId);
    // Line dates move forward by as much as the invoice date does (a week later for a weekly invoice).
    const shift = Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${from.invoice_date}T00:00:00Z`)) / 86_400_000);
    const lines = (await db.query("SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position", [from.id])).rows.map((l) => ({
      serviceDate: l.service_date ? addDays(l.service_date, shift) : null,
      serviceId: l.service_id as string | null,
      description: crypto.decrypt(l.description_enc), quantityHundredths: l.quantity_hundredths, unitCents: l.unit_cents, taxable: l.taxable,
      privateNote: dec(l.private_note_enc),
    }));
    const rate = (await settingsRow(m.businessId)).tax_rate_bps as number;
    const id = await tx(async (q) => {
      const id = (
        await q.query<{ id: string }>(
          `INSERT INTO invoices (business_id, client_id, invoice_date, terms_days, due_date, bill_to_enc, note_enc, subtotal_cents, taxable_cents, tax_cents, total_cents, copied_from, created_by, work_address_enc)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8,$9,$10) RETURNING id`,
          [m.businessId, from.client_id, t, from.terms_days, addDays(t, from.terms_days), from.bill_to_enc, from.note_enc, from.id, m.userId, from.work_address_enc],
        )
      ).rows[0]!.id;
      await writeLines(q, id, lines, rate);
      return id;
    });
    await recordAudit(db, { action: "invoice.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { copiedFrom: from.id } });
    return reply.status(201).send({ id });
  });

  /** The invoice as a PDF, to save, print or send yourself. */
  app.get<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/pdf", async (req, reply) => {
    const m = await member(req, req.params.id, "read");
    const v = await view(m, uuidParam(req.params.invoiceId));
    const pdf = await pdfOf(m.businessId, v);
    await recordAudit(db, { action: "invoice.pdf", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: v.id, ip: req.ip });
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `attachment; filename="${pdfName(v)}"`)
      .header("cache-control", "no-store")
      .send(pdf);
  });

  /**
   * Sends the invoice: by email from the business's mailbox, or marked as sent (printed,
   * mailed or handed over). The first time, it gets the next invoice number.
   */
  app.post<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/send", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = z
      .discriminatedUnion("how", [
        z.object({ how: z.literal("email"), to: z.email({ message: "Enter an email address like name@example.com." }).max(254) }),
        z.object({ how: z.literal("mark") }),
      ])
      .parse(req.body);
    const settings = b.how === "email" ? await mailSettings(db, crypto, m.businessId) : null;
    if (b.how === "email" && !settings) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders. Or choose Mark as sent and print it.");
    const number = await tx(async (q) => {
      const i = await load(q, m, id, true);
      if (i.state === "void") throw new HttpError(409, "invoice_void", "This invoice is void.");
      if (i.total_cents === 0 && i.state === "draft") throw new HttpError(400, "invalid_input", "This invoice is for $0.00. Add an amount first.");
      if (i.number) return i.number as number;
      return assignNumber(q, m.businessId, id);
    });
    if (b.how === "mark") {
      await recordAudit(db, { action: "invoice.send", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { how: "mark", number } });
      return { ok: true, number };
    }
    const v = await view(m, id);
    const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, invoice_id, status, attempts) VALUES ($1,'invoice',$2,$3,'sending',1) RETURNING id", [m.businessId, v.clientId, id])).rows[0]!.id;
    const msg = invoiceEmail({ ...clientCopy(v), number }, undefined, await invoicePayLink(db, crypto, m.businessId, id, publicUrl), (await loadSurcharge(db, m.businessId)).notice, await portalUrl(db, m.businessId, publicUrl).catch(() => null));
    const pdf = await pdfOf(m.businessId, v);
    try {
      await sendClientMail(settings!, b.to, msg.subject, msg.text, msg.html, [{ filename: pdfName({ number }), content: pdf, contentType: "application/pdf" }]);
      await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
      await db.query("UPDATE invoices SET sent_by_email = true, email_to_enc = $2 WHERE id = $1", [id, crypto.encrypt(b.to)]);
      await recordAudit(db, { action: "invoice.send", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { how: "email", number } });
      return { ok: true, number };
    } catch (err) {
      const error = mailErrorText(err).slice(0, 400);
      await db.query("UPDATE email_log SET status = 'failed', error = $2 WHERE id = $1", [log, error]);
      await recordAudit(db, { action: "invoice.send", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { how: "email", number } });
      throw new HttpError(502, "email_failed", `${formatInvoiceNumber(number)} is saved, but the email did not go out. ${error} Then choose Send again.`);
    }
  });

  app.post<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/void", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const t = await today(m.businessId);
    await tx(async (q) => {
      const i = await load(q, m, id, true);
      if (i.state === "draft") throw new HttpError(409, "invoice_draft", "This is a draft. Delete it instead.");
      if (i.state === "void") return;
      if (i.paid_cents > 0) throw new HttpError(409, "invoice_paid", "This invoice has payments. Remove them first (for example, if you gave the money back), then void it.");
      await q.query("UPDATE invoices SET state = 'void', voided_at = now(), voided_date = $2, updated_at = now() WHERE id = $1", [id, t]);
      await syncInvoicedFees(q, m.businessId);
      await syncInvoice(q, crypto, m.businessId, id, m.userId);
    });
    await recordAudit(db, { action: "invoice.void", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Payments -------------------------------------------------------------------------------

  app.post<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/payments", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = z
      .object({
        paidDate: date,
        amountCents: z.number().int().min(1, "Enter the amount paid.").max(100_000_000),
        method: z.enum(INVOICE_PAYMENT_METHODS, { message: "Choose how it was paid." }),
        reference: z.string().trim().max(60).default(""),
      })
      .parse(req.body);
    const t = await today(m.businessId);
    if (b.paidDate > t) throw new HttpError(400, "invalid_input", "The payment date can't be in the future.");
    const paymentId = await tx(async (q) => {
      const i = await load(q, m, id, true);
      if (i.state !== "sent") throw new HttpError(409, "invoice_not_sent", i.state === "void" ? "This invoice is void." : "Send the invoice (or mark it as sent) before recording a payment.");
      const balance = i.total_cents - i.paid_cents;
      if (b.amountCents > balance) throw new HttpError(400, "invalid_input", `That is more than the ${formatCents(balance)} still owed.`);
      const pid = (
        await q.query<{ id: string }>(
          "INSERT INTO invoice_payments (invoice_id, business_id, paid_date, method, amount_cents, reference_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
          [id, m.businessId, b.paidDate, b.method, b.amountCents, enc(b.reference), m.userId],
        )
      ).rows[0]!.id;
      // Paid from the client's account credit: spent from their balance (refused if not enough).
      if (b.method === "credit") await useCredit(q, { businessId: m.businessId, clientId: i.client_id, amountCents: b.amountCents, date: b.paidDate, userId: m.userId, invoicePaymentId: pid });
      await syncInvoice(q, crypto, m.businessId, id, m.userId);
      return pid;
    });
    await recordAudit(db, { action: "invoice.payment", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { paymentId, amountCents: b.amountCents, method: b.method } });
    return reply.status(201).send({ id: paymentId });
  });

  /** For a payment entered by mistake (or a bounced check): kept for the record, left out of every total. */
  app.delete<{ Params: { id: string; invoiceId: string; paymentId: string } }>("/api/businesses/:id/invoices/:invoiceId/payments/:paymentId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const paymentId = uuidParam(req.params.paymentId);
    const t = await today(m.businessId);
    await tx(async (q) => {
      const i = await load(q, m, id, true);
      const r = await q.query<{ method: string; amount_cents: number }>(
        "UPDATE invoice_payments SET removed_at = now() WHERE id = $1 AND invoice_id = $2 AND removed_at IS NULL RETURNING method, amount_cents",
        [paymentId, id],
      );
      const p = r.rows[0];
      if (!p) throw new HttpError(404, "not_found");
      // A card paid online goes back through Stripe ("Refund through Stripe"), never by just removing it.
      if (p.method === "card_online") throw new HttpError(400, "invalid_input", "A card payment made online is given back with Refund through Stripe.");
      // A payment made with account credit goes back on the client's account.
      if (p.method === "credit") await returnCredit(q, { businessId: m.businessId, clientId: i.client_id, amountCents: p.amount_cents, date: t, userId: m.userId, invoicePaymentId: paymentId });
      await syncInvoice(q, crypto, m.businessId, id, m.userId);
    });
    await recordAudit(db, { action: "invoice.payment_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { paymentId } });
    return { ok: true };
  });

  // ---- Follow-ups: reminders, repeating invoices, unpaid by age ------------------------------

  /** Emails the client a reminder now, with the invoice attached. */
  app.post<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/remind", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = z.object({ to: z.email({ message: "Enter an email address like name@example.com." }).max(254) }).parse(req.body);
    const i = await load(db, m, id);
    if (i.state !== "sent") throw new HttpError(409, "invoice_not_sent", i.state === "void" ? "This invoice is void." : "Send the invoice first.");
    if (i.paid_cents >= i.total_cents) throw new HttpError(409, "invoice_paid", "This invoice is paid. There is nothing to remind about.");
    if (!(await mailSettings(db, crypto, m.businessId))) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders.");
    try {
      await sendReminder(db, crypto, m.businessId, id, { step: null, to: b.to, actorUserId: m.userId, ip: req.ip, publicUrl });
    } catch (err) {
      throw new HttpError(502, "email_failed", `The reminder did not go out. ${mailErrorText(err).slice(0, 300)}`);
    }
    if (!i.email_to_enc) await db.query("UPDATE invoices SET email_to_enc = $2 WHERE id = $1", [id, crypto.encrypt(b.to)]);
    return { ok: true };
  });

  /** Stops (or restarts) automatic reminders for one invoice. */
  app.put<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/reminders", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = z.object({ off: z.boolean() }).parse(req.body);
    await load(db, m, id);
    await db.query("UPDATE invoices SET reminders_off = $2, updated_at = now() WHERE id = $1", [id, b.off]);
    await recordAudit(db, { action: "invoice.reminders", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { off: b.off } });
    return { ok: true };
  });

  /** Repeats this invoice: a copy is made on the start date, then every week, 2 weeks or month. */
  app.put<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/repeat", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    const b = z
      .object({
        every: z.enum(INVOICE_REPEATS, { message: "Choose how often." }),
        startDate: date,
        mode: z.enum(INVOICE_REPEAT_MODES, { message: "Choose what happens to each new invoice." }),
        emailTo: z.union([z.literal(""), z.email({ message: "Enter an email address like name@example.com." }).max(254)]).default(""),
        active: z.boolean().default(true),
      })
      .parse(req.body);
    const i = await load(db, m, id);
    await requireFullClient(db, m, i.client_id);
    if (i.state === "void") throw new HttpError(409, "invoice_void", "This invoice is void. Repeat a different one.");
    if (i.opening) throw new HttpError(409, "invoice_opening", "An opening balance can't repeat.");
    const t = await today(m.businessId);
    const current = (await db.query("SELECT next_date FROM invoice_schedules WHERE invoice_id = $1", [id])).rows[0] as { next_date: string } | undefined;
    if (b.startDate < t && b.startDate !== current?.next_date) throw new HttpError(400, "invalid_input", "Choose today or a later date for the next invoice.");
    if (b.mode === "email") {
      if (!b.emailTo) throw new HttpError(400, "invalid_input", "Enter the email address to send each invoice to.");
      if (!(await settingsRow(m.businessId)).smtp_host) throw new HttpError(400, "email_not_set_up", "Set up email first (More, then Email and reminders), or choose Make a draft.");
    }
    const anchor = Number(b.startDate.slice(8, 10));
    await db.query(
      `INSERT INTO invoice_schedules (business_id, invoice_id, every, anchor_day, next_date, mode, email_to_enc, active, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (invoice_id) DO UPDATE SET every = EXCLUDED.every, anchor_day = EXCLUDED.anchor_day, next_date = EXCLUDED.next_date, mode = EXCLUDED.mode,
         email_to_enc = EXCLUDED.email_to_enc, active = EXCLUDED.active, last_error = NULL, updated_at = now()`,
      [m.businessId, id, b.every, anchor, b.startDate, b.mode, b.mode === "email" ? crypto.encrypt(b.emailTo) : null, b.active, m.userId],
    );
    await recordAudit(db, { action: "invoice.repeat", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip, metadata: { every: b.every, mode: b.mode, active: b.active } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; invoiceId: string } }>("/api/businesses/:id/invoices/:invoiceId/repeat", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.invoiceId);
    await load(db, m, id);
    await db.query("DELETE FROM invoice_schedules WHERE invoice_id = $1", [id]);
    await recordAudit(db, { action: "invoice.repeat_stop", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  /** Every repeating invoice (for clients this person may see). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/invoice-repeats", async (req) => {
    const m = await member(req, req.params.id, "read");
    const rows = (
      await db.query(
        `SELECT s.*, i.client_id, i.total_cents, c.name_enc FROM invoice_schedules s JOIN invoices i ON i.id = s.invoice_id JOIN clients c ON c.id = i.client_id
          WHERE s.business_id = $1 AND ${visibleSql("c", 2)} ORDER BY s.active DESC, s.next_date`,
        [m.businessId, m.userId],
      )
    ).rows;
    await recordAudit(db, { action: "invoice.repeat_list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", ip: req.ip, metadata: { count: rows.length } });
    return {
      repeats: rows.map((r) => ({
        invoiceId: r.invoice_id as string,
        clientId: r.client_id as string,
        clientName: crypto.decrypt(r.name_enc),
        totalCents: r.total_cents as number,
        every: r.every as (typeof INVOICE_REPEATS)[number],
        nextDate: r.next_date as string,
        mode: r.mode as (typeof INVOICE_REPEAT_MODES)[number],
        active: r.active as boolean,
        lastError: r.last_error as string | null,
      })),
    };
  });

  /** Money still owed, by client and by how late it is. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/invoices/aging", async (req) => {
    const m = await member(req, req.params.id, "read");
    const t = await today(m.businessId);
    const rows = (
      await db.query(
        `SELECT i.client_id, i.due_date, c.name_enc,
                i.total_cents - COALESCE((SELECT SUM(amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)::int AS balance
           FROM invoices i JOIN clients c ON c.id = i.client_id
          WHERE i.business_id = $1 AND i.state = 'sent' AND ${visibleSql("c", 2)}`,
        [m.businessId, m.userId],
      )
    ).rows.filter((r) => r.balance > 0);
    const names = new Map<string, string>();
    const aging = invoiceAging(
      rows.map((r) => {
        if (!names.has(r.client_id)) names.set(r.client_id, crypto.decrypt(r.name_enc));
        return { clientId: r.client_id, clientName: names.get(r.client_id)!, balanceCents: Number(r.balance), dueDate: r.due_date };
      }),
      t,
    );
    await recordAudit(db, { action: "invoice.aging", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", ip: req.ip, metadata: { count: aging.rows.length } });
    return { today: t, ...aging };
  });
}
