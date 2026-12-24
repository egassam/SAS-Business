/**
 * No SAS Business subscriptions, through No SAS Business's own Stripe account (never a business's own).
 * Stripe gets the business's id and counts only (and, with sales tax on, the billing address the owner types on Stripe's page): no names, no client data. Prices come from
 * SUBSCRIPTION_PRICES and are made in Stripe from there.
 */
import { SUBSCRIPTION_PRICES, planAccess, planPrice, planStatusFromStripe, planTerm, type PlanAccess, type PlanLine, type PlanState, type PlanStatus, type PlanTerm } from "@sas/core";
import { longDate, sendMail, mailSettings, type MailSettings } from "./email.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { StripeError, type StripeApi } from "./stripe.js";

type Q = { query: Db["query"] };

/**
 * Each Stripe price: each part of the plan, monthly and yearly (owner, 2026-12-20: Solo and Team; the year paid
 * up front). Stripe needs every part of one subscription on the same interval, so each part has both.
 */
type PriceName = `${PlanLine["kind"]}_${PlanTerm}`;
const KINDS: PlanLine["kind"][] = ["solo", "team", "user_tiers", "extra_locations", "bank_link_extra", "texting"];
const TERMS: PlanTerm[] = ["monthly", "yearly"];
const KEY_STEM: Record<PlanLine["kind"], string> = {
  solo: "sas_solo",
  team: "sas_team",
  user_tiers: "sas_user_tier",
  extra_locations: "sas_extra_location",
  bank_link_extra: "sas_bank_link_extra",
  texting: "sas_texting",
};
const KIND_NAMES: Record<PlanLine["kind"], string> = {
  solo: "No SAS Business Solo",
  team: "No SAS Business Team",
  user_tiers: "No SAS Business, each 5 more people",
  extra_locations: "No SAS Business, each more location",
  bank_link_extra: "No SAS Business, each more connected bank account",
  texting: `No SAS Business texting, ${SUBSCRIPTION_PRICES.textingIncluded} texts a month`,
};
const MONTHLY_UNIT: Record<PlanLine["kind"], number> = {
  solo: SUBSCRIPTION_PRICES.soloCents,
  team: SUBSCRIPTION_PRICES.teamCents,
  user_tiers: SUBSCRIPTION_PRICES.userTierCents,
  extra_locations: SUBSCRIPTION_PRICES.extraLocationCents,
  bank_link_extra: SUBSCRIPTION_PRICES.bankLinkExtraCents,
  texting: SUBSCRIPTION_PRICES.textingCents,
};
const priceNameOf = (kind: PlanLine["kind"], term: PlanTerm): PriceName => `${kind}_${term}`;
export const PRICE_KEYS = Object.fromEntries(
  KINDS.flatMap((k) => TERMS.map((t) => [priceNameOf(k, t), `${KEY_STEM[k]}_${t}`])),
) as Record<PriceName, string>;
const unitOf = (n: PriceName): number => {
  const [kind, term] = splitName(n);
  return MONTHLY_UNIT[kind] * (term === "yearly" ? SUBSCRIPTION_PRICES.yearPaidMonths : 1);
};
const splitName = (n: PriceName): [PlanLine["kind"], PlanTerm] => {
  const i = n.lastIndexOf("_");
  return [n.slice(0, i) as PlanLine["kind"], n.slice(i + 1) as PlanTerm];
};
const DAY = 86_400_000;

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

/**
 * People and locations counted for the price. Accountants join free (owner, 2026-12-20); everyone else on the
 * team counts. Locations: one each until the app has locations.
 */
export async function planCounts(db: Q, businessId: string): Promise<{ users: number; locations: number; bankAccounts: number; texting: boolean }> {
  const u = (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM memberships WHERE business_id = $1 AND role <> 'accountant'", [businessId])).rows[0]!.n;
  // Live bank connection: accounts brought into the books from a connection that's still on.
  const b = (
    await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM bank_connection_accounts a JOIN bank_connections c ON c.id = a.connection_id
        WHERE a.business_id = $1 AND a.ledger_account_id IS NOT NULL AND c.disconnected_at IS NULL`,
      [businessId],
    )
  ).rows[0]!.n;
  // Texting, once the business's number is approved (owner, 2026-12-24).
  const t = await db.query("SELECT 1 FROM texting_addons WHERE business_id = $1 AND status = 'on'", [businessId]);
  return { users: Math.max(1, u), locations: 1, bankAccounts: b, texting: (t.rowCount ?? 0) > 0 };
}

export interface PlanView {
  status: PlanStatus;
  trialEndsAt: string;
  periodEnd: string | null;
  access: PlanAccess;
  subscribed: boolean;
  /** How the business pays now (null until it subscribes). */
  term: PlanTerm | null;
  /** Month to month once the year already paid ends (the owner chose to switch). */
  nextTerm: PlanTerm | null;
  /** When Stripe will end the plan, after a cancel. */
  cancelAt: string | null;
  /** Sales tax is on, but Stripe needs the business's billing address to work it out. */
  taxAddressNeeded: boolean;
}

const iso = (v: Date | string | null | undefined) => (v ? new Date(v).toISOString() : null);

export async function planOf(db: Q, businessId: string, now = Date.now()): Promise<PlanView> {
  const b = (
    await db.query(
      "SELECT plan_status, trial_ends_at, plan_past_due_since, plan_period_end, plan_subscription_id, plan_term, plan_next_term, plan_cancel_at, plan_tax_address_needed FROM businesses WHERE id = $1",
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
    term: b.plan_term ? planTerm(b.plan_term) : null,
    nextTerm: b.plan_next_term ? planTerm(b.plan_next_term) : null,
    cancelAt: iso(b.plan_cancel_at),
    taxAddressNeeded: !!b.plan_tax_address_needed,
  };
}

/** The price this business pays now (month to month until it subscribes). */
export function currentPrice(plan: Pick<PlanView, "term">, users: number, locations: number, bankAccounts = 0, texting = false) {
  return planPrice(users, locations, SUBSCRIPTION_PRICES, plan.term ?? "monthly", bankAccounts, texting);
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
 * Makes sure Stripe has a price for each part of the plan, monthly and yearly, at today's amounts. Prices can't be
 * changed in Stripe, so a new amount makes a new price that takes over the name (lookup key). New subscriptions,
 * and parts newly added to running ones, get it; parts a running subscription already has keep their price.
 */
export async function ensurePrices(stripe: StripeApi, secret: string): Promise<Record<PriceName, string>> {
  const names = Object.keys(PRICE_KEYS) as PriceName[];
  const have: StripePrice[] = [];
  // Stripe takes up to 10 lookup keys a call.
  for (let i = 0; i < names.length; i += 10) {
    const q = new URLSearchParams({ active: "true", limit: "10" });
    for (const k of names.slice(i, i + 10)) q.append("lookup_keys[]", PRICE_KEYS[k]);
    have.push(...(await stripe.request<{ data: StripePrice[] }>(secret, "GET", `/v1/prices?${q.toString()}`)).data);
  }
  const out = {} as Record<PriceName, string>;
  for (const k of names) {
    const [kind, term] = splitName(k);
    const interval = term === "yearly" ? "year" : "month";
    const p = have.find((x) => x.lookup_key === PRICE_KEYS[k]);
    if (p && p.unit_amount === unitOf(k) && p.recurring?.interval === interval) {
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
      unit_amount: String(unitOf(k)),
      "recurring[interval]": interval,
      "product_data[name]": `${KIND_NAMES[kind]}${term === "yearly" ? ", paid yearly" : ""}`,
      "product_data[tax_code]": SAAS_TAX_CODE,
      tax_behavior: "exclusive",
      lookup_key: PRICE_KEYS[k],
      transfer_lookup_key: "true",
      "metadata[sas_kind]": kind,
      "metadata[sas_term]": term,
    }, `sas-price-${PRICE_KEYS[k]}-${unitOf(k)}-tax`);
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
  const prices = await ensurePrices(stripe, secret);
  const tax = await salesTaxOn(db, stripe, secret);
  const counts = await planCounts(db, p.businessId);
  const plan = planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, p.term, counts.bankAccounts, counts.texting);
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
    "custom_text[submit][message]": checkoutTerms(p.term, plan.totalCents, firstPayment(new Date(b.trial_ends_at).toISOString(), now), `${p.returnBase}/terms`, tax),
  };
  if (tax) {
    // Stripe works out the tax from the business's billing address, which its page asks for.
    form["automatic_tax[enabled]"] = "true";
    form.billing_address_collection = "required";
    if (b.plan_customer_id) form["customer_update[address]"] = "auto";
  }
  plan.lines.forEach((l, i) => {
    form[`line_items[${i}][price]`] = prices[priceNameOf(l.kind, p.term)];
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
export function checkoutTerms(term: PlanTerm, totalCents: number, firstPaymentOn: string, termsUrl: string, tax = false): string {
  const plus = tax ? ", plus sales tax where it applies" : "";
  return term === "yearly"
    ? `${fmt(totalCents)} for the year${plus}, paid up front on ${longDate(firstPaymentOn.slice(0, 10))}: 12 months for the price of ${SUBSCRIPTION_PRICES.yearPaidMonths}. No commitment past the year: it renews each year unless you cancel, and a cancel ends it at the end of the year you've paid for. ` +
        `People added during the year are charged then, for the rest of the year. No refunds for partial years. Terms: ${termsUrl}`
    : `${fmt(totalCents)} a month${plus}, no commitment. Cancel any time; the plan ends at the end of the month you've paid for. No refunds for partial months. Terms: ${termsUrl}`;
}

/** The first payment for a business subscribing now: the end of its free trial, or today. */
export function firstPayment(trialEndsAt: string, now = Date.now()): string {
  const trialEnd = Date.parse(trialEndsAt);
  return new Date(trialEnd > now + 2 * DAY ? trialEnd : now).toISOString();
}

/** The email to a business's owners after subscribing: what they agreed to, in plain words. No client information. */
export function subscribedEmail(v: { business: string; term: PlanTerm; totalCents: number; firstPaymentOn: string; termsUrl: string; contact: string; tax?: boolean }) {
  const day = (d: string) => longDate(d.slice(0, 10));
  const plus = v.tax ? ", plus sales tax where it applies" : "";
  const subject = `Your No SAS Business plan for ${v.business}`;
  const first = Date.parse(v.firstPaymentOn) > Date.now() + DAY ? "first" : "next";
  const lines =
    v.term === "yearly"
      ? [
          `Thank you for subscribing ${v.business} to No SAS Business.`,
          `Your plan: ${fmt(v.totalCents)} for the year${plus}, paid up front: 12 months for the price of ${SUBSCRIPTION_PRICES.yearPaidMonths}. Your ${first} payment is on ${day(v.firstPaymentOn)}.`,
          "It renews each year unless you cancel, in No SAS Business, More, Your plan; a cancel ends it at the end of the year you've paid for. People added during the year are charged then, for the rest of the year. No refunds for partial years.",
          `The full terms: ${v.termsUrl}`,
          `Questions: ${v.contact}`,
        ]
      : [
          `Thank you for subscribing ${v.business} to No SAS Business.`,
          `Your plan: ${fmt(v.totalCents)} a month${plus}, no commitment. Your ${first} payment is on ${day(v.firstPaymentOn)}.`,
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
    totalCents: currentPrice(plan, counts.users, counts.locations, counts.bankAccounts, counts.texting).totalCents,
    firstPaymentOn: trialLeft ? plan.trialEndsAt : (plan.periodEnd ?? new Date().toISOString()),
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
  const term = planTerm(s.metadata?.term);
  await db.query(
    "UPDATE businesses SET plan_subscription_id = $2, plan_customer_id = $3, plan_past_due_since = NULL, plan_term = $4, plan_cancel_at = NULL WHERE id = $1",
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
  items: { data: Array<{ id: string; quantity: number; current_period_end?: number; price: { id: string; lookup_key: string | null; metadata?: Record<string, string> | null } }> };
}

/**
 * Which part of the plan a subscription's price is, whatever its amount: from the metadata set when it was made, or
 * its lookup key. A price of an older amount (its lookup key passed on to the new one) keeps its part, so a
 * running plan keeps what it pays (the terms promise 30 days' notice first). Null for the parts from before
 * Solo and Team (the old base prices and bank add-on), which syncPlan replaces.
 */
function partOf(price: { lookup_key: string | null; metadata?: Record<string, string> | null }): PriceName | null {
  const m = price.metadata;
  if (m?.sas_kind && m?.sas_term) {
    const n = `${m.sas_kind}_${m.sas_term}` as PriceName;
    if (n in PRICE_KEYS) return n;
  }
  return (Object.keys(PRICE_KEYS) as PriceName[]).find((k) => PRICE_KEYS[k] === price.lookup_key) ?? null;
}

/** Month to month or yearly, from the subscription's own prices. */
function termOf(sub: StripeSubscription): PlanTerm | null {
  const parts = sub.items.data.map((i) => partOf(i.price));
  if (!parts.length || parts.some((p) => !p)) return null;
  if (parts.every((p) => p!.endsWith("_yearly"))) return "yearly";
  return parts.every((p) => p!.endsWith("_monthly")) ? "monthly" : null;
}

/** When the time already paid for ends (seconds). */
const periodEndOf = (sub: StripeSubscription) => Math.max(0, ...sub.items.data.map((x) => x.current_period_end ?? 0));

/** How long before a paid year ends a yearly plan is changed to month to month (the daily check has a week to do it). */
export const SWITCH_DAYS = 7;

/**
 * Changes every part of a subscription to the monthly or yearly prices of today (Stripe wants them all the same).
 * To yearly: the year is charged now, less what's left of the month already paid. To monthly: nothing is charged
 * until the paid year ends. On the free trial: nothing is charged until it ends, either way.
 */
async function changeTerm(db: Q, stripe: StripeApi, secret: string, businessId: string, sub: StripeSubscription, term: PlanTerm): Promise<StripeSubscription> {
  const counts = await planCounts(db, businessId);
  const prices = await ensurePrices(stripe, secret);
  const form: Record<string, string> = {};
  let i = 0;
  for (const it of sub.items.data) {
    form[`items[${i}][id]`] = it.id;
    form[`items[${i++}][deleted]`] = "true";
  }
  for (const l of planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, term, counts.bankAccounts, counts.texting).lines) {
    form[`items[${i}][price]`] = prices[priceNameOf(l.kind, term)];
    form[`items[${i++}][quantity]`] = String(l.quantity);
  }
  if (sub.status === "trialing" || term === "monthly") {
    form.proration_behavior = "none";
    // Free until the trial, or the year already paid, ends; the first bill is that day.
    form.trial_end = String(sub.status === "trialing" && sub.trial_end ? sub.trial_end : periodEndOf(sub));
  } else {
    form.proration_behavior = "always_invoice";
    // A card that doesn't go through changes nothing.
    form.payment_behavior = "error_if_incomplete";
  }
  return stripe.request<StripeSubscription>(secret, "POST", `/v1/subscriptions/${encodeURIComponent(sub.id)}`, form);
}

/**
 * The owner switches how a running plan is paid (loose end (p)). To the year up front: right away. To month to
 * month: when the year already paid ends (no refunds for partial years), and until then it can be undone by choosing
 * yearly again. Returns when it happens.
 */
export async function switchTerm(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, term: PlanTerm): Promise<"now" | "later"> {
  const secret = await platformSecret(db, crypto);
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_term FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!secret || !b?.plan_subscription_id || !["active", "past_due"].includes(b.plan_status)) throw new BillingError("not_subscribed", "There's no running plan to change. Subscribe first.");
  const sub = await stripe.request<StripeSubscription>(secret, "GET", `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`);
  if (sub.cancel_at || sub.cancel_at_period_end) throw new BillingError("canceled", "Your plan is set to end. Undo that in Manage billing first, then switch.");
  if (planStatusFromStripe(sub.status) !== "active") throw new BillingError("past_due", "The last payment didn't go through. Update your card in Manage billing first, then switch.");
  const now = termOf(sub) ?? planTerm(b.plan_term);
  if (now === term) {
    // Already paid this way: keeps it (undoes a switch that was waiting).
    await db.query("UPDATE businesses SET plan_next_term = NULL WHERE id = $1", [businessId]);
    return "now";
  }
  if (term === "monthly" && sub.status !== "trialing" && periodEndOf(sub) - Date.now() / 1000 >= SWITCH_DAYS * 86_400) {
    await db.query("UPDATE businesses SET plan_next_term = 'monthly' WHERE id = $1", [businessId]);
    return "later";
  }
  try {
    await changeTerm(db, stripe, secret, businessId, sub, term);
  } catch (err) {
    if (err instanceof StripeError && err.type === "card_error") throw new BillingError("card", "Your card didn't go through, so nothing changed. Update your card in Manage billing, then try again.");
    throw err;
  }
  await db.query("UPDATE businesses SET plan_term = $2, plan_next_term = NULL WHERE id = $1", [businessId, term]);
  await syncPlan(db, crypto, stripe, businessId);
  return term === "monthly" && sub.status !== "trialing" ? "later" : "now";
}

/**
 * Reads the subscription from Stripe (status, paid-up date) and, while it's running, brings it up to date with
 * the team: Solo or Team, groups of more people, locations and connected bank accounts past the included ones,
 * and today's prices. Month to month, Stripe prorates the change on the next bill; on a yearly plan the change
 * is billed right away, for the rest of the year.
 */
export async function syncPlan(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<void> {
  const secret = await platformSecret(db, crypto);
  const b = (await db.query("SELECT plan_status, plan_subscription_id, plan_past_due_since, plan_term, plan_next_term FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!secret || !b?.plan_subscription_id || b.plan_status === "comped") return;
  const subPath = `/v1/subscriptions/${encodeURIComponent(b.plan_subscription_id)}`;
  let sub = await stripe.request<StripeSubscription>(secret, "GET", subPath);
  let status = planStatusFromStripe(sub.status);
  // How it pays, as Stripe has it (the saved choice for prices from before Solo and Team).
  let term = termOf(sub) ?? planTerm(b.plan_term);
  // A yearly plan changing to month to month: done in the last week of the year already paid.
  if (b.plan_next_term === "monthly" && term === "yearly" && status === "active" && !sub.cancel_at && !sub.cancel_at_period_end && periodEndOf(sub) - Date.now() / 1000 < SWITCH_DAYS * 86_400) {
    sub = await changeTerm(db, stripe, secret, businessId, sub, "monthly");
    status = planStatusFromStripe(sub.status);
    term = "monthly";
  }
  if (status === "active" || status === "past_due") {
    const counts = await planCounts(db, businessId);
    // By part of the plan: a part it already has keeps its price (only the count changes); a new part gets today's price.
    const want = new Map(planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, term, counts.bankAccounts, counts.texting).lines.map((l) => [priceNameOf(l.kind, term), l.quantity]));
    const form: Record<string, string> = {};
    let i = 0;
    for (const it of sub.items.data) {
      const part = partOf(it.price);
      const q = part ? want.get(part) : undefined;
      if (q === undefined) {
        // A part the plan no longer has (Solo after a second person joins), or one from before Solo and Team.
        form[`items[${i}][id]`] = it.id;
        form[`items[${i++}][deleted]`] = "true";
      } else if (q !== it.quantity) {
        form[`items[${i}][id]`] = it.id;
        form[`items[${i++}][quantity]`] = String(q);
      }
      if (part) want.delete(part);
    }
    if (want.size) {
      const prices = await ensurePrices(stripe, secret);
      for (const [part, q] of want) {
        form[`items[${i}][price]`] = prices[part];
        form[`items[${i++}][quantity]`] = String(q);
      }
    }
    if (i > 0) {
      form.proration_behavior = term === "yearly" ? "always_invoice" : "create_prorations";
      sub = await stripe.request<StripeSubscription>(secret, "POST", subPath, form);
      status = planStatusFromStripe(sub.status);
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
  const endSec = periodEndOf(sub);
  const periodEnd = endSec ? new Date(endSec * 1000) : null;
  const cancelSec = sub.cancel_at ?? (sub.cancel_at_period_end && periodEnd ? periodEnd.getTime() / 1000 : null);
  await db.query(
    `UPDATE businesses SET plan_status = $2, plan_period_end = $3, plan_synced_at = now(),
            plan_past_due_since = CASE WHEN $2 = 'past_due' THEN COALESCE(plan_past_due_since, now()) ELSE NULL END,
            plan_term = $4, plan_cancel_at = $5, plan_next_term = CASE WHEN $4 = 'monthly' OR $2 = 'canceled' THEN NULL ELSE plan_next_term END
      WHERE id = $1 AND plan_status <> 'comped'`,
    [businessId, status === "none" ? "canceled" : status, periodEnd, term, cancelSec ? new Date(cancelSec * 1000) : null],
  );
}

const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;

/** The email to a business's owners when sales tax starts on its plan. No client information. */
export function salesTaxEmail(v: { business: string; contact: string }) {
  const subject = "Sales tax on your No SAS Business plan";
  const lines = [
    `Starting with ${v.business}'s next bill, No SAS Business adds sales tax where your state requires it.`,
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

/**
 * Closing a business (owner, 2026-12-10): its subscription ends at the end of the month already paid.
 * On a yearly plan, at the end of the year already paid. Nothing to do without a running plan.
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
