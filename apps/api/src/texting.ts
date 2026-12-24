import { SUBSCRIPTION_PRICES as P, extraTexts, utcToZoned, zonedToUtc, type OverLimit, type TextingStatus } from "@sas/core";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail, type MailSettings } from "./email.js";
import { BillingError, SAAS_TAX_CODE, planOf, platformSecret, salesTaxOn } from "./platform-billing.js";
import { StripeError, type StripeApi } from "./stripe.js";

/**
 * Texting as a paid add-on (owner, 2026-12-24). $25 once through Stripe Checkout, then a part of the business's own
 * subscription ("texting" in planPrice) from the day its number is approved; texts past the month's 500 are charged
 * after the month ends, only for a business that chose that. Stripe gets the business's id and counts only.
 */
type Q = { query: Db["query"] };

/** Statuses in which clients can agree to texts (the reviewers look at the booking page's box). */
export const OFFERS_TEXTS: TextingStatus[] = ["requested", "submitted", "needs_info", "on"];

export interface AddonRow {
  business_id: string; status: TextingStatus; details_enc: string | null; note_enc: string | null; over_limit: OverLimit;
  setup_session_id: string | null; setup_payment_intent: string | null; setup_paid_at: Date | null; setup_refunded_at: Date | null;
  requested_at: Date | null; submitted_at: Date | null; approved_at: Date | null; canceled_at: Date | null; notice_month: string | null; notice_level: number;
}

export async function addonOf(db: Q, businessId: string): Promise<AddonRow | null> {
  return (await db.query<AddonRow>("SELECT * FROM texting_addons WHERE business_id = $1", [businessId])).rows[0] ?? null;
}

/** The month (YYYY-MM) it is for the business, and when it and the next one start. */
export function textMonth(timezone: string, now: number): { month: string; start: Date; end: Date } {
  const month = utcToZoned(now, timezone).date.slice(0, 7);
  return { month, ...monthSpan(month, timezone) };
}
export function monthSpan(month: string, timezone: string): { start: Date; end: Date } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const at = (yy: number, mm: number) => new Date(zonedToUtc(yy, mm, 1, 0, 0, 0, timezone));
  return { start: at(y, m), end: m === 12 ? at(y + 1, 1) : at(y, m + 1) };
}
const monthBefore = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** Texts sent between two moments, a long one counted as the carriers do. */
export async function textsSent(db: Q, businessId: string, span: { start: Date; end: Date }): Promise<number> {
  return (
    await db.query<{ n: number }>("SELECT COALESCE(SUM(parts), 0)::int AS n FROM text_log WHERE business_id = $1 AND status = 'sent' AND sent_at >= $2 AND sent_at < $3", [businessId, span.start, span.end])
  ).rows[0]!.n;
}

/** Emails the business's owners (No SAS Business's own sender, or the business's email). Never says anything about clients. */
export async function emailOwners(db: Db, crypto: FieldCrypto, system: MailSettings | null, businessId: string, subject: string, lines: string[]): Promise<number> {
  const mail = system ?? (await mailSettings(db, crypto, businessId).catch(() => null));
  if (!mail) return 0;
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
  let sent = 0;
  for (const o of owners) {
    try {
      await sendMail(mail, crypto.decrypt(o.email_enc), subject, lines.join("\n\n"), lines.map((l) => `<p>${esc(l)}</p>`).join(""));
      sent++;
    } catch {
      // The Texting screen says the same.
    }
  }
  return sent;
}

interface SetupSession { id: string; url: string | null; status: string; payment_status: string; client_reference_id: string | null; payment_intent: string | null; metadata?: Record<string, string> | null }

/** Stripe's page to pay the setup charge. One already open is used again, so nobody pays twice. */
export async function startSetupPayment(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string, returnBase: string): Promise<string | null> {
  const secret = await platformSecret(db, crypto);
  if (!secret) throw new BillingError("not_ready", "Paying for texting isn't set up yet. Please try again later.");
  if (await finishSetupPayment(db, crypto, stripe, businessId)) return null;
  const a = (await addonOf(db, businessId))!;
  if (a.setup_session_id) {
    const s = await stripe.request<SetupSession>(secret, "GET", `/v1/checkout/sessions/${encodeURIComponent(a.setup_session_id)}`).catch(() => null);
    if (s?.status === "open" && s.url) return s.url;
  }
  const customer = (await db.query("SELECT plan_customer_id FROM businesses WHERE id = $1", [businessId])).rows[0]?.plan_customer_id as string | null;
  const form: Record<string, string> = {
    mode: "payment",
    client_reference_id: businessId,
    "metadata[business]": businessId,
    "metadata[kind]": "texting_setup",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(P.textingSetupCents),
    "line_items[0][price_data][tax_behavior]": "exclusive",
    "line_items[0][price_data][product_data][name]": "No SAS Business, texting setup (once)",
    "line_items[0][price_data][product_data][tax_code]": SAAS_TAX_CODE,
    "invoice_creation[enabled]": "true",
    success_url: `${returnBase}/texting?session={CHECKOUT_SESSION_ID}`,
    cancel_url: `${returnBase}/texting`,
    "custom_text[submit][message]": `${usd(P.textingSetupCents)} once, today. ${usd(P.textingCents)} a month starts when the phone carriers approve your number. If they won't approve it, the ${usd(P.textingSetupCents)} is refunded. Terms: ${returnBase}/terms`,
  };
  if (customer) form.customer = customer;
  if (await salesTaxOn(db, stripe, secret)) {
    form["automatic_tax[enabled]"] = "true";
    form.billing_address_collection = "required";
    if (customer) form["customer_update[address]"] = "auto";
  }
  const s = await stripe.request<SetupSession>(secret, "POST", "/v1/checkout/sessions", form);
  await db.query("UPDATE texting_addons SET setup_session_id = $2, updated_at = now() WHERE business_id = $1", [businessId, s.id]);
  return s.url;
}

/** Records the setup payment once Stripe shows it as paid. Also finds one whose return page never opened. */
export async function finishSetupPayment(db: Q, crypto: FieldCrypto, stripe: StripeApi, businessId: string): Promise<boolean> {
  const a = await addonOf(db, businessId);
  if (a?.status !== "unpaid" || !a.setup_session_id) return false;
  const secret = await platformSecret(db, crypto);
  if (!secret) return false;
  const s = await stripe.request<SetupSession>(secret, "GET", `/v1/checkout/sessions/${encodeURIComponent(a.setup_session_id)}`).catch(() => null);
  if (!s || s.client_reference_id !== businessId || s.metadata?.kind !== "texting_setup" || s.payment_status !== "paid") return false;
  const r = await db.query(
    "UPDATE texting_addons SET status = 'requested', setup_payment_intent = $2, setup_paid_at = now(), requested_at = now(), updated_at = now() WHERE business_id = $1 AND status = 'unpaid'",
    [businessId, s.payment_intent],
  );
  return r.rowCount === 1;
}

/** Gives the setup charge back in full, once. True when there was something to give back. */
export async function refundSetup(db: Q, crypto: FieldCrypto, stripe: StripeApi, a: AddonRow): Promise<boolean> {
  if (!a.setup_payment_intent || a.setup_refunded_at) return false;
  const secret = await platformSecret(db, crypto);
  if (!secret) throw new BillingError("not_ready", "No SAS Business's Stripe account isn't connected, so the setup charge can't be refunded.");
  try {
    await stripe.request(secret, "POST", "/v1/refunds", { payment_intent: a.setup_payment_intent, "metadata[business]": a.business_id, "metadata[kind]": "texting_setup" }, `sas-texting-refund-${a.setup_payment_intent}`);
  } catch (err) {
    // Refunded by hand in Stripe already: the same as done.
    if (!(err instanceof StripeError && err.code === "charge_already_refunded")) throw err;
  }
  await db.query("UPDATE texting_addons SET setup_refunded_at = now(), updated_at = now() WHERE business_id = $1", [a.business_id]);
  return true;
}

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
const monthName = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * After a month ends: its texts past the included ones are added to the business's next bill (month to month), or
 * charged on a bill of their own (paid for the year, or a plan that has ended). Each month once. Looks back two
 * months, in case the server or Stripe was away.
 */
export async function billExtraTexts(db: Db, crypto: FieldCrypto, stripe: StripeApi, now = Date.now(), only?: string): Promise<{ billed: number; failed: number }> {
  const secret = await platformSecret(db, crypto).catch(() => null);
  if (!secret) return { billed: 0, failed: 0 };
  const rows = (
    await db.query<{ id: string; timezone: string; plan_status: string; plan_customer_id: string; plan_subscription_id: string | null; plan_term: string | null; plan_tax_address_needed: boolean }>(
      `SELECT b.id, b.timezone, b.plan_status, b.plan_customer_id, b.plan_subscription_id, b.plan_term, b.plan_tax_address_needed
         FROM texting_addons t JOIN businesses b ON b.id = t.business_id
        WHERE t.approved_at IS NOT NULL AND b.plan_status NOT IN ('comped','practice') AND b.plan_customer_id IS NOT NULL${only ? " AND b.id = $1" : ""}`,
      only ? [only] : [],
    )
  ).rows;
  let billed = 0;
  let failed = 0;
  for (const b of rows) {
    const last = monthBefore(textMonth(b.timezone, now).month);
    for (const month of [monthBefore(last), last]) {
      try {
        if ((await db.query("SELECT 1 FROM texting_extra_bills WHERE business_id = $1 AND month = $2", [b.id, month])).rowCount) continue;
        const extra = extraTexts(await textsSent(db, b.id, monthSpan(month, b.timezone)));
        if (!extra) continue;
        const cents = extra * P.textingExtraCents;
        const running = ["active", "past_due"].includes(b.plan_status) && !!b.plan_subscription_id;
        const key = `sas-texts-${b.id}-${month}`;
        const item: Record<string, string> = {
          customer: b.plan_customer_id,
          currency: "usd",
          amount: String(cents),
          description: `Texts past ${P.textingIncluded} in ${monthName(month)}: ${extra} at ${P.textingExtraCents} cents`,
          tax_behavior: "exclusive",
          tax_code: SAAS_TAX_CODE,
          "metadata[kind]": "texting_extra",
        };
        const sub: Record<string, string> = running ? { subscription: b.plan_subscription_id! } : {};
        if (running && b.plan_term !== "yearly") {
          await stripe.request(secret, "POST", "/v1/invoiceitems", { ...item, ...sub }, key);
        } else {
          const tax = !b.plan_tax_address_needed && (await salesTaxOn(db, stripe, secret));
          const inv = await stripe.request<{ id: string }>(secret, "POST", "/v1/invoices", {
            customer: b.plan_customer_id, ...sub, collection_method: "charge_automatically", auto_advance: "false",
            ...(tax ? { "automatic_tax[enabled]": "true" } : {}),
          }, `${key}-bill`);
          await stripe.request(secret, "POST", "/v1/invoiceitems", { ...item, invoice: inv.id }, key);
          // Stripe finishes and charges it by itself from here.
          await stripe.request(secret, "POST", `/v1/invoices/${encodeURIComponent(inv.id)}`, { auto_advance: "true" });
        }
        await db.query("INSERT INTO texting_extra_bills (business_id, month, texts, cents) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [b.id, month, extra, cents]);
        billed++;
      } catch {
        failed++; // tried again at the next daily check, with the same key, so never charged twice
      }
    }
  }
  return { billed, failed };
}

/** Tells the owners once when 80% of the month's texts are used, and once when they all are. */
export async function sendTextLimitNotices(db: Db, crypto: FieldCrypto, system: MailSettings | null, now = Date.now(), only?: string): Promise<number> {
  const rows = (
    await db.query<{ id: string; timezone: string; name: string; over_limit: OverLimit; notice_month: string | null; notice_level: number }>(
      `SELECT b.id, b.timezone, COALESCE(b.display_name, b.name) AS name, t.over_limit, t.notice_month, t.notice_level
         FROM texting_addons t JOIN businesses b ON b.id = t.business_id
        WHERE t.status = 'on' AND b.closed_at IS NULL AND b.plan_status NOT IN ('comped','practice')${only ? " AND b.id = $1" : ""}`,
      only ? [only] : [],
    )
  ).rows;
  let sent = 0;
  for (const b of rows) {
    const m = textMonth(b.timezone, now);
    const used = await textsSent(db, b.id, m);
    const level = used >= P.textingIncluded ? 2 : used >= P.textingIncluded * 0.8 ? 1 : 0;
    if (!level || (b.notice_month === m.month && b.notice_level >= level)) continue;
    const next =
      b.over_limit === "pay"
        ? `Texts past ${P.textingIncluded} are ${P.textingExtraCents} cents each, on your next bill. You chose this; you can change it to stop instead.`
        : "Reminder texts stop when they're used up, and start again on the 1st. Reminder emails still go out. To keep texting, choose to pay for extra texts.";
    const n = await emailOwners(db, crypto, system, b.id, level === 2 ? "This month's texts are used up" : "Most of this month's texts are used", [
      `${b.name} has used ${used} of the ${P.textingIncluded} texts in this month's plan.`,
      next,
      "See or change it in No SAS Business: More, Texting.",
    ]);
    // Without any email set up, the Texting screen is what tells them.
    await db.query("UPDATE texting_addons SET notice_month = $2, notice_level = $3 WHERE business_id = $1", [b.id, m.month, level]);
    sent += n;
  }
  return sent;
}

/** Whether this business's texts go out now, and what's left of its month (null: no limit). */
export async function textingNow(db: Q, businessId: string, timezone: string, now: number): Promise<{ on: boolean; left: number | null }> {
  const a = await addonOf(db, businessId);
  if (a?.status !== "on") return { on: false, left: null };
  const plan = await planOf(db, businessId, now);
  if (plan.access.readOnly) return { on: false, left: null };
  if (plan.status === "comped" || a.over_limit === "pay") return { on: true, left: null };
  return { on: true, left: Math.max(0, P.textingIncluded - (await textsSent(db, businessId, textMonth(timezone, now)))) };
}
