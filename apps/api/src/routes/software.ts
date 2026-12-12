import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { NEXUS_RULES, US_STATES, lastMonths, monthlyCents, nexusRuleText, nexusStatus, softwareMonths, type SoftwareInterval, type SoftwareSubFacts } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { softwareBooks } from "../software-books.js";
import { syncSoftwareSafely } from "../software-sync.js";
import type { StripeApi } from "../stripe.js";

/**
 * Software company module (owner, 2026-12-12): subscriber numbers, customer accounts and sales by
 * state, read from the company's own Stripe account. The owner and the bookkeeper (`software:read`).
 * Look only: refunds, cancellations and plan changes are made in Stripe and read back here.
 * Customer names and emails are encrypted; every read is audited with ids and counts only.
 */

const REPORTS = ["overview", "customers", "states"] as const;

export async function registerSoftware(app: FastifyInstance, { db, crypto, stripe }: { db: Db; crypto: FieldCrypto; stripe: StripeApi }) {
  async function viewer(req: FastifyRequest, businessId: string) {
    const m = await requireMembership(db, req, businessId, "software:read");
    const b = (
      await db.query<{ modules: string[]; timezone: string; state: string | null; accounting_basis: string; stripe_secret_enc: string | null; stripe_publishable_key: string | null; software_synced_at: Date | null; software_sync_error: string | null; software_history_done: boolean; today: string }>(
        `SELECT modules, timezone, state, accounting_basis, stripe_secret_enc, stripe_publishable_key, software_synced_at, software_sync_error, software_history_done,
                (now() AT TIME ZONE timezone)::date::text AS today
           FROM businesses WHERE id = $1`,
        [businessId],
      )
    ).rows[0]!;
    if (!b.modules.includes("software")) throw new HttpError(404, "not_found", "Turn on Software subscriptions in this business's tools first.");
    return { m, b };
  }

  const audit = (m: { userId: string; businessId: string }, req: FastifyRequest, report: string, metadata: Record<string, string | number> = {}) =>
    recordAudit(db, { action: "software.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { report, ...metadata } });

  async function subFacts(businessId: string): Promise<Array<SoftwareSubFacts & { id: string; customerId: string; plan: string; amountCents: number; interval: SoftwareInterval; intervalCount: number; trialEnd: string | null; cancelAtPeriodEnd: boolean; periodEnd: string | null }>> {
    const rows = (
      await db.query<{ stripe_id: string; customer_id: string; status: string; amount_cents: string; interval: SoftwareInterval; interval_count: number; plan: string; created_on: string; trial_end: string | null; ended_on: string | null; cancel_at_period_end: boolean; period_end: string | null }>(
        `SELECT stripe_id, customer_id, status, amount_cents, interval, interval_count, plan, created_on::text, trial_end::text, ended_on::text, cancel_at_period_end, period_end::text
           FROM software_subscriptions WHERE business_id = $1`,
        [businessId],
      )
    ).rows;
    return rows.map((r) => {
      const amount = Number(r.amount_cents);
      const hadTrial = !!r.trial_end && r.trial_end > r.created_on;
      return {
        id: r.stripe_id, customerId: r.customer_id, plan: r.plan, amountCents: amount, interval: r.interval, intervalCount: r.interval_count,
        trialEnd: r.trial_end, cancelAtPeriodEnd: r.cancel_at_period_end, periodEnd: r.period_end,
        status: r.status, created: r.created_on, paidFrom: hadTrial ? r.trial_end! : r.created_on, endedOn: r.ended_on,
        monthlyCents: monthlyCents(amount, r.interval, r.interval_count), hadTrial,
      };
    });
  }

  /** Connection, last read, and the numbers: this month and each of the last 12 months. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/software", async (req) => {
    const { m, b } = await viewer(req, req.params.id);
    const subs = await subFacts(m.businessId);
    const months = lastMonths(b.today, 12);
    const byMonth = softwareMonths(subs, months, b.today);
    const now = byMonth[byMonth.length - 1]!;
    const pastDue = subs.filter((s) => s.status === "past_due" || s.status === "unpaid").length;
    const failedInvoices = Number((await db.query("SELECT COUNT(*) AS n FROM software_invoices WHERE business_id = $1 AND status = 'open' AND failed", [m.businessId])).rows[0].n);
    const monthStart = `${b.today.slice(0, 7)}-01`;
    const books = await softwareBooks(db, m.businessId, monthStart, b.today, b.accounting_basis === "cash" ? "cash" : "accrual");
    const sum = (xs: Array<{ c: number }>) => xs.reduce((t, x) => t + x.c, 0);
    await audit(m, req, "overview", { subscriptions: subs.length });
    return {
      connected: !!b.stripe_secret_enc,
      testMode: (b.stripe_publishable_key ?? "").startsWith("pk_test_"),
      canConnect: m.role === "owner",
      syncedAt: b.software_synced_at?.toISOString() ?? null,
      syncError: b.software_sync_error,
      historyDone: b.software_history_done,
      basis: b.accounting_basis === "cash" ? "cash" : "accrual",
      today: b.today,
      now: { mrrCents: now.mrrCents, arrCents: now.mrrCents * 12, subscribers: now.subscribers, trialing: now.trialing, pastDue, failedInvoices },
      thisMonth: { incomeCents: sum(books.income), refundsCents: sum(books.refunds), feesCents: sum(books.fees), taxCents: sum(books.tax), paidAheadCents: books.paidAheadCents },
      months: byMonth,
    };
  });

  /** Every customer with a subscription or a payment: plan, status, price, what they've paid and failed cards. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/software/customers", async (req) => {
    const { m } = await viewer(req, req.params.id);
    const subs = await subFacts(m.businessId);
    const customers = (
      await db.query<{ stripe_id: string; name_enc: string | null; email_enc: string | null; country: string | null; state: string | null; created_on: string; deleted: boolean }>(
        "SELECT stripe_id, name_enc, email_enc, country, state, created_on::text, deleted FROM software_customers WHERE business_id = $1",
        [m.businessId],
      )
    ).rows;
    const pay = new Map(
      (
        await db.query<{ customer_id: string; paid: string; last_paid: string | null; failed: string; n: string }>(
          `SELECT customer_id, COALESCE(SUM(subtotal_cents) FILTER (WHERE status = 'paid'), 0) AS paid, MAX(paid_on)::text AS last_paid,
                  COUNT(*) FILTER (WHERE status = 'open' AND failed) AS failed, COUNT(*) FILTER (WHERE status = 'paid') AS n
             FROM software_invoices WHERE business_id = $1 AND customer_id IS NOT NULL GROUP BY customer_id`,
          [m.businessId],
        )
      ).rows.map((r) => [r.customer_id, r]),
    );
    const order: Record<string, number> = { past_due: 0, unpaid: 0, active: 1, trialing: 2, paused: 3, incomplete: 4, canceled: 5, incomplete_expired: 6 };
    const out = customers
      .map((c) => {
        const mine = subs.filter((s) => s.customerId === c.stripe_id).sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.created.localeCompare(a.created));
        const s = mine[0];
        const p = pay.get(c.stripe_id);
        return {
          id: c.stripe_id,
          name: c.name_enc ? crypto.decrypt(c.name_enc) : "",
          email: c.email_enc ? crypto.decrypt(c.email_enc) : "",
          state: c.country === "US" || (!c.country && c.state) ? c.state : null,
          country: c.country,
          since: c.created_on,
          deletedInStripe: c.deleted,
          subscription: s
            ? { id: s.id, plan: s.plan, status: s.status, amountCents: s.amountCents, interval: s.interval, intervalCount: s.intervalCount, monthlyCents: s.monthlyCents, trialEnd: s.trialEnd, endedOn: s.endedOn, cancelAtPeriodEnd: s.cancelAtPeriodEnd, periodEnd: s.periodEnd }
            : null,
          subscriptions: mine.length,
          paidCents: Number(p?.paid ?? 0),
          payments: Number(p?.n ?? 0),
          lastPaid: p?.last_paid ?? null,
          failedPayments: Number(p?.failed ?? 0),
        };
      })
      // Sign-ups that were never finished (and never paid) aren't customers.
      .filter((c) => c.payments > 0 || (c.subscription && c.subscription.status !== "incomplete" && c.subscription.status !== "incomplete_expired"))
      .sort((a, b) => (order[a.subscription?.status ?? "canceled"] ?? 9) - (order[b.subscription?.status ?? "canceled"] ?? 9) || (a.name || a.email).localeCompare(b.name || b.email));
    await audit(m, req, "customers", { count: out.length });
    return { customers: out };
  });

  /** Subscription sales into each US state (before tax), this calendar year and the last 12 months, against its threshold. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/software/states", async (req) => {
    const { m, b } = await viewer(req, req.params.id);
    const yearStart = `${b.today.slice(0, 4)}-01-01`;
    const rows = (
      await db.query<{ state: string; year_cents: string; year_n: string; last12_cents: string; last12_n: string }>(
        `SELECT COALESCE(i.state, c.state) AS state,
                COALESCE(SUM(i.subtotal_cents) FILTER (WHERE i.paid_on >= $2::date), 0) AS year_cents, COUNT(*) FILTER (WHERE i.paid_on >= $2::date) AS year_n,
                COALESCE(SUM(i.subtotal_cents) FILTER (WHERE i.paid_on > $3::date - interval '1 year'), 0) AS last12_cents, COUNT(*) FILTER (WHERE i.paid_on > $3::date - interval '1 year') AS last12_n
           FROM software_invoices i LEFT JOIN software_customers c ON c.business_id = i.business_id AND c.stripe_id = i.customer_id
          WHERE i.business_id = $1 AND i.status = 'paid' AND i.paid_on > $3::date - interval '1 year' AND i.paid_on <= $3::date
            AND COALESCE(i.country, c.country, 'US') = 'US' AND COALESCE(i.state, c.state) IS NOT NULL
          GROUP BY 1`,
        [m.businessId, yearStart, b.today],
      )
    ).rows;
    const unknown = Number(
      (
        await db.query(
          `SELECT COUNT(*) AS n FROM software_invoices i LEFT JOIN software_customers c ON c.business_id = i.business_id AND c.stripe_id = i.customer_id
            WHERE i.business_id = $1 AND i.status = 'paid' AND i.paid_on > $2::date - interval '1 year' AND i.paid_on <= $2::date AND COALESCE(i.state, c.state) IS NULL
              AND COALESCE(i.country, c.country, 'US') = 'US'`,
          [m.businessId, b.today],
        )
      ).rows[0].n,
    );
    const byState = new Map(rows.filter((r) => NEXUS_RULES[r.state]).map((r) => [r.state, r]));
    const states = US_STATES.map(({ code, name }) => {
      const r = byState.get(code);
      const yearCents = Number(r?.year_cents ?? 0), yearSales = Number(r?.year_n ?? 0), last12Cents = Number(r?.last12_cents ?? 0), last12Sales = Number(r?.last12_n ?? 0);
      const a = nexusStatus(code, b.state, yearCents, yearSales);
      const c = nexusStatus(code, b.state, last12Cents, last12Sales);
      const worst = a.percent >= c.percent ? a : c;
      return { code, name, yearCents, yearSales, last12Cents, last12Sales, threshold: nexusRuleText(NEXUS_RULES[code]), level: worst.level, percent: worst.percent };
    });
    await audit(m, req, "states", { states: byState.size });
    return { homeState: b.state, year: b.today.slice(0, 4), unknownState: unknown, states };
  });

  /** Read Stripe again now. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/software/sync", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req) => {
    const { m, b } = await viewer(req, req.params.id);
    if (!b.stripe_secret_enc) throw new HttpError(400, "invalid_input", "Connect your Stripe account first.");
    const res = await syncSoftwareSafely(db, crypto, stripe, m.businessId);
    await recordAudit(db, {
      action: "software.sync", outcome: res.ok ? "success" : "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip,
      metadata: res.ok ? { ...res.counts } : {},
    });
    if (!res.ok) throw new HttpError(502, "stripe", res.message);
    return res.counts;
  });

  /** The page downloaded a list as a spreadsheet: which one and how many rows, nothing else. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/software/exported", async (req) => {
    const { m } = await viewer(req, req.params.id);
    const { report, rows } = z.object({ report: z.enum(REPORTS), rows: z.number().int().min(0).max(1_000_000) }).parse(req.body);
    await recordAudit(db, { action: "software.export", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { report, rows } });
    return { ok: true };
  });
}
