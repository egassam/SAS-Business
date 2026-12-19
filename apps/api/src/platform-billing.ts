/**
 * No SAS Business subscriptions, through No SAS Business's own Stripe account (never a business's own).
 * Stripe gets the business's id and counts only (and, with sales tax on, the billing address the owner types on Stripe's page): no names, no client data. Prices come from
 * SUBSCRIPTION_PRICES and are made in Stripe from there.
 */
import { SUBSCRIPTION_PRICES, introEndsAt, planAccess, planPrice, planStatusFromStripe, type PlanAccess, type PlanLine, type PlanState, type PlanStatus, type PlanTerm } from "@sas/core";
import { longDate, sendMail, mailSettings, type MailSettings } from "./email.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { StripeError, type StripeApi } from "./stripe.js";

type Q = { query: Db["query"] };

/** Each Stripe price: the plan's parts, with the base plan at the regular and the first-year price. */
type PriceName = PlanLine["kind"] | "base_intro";
export const PRICE_KEYS: Record<PriceName, string> = {
  base: "sas_base_monthly",
  base_intro: "sas_base_intro_monthly",
  user_tiers: "sas_user_tier_monthly",
  extra_locations: "sas_extra_location_monthly",
  bank_link: "sas_bank_link_monthly",
  bank_link_extra: "sas_bank_link_extra_monthly",
};
const PRICE_NAMES: Record<PriceName, string> = {
  base: "No SAS Business",
  base_intro: "No SAS Business, first-year price",
  user_tiers: "No SAS Business, each user tier",
  extra_locations: "No SAS Business, each more location",
  bank_link: "No SAS Business, live bank connection",
  bank_link_extra: "No SAS Business, each more connected bank account",
};
const UNIT: Record<PriceName, number> = {
  base: SUBSCRIPTION_PRICES.baseCents,
  base_intro: SUBSCRIPTION_PRICES.introBaseCents,
  user_tiers: SUBSCRIPTION_PRICES.userTierCents,
  extra_locations: SUBSCRIPTION_PRICES.extraLocationCents,
  bank_link: SUBSCRIPTION_PRICES.bankLinkCents,
  bank_link_extra: SUBSCRIPTION_PRICES.bankLinkExtraCents,
};
const BASE_KEYS = new Set([PRICE_KEYS.base, PRICE_KEYS.base_intro]);
/** The Stripe price for a line of the plan. */
const priceName = (l: PlanLine, term: PlanTerm): PriceName => (l.kind === "base" && term === "intro" ? "base_intro" : l.kind);
const DAY = 86_400_000;
/** The regular price takes over this long before the first year ends, so the 13th month's bill has it. */
const SWITCH_EARLY_MS = 3 * DAY;

/** No SAS Business's Stripe secret key, or null when it isn't connected yet. */
export async function platformSecret(db: Q, crypto: FieldCrypto): Promise<string | null> {
  const r = (await db.query("SELECT stripe_secret_enc FROM platform_settings")).rows[0];
  return r?.stripe_secret_enc ? crypto.decrypt(r.stripe_secret_enc) : null;
}

/** No SAS Business's own business that this person is in (its admin page, early list, software subscriptions and books), once made. */
export async function platformBusinessId(db: Q, userId: string): Promise<string | null> {
  return (
    await db.query<{ id: string }>(
      "SELECT b.id FROM businesses b JOIN memberships m ON m.business_id = b.id WHERE b.is_platform AND b.closed_at IS NULL AND m.user_id = $1 LIMIT 1",
      [userId],
    )
  ).rows[0]?.id ?? null;
}

/** The No SAS Business admin: an owner of No SAS Business's own business, or of the business that is never billed (the first one on the server). */
export async function isPlatformAdmin(db: Q, userId: string): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id
      WHERE m.user_id = $1 AND m.role = 'owner' AND b.closed_at IS NULL AND (b.is_platform OR b.plan_status = 'comped') LIMIT 1`,
    [userId],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Where No SAS Business's own items show for this person: its own business, or, until they're in one, the
 * never-billed business (owner, 2026-12-18: "get my two different businesses separated").
 */
export async function isPlatformHome(db: Q, businessId: string, userId: string): Promise<boolean> {
  const b = (await db.query<{ is_platform: boolean; plan_status: string }>("SELECT is_platform, plan_status FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b) return false;
  if (b.is_platform) return true;
  return b.plan_status === "comped" && !(await platformBusinessId(db, userId));
}

/** Users and locations counted for the price. Locations: one each until the app has locations. */
export async function planCounts(db: Q, businessId: string): Promise<{ users: number; locations: number; bankAccounts: number }> {
  const u = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM memberships WHERE business_id = $1", [businessId])).rows[0]!.n;
  // Live bank connection: accounts brought into the books from a connection that's still on.
  const b = (
    await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM bank_connection_accounts a JOIN bank_connections c ON c.id = a.connection_id
        WHERE a.business_id = $1 AND a.ledger_account_id IS NOT NULL AND c.disconnected_at IS NULL`,
      [businessId],
    )
  ).rows[0]!.n;
  return { users: Math.max(1, u), locations: 1, bankAccounts: b };
}

export interface PlanView {
  status: PlanStatus;
  trialEndsAt: string;
  periodEnd: string | null;
  access: PlanAccess;
  subscribed: boolean;
  /** How the business pays now (null until it subscribes). */
  term: PlanTerm | null;
  /** When the first-year price and its commitment end (once it has had one). */
  introEndsAt: string | null;
  /** The first-year price can still be chosen (a business gets it once). */
  introAvailable: boolean;
  /** When Stripe will end the plan, after a cancel. */
  cancelAt: string | null;
  /** Sales tax is on, but Stripe needs the business's billing address to work it out. */
  taxAddressNeeded: boolean;
}

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

export async function planOf(db: Q, businessId: string, now = Date.now()): Promise<PlanView> {
  const b = (
    await db.query(
      "SELECT plan_status, trial_ends_at, plan_past_due_since, plan_period_end, plan_subscription_id, plan_term, plan_intro_ends_at, plan_cancel_at, plan_tax_address_needed FROM businesses WHERE id = $1",
      [businessId],
    )
  ).rows[0];
  const state: PlanState = {
    status: b.plan_status,
    trialEndsAt: new Date(b.trial_ends_at).toISOString(),
    pastDueSince: b.plan_past_due_since ? new Date(b.plan_past_due_since).toISOString() : null,
    periodEnd: b.plan_period_end ? new Date(b.plan_period_end).toISOString() : null,
  };
  return {
    status: state.status,
    trialEndsAt: state.trialEndsAt,
    periodEnd: state.periodEnd ?? null,
    access: planAccess(state, now),
    subscribed: !!b.plan_subscription_id,
    term: b.plan_term ?? null,
    introEndsAt: iso(b.plan_intro_ends_at),
    introAvailable: !b.plan_intro_ends_at,
    cancelAt: iso(b.plan_cancel_at),
    taxAddressNeeded: !!b.plan_tax_address_needed,
  };
}

/** The price this business pays now (the regular price until it subscribes). */
export function currentPrice(plan: Pick<PlanView, "term">, users: number, locations: number, bankAccounts = 0) {
  return planPrice(users, locations, SUBSCRIPTION_PRICES, plan.term === "intro" ? "intro" : "monthly", bankAccounts);
}

interface StripePrice { id: string; unit_amount: number; lookup_key: string | null; recurring?: { interval: string } | null; active: boolean; tax_behavior?: string | null; product?: string | null }

/** Stripe's tax code for software sold to businesses: "Software as a service (SaaS) - business use". */
export const SAAS_TAX_CODE = "txcd_10103001";

/**
 * Sales tax on subscriptions (owner, 2026-12-18: the accountant said yes; added on top of the price;
 * only in the states No SAS Business registers in, which are added in Stripe). It's on once Stripe
 * Tax is set up in No SAS Business's Stripe account; the answer is kept for screens that show it.
 */
export async function salesTaxOn(db: Q, stripe: StripeApi, secret: string): Promise<boolean> {
  let on = false;
  try {
    on = (await stripe.request<{ status?: string }>(secret, "GET", "/v1/tax/settings")).status === "active";
  } catch {
    on = false;
  }
  await db.query("UPDATE platform_settings SET stripe_tax_on = $1 WHERE stripe_tax_on IS DISTINCT FROM $1", [on]);
  return on;
}

/** The last answer from Stripe, for screens (no call to Stripe). */
export async function salesTaxShown(db: Q): Promise<boolean> {
  return (await db.query("SELECT stripe_tax_on FROM platform_settings")).rows[0]?.stripe_tax_on ?? false;
}

/**
 * Makes sure Stripe has a monthly price for each part of the plan at today's amounts. Prices can't be
 * changed in Stripe, so a new amount makes a new price that takes over the name (lookup key). Existing
 * subscriptions keep what they pay until they're moved (not done automatically).
 */
export async function ensurePrices(stripe: StripeApi, secret: string): Promise<Record<PriceName, string>> {
  const kinds = Object.keys(PRICE_KEYS) as PriceName[];
  const q = new URLSearchParams({ active: "true", limit: "10" });
  for (const k of kinds) q.append("lookup_keys[]", PRICE_KEYS[k]);
  const have = (await stripe.request<{ data: StripePrice[] }>(secret, "GET", `/v1/prices?${q.toString()}`)).data;
  const out = {} as Record<PriceName, string>;
  for (const k of kinds) {
    const p = have.find((x) => x.lookup_key === PRICE_KEYS[k]);
    if (p && p.unit_amount === UNIT[k] && p.recurring?.interval === "month") {
      // Prices made before sales tax: marked tax added on top (Stripe allows this once) and as software.
      if (p.tax_behavior !== "exclusive") {
        await stripe.request(secret, "POST", `/v1/prices/${encodeURIComponent(p.id)}`, { tax_behavior: "exclusive" });
        if (p.product) await stripe.request(secret, "POST", `/v1/products/${encodeURIComponent(p.product)}`, { tax_code: SAAS_TAX_CODE });
      }
      out[k] = p.id;
      continue;
    }
    const made = await stripe.request<StripePrice>(secret, "POST", "/v1/prices", {
      currency: "usd",
      unit_amount: String(UNIT[k]),
      "recurring[interval]": "month",
      "product_data[name]": PRICE_NAMES[k],
      "product_data[tax_code]": SAAS_TAX_CODE,
      tax_behavior: "exclusive",
      lookup_key: PRICE_KEYS[k],
      transfer_lookup_key: "true",
    }, `sas-price-${PRICE_KEYS[k]}-${UNIT[k]}-tax`);
    out[k] = made.id;
  }
  return out;
}

/** A Stripe Checkout page to subscribe, keeping what's left of the free trial. */
export async function startCheckout(
  db: Q, crypto: FieldCrypto, stripe: StripeApi,
  p: { businessId: string; returnBase: string; term: PlanTerm; now?: number },
): Promise<string> {
  const now = p.now ?? Date.now();
  const secret = await platformSecret(db, crypto);
  if (!secret) throw new BillingError("not_ready", "Subscriptions aren't set up yet. Please try again later.");
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_customer_id, trial_ends_at FROM businesses WHERE id = $1", [p.businessId])).rows[0];
  if (b.plan_status === "comped") throw new BillingError("comped", "This business is never billed.");
  if (b.plan_subscription_id && b.plan_status !== "canceled") throw new BillingError("subscribed", "This business already has a plan. Use Manage billing to change the card.");
  if (p.term === "intro" && (await planOf(db, p.businessId)).introEndsAt) {
    throw new BillingError("intro_used", `The first-year price is only for a business's first year. Choose ${fmt(SUBSCRIPTION_PRICES.baseCents)} a month instead.`);
  }
  const prices = await ensurePrices(stripe, secret);
  const tax = await salesTaxOn(db, stripe, secret);
  const counts = await planCounts(db, p.businessId);
  const plan = planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, p.term, counts.bankAccounts);
  const form: Record<string, string> = {
    mode: "subscription",
    client_reference_id: p.businessId,
    "metadata[business]": p.businessId,
    "metadata[term]": p.term,
    "subscription_data[metadata][business]": p.businessId,
    "subscription_data[metadata][term]": p.term,
    success_url: `${p.returnBase}/plan?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${p.returnBase}/plan`,
    // The terms, in plain words, right above Stripe's Pay button (owner, 2026-12-10: "very clear").
    "custom_text[submit][message]": checkoutTerms(p.term, plan.totalCents, introPreview(new Date(b.trial_ends_at).toISOString(), now), `${p.returnBase}/terms`, tax),
  };
  if (tax) {
    // Stripe works out the tax from the business's billing address, which its page asks for.
    form["automatic_tax[enabled]"] = "true";
    form.billing_address_collection = "required";
    if (b.plan_customer_id) form["customer_update[address]"] = "auto";
  }
  plan.lines.forEach((l, i) => {
    form[`line_items[${i}][price]`] = prices[priceName(l, p.term)];
    form[`line_items[${i}][quantity]`] = String(l.quantity);
  });
  // Days left on the free trial stay free (Stripe needs the trial to end at least two days out).
  const trialEnd = Date.parse(new Date(b.trial_ends_at).toISOString());
  if (b.plan_status === "none" && trialEnd > now + 2 * 86_400_000) form["subscription_data[trial_end]"] = String(Math.floor(trialEnd / 1000));
  if (b.plan_customer_id) form.customer = b.plan_customer_id;
  const s = await stripe.request<{ id: string; url: string }>(secret, "POST", "/v1/checkout/sessions", form);
  return s.url;
}

/** What a business agrees to, shown on Stripe's payment page (Stripe allows up to 1200 characters). */
export function checkoutTerms(term: PlanTerm, totalCents: number, when: { firstPaymentOn: string; endsOn: string }, termsUrl: string, tax = false): string {
  const day = (v: string) => longDate(v.slice(0, 10));
  const regular = fmt(SUBSCRIPTION_PRICES.baseCents);
  const plus = tax ? ", plus sales tax where it applies" : "";
  return term === "intro"
    ? `You're agreeing to a 1-year commitment: 12 monthly payments of ${fmt(totalCents)}${plus} (more if your team grows), the first on ${day(when.firstPaymentOn)}. ` +
        `You can't cancel the plan or close the business before ${day(when.endsOn)}; if you ask to cancel sooner, billing continues until then. ` +
        `After that the plan is ${regular} a month for up to ${SUBSCRIPTION_PRICES.baseUsers} users, and you can cancel any time. No refunds for partial months. Terms: ${termsUrl}`
    : `${fmt(totalCents)} a month${plus}, no commitment. Cancel any time; the plan ends at the end of the month you've paid for. No refunds for partial months. Terms: ${termsUrl}`;
}

/** The email to a business's owners after subscribing: what they agreed to, in plain words. No client information. */
export function subscribedEmail(v: { business: string; term: PlanTerm; totalCents: number; firstPaymentOn: string; introEndsAt: string | null; termsUrl: string; contact: string; tax?: boolean }) {
  const day = (d: string) => longDate(d.slice(0, 10));
  const plus = v.tax ? ", plus sales tax where it applies" : "";
  const subject = `Your No SAS Business plan for ${v.business}`;
  const lines =
    v.term === "intro" && v.introEndsAt
      ? [
          `Thank you for subscribing ${v.business} to No SAS Business.`,
          `Your plan: the first-year price, ${fmt(v.totalCents)} a month${plus} (more if your team grows), with a 1-year commitment. That's 12 monthly payments, the first on ${day(v.firstPaymentOn)}.`,
          `You can't cancel the plan or close the business before ${day(v.introEndsAt)}. If you ask to cancel sooner, the plan keeps working, and billing, until then.`,
          `After ${day(v.introEndsAt)} the plan is ${fmt(SUBSCRIPTION_PRICES.baseCents)} a month for up to ${SUBSCRIPTION_PRICES.baseUsers} users, and you can cancel any time. We'll email you 30 days before the price changes.`,
          `No refunds for partial months. The full terms: ${v.termsUrl}`,
          `Questions: ${v.contact}`,
        ]
      : [
          `Thank you for subscribing ${v.business} to No SAS Business.`,
          `Your plan: ${fmt(v.totalCents)} a month${plus}, no commitment. Your ${Date.parse(v.firstPaymentOn) > Date.now() + DAY ? "first" : "next"} payment is on ${day(v.firstPaymentOn)}.`,
          "Cancel any time in No SAS Business, More, Your plan; the plan ends at the end of the month you've paid for. Closing the business also ends it then. No refunds for partial months.",
          `The full terms: ${v.termsUrl}`,
          `Questions: ${v.contact}`,
        ];
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join("") };
}

/** Emails the owners what they agreed to. Returns how many were sent (0 when no email is set up). */
export async function sendSubscribedEmail(db: Q, crypto: FieldCrypto, system: MailSettings | null, businessId: string, base: string, contact: string): Promise<number> {
  const mail = system ?? (await mailSettings(db as Db, crypto, businessId));
  if (!mail) return 0;
  const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
  const plan = await planOf(db, businessId);
  const counts = await planCounts(db, businessId);
  const trialLeft = Date.parse(plan.trialEndsAt) > Date.now();
  const email = subscribedEmail({
    business: b.display_name || b.name,
    term: plan.term ?? "monthly",
    totalCents: currentPrice(plan, counts.users, counts.locations, counts.bankAccounts).totalCents,
    firstPaymentOn: trialLeft ? plan.trialEndsAt : (plan.periodEnd ?? new Date().toISOString()),
    introEndsAt: plan.introEndsAt,
    termsUrl: `${base}/terms`,
    contact,
    tax: await salesTaxShown(db),
  });
  const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
  let sent = 0;
  for (const o of owners) {
    try {
      await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
      sent++;
    } catch {
      // The plan is still in place; Your plan shows the same details.
    }
  }
  return sent;
}

/** After Checkout: records the subscription Stripe made, if the session is this business's and is done. */
export async function finishCheckout(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, sessionId: string): Promise<boolean> {
  const secret = await platformSecret(db, crypto);
  if (!secret) return false;
  const s = await stripe.request<{ client_reference_id: string | null; status: string; subscription: string | null; customer: string | null; metadata?: Record<string, string> | null }>(
    secret, "GET", `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
  );
  if (s.client_reference_id !== businessId || s.status !== "complete" || !s.subscription) return false;
  const term: PlanTerm = s.metadata?.term === "intro" ? "intro" : "monthly";
  // The first year's end is set from the subscription's own start in syncPlan, below.
  await db.query(
    "UPDATE businesses SET plan_subscription_id = $2, plan_customer_id = $3, plan_past_due_since = NULL, plan_term = $4, plan_intro_reminded_at = NULL, plan_cancel_at = NULL WHERE id = $1",
    [businessId, s.subscription, s.customer, term],
  );
  await syncPlan(db, crypto, stripe, businessId);
  return true;
}

interface StripeSubscription {
  id: string;
  status: string;
  start_date?: number | null;
  trial_end?: number | null;
  cancel_at?: number | null;
  cancel_at_period_end?: boolean;
  automatic_tax?: { enabled?: boolean } | null;
  items: { data: Array<{ id: string; quantity: number; current_period_end?: number; price: { id: string; lookup_key: string | null } }> };
}

/**
 * Reads the subscription from Stripe (status, paid-up date) and, while it's running, brings its
 * user and location counts up to date (Stripe prorates the change on the next bill). On the
 * first-year price it also moves the plan to the regular price when the year ends, and keeps a
 * cancel from ending the plan before the 1-year commitment is up.
 */
export async function syncPlan(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, now = Date.now()): Promise<void> {
  const secret = await platformSecret(db, crypto);
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_past_due_since, plan_term, plan_intro_ends_at FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!secret || !b?.plan_subscription_id || b.plan_status === "comped") return;
  const subPath = `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`;
  let sub = await stripe.request<StripeSubscription>(secret, "GET", subPath);
  let status = planStatusFromStripe(sub.status);
  let term: PlanTerm = b.plan_term === "intro" ? "intro" : "monthly";
  // The first year runs from the first paid day: the end of the free trial, or the start.
  let introEnd: string | null = b.plan_intro_ends_at ? new Date(b.plan_intro_ends_at).toISOString() : null;
  if (term === "intro" && !introEnd) introEnd = introEndsAt(((sub.trial_end ?? sub.start_date) || Math.floor(now / 1000)) * 1000);
  const introOver = term === "intro" && !!introEnd && now >= Date.parse(introEnd) - SWITCH_EARLY_MS;
  if (status === "active" || status === "past_due") {
    if (introOver) term = "monthly";
    const counts = await planCounts(db, businessId);
    const want = new Map(planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, term, counts.bankAccounts).lines.map((l) => [PRICE_KEYS[priceName(l, term)], l.quantity]));
    const baseKey = PRICE_KEYS[term === "intro" ? "base_intro" : "base"];
    // Moving to the regular price isn't prorated: the month already paid stays at the first-year price.
    const switching = sub.items.data.some((it) => BASE_KEYS.has(it.price.lookup_key ?? "") && it.price.lookup_key !== baseKey);
    const form: Record<string, string> = {};
    let i = 0;
    for (const it of sub.items.data) {
      const key = it.price.lookup_key ?? "";
      const q = want.get(key);
      if (q === undefined) {
        // Extra users or locations go away; the base plan only when it's being replaced by the other base price.
        if (!BASE_KEYS.has(key) || switching) {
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
      const byKey = new Map(Object.entries(PRICE_KEYS).map(([k, v]) => [v, prices[k as PriceName]]));
      for (const [key, q] of want) {
        form[`items[${i}][price]`] = byKey.get(key)!;
        form[`items[${i++}][quantity]`] = String(q);
      }
    }
    if (i > 0) {
      form.proration_behavior = switching ? "none" : "create_prorations";
      sub = await stripe.request<StripeSubscription>(secret, "POST", subPath, form);
      status = planStatusFromStripe(sub.status);
    }
    // A cancel during the 1-year commitment: the plan keeps running, and billing, until the year is up.
    if (term === "intro" && introEnd) {
      const endSec = Math.floor(Date.parse(introEnd) / 1000);
      const cancelSec = sub.cancel_at ?? (sub.cancel_at_period_end ? Math.max(0, ...sub.items.data.map((x) => x.current_period_end ?? 0)) : null);
      if (cancelSec && cancelSec < endSec) {
        if (sub.cancel_at_period_end) await stripe.request<StripeSubscription>(secret, "POST", subPath, { cancel_at_period_end: "false" });
        sub = await stripe.request<StripeSubscription>(secret, "POST", subPath, { cancel_at: String(endSec), proration_behavior: "none" });
      }
    }
  }
  // Sales tax: a plan made before it was on gets it from the next bill, and its owners are emailed first.
  if (["active", "past_due", "trialing"].includes(sub.status) && !sub.automatic_tax?.enabled && (await salesTaxOn(db, stripe, secret))) {
    try {
      sub = await stripe.request<StripeSubscription>(secret, "POST", subPath, { "automatic_tax[enabled]": "true" });
      await db.query("UPDATE businesses SET plan_tax_address_needed = false, plan_tax_notice_due = (plan_tax_noticed_at IS NULL) WHERE id = $1", [businessId]);
    } catch (err) {
      // Most often Stripe has no address to work the tax out from: the owner adds it in Manage billing.
      if (!(err instanceof StripeError)) throw err;
      await db.query("UPDATE businesses SET plan_tax_address_needed = true WHERE id = $1", [businessId]);
    }
  } else if (sub.automatic_tax?.enabled) {
    await db.query("UPDATE businesses SET plan_tax_address_needed = false WHERE id = $1 AND plan_tax_address_needed", [businessId]);
  }
  const ends = sub.items.data.map((x) => x.current_period_end ?? 0).filter(Boolean);
  const periodEnd = ends.length ? new Date(Math.max(...ends) * 1000) : null;
  const cancelSec = sub.cancel_at ?? (sub.cancel_at_period_end && periodEnd ? periodEnd.getTime() / 1000 : null);
  await db.query(
    `UPDATE businesses SET plan_status = $2, plan_period_end = $3, plan_synced_at = now(),
            plan_past_due_since = CASE WHEN $2 = 'past_due' THEN COALESCE(plan_past_due_since, now()) ELSE NULL END,
            plan_term = $4, plan_intro_ends_at = $5, plan_cancel_at = $6
      WHERE id = $1 AND plan_status <> 'comped'`,
    [businessId, status === "none" ? "canceled" : status, periodEnd, term, introEnd, cancelSec ? new Date(cancelSec * 1000) : null],
  );
}

const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

/** The email to a business's owners before its first-year price ends. No client information. */
export function introEndingEmail(v: { business: string; endsAt: string; nowCents: number; afterCents: number; users: number }) {
  const date = longDate(v.endsAt.slice(0, 10));
  const subject = `Your No SAS Business price changes on ${date}`;
  const lines = [
    `${v.business}'s first-year price for No SAS Business ends on ${date}, and so does its 1-year commitment.`,
    `From then, the plan is ${fmt(v.afterCents)} a month for ${v.users} ${v.users === 1 ? "user" : "users"} (it's ${fmt(v.nowCents)} a month now). ${fmt(SUBSCRIPTION_PRICES.baseCents)} covers up to ${SUBSCRIPTION_PRICES.baseUsers} users and 1 location.`,
    "There's nothing to do to keep going. After that date you can cancel any time, in No SAS Business, More, Your plan.",
  ];
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join("") };
}

/**
 * Emails each business's owners once, introReminderDays before its first-year price ends. Sent from
 * the install's own sender when it has one, otherwise from the business's own mailbox.
 */
export async function sendIntroReminders(db: Db, crypto: FieldCrypto, system: MailSettings | null, now = Date.now()): Promise<{ sent: number; failed: number }> {
  const rows = (
    await db.query(
      `SELECT id, name, display_name, plan_intro_ends_at FROM businesses
        WHERE plan_term = 'intro' AND plan_status IN ('active','past_due') AND plan_intro_reminded_at IS NULL
          AND plan_intro_ends_at > $1 AND plan_intro_ends_at <= $1::timestamptz + make_interval(days => $2)
        LIMIT 50`,
      [new Date(now), SUBSCRIPTION_PRICES.introReminderDays],
    )
  ).rows;
  let sent = 0;
  let failed = 0;
  for (const b of rows) {
    const mail = system ?? (await mailSettings(db, crypto, b.id));
    if (!mail) continue; // tried again later, once the business has email set up
    const counts = await planCounts(db, b.id);
    const email = introEndingEmail({
      business: b.display_name || b.name,
      endsAt: new Date(b.plan_intro_ends_at).toISOString(),
      nowCents: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "intro", counts.bankAccounts).totalCents,
      afterCents: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "monthly", counts.bankAccounts).totalCents,
      users: counts.users,
    });
    const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [b.id])).rows;
    let ok = 0;
    for (const o of owners) {
      try {
        await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
        ok++;
      } catch {
        failed++;
      }
    }
    if (ok) {
      sent += ok;
      await db.query("UPDATE businesses SET plan_intro_reminded_at = now() WHERE id = $1", [b.id]);
    }
  }
  return { sent, failed };
}

/** The email to a business's owners when sales tax starts on its plan. No client information. */
export function salesTaxEmail(v: { business: string; contact: string }) {
  const subject = "Sales tax on your No SAS Business plan";
  const lines = [
    `Starting with ${v.business}'s next monthly bill, No SAS Business adds sales tax where your state requires it.`,
    "Your plan's price doesn't change; the tax is added on top and shows as its own line on the bill. In states where No SAS Business doesn't collect sales tax, nothing is added.",
    "Stripe works out the tax from your business's billing address. To check or change it: No SAS Business, More, Your plan, Manage billing.",
    `Questions: ${v.contact}`,
  ];
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join("") };
}

/** Emails each business whose plan just had sales tax turned on, once. */
export async function sendTaxNotices(db: Db, crypto: FieldCrypto, system: MailSettings | null, contact: string): Promise<{ sent: number; failed: number }> {
  const rows = (await db.query("SELECT id, name, display_name FROM businesses WHERE plan_tax_notice_due AND plan_status <> 'comped' LIMIT 50")).rows;
  let sent = 0;
  let failed = 0;
  for (const b of rows) {
    const mail = system ?? (await mailSettings(db, crypto, b.id));
    if (!mail) continue; // tried again later, once the business has email set up
    const email = salesTaxEmail({ business: b.display_name || b.name, contact });
    const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [b.id])).rows;
    let ok = 0;
    for (const o of owners) {
      try {
        await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
        ok++;
      } catch {
        failed++;
      }
    }
    if (ok) {
      sent += ok;
      await db.query("UPDATE businesses SET plan_tax_notice_due = false, plan_tax_noticed_at = now() WHERE id = $1", [b.id]);
    }
  }
  return { sent, failed };
}

/** When the business's 1-year commitment ends, while it's in one (a running plan on the first-year price). */
export async function commitmentEnd(db: Q, businessId: string, now = Date.now()): Promise<string | null> {
  const b = (await db.query("SELECT plan_status, plan_term, plan_intro_ends_at FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b || b.plan_term !== "intro" || !b.plan_intro_ends_at || !["active", "past_due"].includes(b.plan_status)) return null;
  const end = new Date(b.plan_intro_ends_at);
  return end.getTime() > now ? end.toISOString() : null;
}

/** The first payment and the end of the 1-year commitment, for a business subscribing now on the first-year price. */
export function introPreview(trialEndsAt: string, now = Date.now()): { firstPaymentOn: string; endsOn: string } {
  const trialEnd = Date.parse(trialEndsAt);
  const start = trialEnd > now + 2 * DAY ? trialEnd : now;
  return { firstPaymentOn: new Date(start).toISOString(), endsOn: introEndsAt(start) };
}

/**
 * Closing a business (owner, 2026-12-10): its subscription ends at the end of the month already paid.
 * Not called during a 1-year commitment (closing is refused then). Nothing to do without a running plan.
 */
export async function cancelForClose(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<void> {
  // The platform key is read only for a business that has a subscription to change.
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_cancel_at FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b?.plan_subscription_id || !["active", "past_due"].includes(b.plan_status) || b.plan_cancel_at) return;
  const secret = await platformSecret(db, crypto);
  if (!secret) return;
  await stripe.request(secret, "POST", `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`, { cancel_at_period_end: "true" });
  await db.query("UPDATE businesses SET plan_canceled_by_close = true WHERE id = $1", [businessId]);
  await syncPlan(db, crypto, stripe, businessId);
}

/** Reopening a business: undoes the cancel its close made (not one the owner made on Stripe's page). */
export async function undoCloseCancel(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<void> {
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_canceled_by_close FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b?.plan_subscription_id || !b.plan_canceled_by_close) return;
  const secret = await platformSecret(db, crypto);
  if (!secret) return;
  if (["active", "past_due"].includes(b.plan_status)) {
    await stripe.request(secret, "POST", `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`, { cancel_at_period_end: "false" });
  }
  await db.query("UPDATE businesses SET plan_canceled_by_close = false WHERE id = $1", [businessId]);
  await syncPlan(db, crypto, stripe, businessId);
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
export async function syncAllPlans(db: Db, crypto: FieldCrypto, stripe: StripeApi, now = Date.now()): Promise<{ synced: number; failed: number }> {
  const rows = (
    await db.query("SELECT id FROM businesses WHERE plan_subscription_id IS NOT NULL AND plan_status <> 'comped' AND (plan_synced_at IS NULL OR plan_synced_at < now() - interval '20 hours') LIMIT 200")
  ).rows;
  let synced = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await syncPlan(db, crypto, stripe, r.id, now);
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
