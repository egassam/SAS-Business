import { US_STATES } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { StripeError, type StripeApi } from "./stripe.js";
import { syncSoftwareBooks } from "./ledger.js";

/**
 * Software company module: reads a software company's own Stripe account into the app (owner,
 * 2026-12-12). The first time, all of history; after that every few hours (and on "Sync now"):
 * every customer and subscription, invoices from the last 60 days, and Stripe fees and refunds
 * since the last read. Look only: nothing is ever written to Stripe.
 *
 * Customer names and emails are encrypted (FieldCrypto). Errors are kept in plain words only,
 * never Stripe's raw message, a key, or anything about a customer.
 */

/** How often each business is read again on its own. */
export const SOFTWARE_SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
/** After the first full read, invoices are read again from this many days back (their status changes after they're made). */
const INVOICE_LOOKBACK_DAYS = 60;
/** Fees and refunds are read again from this long before the newest one already kept. */
const BALANCE_OVERLAP_SECONDS = 2 * 24 * 60 * 60;
const MAX_PAGES = 5000;

export class SoftwareSyncError extends Error {}

interface List<T> { data: T[]; has_more: boolean }
interface StripeCustomer { id: string; name?: string | null; email?: string | null; created: number; address?: { country?: string | null; state?: string | null } | null }
interface StripePrice { id: string; unit_amount: number | null; nickname?: string | null; product?: string | { id: string; name?: string } | null; recurring?: { interval: string; interval_count?: number } | null }
interface StripeSubscription {
  id: string; customer: string | { id: string }; status: string; created: number; start_date?: number;
  trial_end?: number | null; ended_at?: number | null; canceled_at?: number | null; cancel_at_period_end?: boolean;
  current_period_end?: number;
  items: { data: Array<{ quantity?: number | null; price: StripePrice; current_period_end?: number }> };
}
interface StripeInvoice {
  id: string; customer: string | { id: string } | null; status: string | null; created: number;
  subtotal?: number; total?: number; total_excluding_tax?: number | null; amount_paid?: number;
  tax?: number | null; total_taxes?: Array<{ amount: number }> | null;
  attempted?: boolean; status_transitions?: { paid_at?: number | null } | null;
  period_start?: number; period_end?: number;
  subscription?: string | { id: string } | null;
  parent?: { subscription_details?: { subscription?: string | { id: string } | null } | null } | null;
  lines?: { data: Array<{ period?: { start: number; end: number } | null }> };
  customer_address?: { country?: string | null; state?: string | null } | null;
}
interface StripeBalance { id: string; type: string; amount: number; fee: number; created: number; reporting_category?: string }
interface StripeProduct { id: string; name: string }

/** A billing state as its two-letter code ("Kansas" or "ks" is KS); other countries' regions are kept short. */
export function stateCode(state: string | null | undefined): string | null {
  const t = state?.trim();
  if (!t) return null;
  const hit = US_STATES.find((s) => s.code === t.toUpperCase() || s.name.toLowerCase() === t.toLowerCase());
  return hit ? hit.code : t.slice(0, 3).toUpperCase();
}

const idOf = (v: string | { id: string } | null | undefined): string | null => (v == null ? null : typeof v === "string" ? v : v.id);

/** A Unix time as the business's own date (YYYY-MM-DD). */
export function localDate(seconds: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(seconds * 1000));
}

/** Plain words for what went wrong with Stripe (no raw message, which can carry ids). */
function problem(err: unknown, what: string): SoftwareSyncError {
  if (err instanceof StripeError) {
    if (err.status === 401) return new SoftwareSyncError("Stripe didn't accept the connected key. Connect Stripe again with a current key.");
    if (err.status === 403) return new SoftwareSyncError(`Your Stripe key can't read ${what}. If it's a restricted key, give it Read access to customers, subscriptions, invoices, products and balance.`);
    if (err.status === 429) return new SoftwareSyncError("Stripe asked us to slow down. It will be read again later.");
  }
  return new SoftwareSyncError("Couldn't reach Stripe. It will be tried again later.");
}

async function listAll<T extends { id: string }>(stripe: StripeApi, secret: string, path: string, params: Record<string, string>, what: string, each: (row: T) => Promise<void>): Promise<void> {
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ limit: "100", ...params });
    if (after) q.set("starting_after", after);
    let res: List<T>;
    try {
      res = await stripe.request<List<T>>(secret, "GET", `${path}?${q.toString()}`);
    } catch (err) {
      throw problem(err, what);
    }
    for (const row of res.data) await each(row);
    if (!res.has_more || res.data.length === 0) return;
    after = res.data[res.data.length - 1]!.id;
  }
}

const INTERVALS = new Set(["day", "week", "month", "year"]);

/** Reads one business's Stripe account into the app. Returns how many objects were read. */
export async function syncSoftware(db: Db, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<{ customers: number; subscriptions: number; invoices: number; balance: number }> {
  const b = (
    await db.query<{ stripe_secret_enc: string | null; timezone: string; software_history_done: boolean; newest: string | null }>(
      `SELECT stripe_secret_enc, timezone, software_history_done,
              (SELECT MAX(created_ts)::text FROM software_balance WHERE business_id = b.id) AS newest
         FROM businesses b WHERE id = $1`,
      [businessId],
    )
  ).rows[0];
  if (!b) throw new SoftwareSyncError("No such business.");
  if (!b.stripe_secret_enc) throw new SoftwareSyncError("Connect your Stripe account first.");
  const secret = crypto.decrypt(b.stripe_secret_enc);
  const tz = b.timezone;
  const day = (s: number | null | undefined) => (s ? localDate(s, tz) : null);
  const counts = { customers: 0, subscriptions: 0, invoices: 0, balance: 0 };

  // Product names, for plan names.
  const products = new Map<string, string>();
  await listAll<StripeProduct>(stripe, secret, "/v1/products", {}, "products", async (p) => void products.set(p.id, p.name));

  // Every customer. Ones no longer in Stripe are marked deleted.
  const seen: string[] = [];
  await listAll<StripeCustomer>(stripe, secret, "/v1/customers", {}, "customers", async (c) => {
    seen.push(c.id);
    counts.customers++;
    await db.query(
      `INSERT INTO software_customers (business_id, stripe_id, name_enc, email_enc, country, state, created_on, deleted, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,false,now())
       ON CONFLICT (business_id, stripe_id) DO UPDATE SET name_enc = EXCLUDED.name_enc, email_enc = EXCLUDED.email_enc, country = EXCLUDED.country,
         state = EXCLUDED.state, created_on = EXCLUDED.created_on, deleted = false, updated_at = now()`,
      [
        businessId, c.id, c.name ? crypto.encrypt(c.name.slice(0, 300)) : null, c.email ? crypto.encrypt(c.email.slice(0, 300)) : null,
        c.address?.country?.slice(0, 2).toUpperCase() ?? null, stateCode(c.address?.state), day(c.created),
      ],
    );
  });
  await db.query("UPDATE software_customers SET deleted = true, updated_at = now() WHERE business_id = $1 AND NOT deleted AND NOT (stripe_id = ANY($2))", [businessId, seen]);

  // Every subscription, cancelled ones included.
  await listAll<StripeSubscription>(stripe, secret, "/v1/subscriptions", { status: "all" }, "subscriptions", async (s) => {
    counts.subscriptions++;
    const items = s.items?.data ?? [];
    const rec = items.find((i) => i.price?.recurring)?.price.recurring;
    const interval = rec && INTERVALS.has(rec.interval) ? rec.interval : "month";
    const amount = items.reduce((t, i) => t + (i.price?.unit_amount ?? 0) * (i.quantity ?? 1), 0);
    const quantity = items.reduce((t, i) => t + (i.quantity ?? 1), 0) || 1;
    const plan = items
      .map((i) => {
        const pid = idOf(i.price?.product as string | { id: string } | null);
        const name = (typeof i.price?.product === "object" && i.price.product?.name) || (pid && products.get(pid)) || i.price?.nickname || "Plan";
        return (i.quantity ?? 1) > 1 ? `${name} x ${i.quantity}` : name;
      })
      .join(", ")
      .slice(0, 300);
    const periodEnd = s.current_period_end ?? items.map((i) => i.current_period_end ?? 0).reduce((a, x) => Math.max(a, x), 0);
    await db.query(
      `INSERT INTO software_subscriptions (business_id, stripe_id, customer_id, status, amount_cents, interval, interval_count, plan, quantity, created_on, trial_end, ended_on, cancel_at_period_end, period_end, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
       ON CONFLICT (business_id, stripe_id) DO UPDATE SET customer_id = EXCLUDED.customer_id, status = EXCLUDED.status, amount_cents = EXCLUDED.amount_cents,
         interval = EXCLUDED.interval, interval_count = EXCLUDED.interval_count, plan = EXCLUDED.plan, quantity = EXCLUDED.quantity, created_on = EXCLUDED.created_on,
         trial_end = EXCLUDED.trial_end, ended_on = EXCLUDED.ended_on, cancel_at_period_end = EXCLUDED.cancel_at_period_end, period_end = EXCLUDED.period_end, updated_at = now()`,
      [
        businessId, s.id, idOf(s.customer) ?? "", s.status, amount, interval, rec?.interval_count ?? 1, plan, quantity,
        day(s.start_date ?? s.created), day(s.trial_end), day(s.ended_at), !!s.cancel_at_period_end, day(periodEnd || null),
      ],
    );
  });

  // Invoices: all of them the first time, then the last 60 days.
  const invoiceParams: Record<string, string> = b.software_history_done ? { "created[gte]": String(Math.floor(Date.now() / 1000) - INVOICE_LOOKBACK_DAYS * 86400) } : {};
  await listAll<StripeInvoice>(stripe, secret, "/v1/invoices", invoiceParams, "invoices", async (v) => {
    if (!v.status || v.status === "draft") return;
    counts.invoices++;
    const tax = v.total_taxes ? v.total_taxes.reduce((t, x) => t + (x.amount ?? 0), 0) : (v.tax ?? 0);
    const subtotal = v.total_excluding_tax ?? (v.total ?? 0) - tax;
    const periods = (v.lines?.data ?? []).map((l) => l.period).filter((p): p is { start: number; end: number } => !!p);
    const pStart = periods.length ? Math.min(...periods.map((p) => p.start)) : v.period_start;
    const pEnd = periods.length ? Math.max(...periods.map((p) => p.end)) : v.period_end;
    const paidAt = v.status === "paid" ? (v.status_transitions?.paid_at ?? v.created) : null;
    await db.query(
      `INSERT INTO software_invoices (business_id, stripe_id, customer_id, subscription_id, status, subtotal_cents, tax_cents, paid_cents, created_on, paid_on, period_start, period_end, failed, country, state, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now())
       ON CONFLICT (business_id, stripe_id) DO UPDATE SET customer_id = EXCLUDED.customer_id, subscription_id = EXCLUDED.subscription_id, status = EXCLUDED.status,
         subtotal_cents = EXCLUDED.subtotal_cents, tax_cents = EXCLUDED.tax_cents, paid_cents = EXCLUDED.paid_cents, created_on = EXCLUDED.created_on, paid_on = EXCLUDED.paid_on,
         period_start = EXCLUDED.period_start, period_end = EXCLUDED.period_end, failed = EXCLUDED.failed, country = EXCLUDED.country, state = EXCLUDED.state, updated_at = now()`,
      [
        businessId, v.id, idOf(v.customer), idOf(v.parent?.subscription_details?.subscription ?? v.subscription ?? null), v.status, subtotal, tax, v.amount_paid ?? 0,
        day(v.created), day(paidAt), day(pStart), day(pEnd), v.status === "open" && !!v.attempted,
        v.customer_address?.country?.slice(0, 2).toUpperCase() ?? null, stateCode(v.customer_address?.state),
      ],
    );
  });

  // Stripe fees and refunds, since the newest one already kept.
  const balanceParams: Record<string, string> = b.newest ? { "created[gte]": String(Math.max(0, Number(b.newest) - BALANCE_OVERLAP_SECONDS)) } : {};
  await listAll<StripeBalance>(stripe, secret, "/v1/balance_transactions", balanceParams, "balance", async (t) => {
    const rows: Array<["fee" | "refund", number]> = [];
    if (t.type === "stripe_fee" || t.reporting_category === "fee") rows.push(["fee", -t.amount]);
    else if (t.fee > 0) rows.push(["fee", t.fee]);
    if (t.type === "refund" || t.type === "payment_refund" || t.reporting_category === "refund") rows.push(["refund", -t.amount]);
    for (const [kind, cents] of rows) {
      if (!cents) continue;
      counts.balance++;
      await db.query(
        `INSERT INTO software_balance (business_id, stripe_id, kind, on_date, cents, created_ts) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (business_id, stripe_id, kind) DO UPDATE SET on_date = EXCLUDED.on_date, cents = EXCLUDED.cents, created_ts = EXCLUDED.created_ts`,
        [businessId, t.id, kind, day(t.created), cents, t.created],
      );
    }
  });

  // The books follow what was just read (one transaction, so they're never half done).
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await syncSoftwareBooks(c, businessId);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  await db.query("UPDATE businesses SET software_synced_at = now(), software_sync_error = NULL, software_history_done = true WHERE id = $1", [businessId]);
  return counts;
}

/** Runs a sync and keeps its outcome on the business (the error in plain words). */
export async function syncSoftwareSafely(db: Db, crypto: FieldCrypto, stripe: StripeApi, businessId: string) {
  try {
    return { ok: true as const, counts: await syncSoftware(db, crypto, stripe, businessId) };
  } catch (err) {
    const message = err instanceof SoftwareSyncError ? err.message : "Something went wrong reading Stripe. It will be tried again later.";
    await db.query("UPDATE businesses SET software_sync_error = $2, software_synced_at = now() WHERE id = $1", [businessId, message]);
    return { ok: false as const, message };
  }
}

/** Background: every business with the module on and Stripe connected, read again every 6 hours. */
export async function syncAllSoftware(db: Db, crypto: FieldCrypto, stripe: StripeApi, limit = 5): Promise<{ synced: number; failed: number }> {
  const due = (
    await db.query<{ id: string }>(
      `SELECT id FROM businesses
        WHERE 'software' = ANY(modules) AND stripe_secret_enc IS NOT NULL AND closed_at IS NULL
          AND (software_synced_at IS NULL OR software_synced_at < now() - make_interval(secs => $1))
        ORDER BY software_synced_at NULLS FIRST LIMIT $2`,
      [SOFTWARE_SYNC_EVERY_MS / 1000, limit],
    )
  ).rows;
  let synced = 0;
  let failed = 0;
  for (const r of due) {
    const res = await syncSoftwareSafely(db, crypto, stripe, r.id);
    if (res.ok) synced++;
    else failed++;
  }
  return { synced, failed };
}
