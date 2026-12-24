import { paidLessonSql } from "../lessons.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { addDays, can, occurrencesBetween, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireFullClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { invoiceCore } from "./invoices.js";
import { toSchedule, type AppointmentRow } from "./scheduling.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
/** An invoice holds up to 100 lines; anything past that waits for the next one. */
const MAX_LINES = 100;
const monthOf = (d: string) => d.slice(0, 7);
const firstOfMonth = (d: string) => `${monthOf(d)}-01`;
/** The month before the one this date is in (YYYY-MM). */
const monthBefore = (d: string) => monthOf(addDays(firstOfMonth(d), -1));
const monthName = (ym: string) => new Date(`${ym}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export interface BillItem {
  date: string;
  startMinute: number;
  appointmentId: string | null;
  visitOutcomeId: string | null;
  serviceId: string | null;
  description: string;
  cents: number;
  taxable: boolean;
}

/**
 * Monthly billing: a client billed once a month by invoice instead of at each visit.
 * Their visits are not checked out. On the 1st a draft invoice lists last month's
 * visits (one line each, at the client's price) and any no-show or late-cancel fees,
 * for the business to review and send. Nothing is emailed by itself.
 */
export function monthlyBilling(db: Db, crypto: FieldCrypto) {
  const core = invoiceCore(db, crypto);

  /** Visits from `since` to `until` not checked out, not missed and on no invoice that stands, then owed fees. */
  async function unbilled(q: Pick<PoolClient, "query">, businessId: string, clientId: string, since: string, until: string): Promise<BillItem[]> {
    if (until < since) return [];
    const rows = (
      await q.query<AppointmentRow & { service_name: string | null; price: number | null; taxable: boolean | null }>(
        `SELECT a.id, a.staff_user_id, a.client_id, a.service_id, a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates,
                s.name AS service_name, COALESCE(cp.price_cents, s.price_cents) AS price, s.taxable
           FROM appointments a
           LEFT JOIN services s ON s.id = a.service_id
           LEFT JOIN client_prices cp ON cp.client_id = a.client_id AND cp.item_kind = 'service' AND cp.item_id = a.service_id
          WHERE a.business_id = $1 AND a.client_id = $2 AND a.cancelled_at IS NULL AND a.start_date <= $3`,
        [businessId, clientId, until],
      )
    ).rows;
    const ids = rows.map((r) => r.id);
    const taken = new Set<string>();
    if (ids.length) {
      const key = (r: { appointment_id: string; visit_date: string }) => `${r.appointment_id}:${r.visit_date}`;
      for (const r of (await q.query("SELECT appointment_id, visit_date FROM sales WHERE business_id = $1 AND appointment_id = ANY($2) AND visit_date BETWEEN $3 AND $4", [businessId, ids, since, until])).rows) taken.add(key(r));
      // A make-up for a lesson that was already paid for or billed costs nothing.
      for (const r of (await q.query(`SELECT l.made_up_appointment_id AS appointment_id, l.made_up_on AS visit_date FROM lesson_visits l WHERE l.business_id = $1 AND l.made_up_appointment_id = ANY($2) AND ${paidLessonSql("l")}`, [businessId, ids])).rows) taken.add(key(r));
      for (const r of (await q.query("SELECT appointment_id, visit_date FROM visit_outcomes WHERE business_id = $1 AND appointment_id = ANY($2) AND visit_date BETWEEN $3 AND $4", [businessId, ids, since, until])).rows) taken.add(key(r));
      for (const r of (
        await q.query(
          `SELECT l.appointment_id, l.visit_date FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
            WHERE i.business_id = $1 AND i.state <> 'void' AND l.appointment_id = ANY($2) AND l.visit_date BETWEEN $3 AND $4`,
          [businessId, ids, since, until],
        )
      ).rows) taken.add(key(r));
    }
    const items: BillItem[] = [];
    for (const r of rows) {
      for (const d of occurrencesBetween(toSchedule(r), since, until)) {
        if (taken.has(`${r.id}:${d}`)) continue;
        items.push({
          date: d, startMinute: r.start_minute, appointmentId: r.id, visitOutcomeId: null, serviceId: r.service_id,
          description: r.service_name ?? `Visit (${r.duration_minutes} minutes)`, cents: r.price ?? 0, taxable: r.taxable ?? false,
        });
      }
    }
    const fees = (
      await q.query<{ id: string; kind: string; visit_date: string; fee_cents: number; lesson: boolean }>(
        "SELECT id, kind, visit_date, fee_cents, EXISTS (SELECT 1 FROM lesson_visits l WHERE l.appointment_id = o.appointment_id AND l.visit_date = o.visit_date) AS lesson FROM visit_outcomes o WHERE business_id = $1 AND client_id = $2 AND fee_status = 'owed' AND visit_date BETWEEN $3 AND $4",
        [businessId, clientId, since, until],
      )
    ).rows;
    for (const f of fees) {
      items.push({
        date: f.visit_date, startMinute: 1440, appointmentId: null, visitOutcomeId: f.id, serviceId: null,
        description: f.kind === "no_show" ? (f.lesson ? "Missed lesson" : "No-show fee") : "Late cancellation fee", cents: f.fee_cents, taxable: false,
      });
    }
    return items.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
  }

  /**
   * Makes a draft invoice of what is waiting, up to `until`. A month's draft (from the
   * job) is made once per client and month. Null when there is nothing to bill.
   */
  async function makeDraft(businessId: string, clientId: string, opts: { until: string; billingMonth: string | null; actorUserId: string | null }): Promise<{ id: string; lines: number; totalCents: number } | null> {
    const c = (await db.query<{ bill_monthly_since: string | null }>("SELECT bill_monthly_since FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0];
    if (!c?.bill_monthly_since) return null;
    const items = (await unbilled(db, businessId, clientId, c.bill_monthly_since, opts.until)).slice(0, MAX_LINES);
    if (!items.length) return null;
    const settings = await core.settingsRow(businessId);
    const t = await core.today(businessId);
    const lastBillTo = (
      await db.query<{ bill_to_enc: string | null }>("SELECT bill_to_enc FROM invoices WHERE business_id = $1 AND client_id = $2 AND bill_to_enc IS NOT NULL ORDER BY created_at DESC LIMIT 1", [businessId, clientId])
    ).rows[0]?.bill_to_enc ?? null;
    const lines = items.map((i) => ({
      serviceDate: i.date, serviceId: i.serviceId, description: i.description, quantityHundredths: 100, unitCents: i.cents, taxable: i.taxable, privateNote: "",
      appointmentId: i.appointmentId, visitDate: i.appointmentId ? i.date : null, visitOutcomeId: i.visitOutcomeId,
    }));
    const terms = settings.invoice_terms_days as number;
    const out = await core.tx(async (q) => {
      const made = (
        await q.query<{ id: string }>(
          `INSERT INTO invoices (business_id, client_id, invoice_date, terms_days, due_date, bill_to_enc, note_enc, subtotal_cents, taxable_cents, tax_cents, total_cents, billing_month, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8,$9)
           ON CONFLICT (client_id, billing_month) WHERE billing_month IS NOT NULL DO NOTHING RETURNING id`,
          [businessId, clientId, t, terms, addDays(t, terms), lastBillTo, opts.billingMonth ? crypto.encrypt(`Services for ${monthName(opts.billingMonth)}.`) : null, opts.billingMonth, opts.actorUserId],
        )
      ).rows[0];
      if (!made) return null;
      const totals = await core.writeLines(q, made.id, lines, settings.tax_rate_bps as number);
      return { id: made.id, lines: lines.length, totalCents: totals.totalCents };
    });
    if (out) {
      await recordAudit(db, {
        action: "invoice.create", outcome: "success", actorUserId: opts.actorUserId, businessId, resourceType: "invoice", resourceId: out.id,
        metadata: { clientId, monthly: true, ...(opts.billingMonth ? { billingMonth: opts.billingMonth } : {}), lines: out.lines, totalCents: out.totalCents },
      });
    }
    return out;
  }

  /** The background job: on or after the 1st, last month's draft for each client billed monthly. */
  async function run(limit = 50): Promise<{ made: number }> {
    let made = 0;
    const businesses = (await db.query<{ business_id: string; timezone: string }>(
      "SELECT DISTINCT c.business_id, b.timezone FROM clients c JOIN businesses b ON b.id = c.business_id WHERE c.bill_monthly",
    )).rows;
    for (const b of businesses) {
      const today = utcToZoned(Date.now(), b.timezone).date;
      const month = monthBefore(today);
      const until = addDays(firstOfMonth(today), -1);
      const due = (
        await db.query<{ id: string }>(
          "SELECT id FROM clients WHERE business_id = $1 AND bill_monthly AND (bill_monthly_done IS NULL OR bill_monthly_done < $2) LIMIT $3",
          [b.business_id, month, limit],
        )
      ).rows;
      for (const c of due) {
        // Claim the month first, so two runs never both make it.
        const claimed = await db.query("UPDATE clients SET bill_monthly_done = $2 WHERE id = $1 AND (bill_monthly_done IS NULL OR bill_monthly_done < $2)", [c.id, month]);
        if (!claimed.rowCount) continue;
        try {
          if (await makeDraft(b.business_id, c.id, { until, billingMonth: month, actorUserId: null })) made++;
        } catch {
          // Try again on a later run.
          await db.query("UPDATE clients SET bill_monthly_done = NULL WHERE id = $1 AND bill_monthly_done = $2", [c.id, month]);
        }
      }
    }
    return { made };
  }

  return { unbilled, makeDraft, run };
}

export async function runMonthlyBilling(db: Db, crypto: FieldCrypto): Promise<{ made: number }> {
  return monthlyBilling(db, crypto).run();
}

export async function registerMonthlyBilling(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const billing = monthlyBilling(db, crypto);
  const core = invoiceCore(db, crypto);
  const member = async (req: FastifyRequest, businessId: string, need: "read" | "write") => {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "phi:read") || !can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden", "Your role can't use invoices.");
    return m;
  };

  async function status(businessId: string, clientId: string) {
    const c = (await db.query<{ bill_monthly: boolean; bill_monthly_since: string | null }>("SELECT bill_monthly, bill_monthly_since FROM clients WHERE id = $1 AND business_id = $2", [clientId, businessId])).rows[0]!;
    const today = await core.today(businessId);
    const waiting = c.bill_monthly && c.bill_monthly_since ? await billing.unbilled(db, businessId, clientId, c.bill_monthly_since, today) : [];
    const drafts = (
      await db.query<{ id: string; total_cents: number; billing_month: string | null }>(
        "SELECT id, total_cents, billing_month FROM invoices WHERE business_id = $1 AND client_id = $2 AND state = 'draft' AND EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = invoices.id AND (l.appointment_id IS NOT NULL OR l.visit_outcome_id IS NOT NULL)) ORDER BY created_at DESC",
        [businessId, clientId],
      )
    ).rows;
    return {
      on: c.bill_monthly,
      since: c.bill_monthly_since,
      waitingVisits: waiting.filter((w) => w.appointmentId).length,
      waitingFees: waiting.filter((w) => w.visitOutcomeId).length,
      waitingCents: waiting.reduce((s, w) => s + w.cents, 0),
      nextDraftDate: firstOfMonth(addDays(firstOfMonth(today), 31)),
      drafts: drafts.map((d) => ({ id: d.id, totalCents: d.total_cents, billingMonth: d.billing_month })),
      today,
    };
  }

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/monthly-billing", async (req) => {
    const m = await member(req, req.params.id, "read");
    await requireFullClient(db, m, req.params.clientId);
    const out = await status(m.businessId, req.params.clientId);
    await recordAudit(db, { action: "client.monthly_billing_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return out;
  });

  /** Turns monthly billing on (from a date, the 1st of this month unless chosen) or off. */
  app.put<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/monthly-billing", async (req) => {
    const m = await member(req, req.params.id, "write");
    await requireFullClient(db, m, req.params.clientId);
    const b = z.object({ on: z.boolean(), since: date.optional() }).parse(req.body);
    const today = await core.today(m.businessId);
    const since = b.since ?? firstOfMonth(today);
    if (b.on && since > today) throw new HttpError(400, "invalid_input", "Start monthly billing today or earlier.");
    if (b.on) {
      // The job starts with the month this one begins in; earlier months were handled at checkout.
      await db.query("UPDATE clients SET bill_monthly = true, bill_monthly_since = $3, bill_monthly_done = $4 WHERE id = $1 AND business_id = $2", [
        req.params.clientId, m.businessId, since, monthBefore(since),
      ]);
    } else {
      await db.query("UPDATE clients SET bill_monthly = false WHERE id = $1 AND business_id = $2", [req.params.clientId, m.businessId]);
    }
    await recordAudit(db, { action: "client.monthly_billing_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { on: b.on, ...(b.on ? { since } : {}) } });
    return status(m.businessId, req.params.clientId);
  });

  /** A draft right now of everything waiting, up to today. */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/monthly-billing/invoice", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    await requireFullClient(db, m, req.params.clientId);
    const on = (await db.query<{ bill_monthly: boolean }>("SELECT bill_monthly FROM clients WHERE id = $1 AND business_id = $2", [req.params.clientId, m.businessId])).rows[0]?.bill_monthly;
    if (!on) throw new HttpError(409, "not_monthly", "Turn on monthly billing for this client first.");
    const made = await billing.makeDraft(m.businessId, req.params.clientId, { until: await core.today(m.businessId), billingMonth: null, actorUserId: m.userId });
    if (!made) throw new HttpError(409, "nothing_to_bill", "Nothing is waiting to be billed: every visit so far is on an invoice or was checked out.");
    return reply.status(201).send({ id: made.id });
  });
}
