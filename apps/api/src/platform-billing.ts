/**
 * No SAS Business subscriptions, through No SAS Business's own Stripe account (never a business's own).
 * Stripe gets the business's id and counts only: no names, no client data. Prices come from
 * SUBSCRIPTION_PRICES (placeholders until the owner sets them) and are made in Stripe from there.
 */
import { SUBSCRIPTION_PRICES, planAccess, planPrice, planStatusFromStripe, type PlanAccess, type PlanLine, type PlanState, type PlanStatus } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import type { StripeApi } from "./stripe.js";

type Q = { query: Db["query"] };

export const PRICE_KEYS: Record<PlanLine["kind"], string> = {
  base: "sas_base_monthly",
  extra_users: "sas_extra_user_monthly",
  extra_locations: "sas_extra_location_monthly",
};
const PRICE_NAMES: Record<PlanLine["kind"], string> = {
  base: "No SAS Business",
  extra_users: "No SAS Business, each more user",
  extra_locations: "No SAS Business, each more location",
};
const UNIT: Record<PlanLine["kind"], number> = {
  base: SUBSCRIPTION_PRICES.baseCents,
  extra_users: SUBSCRIPTION_PRICES.extraUserCents,
  extra_locations: SUBSCRIPTION_PRICES.extraLocationCents,
};

/** No SAS Business's Stripe secret key, or null when it isn't connected yet. */
export async function platformSecret(db: Q, crypto: FieldCrypto): Promise<string | null> {
  const r = (await db.query("SELECT stripe_secret_enc FROM platform_settings")).rows[0];
  return r?.stripe_secret_enc ? crypto.decrypt(r.stripe_secret_enc) : null;
}

/** The No SAS Business admin: an owner of the business that is never billed (the first one on the server). */
export async function isPlatformAdmin(db: Q, userId: string): Promise<boolean> {
  const r = await db.query("SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = $1 AND m.role = 'owner' AND b.plan_status = 'comped' LIMIT 1", [userId]);
  return (r.rowCount ?? 0) > 0;
}

/** Users and locations counted for the price. Locations: one each until the app has locations. */
export async function planCounts(db: Q, businessId: string): Promise<{ users: number; locations: number }> {
  const u = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM memberships WHERE business_id = $1", [businessId])).rows[0]!.n;
  return { users: Math.max(1, u), locations: 1 };
}

export interface PlanView {
  status: PlanStatus;
  trialEndsAt: string;
  periodEnd: string | null;
  access: PlanAccess;
  subscribed: boolean;
}

export async function planOf(db: Q, businessId: string, now = Date.now()): Promise<PlanView> {
  const b = (await db.query("SELECT plan_status, trial_ends_at, plan_past_due_since, plan_period_end, plan_subscription_id FROM businesses WHERE id = $1", [businessId])).rows[0];
  const state: PlanState = {
    status: b.plan_status,
    trialEndsAt: new Date(b.trial_ends_at).toISOString(),
    pastDueSince: b.plan_past_due_since ? new Date(b.plan_past_due_since).toISOString() : null,
    periodEnd: b.plan_period_end ? new Date(b.plan_period_end).toISOString() : null,
  };
  return { status: state.status, trialEndsAt: state.trialEndsAt, periodEnd: state.periodEnd ?? null, access: planAccess(state, now), subscribed: !!b.plan_subscription_id };
}

interface StripePrice { id: string; unit_amount: number; lookup_key: string | null; recurring?: { interval: string } | null; active: boolean }

/**
 * Makes sure Stripe has a monthly price for each part of the plan at today's amounts. Prices can't be
 * changed in Stripe, so a new amount makes a new price that takes over the name (lookup key). Existing
 * subscriptions keep what they pay until they're moved (not done automatically).
 */
export async function ensurePrices(stripe: StripeApi, secret: string): Promise<Record<PlanLine["kind"], string>> {
  const kinds = Object.keys(PRICE_KEYS) as Array<PlanLine["kind"]>;
  const q = new URLSearchParams({ active: "true", limit: "10" });
  for (const k of kinds) q.append("lookup_keys[]", PRICE_KEYS[k]);
  const have = (await stripe.request<{ data: StripePrice[] }>(secret, "GET", `/v1/prices?${q.toString()}`)).data;
  const out = {} as Record<PlanLine["kind"], string>;
  for (const k of kinds) {
    const p = have.find((x) => x.lookup_key === PRICE_KEYS[k]);
    if (p && p.unit_amount === UNIT[k] && p.recurring?.interval === "month") {
      out[k] = p.id;
      continue;
    }
    const made = await stripe.request<StripePrice>(secret, "POST", "/v1/prices", {
      currency: "usd",
      unit_amount: String(UNIT[k]),
      "recurring[interval]": "month",
      "product_data[name]": PRICE_NAMES[k],
      lookup_key: PRICE_KEYS[k],
      transfer_lookup_key: "true",
    }, `sas-price-${PRICE_KEYS[k]}-${UNIT[k]}`);
    out[k] = made.id;
  }
  return out;
}

/** A Stripe Checkout page to subscribe, keeping what's left of the free trial. */
export async function startCheckout(
  db: Q, crypto: FieldCrypto, stripe: StripeApi,
  p: { businessId: string; returnBase: string; now?: number },
): Promise<string> {
  const secret = await platformSecret(db, crypto);
  if (!secret) throw new BillingError("not_ready", "Subscriptions aren't set up yet. Please try again later.");
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_customer_id, trial_ends_at FROM businesses WHERE id = $1", [p.businessId])).rows[0];
  if (b.plan_status === "comped") throw new BillingError("comped", "This business is never billed.");
  if (b.plan_subscription_id && b.plan_status !== "canceled") throw new BillingError("subscribed", "This business already has a plan. Use Manage billing to change the card.");
  const prices = await ensurePrices(stripe, secret);
  const counts = await planCounts(db, p.businessId);
  const plan = planPrice(counts.users, counts.locations);
  const form: Record<string, string> = {
    mode: "subscription",
    client_reference_id: p.businessId,
    "metadata[business]": p.businessId,
    "subscription_data[metadata][business]": p.businessId,
    success_url: `${p.returnBase}/plan?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${p.returnBase}/plan`,
  };
  plan.lines.forEach((l, i) => {
    form[`line_items[${i}][price]`] = prices[l.kind];
    form[`line_items[${i}][quantity]`] = String(l.quantity);
  });
  // Days left on the free trial stay free (Stripe needs the trial to end at least two days out).
  const trialEnd = Date.parse(new Date(b.trial_ends_at).toISOString());
  if (b.plan_status === "none" && trialEnd > (p.now ?? Date.now()) + 2 * 86_400_000) form["subscription_data[trial_end]"] = String(Math.floor(trialEnd / 1000));
  if (b.plan_customer_id) form.customer = b.plan_customer_id;
  const s = await stripe.request<{ id: string; url: string }>(secret, "POST", "/v1/checkout/sessions", form);
  return s.url;
}

/** After Checkout: records the subscription Stripe made, if the session is this business's and is done. */
export async function finishCheckout(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, sessionId: string): Promise<boolean> {
  const secret = await platformSecret(db, crypto);
  if (!secret) return false;
  const s = await stripe.request<{ client_reference_id: string | null; status: string; subscription: string | null; customer: string | null }>(
    secret, "GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
  );
  if (s.client_reference_id !== businessId || s.status !== "complete" || !s.subscription) return false;
  await db.query("UPDATE businesses SET plan_subscription_id = $2, plan_customer_id = $3, plan_past_due_since = NULL WHERE id = $1", [businessId, s.subscription, s.customer]);
  await syncPlan(db, crypto, stripe, businessId);
  return true;
}

interface StripeSubscription {
  id: string;
  status: string;
  items: { data: Array<{ id: string; quantity: number; current_period_end?: number; price: { id: string; lookup_key: string | null } }> };
}

/**
 * Reads the subscription from Stripe (status, paid-up date) and, while it's running, brings its
 * user and location counts up to date (Stripe prorates the change on the next bill).
 */
export async function syncPlan(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<void> {
  const secret = await platformSecret(db, crypto);
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_past_due_since FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!secret || !b?.plan_subscription_id || b.plan_status === "comped") return;
  let sub = await stripe.request<StripeSubscription>(secret, "GET", `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`);
  let status = planStatusFromStripe(sub.status);
  if (status === "active" || status === "past_due") {
    const counts = await planCounts(db, businessId);
    const want = new Map(planPrice(counts.users, counts.locations).lines.map((l) => [PRICE_KEYS[l.kind], l.quantity]));
    const form: Record<string, string> = {};
    let i = 0;
    for (const it of sub.items.data) {
      const key = it.price.lookup_key ?? "";
      const q = want.get(key);
      if (q === undefined) {
        // Only extra users or locations go away (never the base plan).
        if (key !== PRICE_KEYS.base) {
          form[`items[${i}][id]`] = it.id;
          form[`items[${i++}][deleted]`] = "true";
        }
      } else if (q !== it.quantity) {
        form[`items[${i}][id]`] = it.id;
        form[`items[${i++}][quantity]`] = String(q);
      }
      want.delete(key);
    }
    if (want.size) {
      const prices = await ensurePrices(stripe, secret);
      const byKey = new Map(Object.entries(PRICE_KEYS).map(([k, v]) => [v, prices[k as PlanLine["kind"]]]));
      for (const [key, q] of want) {
        form[`items[${i}][price]`] = byKey.get(key)!;
        form[`items[${i++}][quantity]`] = String(q);
      }
    }
    if (i > 0) {
      form.proration_behavior = "create_prorations";
      sub = await stripe.request<StripeSubscription>(secret, "POST", `/v1/subscriptions/${encodeURIComponent(sub.id)}`, form);
      status = planStatusFromStripe(sub.status);
    }
  }
  const ends = sub.items.data.map((x) => x.current_period_end ?? 0).filter(Boolean);
  const periodEnd = ends.length ? new Date(Math.max(...ends) * 1000) : null;
  await db.query(
    `UPDATE businesses SET plan_status = $2, plan_period_end = $3, plan_synced_at = now(),
            plan_past_due_since = CASE WHEN $2 = 'past_due' THEN COALESCE(plan_past_due_since, now()) ELSE NULL END
      WHERE id = $1 AND plan_status <> 'comped'`,
    [businessId, status === "none" ? "canceled" : status, periodEnd],
  );
}

/** Stripe's own billing page: the card on file, past invoices and receipts, and canceling. */
export async function portalUrl(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, returnUrl: string): Promise<string> {
  const secret = await platformSecret(db, crypto);
  const b = (await db.query("SELECT plan_customer_id FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!secret || !b?.plan_customer_id) throw new BillingError("not_subscribed", "Subscribe first; then your billing details are here.");
  const s = await stripe.request<{ url: string }>(secret, "POST", "/v1/billing_portal/sessions", { customer: b.plan_customer_id, return_url: returnUrl });
  return s.url;
}

/** Once a day: every subscription read again from Stripe (a failed card, a cancel, a new month). */
export async function syncAllPlans(db: Db, crypto: FieldCrypto, stripe: StripeApi): Promise<{ synced: number; failed: number }> {
  const rows = (
    await db.query("SELECT id FROM businesses WHERE plan_subscription_id IS NOT NULL AND plan_status <> 'comped' AND (plan_synced_at IS NULL OR plan_synced_at < now() - interval '20 hours') LIMIT 200")
  ).rows;
  let synced = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await syncPlan(db, crypto, stripe, r.id);
      synced++;
    } catch {
      failed++;
    }
  }
  return { synced, failed };
}

export class BillingError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
