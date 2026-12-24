import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { z } from "zod";
import {
  MAX_AUTO_ATTEMPTS,
  MEMBER_STATUS_LABEL,
  addDays,
  brandPalette,
  can,
  cardFeeCents,
  cardLabel,
  computeTotals,
  formatCents,
  freezeRequestProblem,
  minTermEnd,
  nextTryOn,
  periodCents,
  periodStart,
  surchargeLabel,
  type PlanFamily,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireOpenToClients } from "../hipaa-agreement.js";
import { grantProvider, visibleSql } from "../client-access.js";
import { portalSessions } from "../portal-session.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import { syncSale } from "../ledger.js";
import type { Db } from "../db.js";
import { mailSettings, membershipEmail, sendClientMail } from "../email.js";
import { publicBase } from "../intake-links.js";
import type { KisiApi } from "../kisi.js";
import { doorCore } from "./door.js";
import { StripeError, type StripeApi, type StripeIntent, type StripeSetupIntent } from "../stripe.js";
import { loadSurcharge, quoteView, surchargeRefused } from "../surcharge.js";
import { BANK_CHECK_DAYS, BANK_PENDING_MESSAGE, businessOnlineTypes, emailBankFailed, paymentChoice } from "../online-pay.js";
import {
  ACCOUNT_COLS,
  businessToday,
  cancelMembership,
  catchUp,
  currentWaiverOf,
  newMemberCodeIn,
  onMembership,
  paidThrough,
  planOut,
  statusOf,
  type AccountRow,
  type PlanRow,
} from "./memberships.js";

/**
 * Memberships part 2 (owner, 2026-12-11): paying by card through the business's own Stripe account.
 *
 * - The member's own page (`/member#<token>`, from a QR code at the desk or an email): status, check-in
 *   cards, the card on file; save or change the card (paying what is due right then), cancel when the
 *   owner allows it, and ask to freeze (staff approve or decline).
 * - The Join page (`/join/<booking page name>`): plans the owner offers online; the payer types each
 *   person's name, signs the agreement (and for anyone under 18, as their parent or guardian), and pays
 *   the sign-up fee and first period by card, which is saved for the next ones.
 * - Automatic charges of saved cards when dues come up, tried again after 1, 3 and 7 days; emails for
 *   welcome, receipts, failed payments and the yearly renewal reminder.
 *
 * Card numbers stay at Stripe (its own form); Stripe gets amounts and our ids only, never names. Links
 * carry a random token after "#" (never sent to a server log), kept encrypted with a keyed hash to find it.
 */

type Q = { query: Db["query"] };
export type Done =
  | { status: "paid"; memberLink?: string | null }
  | { status: "action"; paymentId: string; clientSecret: string; setup: boolean }
  | { status: "failed"; message: string }
  /** A bank payment sent and clearing (3-5 business days): recorded (and a new membership made) once it clears. */
  | { status: "pending"; message: string };

const CHARGE_NAME: Record<string, string> = { period: "Membership dues", signup: "Membership sign-up fee", early_cancel: "Membership early-cancel fee", class_fee: "Class late-cancel or no-show fee" };
const LINK_TOKEN = z.string().regex(/^[A-Za-z0-9_-]{32,64}$/, "This link is not complete. Open it again from your email or the QR code.");
const ctoken = z.string().regex(/^ctoken_[A-Za-z0-9]+$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const feeName = (bps: number) => (bps ? surchargeLabel(bps) : "Credit card surcharge");
const tokenKey = (prefix: string, t: string) => `${prefix}-${createHash("sha256").update(t).digest("hex").slice(0, 40)}`;

/** What someone joining online filled in, kept encrypted on the join until it is paid. */
interface JoinPerson { name: string; email: string; phone: string; clientId?: string }
interface JoinDetails {
  /** `clientId`: signed in to the client portal, so it goes on that record (owner, 2026-12-23). */
  payer: JoinPerson;
  others: JoinPerson[];
  signedName: string;
  guardian: boolean;
  /** The plan's prices when they joined (what they agreed to). */
  plan: { period: "month" | "year"; priceCents: number; addonCents: number; signupFeeCents: number; earlyCancelFeeCents: number; minTermMonths: number; taxable: boolean; family: PlanFamily };
}

interface DueCharge { id: string; kind: string; cents: number; taxable: boolean; due_date: string; auto_attempts: number }

/** The sales tax on membership charges (as at checkout) and what they come to. */
async function priceCharges(q: Q, businessId: string, charges: Array<Pick<DueCharge, "cents" | "taxable">>) {
  const taxRateBps = (await q.query<{ tax_rate_bps: number }>("SELECT tax_rate_bps FROM businesses WHERE id = $1", [businessId])).rows[0]!.tax_rate_bps;
  const t = computeTotals({ lines: charges.map((c) => ({ kind: "membership" as const, name: "", unitCents: c.cents, quantity: 1, taxable: c.taxable })), taxRateBps });
  return { taxRateBps, subtotalCents: t.subtotalCents, taxCents: t.taxCents, amountCents: t.subtotalCents + t.taxCents };
}

async function dueCharges(q: Q, accountId: string): Promise<DueCharge[]> {
  return (
    await q.query<DueCharge>("SELECT id, kind, cents, taxable, due_date::text, auto_attempts FROM membership_charges WHERE account_id = $1 AND status = 'due' ORDER BY due_date, created_at", [accountId])
  ).rows;
}

/** The private link to a member's page (made the first time; `fresh` replaces it, so the old one stops working). Null without a public address. */
export async function memberLink(db: Db, crypto: FieldCrypto, businessId: string, accountId: string, publicUrl?: string, fresh = false): Promise<string | null> {
  const base = await publicBase(db, businessId, publicUrl);
  let token: string | null = null;
  const row = (await db.query<{ link_token_enc: string | null }>("SELECT link_token_enc FROM member_accounts WHERE id = $1", [accountId])).rows[0];
  if (row?.link_token_enc && !fresh) token = crypto.decrypt(row.link_token_enc);
  else {
    token = randomBytes(32).toString("base64url");
    await db.query("UPDATE member_accounts SET link_token_enc = $2, link_token_lookup = $3 WHERE id = $1", [accountId, crypto.encrypt(token), crypto.lookup(token)]);
  }
  return base ? `${base}/member#${token}` : null;
}

type EmailKind = Parameters<typeof membershipEmail>[0];
const LOG_KIND: Record<EmailKind, string> = {
  welcome: "membership_welcome", link: "membership_welcome", receipt: "membership_receipt", failed: "membership_failed", renewal: "membership_renewal",
  freeze_approved: "membership_freeze", freeze_declined: "membership_freeze",
};

/** Emails the person who pays (best effort, logged). False when not sent: no email set up, no address on file, or it failed. */
export async function emailMember(
  db: Db,
  crypto: FieldCrypto,
  businessId: string,
  accountId: string,
  kind: EmailKind,
  extra: { amountCents?: number; date?: string; until?: string; final?: boolean } = {},
  publicUrl?: string,
): Promise<boolean> {
  const mail = await mailSettings(db, crypto, businessId);
  if (!mail) return false;
  const a = (
    await db.query<{ client_id: string; email_enc: string | null; name_enc: string; card_label_enc: string | null; business: string }>(
      `SELECT a.client_id, c.email_enc, c.name_enc, a.card_label_enc, COALESCE(NULLIF(b.display_name, ''), b.name) AS business
         FROM member_accounts a JOIN clients c ON c.id = a.client_id JOIN businesses b ON b.id = a.business_id WHERE a.id = $1`,
      [accountId],
    )
  ).rows[0];
  const to = a?.email_enc ? crypto.decrypt(a.email_enc).trim() : "";
  if (!a || !to) return false;
  const link = await memberLink(db, crypto, businessId, accountId, publicUrl);
  if (!link) return false;
  const msg = membershipEmail(kind, { name: crypto.decrypt(a.name_enc), business: a.business, link, card: a.card_label_enc ? crypto.decrypt(a.card_label_enc) : undefined, ...extra });
  const log = (
    await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,$2,$3,'sending',1) RETURNING id", [businessId, LOG_KIND[kind], a.client_id])
  ).rows[0]!.id;
  try {
    await sendClientMail(mail, to, msg.subject, msg.text, msg.html);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    return true;
  } catch {
    await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
    return false;
  }
}

/** Turning a Stripe payment (or saved card) into paid charges, a sale and a membership, exactly once. */
export function membershipBook(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string) {
  async function secretOf(businessId: string): Promise<string> {
    const b = (await db.query<{ stripe_secret_enc: string | null }>("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [businessId])).rows[0];
    if (!b?.stripe_secret_enc) throw new HttpError(400, "no_stripe", "Card payments aren't set up here.");
    return crypto.decrypt(b.stripe_secret_enc);
  }

  /** "Visa ending 4242" (or "Bank account ending 6789", or "Cash App") and its kind, from Stripe. */
  async function cardOf(secret: string, pm: string | null | undefined) {
    if (!pm) return null;
    const c = await stripe.card(secret, pm);
    const label =
      c.type === "us_bank_account" ? `${c.brand && c.brand !== "Bank account" ? `${c.brand} account` : "Bank account"}${c.last4 ? ` ending ${c.last4}` : ""}` : c.type === "cashapp" ? "Cash App" : cardLabel(c.brand, c.last4);
    return { pm, label, funding: c.funding, type: c.type === "us_bank_account" || c.type === "cashapp" ? c.type : "card" };
  }

  /** Makes the membership for a paid join: the people (as clients), the account, check-in codes and the first charges. */
  async function makeJoinAccount(c: Q, businessId: string, join: { id: string; plan_id: string; details_enc: string; waiver_id: string; stripe_customer_id: string | null }, today: string) {
    const d = JSON.parse(crypto.decrypt(join.details_enc)) as JoinDetails;
    // Online sign-ups belong to the owner (as online bookings belong to the provider booked).
    const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [businessId])).rows[0]!.user_id;
    const email = d.payer.email.trim().toLowerCase();
    // The payer is the client on file with that email (among the owner's clients), unless that person already has a membership.
    const onFile = (await c.query<{ id: string; email_enc: string | null }>(`SELECT c.id, c.email_enc FROM clients c WHERE c.business_id = $1 AND c.archived_at IS NULL AND ${visibleSql("c", 2)}`, [businessId, owner])).rows;
    const match = onFile.find((x) => x.email_enc && crypto.decrypt(x.email_enc).trim().toLowerCase() === email);
    const people: string[] = [];
    const created: string[] = [];
    const add = async (p: { name: string; email: string; phone: string }) => {
      const id = (
        await c.query<{ id: string }>("INSERT INTO clients (business_id, name_enc, phone_enc, email_enc) VALUES ($1,$2,$3,$4) RETURNING id", [
          businessId, crypto.encrypt(p.name), crypto.encrypt(p.phone), crypto.encrypt(p.email.trim().toLowerCase()),
        ])
      ).rows[0]!.id;
      await grantProvider(c, businessId, id, owner, "booking", null);
      created.push(id);
      return id;
    };
    /** The record they were signed in to, unless it was archived or joined some other way since. */
    const own = async (id?: string) =>
      id && (await c.query("SELECT 1 FROM clients WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [id, businessId])).rowCount && !(await onMembership(c, businessId, id, today)) ? id : null;
    people.push((await own(d.payer.clientId)) ?? (!d.payer.clientId && match && !(await onMembership(c, businessId, match.id, today)) ? match.id : await add({ ...d.payer, email })));
    for (const o of d.others) people.push((await own(o.clientId)) ?? (await add(o)));
    const p = d.plan;
    const accountId = (
      await c.query<{ id: string }>(
        `INSERT INTO member_accounts (business_id, plan_id, client_id, period, price_cents, addon_cents, early_cancel_fee_cents, taxable, start_date, min_term_end,
           billing_anchor, waiver_id, signed_name_enc, created_by, source, stripe_customer_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,$11,$12,$13,'online',$14) RETURNING id`,
        [businessId, join.plan_id, people[0], p.period, p.priceCents, p.addonCents, p.earlyCancelFeeCents, p.taxable, today, minTermEnd(today, p.minTermMonths),
          join.waiver_id, crypto.encrypt(d.guardian ? `${d.signedName} (also as parent or guardian of those under 18)` : d.signedName), owner, join.stripe_customer_id],
      )
    ).rows[0]!.id;
    for (const id of people) {
      const code = await newMemberCodeIn(c, crypto, businessId);
      await c.query("INSERT INTO membership_members (business_id, account_id, client_id, code_lookup, code_enc) VALUES ($1,$2,$3,$4,$5)", [businessId, accountId, id, crypto.lookup(code), crypto.encrypt(code)]);
    }
    if (p.signupFeeCents > 0) {
      await c.query("INSERT INTO membership_charges (business_id, account_id, kind, due_date, cents, taxable) VALUES ($1,$2,'signup',$3,$4,$5)", [businessId, accountId, today, p.signupFeeCents, p.taxable]);
    }
    await catchUp(c, businessId, today, accountId);
    return { accountId, people: people.length, created };
  }

  /**
   * Settles a payment from Stripe's answer. A PaymentIntent that succeeded records a sale of the charges
   * (and, for a join, makes the membership first); a SetupIntent that succeeded only saves the card.
   */
  async function settle(paymentId: string, answer: { intent?: StripeIntent; setup?: StripeSetupIntent }): Promise<Done> {
    const got = answer.intent ?? answer.setup!;
    const setup = !answer.intent;
    // A bank payment that is clearing (3-5 business days): it counts once it clears.
    if (got.status === "processing" && !setup) {
      await db.query("UPDATE membership_payments SET processing_at = COALESCE(processing_at, now()) WHERE id = $1 AND status = 'paying'", [paymentId]);
      return { status: "pending", message: BANK_PENDING_MESSAGE };
    }
    if (got.status === "requires_action" || got.status === "processing") {
      return { status: "action", paymentId, clientSecret: got.client_secret ?? "", setup };
    }
    if (got.status !== "succeeded") {
      const p = (
        await db.query<{ join_id: string | null; processing_at: Date | null; business_id: string; account_id: string | null; kind: string; amount_cents: number; fee_cents: number; charge_ids: string[] }>(
          "UPDATE membership_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'paying' RETURNING join_id, processing_at, business_id, account_id, kind, amount_cents, fee_cents, charge_ids",
          [paymentId],
        )
      ).rows[0];
      if (p?.join_id) await db.query("UPDATE membership_joins SET status = 'failed' WHERE id = $1 AND status = 'paying'", [p.join_id]);
      if (p?.processing_at) await bankFailed(paymentId, p);
      const err = answer.intent?.last_payment_error?.message ?? answer.setup?.last_setup_error?.message;
      return { status: "failed", message: err ?? "The card didn't go through, so nothing was charged. Please try again or use another card." };
    }
    const p0 = (await db.query<{ business_id: string; kind: string; status: string; account_id: string | null }>("SELECT business_id, kind, status, account_id FROM membership_payments WHERE id = $1", [paymentId])).rows[0];
    if (!p0) throw new HttpError(404, "not_found");
    if (p0.status === "paid") return { status: "paid", memberLink: p0.kind === "join" && p0.account_id ? await memberLink(db, crypto, p0.business_id, p0.account_id, publicUrl) : undefined };
    const secret = await secretOf(p0.business_id);
    // The card is read before the records are written; if Stripe can't be reached, the background check finishes it.
    const card = p0.kind === "auto" ? null : await cardOf(secret, got.payment_method);
    const paidType = (await db.query<{ method_type: string }>("SELECT method_type FROM membership_payments WHERE id = $1", [paymentId])).rows[0]!.method_type;
    const today = await businessToday(db, p0.business_id);
    const c = await db.connect();
    let accountId: string;
    let saleId: string | null = null;
    let total = 0;
    let isNew = false;
    let createdClients: string[] = [];
    try {
      await c.query("BEGIN");
      const p = (await c.query("SELECT * FROM membership_payments WHERE id = $1 FOR UPDATE", [paymentId])).rows[0];
      if (p.status === "paid") {
        await c.query("ROLLBACK");
        return { status: "paid", memberLink: p.kind === "join" && p.account_id ? await memberLink(db, crypto, p.business_id, p.account_id, publicUrl) : undefined };
      }
      if (setup ? got.id !== p.setup_intent_id : got.id !== p.payment_intent_id || answer.intent!.amount !== p.amount_cents + p.fee_cents) throw new Error("payment does not match");
      let chargeIds: string[] = p.charge_ids;
      if (p.kind === "join") {
        const join = (await c.query("SELECT * FROM membership_joins WHERE id = $1 FOR UPDATE", [p.join_id])).rows[0];
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`memberships:${p.business_id}`]);
        const made = await makeJoinAccount(c, p.business_id, join, today);
        accountId = made.accountId;
        createdClients = made.created;
        isNew = true;
        chargeIds = (await dueCharges(c, accountId)).map((x) => x.id);
        await c.query("UPDATE membership_joins SET status = 'done', account_id = $2 WHERE id = $1", [join.id, accountId]);
      } else accountId = p.account_id;
      if (card) {
        await c.query("UPDATE member_accounts SET stripe_payment_method_id = $2, card_label_enc = $3, card_funding = $4, pm_type = $5, payment = 'card' WHERE id = $1", [
          accountId, card.pm, crypto.encrypt(card.label), card.funding, card.type,
        ]);
        // A new card starts the tries over for anything still owed.
        await c.query("UPDATE membership_charges SET auto_attempts = 0, next_try_on = NULL WHERE account_id = $1 AND status = 'due'", [accountId]);
      }
      if (!setup) {
        const charges = (await c.query<DueCharge & { status: string }>("SELECT id, kind, cents, taxable, due_date::text, auto_attempts, status FROM membership_charges WHERE id = ANY($1) FOR UPDATE", [chargeIds])).rows;
        const client = (await c.query<{ client_id: string }>("SELECT client_id FROM member_accounts WHERE id = $1", [accountId])).rows[0]!.client_id;
        const owner = (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [p.business_id])).rows[0]!.user_id;
        const taxRate = (await c.query<{ tax_rate_bps: number }>("SELECT tax_rate_bps FROM businesses WHERE id = $1", [p.business_id])).rows[0]!.tax_rate_bps;
        total = p.amount_cents + p.fee_cents;
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${p.business_id}`]);
        const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [p.business_id])).rows[0]!.n;
        saleId = (
          await c.query<{ id: string }>(
            `INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
             VALUES ($1,$2,$3,$4,$5,0,0,$6,$7,0,$8,0,$9) RETURNING id`,
            [p.business_id, receipt, client, today, p.amount_cents - p.tax_cents, taxRate, p.tax_cents, total, owner],
          )
        ).rows[0]!.id;
        let pos = 0;
        for (const ch of charges) {
          const still = ch.status === "due";
          await c.query(
            "INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable, membership_charge_id) VALUES ($1,$2,'membership',$3,$4,1,$5,$6)",
            [saleId, pos++, crypto.encrypt(CHARGE_NAME[ch.kind] ?? "Membership payment"), ch.cents, ch.taxable, still ? ch.id : null],
          );
          if (still) await c.query("UPDATE membership_charges SET status = 'paid', sale_id = $2, closed_at = now(), next_try_on = NULL WHERE id = $1", [ch.id, saleId]);
        }
        if (p.fee_cents) {
          await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,$2,'surcharge',$3,$4,1,false)", [saleId, pos, crypto.encrypt(feeName(p.fee_bps)), p.fee_cents]);
        }
        await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc, online_type) VALUES ($1,'card_online',$2,$3,$4)", [saleId, total, crypto.encrypt(got.id), paidType]);
      }
      await c.query("UPDATE membership_payments SET status = 'paid', finished_at = now(), sale_id = $2, account_id = $3, charge_ids = $4 WHERE id = $1", [paymentId, saleId, accountId, chargeIds]);
      if (saleId) await syncSale(c, crypto, p.business_id, saleId, null);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    for (const id of createdClients) {
      await recordAudit(db, { action: "client.create", outcome: "success", actorUserId: null, businessId: p0.business_id, resourceType: "client", resourceId: id, metadata: { source: "membership_join" } });
    }
    await recordAudit(db, {
      action: isNew ? "membership.join" : setup ? "membership.card_save" : "membership.card_pay", outcome: "success", actorUserId: null, businessId: p0.business_id,
      resourceType: "membership", resourceId: accountId, metadata: { paymentId, amountCents: total, kind: p0.kind },
    });
    if (isNew) await emailMember(db, crypto, p0.business_id, accountId, "welcome", {}, publicUrl);
    if (saleId) await emailMember(db, crypto, p0.business_id, accountId, "receipt", { amountCents: total, date: today }, publicUrl);
    return { status: "paid", memberLink: isNew ? await memberLink(db, crypto, p0.business_id, accountId, publicUrl) : undefined };
  }

  /** Asks Stripe again about a payment (after the bank's check) and settles it. */
  async function recheck(paymentId: string): Promise<Done> {
    const p = (await db.query<{ business_id: string; payment_intent_id: string | null; setup_intent_id: string | null; status: string; kind: string; account_id: string | null }>(
      "SELECT business_id, payment_intent_id, setup_intent_id, status, kind, account_id FROM membership_payments WHERE id = $1",
      [paymentId],
    )).rows[0];
    if (!p || (!p.payment_intent_id && !p.setup_intent_id)) throw new HttpError(404, "not_found");
    if (p.status === "paid") return { status: "paid", memberLink: p.kind === "join" && p.account_id ? await memberLink(db, crypto, p.business_id, p.account_id, publicUrl) : undefined };
    if (p.status === "failed") return { status: "failed", message: "The card didn't go through, so nothing was charged. Please try again or use another card." };
    const secret = await secretOf(p.business_id);
    try {
      return p.payment_intent_id ? await settle(paymentId, { intent: await stripe.intent(secret, p.payment_intent_id) }) : await settle(paymentId, { setup: await stripe.setupIntent(secret, p.setup_intent_id!) });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Please try again in a minute.");
    }
  }

  /**
   * A bank payment that was clearing came back: the member and the business are emailed. An automatic
   * payment counts as a failed try (tried again on the usual days); a join made no membership.
   */
  async function bankFailed(paymentId: string, p: { business_id: string; account_id: string | null; join_id: string | null; kind: string; amount_cents: number; fee_cents: number; charge_ids: string[] }) {
    let email: string | null = null;
    if (p.account_id) {
      const c = (await db.query("SELECT c.email_enc FROM member_accounts a JOIN clients c ON c.id = a.client_id WHERE a.id = $1", [p.account_id])).rows[0];
      email = c?.email_enc ? crypto.decrypt(c.email_enc) : null;
    } else if (p.join_id) {
      const j = (await db.query("SELECT details_enc FROM membership_joins WHERE id = $1", [p.join_id])).rows[0];
      email = j ? (JSON.parse(crypto.decrypt(j.details_enc)) as JoinDetails).payer.email || null : null;
    }
    if (p.kind === "auto" && p.charge_ids.length) {
      const today = await businessToday(db, p.business_id);
      const charges = (await db.query<{ id: string; due_date: string; auto_attempts: number }>("SELECT id, due_date::text, auto_attempts FROM membership_charges WHERE id = ANY($1) AND status = 'due'", [p.charge_ids])).rows;
      for (const ch of charges) await db.query("UPDATE membership_charges SET auto_attempts = $2, next_try_on = $3 WHERE id = $1", [ch.id, ch.auto_attempts + 1, nextTryOn(ch.due_date, ch.auto_attempts + 1, today)]);
    }
    const link = p.account_id ? await memberLink(db, crypto, p.business_id, p.account_id, publicUrl).catch(() => null) : null;
    await emailBankFailed(db, crypto, { businessId: p.business_id, clientEmail: email, amountCents: p.amount_cents + p.fee_cents, what: p.join_id ? "joining a membership" : "a membership payment", payLink: link });
    await recordAudit(db, {
      action: p.join_id ? "membership.join" : "membership.card_pay", outcome: "failure", actorUserId: null, businessId: p.business_id,
      resourceType: p.account_id ? "membership" : "membership_join", resourceId: p.account_id ?? p.join_id ?? paymentId, metadata: { paymentId, reason: "bank_returned" },
    });
  }

  return { settle, recheck, secretOf };
}

/** Maps Stripe's refusal of a new payment to what the page says (nothing was charged). */
function payError(err: unknown, feeCents: number): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof StripeError && err.type === "card_error") return new HttpError(402, "card_declined", err.message);
  return surchargeRefused(err, feeCents) ?? new HttpError(502, "stripe_unavailable", "The payment didn't go through. Your card wasn't charged. Please try again.");
}

export async function registerMembershipBilling(app: FastifyInstance, { db, crypto, config, stripe, kisi }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi; kisi: KisiApi }): Promise<void> {
  const book = membershipBook(db, crypto, stripe, config.PUBLIC_URL);
  const door = doorCore(db, crypto, kisi);
  const returnBase = async (businessId: string) => (await publicBase(db, businessId, config.PUBLIC_URL)) ?? "https://localhost";
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

  async function staff(req: Parameters<typeof requireMembership>[1], businessId: string, need: "sell" | "report") {
    const m = await requireMembership(db, req, businessId, null);
    if (!(need === "sell" ? can(m.role, "sales:write") : can(m.role, "sales:write") || can(m.role, "finance:read"))) throw new HttpError(403, "forbidden");
    return m;
  }
  /** A membership of the business the user may see (client privacy where HIPAA applies), or 404. */
  async function seenAccount(m: { businessId: string; userId: string }, accountId: string) {
    if (!z.uuid().safeParse(accountId).success) throw new HttpError(404, "not_found");
    const a = (
      await db.query<{ id: string; client_id: string; email_enc: string | null; payment: string; cancelled_at: Date | null }>(
        `SELECT a.id, a.client_id, c.email_enc, a.payment, a.cancelled_at FROM member_accounts a JOIN clients c ON c.id = a.client_id JOIN businesses b ON b.id = a.business_id
          WHERE a.id = $1 AND a.business_id = $2 AND (NOT b.hipaa OR ${visibleSql("c", 3)})`,
        [accountId, m.businessId, m.userId],
      )
    ).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    return a;
  }

  // ---- Staff: the member's link, automatic payments, freeze requests, the Join link -----------------
  /** The member's page link, as a QR code to scan at the desk (made the first time). */
  app.get<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/link", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const a = await seenAccount(m, req.params.accountId);
    const url = await memberLink(db, crypto, m.businessId, a.id, config.PUBLIC_URL);
    if (!url) throw new HttpError(400, "no_address", "Open the app at the address members use (not this computer's own address) to show their link.");
    const b = (await db.query<{ stripe: boolean; mail: boolean }>("SELECT stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AS stripe, email_from_address IS NOT NULL AND smtp_host IS NOT NULL AS mail FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    await recordAudit(db, { action: "membership.link_read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { url, qrSvg: await QRCode.toString(url, { type: "svg", margin: 2 }), canEmail: b.mail && !!a.email_enc && !!crypto.decrypt(a.email_enc).trim(), stripeConnected: b.stripe };
  });

  /** Emails the member their link (to see their membership and save a card). */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/link/email", limit(10), async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const a = await seenAccount(m, req.params.accountId);
    const sent = await emailMember(db, crypto, m.businessId, a.id, "link", {}, config.PUBLIC_URL);
    await recordAudit(db, { action: "membership.link_email", outcome: sent ? "success" : "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    if (!sent) throw new HttpError(400, "not_sent", "The email couldn't be sent. Check that email is set up (More, Email and reminders) and the member has an email address.");
    return { ok: true };
  });

  /** A new link: the old one stops working (if it was shared by mistake). */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/link/new", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const a = await seenAccount(m, req.params.accountId);
    await memberLink(db, crypto, m.businessId, a.id, config.PUBLIC_URL, true);
    await recordAudit(db, { action: "membership.link_new", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { ok: true };
  });

  /** Stops automatic payments: the card is forgotten here, and dues are paid at the desk again. */
  app.post<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/memberships/:accountId/stop-autopay", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const a = await seenAccount(m, req.params.accountId);
    await db.query("UPDATE member_accounts SET payment = 'manual', stripe_payment_method_id = NULL, card_label_enc = NULL, card_funding = NULL WHERE id = $1", [a.id]);
    await db.query("UPDATE membership_charges SET next_try_on = NULL WHERE account_id = $1 AND status = 'due'", [a.id]);
    await recordAudit(db, { action: "membership.autopay_stop", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: a.id, ip: req.ip });
    return { ok: true };
  });

  /** Members' requests to freeze, waiting for an answer. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/membership-freeze-requests", async (req) => {
    const m = await staff(req, req.params.id, "report");
    const rows = (
      await db.query<{ id: string; account_id: string; from_date: string; until_date: string; reason_enc: string | null; name_enc: string; created_at: Date }>(
        `SELECT f.id, f.account_id, f.from_date::text, f.until_date::text, f.reason_enc, c.name_enc, f.created_at
           FROM membership_freeze_requests f JOIN member_accounts a ON a.id = f.account_id JOIN clients c ON c.id = a.client_id JOIN businesses b ON b.id = a.business_id
          WHERE f.business_id = $1 AND f.status = 'pending' AND (NOT b.hipaa OR ${visibleSql("c", 2)}) ORDER BY f.created_at`,
        [m.businessId, m.userId],
      )
    ).rows;
    await recordAudit(db, { action: "membership.freeze_requests_read", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: req.ip, metadata: { count: rows.length } });
    return {
      requests: rows.map((r) => ({ id: r.id, accountId: r.account_id, name: crypto.decrypt(r.name_enc), from: r.from_date, until: r.until_date, reason: r.reason_enc ? crypto.decrypt(r.reason_enc) : "", at: r.created_at.toISOString() })),
    };
  });

  /** Approves or declines a freeze request; the member is emailed the answer. An approved freeze that starts later begins on its day. */
  app.post<{ Params: { id: string; requestId: string; answer: string } }>("/api/businesses/:id/membership-freeze-requests/:requestId/:answer", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const answer = z.enum(["approve", "decline"]).parse(req.params.answer);
    if (!z.uuid().safeParse(req.params.requestId).success) throw new HttpError(404, "not_found");
    const f = (await db.query<{ account_id: string; from_date: string; until_date: string; status: string }>(
      "SELECT account_id, from_date::text, until_date::text, status FROM membership_freeze_requests WHERE id = $1 AND business_id = $2",
      [req.params.requestId, m.businessId],
    )).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await seenAccount(m, f.account_id);
    if (f.status !== "pending") throw new HttpError(409, "answered", "This request was already answered.");
    const today = await businessToday(db, m.businessId);
    await catchUp(db, m.businessId, today, f.account_id);
    let from = f.from_date < today ? today : f.from_date;
    if (answer === "approve") {
      const a = (await db.query<{ frozen_at: Date | null; freeze_from: string | null; ends_on: string | null; cancelled_at: Date | null }>(
        "SELECT frozen_at, freeze_from::text, ends_on::text, cancelled_at FROM member_accounts WHERE id = $1",
        [f.account_id],
      )).rows[0]!;
      if (a.cancelled_at) throw new HttpError(409, "cancelled", "This membership was cancelled, so it can't be frozen. Decline the request.");
      if (a.frozen_at || a.freeze_from) throw new HttpError(409, "frozen", "This membership is already frozen, or has a freeze coming. Decline the request, or change the freeze first.");
      if (f.until_date <= from) throw new HttpError(409, "past", "The time asked for has passed. Decline the request.");
      if (from <= today) {
        from = today;
        await db.query("UPDATE member_accounts SET frozen_at = now(), frozen_on = $2, frozen_until = $3 WHERE id = $1", [f.account_id, today, f.until_date]);
      } else await db.query("UPDATE member_accounts SET freeze_from = $2, freeze_to = $3 WHERE id = $1", [f.account_id, from, f.until_date]);
    }
    const r = await db.query("UPDATE membership_freeze_requests SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1 AND status = 'pending'", [req.params.requestId, answer === "approve" ? "approved" : "declined", m.userId]);
    if (!r.rowCount) throw new HttpError(409, "answered", "This request was already answered.");
    await recordAudit(db, { action: `membership.freeze_${answer}`, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "membership", resourceId: f.account_id, ip: req.ip, metadata: { requestId: req.params.requestId } });
    const emailed = await emailMember(db, crypto, m.businessId, f.account_id, answer === "approve" ? "freeze_approved" : "freeze_declined", { date: from, until: f.until_date }, config.PUBLIC_URL);
    return { ok: true, emailed };
  });

  /** The Join page's link and a QR code to print, and what is still needed before it works. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/memberships/join-link", async (req) => {
    const m = await staff(req, req.params.id, "sell");
    const b = (await db.query<{ booking_slug: string | null; stripe: boolean; mail: boolean; plans: number }>(
      `SELECT booking_slug, stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AS stripe, email_from_address IS NOT NULL AND smtp_host IS NOT NULL AS mail,
              (SELECT COUNT(*) FROM membership_plans p WHERE p.business_id = businesses.id AND p.active AND p.online)::int AS plans
         FROM businesses WHERE id = $1`,
      [m.businessId],
    )).rows[0]!;
    const needs: string[] = [];
    if (!b.booking_slug) needs.push("Choose your online booking page name (More, Online booking). The Join page uses it.");
    if (!b.stripe) needs.push("Connect your Stripe account (More, Sell gift certificates online). Members pay by card.");
    if (!b.plans) needs.push("Turn on “Offer on the Join page” for at least one plan (Memberships, Plans).");
    const base = await publicBase(db, m.businessId, config.PUBLIC_URL);
    const path = b.booking_slug ? `/join/${b.booking_slug}` : null;
    const url = path && base ? `${base}${path}` : null;
    return { path, url, qrSvg: url ? await QRCode.toString(url, { type: "svg", margin: 2 }) : null, ready: needs.length === 0, needs, emailReady: b.mail };
  });

  // ---- The member's own page --------------------------------------------------------------------
  /** The membership behind a member's link, or 404 (the same for any wrong or old link). */
  async function byToken(token: string) {
    const t = LINK_TOKEN.parse(token);
    const viaPortal = await portal.memberKeyAccount(t);
    const a = await accountWhere(viaPortal ? "a.id = $1" : "a.link_token_lookup = ANY($1)", viaPortal?.accountId ?? crypto.lookups(t));
    if (!a) throw new HttpError(404, "not_found", "This link doesn't work anymore. Ask the front desk for a new one.");
    return { ...a, portalPath: viaPortal ? `/portal/${viaPortal.slug}` : null };
  }
  async function accountWhere(where: string, value: unknown) {
    return (
      await db.query<AccountRow & { business_id: string }>(
        `SELECT ${ACCOUNT_COLS}, a.business_id FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id JOIN businesses b ON b.id = a.business_id
          WHERE ${where} AND b.closed_at IS NULL`,
        [value],
      )
    ).rows[0];
  }
  const tokenBody = z.object({ token: z.string().max(100) });

  async function memberView(accountId: string, businessId: string) {
    const today = await businessToday(db, businessId);
    await catchUp(db, businessId, today, accountId);
    const a = (await accountWhere("a.id = $1", accountId))!;
    const b = (
      await db.query(
        `SELECT name, display_name, brand_color, logo_mime, logo_version, booking_slug, contact_phone, phone_contact, members_cancel_online, member_grace_days,
                stripe_publishable_key, stripe_secret_enc IS NOT NULL AS stripe FROM businesses WHERE id = $1`,
        [businessId],
      )
    ).rows[0];
    const plan = (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE id = $1", [a.plan_id])).rows[0]!;
    const extra = (await db.query<{ card_label_enc: string | null; payment: string }>("SELECT card_label_enc, payment FROM member_accounts WHERE id = $1", [a.id])).rows[0]!;
    const status = await statusOf(db, a, today, b.member_grace_days);
    const people = (
      await db.query<{ id: string; name_enc: string; code_enc: string }>(
        "SELECT mm.id, c.name_enc, mm.code_enc FROM membership_members mm JOIN clients c ON c.id = mm.client_id WHERE mm.account_id = $1 AND mm.removed_at IS NULL ORDER BY mm.added_at",
        [a.id],
      )
    ).rows;
    const due = await dueCharges(db, a.id);
    const priced = await priceCharges(db, businessId, due);
    const nextStart = periodStart(a.billing_anchor, a.period, a.periods_charged);
    const nextBill = a.frozen_at || (a.ends_on && a.ends_on < nextStart) ? null : nextStart;
    const request = (await db.query<{ from_date: string; until_date: string }>("SELECT from_date::text, until_date::text FROM membership_freeze_requests WHERE account_id = $1 AND status = 'pending' LIMIT 1", [a.id])).rows[0];
    const surcharge = await loadSurcharge(db, businessId);
    return {
      business: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime && b.booking_slug ? `/api/book/${b.booking_slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      today,
      planName: plan.name,
      planSummary: planOut(plan).summary,
      status,
      statusLabel: MEMBER_STATUS_LABEL[status],
      people: await Promise.all(
        people.map(async (p) => {
          const code = crypto.decrypt(p.code_enc);
          return { id: p.id, name: crypto.decrypt(p.name_enc), code, qrSvg: await QRCode.toString(code, { type: "svg", margin: 2 }) };
        }),
      ),
      dueCents: priced.amountCents,
      dueTaxCents: priced.taxCents,
      due: due.map((d) => ({ name: CHARGE_NAME[d.kind] ?? "Membership payment", dueDate: d.due_date, cents: d.cents })),
      nextBill,
      nextBillCents: nextBill ? periodCents({ priceCents: a.price_cents, family: a.family, addonCents: a.addon_cents }, people.length) : null,
      period: a.period,
      paidThrough: paidThrough(a) >= a.start_date ? paidThrough(a) : null,
      card: extra.card_label_enc ? crypto.decrypt(extra.card_label_enc) : null,
      autopay: extra.payment === "card",
      cancelOnline: b.members_cancel_online,
      cancelled: !!a.cancelled_at,
      endsOn: a.ends_on,
      minTermEnd: a.min_term_end,
      earlyCancelFeeCents: a.early_cancel_fee_cents,
      frozenUntil: a.frozen_at ? a.frozen_until : null,
      frozen: !!a.frozen_at,
      freezeFrom: a.freeze_from,
      freezeTo: a.freeze_to,
      freezeRequest: request ? { from: request.from_date, until: request.until_date } : null,
      /** "Open the door" (a Kisi lock), when the owner has it on for members. */
      door: await door.memberDoor(businessId, today),
      cardPayments: b.stripe && !!b.stripe_publishable_key,
      publishableKey: b.stripe_publishable_key ?? null,
      /** Card, plus a bank account and Cash App Pay where the business turned them on. */
      methodTypes: await businessOnlineTypes(db, businessId),
      /** A bank payment sent and still clearing. */
      bankPendingCents: (
        await db.query<{ cents: number }>("SELECT COALESCE(SUM(amount_cents + fee_cents), 0)::int AS cents FROM membership_payments WHERE account_id = $1 AND status = 'paying' AND processing_at IS NOT NULL", [a.id])
      ).rows[0]!.cents,
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
    };
  }

  app.post("/api/member/view", limit(30), async (req) => {
    const { token } = tokenBody.parse(req.body);
    const account = await byToken(token);
    const view = await memberView(account.id, account.business_id);
    await recordAudit(db, { action: "membership.member_view", outcome: "success", actorUserId: null, businessId: account.business_id, resourceType: "membership", resourceId: account.id, ip: req.ip });
    /** Opened from the client portal: the way back. */
    return { ...view, portalPath: account.portalPath };
  });

  // ---- In the client portal (owner, 2026-12-23) --------------------------------------------------
  /**
   * The memberships of the portal's signed-in clients: a summary for whoever pays. Others on the plan see the plan, its status
   * and their own check-in code, and nothing about payments.
   */
  app.get<{ Params: { slug: string } }>("/api/portal/:slug/membership", async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const ids = s.clients.map((c) => c.id);
    const today = await businessToday(db, b.id);
    const accounts = (
      await db.query<{ id: string; client_id: string }>(
        `SELECT a.id, a.client_id FROM member_accounts a
          WHERE a.business_id = $1
            AND ((a.client_id = ANY($2) AND (a.ends_on IS NULL OR a.ends_on >= $3 OR EXISTS (SELECT 1 FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due')))
              OR ((a.ends_on IS NULL OR a.ends_on >= $3) AND EXISTS (SELECT 1 FROM membership_members mm WHERE mm.account_id = a.id AND mm.client_id = ANY($2) AND mm.removed_at IS NULL)))
          ORDER BY a.created_at`,
        [b.id, ids, today],
      )
    ).rows;
    const memberships = [];
    for (const a of accounts) {
      const v = await memberView(a.id, b.id);
      await recordAudit(db, { action: "portal.membership_view", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "membership", resourceId: a.id, ip: req.ip });
      const basics = { id: a.id, planName: v.planName, status: v.status, statusLabel: v.statusLabel, endsOn: v.endsOn, frozenUntil: v.frozenUntil };
      if (ids.includes(a.client_id)) {
        memberships.push({
          ...basics, pays: true as const, planSummary: v.planSummary, people: v.people.map((p) => p.name), nextBill: v.nextBill, nextBillCents: v.nextBillCents,
          dueCents: v.dueCents, bankPendingCents: v.bankPendingCents, autopay: v.autopay, card: v.card,
        });
      } else {
        const own = (await db.query<{ id: string }>("SELECT id FROM membership_members WHERE account_id = $1 AND client_id = ANY($2) AND removed_at IS NULL", [a.id, ids])).rows.map((r) => r.id);
        memberships.push({ ...basics, pays: false as const, codes: v.people.filter((p) => own.includes(p.id)) });
      }
    }
    return { memberships };
  });

  /** Opens the full membership page with no second code: only for whoever pays, and only as long as the portal is signed in. */
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/membership", limit(30), async (req) => {
    const b = await portal.business(req.params.slug);
    const s = await portal.session(req, b);
    const { id } = z.object({ id: z.uuid() }).parse(req.body);
    const a = (await db.query("SELECT 1 FROM member_accounts WHERE id = $1 AND business_id = $2 AND client_id = ANY($3)", [id, b.id, s.clients.map((c) => c.id)])).rowCount;
    if (!a) throw new HttpError(404, "not_found", "That membership isn't yours to open. Ask the person who pays for it.");
    const key = await portal.memberKey(s.id, id);
    await recordAudit(db, { action: "membership.portal_open", outcome: "success", actorUserId: null, businessId: b.id, resourceType: "membership", resourceId: id, ip: req.ip });
    return { path: `/member#${key}` };
  });

  /** Opens the door from the member's own phone, at the gym (the location is checked here and never kept). */
  app.post("/api/member/door", limit(12), async (req) => {
    const b = tokenBody
      .extend({
        memberId: z.uuid({ message: "Choose who is coming in." }),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracy: z.number().min(0).max(100_000),
      })
      .parse(req.body);
    const a = await byToken(b.token);
    return door.memberOpen(a, b.memberId, { lat: b.lat, lng: b.lng, accuracyMeters: b.accuracy }, req.ip);
  });

  /** What saving this card will charge now (what is due, plus the credit card surcharge for a credit card). */
  app.post("/api/member/quote", limit(30), async (req) => {
    const b = tokenBody.extend({ confirmationTokenId: ctoken }).parse(req.body);
    const a = await byToken(b.token);
    await catchUp(db, a.business_id, await businessToday(db, a.business_id), a.id);
    const priced = await priceCharges(db, a.business_id, await dueCharges(db, a.id));
    const bps = (await loadSurcharge(db, a.business_id)).bpsToday;
    const choice = await paymentChoice(stripe, await book.secretOf(a.business_id), b.confirmationTokenId, priced.amountCents, bps, await businessOnlineTypes(db, a.business_id));
    return quoteView(priced.amountCents, priced.amountCents ? choice.feeCents : 0, bps);
  });

  /** Saves the card for automatic payments, paying what is due now with it (or only saving it when nothing is). */
  app.post("/api/member/card", limit(10), async (req, reply) => {
    const b = tokenBody.extend({ confirmationTokenId: ctoken, expectedTotalCents: z.number().int().min(0) }).parse(req.body);
    const a = await byToken(b.token);
    if (a.ends_on && a.ends_on < (await businessToday(db, a.business_id)) && !(await dueCharges(db, a.id)).length) throw new HttpError(409, "ended", "This membership has ended.");
    const secret = await book.secretOf(a.business_id);
    const today = await businessToday(db, a.business_id);
    await catchUp(db, a.business_id, today, a.id);
    const charges = await dueCharges(db, a.id);
    const priced = await priceCharges(db, a.business_id, charges);
    const bps = (await loadSurcharge(db, a.business_id)).bpsToday;
    const choice = await paymentChoice(stripe, secret, b.confirmationTokenId, priced.amountCents, bps, await businessOnlineTypes(db, a.business_id));
    const fee = priced.amountCents ? choice.feeCents : 0;
    const clearing = (await db.query("SELECT 1 FROM membership_payments WHERE account_id = $1 AND status = 'paying' AND processing_at IS NOT NULL", [a.id])).rowCount;
    if (clearing && priced.amountCents) throw new HttpError(409, "bank_pending", "A bank payment for this membership is clearing (3 to 5 business days). It counts as paid once it clears.");
    if (priced.amountCents + fee !== b.expectedTotalCents) throw new HttpError(409, "total_changed", `The amount is now ${formatCents(priced.amountCents + fee)}. Check it and try again.`);
    let customer = (await db.query<{ stripe_customer_id: string | null }>("SELECT stripe_customer_id FROM member_accounts WHERE id = $1", [a.id])).rows[0]!.stripe_customer_id;
    try {
      if (!customer) {
        customer = (await stripe.createCustomer(secret, { ref: a.id, idempotencyKey: `mcus-${a.id}` })).id;
        await db.query("UPDATE member_accounts SET stripe_customer_id = $2 WHERE id = $1", [a.id, customer]);
      }
    } catch (err) {
      throw payError(err, 0);
    }
    const paymentId = (
      await db.query<{ id: string }>(
        `INSERT INTO membership_payments (business_id, account_id, kind, charge_ids, amount_cents, tax_cents, fee_cents, fee_bps, method_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [a.business_id, a.id, priced.amountCents ? "page" : "setup", charges.map((c) => c.id), priced.amountCents, priced.taxCents, fee, fee ? bps : 0, choice.type],
      )
    ).rows[0]!.id;
    const returnUrl = `${await returnBase(a.business_id)}/member?payment=${paymentId}`;
    let done: Done;
    try {
      if (priced.amountCents) {
        const intent = await stripe.charge(secret, {
          amountCents: priced.amountCents + fee, confirmationTokenId: b.confirmationTokenId, returnUrl, orderId: paymentId,
          idempotencyKey: tokenKey("mpay", b.confirmationTokenId), surchargeCents: fee, customerId: customer, saveCard: true, methodTypes: [choice.type],
        });
        await db.query("UPDATE membership_payments SET payment_intent_id = $2 WHERE id = $1", [paymentId, intent.id]);
        done = await book.settle(paymentId, { intent });
      } else {
        const setup = await stripe.saveCard(secret, {
          customerId: customer, confirmationTokenId: b.confirmationTokenId, returnUrl, orderId: paymentId, idempotencyKey: tokenKey("mset", b.confirmationTokenId), methodTypes: [choice.type],
        });
        await db.query("UPDATE membership_payments SET setup_intent_id = $2 WHERE id = $1", [paymentId, setup.id]);
        done = await book.settle(paymentId, { setup });
      }
    } catch (err) {
      await db.query("UPDATE membership_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'paying' AND payment_intent_id IS NULL AND setup_intent_id IS NULL", [paymentId]);
      await recordAudit(db, { action: "membership.card_pay", outcome: "failure", actorUserId: null, businessId: a.business_id, resourceType: "membership", resourceId: a.id, ip: req.ip });
      throw payError(err, fee);
    }
    reply.code(done.status === "paid" || done.status === "pending" ? 201 : 200);
    return done;
  });

  /** After the bank's check (3-D Secure), the page asks again. */
  app.post("/api/member/finish", limit(20), async (req) => {
    const b = tokenBody.extend({ paymentId: z.uuid() }).parse(req.body);
    const a = await byToken(b.token);
    const p = (await db.query("SELECT 1 FROM membership_payments WHERE id = $1 AND account_id = $2", [b.paymentId, a.id])).rowCount;
    if (!p) throw new HttpError(404, "not_found");
    return book.recheck(b.paymentId);
  });

  /** The member cancels (when the owner allows it): the membership ends after the time already paid for. */
  app.post("/api/member/cancel", limit(10), async (req) => {
    const { token } = tokenBody.parse(req.body);
    const a0 = await byToken(token);
    const ok = (await db.query<{ members_cancel_online: boolean }>("SELECT members_cancel_online FROM businesses WHERE id = $1", [a0.business_id])).rows[0]!.members_cancel_online;
    if (!ok) throw new HttpError(403, "not_allowed", "To cancel, please contact the front desk.");
    if (a0.cancelled_at) throw new HttpError(409, "cancelled", "This membership was already cancelled.");
    const today = await businessToday(db, a0.business_id);
    await catchUp(db, a0.business_id, today, a0.id);
    const a = await byToken(token);
    const { endsOn, early } = await cancelMembership(db, a, { when: "period_end", waiveEarlyFee: false, actorUserId: null, today });
    await recordAudit(db, { action: "membership.cancel", outcome: "success", actorUserId: null, businessId: a.business_id, resourceType: "membership", resourceId: a.id, ip: req.ip, metadata: { when: "period_end", earlyFee: early, byMember: true } });
    return { ok: true, endsOn, earlyFeeCents: early ? a.early_cancel_fee_cents : 0 };
  });

  /** The member asks to freeze; staff approve or decline, and the member is emailed the answer. */
  app.post("/api/member/freeze", limit(10), async (req, reply) => {
    const b = tokenBody.extend({ from: date, until: date, reason: z.string().trim().max(300).default("") }).parse(req.body);
    const a = await byToken(b.token);
    const today = await businessToday(db, a.business_id);
    if (a.cancelled_at) throw new HttpError(409, "cancelled", "This membership was cancelled.");
    if (a.frozen_at || a.freeze_from) throw new HttpError(409, "frozen", "Your membership is already frozen, or has a freeze coming.");
    const problem = freezeRequestProblem(b.from, b.until, today);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const r = await db.query(
      "INSERT INTO membership_freeze_requests (business_id, account_id, from_date, until_date, reason_enc) SELECT $1,$2,$3,$4,$5 WHERE NOT EXISTS (SELECT 1 FROM membership_freeze_requests WHERE account_id = $2 AND status = 'pending')",
      [a.business_id, a.id, b.from, b.until, b.reason ? crypto.encrypt(b.reason) : null],
    );
    if (!r.rowCount) throw new HttpError(409, "asked", "You already asked to freeze. The front desk will answer by email.");
    await recordAudit(db, { action: "membership.freeze_request", outcome: "success", actorUserId: null, businessId: a.business_id, resourceType: "membership", resourceId: a.id, ip: req.ip });
    reply.code(201);
    return { ok: true };
  });

  // ---- The Join page ----------------------------------------------------------------------------
  async function joinBusiness(slug: string) {
    const b = (
      await db.query(
        `SELECT id, name, display_name, brand_color, logo_mime, logo_version, timezone, contact_phone, phone_contact, stripe_publishable_key, stripe_secret_enc, tax_rate_bps, booking_enabled
           FROM businesses WHERE booking_slug = $1 AND stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AND closed_at IS NULL`,
        [slug],
      )
    ).rows[0];
    const plans = b ? (await db.query<PlanRow>("SELECT * FROM membership_plans WHERE business_id = $1 AND active AND online ORDER BY price_cents, lower(name)", [b.id])).rows : [];
    if (!b || !plans.length) throw new HttpError(404, "not_found", "Memberships aren't offered online here.");
    await requireOpenToClients(db, b.id);
    return { b, plans };
  }

  /** What joining costs now: the sign-up fee and first period for this many people, with sales tax. */
  async function joinPrice(businessId: string, plan: PlanRow, people: number) {
    const charges = [
      ...(plan.signup_fee_cents ? [{ cents: plan.signup_fee_cents, taxable: plan.taxable }] : []),
      { cents: periodCents({ priceCents: plan.price_cents, family: plan.family, addonCents: plan.addon_cents }, people), taxable: plan.taxable },
    ];
    return priceCharges(db, businessId, charges);
  }

  app.get<{ Params: { slug: string } }>("/api/join/:slug", async (req) => {
    const { b, plans } = await joinBusiness(req.params.slug);
    const surcharge = await loadSurcharge(db, b.id);
    const waiver = await currentWaiverOf(db, b.id);
    return {
      name: b.display_name || b.name,
      palette: b.brand_color ? brandPalette(b.brand_color) : null,
      logoUrl: b.logo_mime ? `/api/book/${req.params.slug}/logo?v=${b.logo_version}` : null,
      phone: b.contact_phone ?? "",
      taxRateBps: b.tax_rate_bps,
      plans: plans.map((p) => ({ ...planOut(p), maxPeople: p.family === "none" ? 1 : p.max_people })),
      waiver: waiver.body,
      feeBps: surcharge.bpsToday,
      surchargeNotice: surcharge.notice,
      publishableKey: b.stripe_publishable_key,
      methodTypes: await businessOnlineTypes(db, b.id),
      bookingPath: b.booking_enabled ? `/book/${req.params.slug}` : null,
    };
  });

  const person = z.object({
    name: z.string().trim().min(2, "Enter each person's full name.").max(80),
    email: z.union([z.literal(""), z.email("Check the email address.").max(254)]).default(""),
    phone: z.string().trim().max(30).default(""),
  });

  app.post<{ Params: { slug: string } }>("/api/join/:slug/quote", limit(30), async (req) => {
    const { b, plans } = await joinBusiness(req.params.slug);
    const q = z.object({ confirmationTokenId: ctoken, planId: z.uuid(), people: z.number().int().min(1).max(12) }).parse(req.body);
    const plan = plans.find((p) => p.id === q.planId);
    if (!plan) throw new HttpError(400, "invalid_input", "Choose a plan.");
    const priced = await joinPrice(b.id, plan, Math.min(q.people, plan.family === "none" ? 1 : plan.max_people));
    const bps = (await loadSurcharge(db, b.id)).bpsToday;
    const choice = await paymentChoice(stripe, crypto.decrypt(b.stripe_secret_enc), q.confirmationTokenId, priced.amountCents, bps, await businessOnlineTypes(db, b.id));
    return { ...quoteView(priced.amountCents, choice.feeCents, bps), taxCents: priced.taxCents };
  });

  const portal = portalSessions({ db, crypto });
  /**
   * Signed in to the client portal: the payer, and any family member on the same email they added, are their own records.
   * What the emails need (name and address) comes from the record, whatever was typed.
   */
  async function fromPortal(req: FastifyRequest<{ Params: { slug: string } }>, businessId: string): Promise<{ payer: JoinPerson; ids: string[]; newPhone: () => Promise<void> }> {
    const b = z
      .object({ clientId: z.uuid(), payer: z.object({ phone: z.string().trim().min(7, "Enter your phone number.").max(30) }), others: z.array(z.object({ clientId: z.uuid().optional() })).max(11).default([]) })
      .parse(req.body);
    const ids = [b.clientId, ...b.others.flatMap((o) => (o.clientId ? [o.clientId] : []))];
    if (new Set(ids).size !== ids.length) throw new HttpError(400, "invalid_input", "Someone is on this membership twice. Remove one.");
    const today = await businessToday(db, businessId);
    const people = [];
    for (const id of ids) {
      const c = await portal.bookingClient(req, req.params.slug, businessId, id);
      if (await onMembership(db, businessId, id, today)) throw new HttpError(409, "already_member", `${c.name} already has a membership here. Open it from the client portal.`);
      people.push(c);
    }
    const me = people[0]!;
    return { payer: { name: me.name, email: me.email, phone: b.payer.phone, clientId: me.id }, ids, newPhone: () => portal.savePhone(businessId, me, b.payer.phone, req.ip) };
  }

  async function joinOnline(req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply, signedIn: boolean) {
    const { b, plans } = await joinBusiness(req.params.slug);
    const body = z
      .object({
        confirmationTokenId: ctoken,
        planId: z.uuid(),
        payer: signedIn ? z.unknown() : person.extend({ email: z.email("Enter your email. Your membership link is sent there.").max(254), phone: z.string().trim().min(7, "Enter your phone number.").max(30) }),
        others: z.array(person.extend({ clientId: z.uuid().optional() })).max(11).default([]),
        agreed: z.literal(true, { message: "Agree to the membership terms and the waiver to join." }),
        signedName: z.string().trim().min(2, "Type your full name to sign.").max(120),
        /** The payer signs for anyone under 18 on the membership, as their parent or guardian. */
        guardian: z.boolean().default(false),
        expectedTotalCents: z.number().int().min(1),
        /** Left empty by people; filled in by form-filling robots. */
        website: z.string().max(200).optional(),
      })
      .parse(req.body);
    if (body.website) throw new HttpError(400, "invalid_input", "Please try again.");
    const mine = signedIn ? await fromPortal(req, b.id) : null;
    const plan = plans.find((p) => p.id === body.planId);
    if (!plan) throw new HttpError(400, "invalid_input", "Choose a plan.");
    const people = 1 + body.others.length;
    if (people > (plan.family === "none" ? 1 : plan.max_people)) {
      throw new HttpError(400, "invalid_input", plan.family === "none" ? "This plan covers one person." : `This plan covers up to ${plan.max_people} people.`);
    }
    const secret = crypto.decrypt(b.stripe_secret_enc);
    const priced = await joinPrice(b.id, plan, people);
    const bps = (await loadSurcharge(db, b.id)).bpsToday;
    const choice = await paymentChoice(stripe, secret, body.confirmationTokenId, priced.amountCents, bps, await businessOnlineTypes(db, b.id));
    const fee = choice.feeCents;
    if (priced.amountCents + fee !== body.expectedTotalCents) throw new HttpError(409, "total_changed", `The total is now ${formatCents(priced.amountCents + fee)}. Check it and pay again.`);
    const waiver = await currentWaiverOf(db, b.id);
    const waiverId =
      waiver.id ?? (await db.query<{ id: string }>("INSERT INTO membership_waivers (business_id, body, is_default) VALUES ($1,$2,true) RETURNING id", [b.id, waiver.body])).rows[0]!.id;
    const details: JoinDetails = {
      payer: mine?.payer ?? (body.payer as JoinPerson),
      // An id counts only when it's one of the signed-in person's own.
      others: body.others.map(({ clientId, ...o }) => (mine && clientId ? { ...o, clientId } : o)),
      signedName: body.signedName,
      guardian: body.guardian,
      plan: {
        period: plan.period, priceCents: plan.price_cents, addonCents: plan.family === "addon" ? plan.addon_cents : 0, signupFeeCents: plan.signup_fee_cents,
        earlyCancelFeeCents: plan.early_cancel_fee_cents, minTermMonths: plan.min_term_months, taxable: plan.taxable, family: plan.family,
      },
    };
    const joinId = (
      await db.query<{ id: string }>("INSERT INTO membership_joins (business_id, plan_id, details_enc, waiver_id) VALUES ($1,$2,$3,$4) RETURNING id", [b.id, plan.id, crypto.encrypt(JSON.stringify(details)), waiverId])
    ).rows[0]!.id;
    const paymentId = (
      await db.query<{ id: string }>(
        "INSERT INTO membership_payments (business_id, join_id, kind, amount_cents, tax_cents, fee_cents, fee_bps, method_type) VALUES ($1,$2,'join',$3,$4,$5,$6,$7) RETURNING id",
        [b.id, joinId, priced.amountCents, priced.taxCents, fee, fee ? bps : 0, choice.type],
      )
    ).rows[0]!.id;
    await mine?.newPhone();
    let done: Done;
    try {
      const customer = (await stripe.createCustomer(secret, { ref: joinId, idempotencyKey: `mcus-${joinId}` })).id;
      await db.query("UPDATE membership_joins SET stripe_customer_id = $2 WHERE id = $1", [joinId, customer]);
      const intent = await stripe.charge(secret, {
        amountCents: priced.amountCents + fee, confirmationTokenId: body.confirmationTokenId, returnUrl: `${await returnBase(b.id)}/join/${encodeURIComponent(req.params.slug)}?payment=${paymentId}`,
        orderId: paymentId, idempotencyKey: tokenKey("mjoin", body.confirmationTokenId), surchargeCents: fee, customerId: customer, saveCard: true, methodTypes: [choice.type],
      });
      // A double click: Stripe answers with the first payment, so the first join is the one.
      const first = (await db.query<{ id: string }>("SELECT id FROM membership_payments WHERE payment_intent_id = $1 AND business_id = $2", [intent.id, b.id])).rows[0];
      if (first) {
        await db.query("DELETE FROM membership_payments WHERE id = $1", [paymentId]);
        await db.query("DELETE FROM membership_joins WHERE id = $1", [joinId]);
        done = await book.settle(first.id, { intent });
      } else {
        await db.query("UPDATE membership_payments SET payment_intent_id = $2 WHERE id = $1", [paymentId, intent.id]);
        done = await book.settle(paymentId, { intent });
      }
    } catch (err) {
      await db.query("UPDATE membership_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'paying' AND payment_intent_id IS NULL", [paymentId]);
      await db.query("UPDATE membership_joins SET status = 'failed' WHERE id = $1 AND status = 'paying' AND NOT EXISTS (SELECT 1 FROM membership_payments WHERE join_id = $1 AND payment_intent_id IS NOT NULL)", [joinId]);
      await recordAudit(db, { action: "membership.join", outcome: "failure", actorUserId: null, businessId: b.id, resourceType: "membership_join", resourceId: joinId, ip: req.ip });
      throw payError(err, fee);
    }
    reply.code(done.status === "paid" || done.status === "pending" ? 201 : 200);
    return done;
  }
  app.post<{ Params: { slug: string } }>("/api/join/:slug", limit(10), (req, reply) => joinOnline(req, reply, false));
  app.post<{ Params: { slug: string } }>("/api/portal/:slug/join", limit(10), (req, reply) => joinOnline(req, reply, true));

  app.post<{ Params: { slug: string } }>("/api/join/:slug/finish", limit(20), async (req) => {
    const { b } = await joinBusiness(req.params.slug);
    const q = z.object({ paymentId: z.uuid() }).parse(req.body);
    const p = (await db.query("SELECT 1 FROM membership_payments WHERE id = $1 AND business_id = $2 AND kind = 'join'", [q.paymentId, b.id])).rowCount;
    if (!p) throw new HttpError(404, "not_found");
    return book.recheck(q.paymentId);
  });
}

// ---- Background work ------------------------------------------------------------------------------

/** Payments still waiting on the bank's check whose page was closed: finished when Stripe says paid; closed after a day. */
export async function checkWaitingMembershipPayments(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string): Promise<{ paid: number; failed: number }> {
  const book = membershipBook(db, crypto, stripe, publicUrl);
  const rows = (
    await db.query<{ id: string; join_id: string | null; old: boolean }>(
      `SELECT id, join_id, created_at < now() - interval '1 day' AND processing_at IS NULL AS old FROM membership_payments
        WHERE status = 'paying' AND (kind <> 'auto' OR processing_at IS NOT NULL) AND (payment_intent_id IS NOT NULL OR setup_intent_id IS NOT NULL)
          AND created_at < now() - interval '2 minutes' AND created_at > now() - make_interval(days => $1) ORDER BY processing_at NULLS FIRST, created_at LIMIT 50`,
      [BANK_CHECK_DAYS],
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const p of rows) {
    try {
      const done = await book.recheck(p.id);
      if (done.status === "paid") paid++;
      else if (done.status === "failed") failed++;
      else if (p.old) {
        await db.query("UPDATE membership_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'paying'", [p.id]);
        if (p.join_id) await db.query("UPDATE membership_joins SET status = 'failed' WHERE id = $1 AND status = 'paying'", [p.join_id]);
        failed++;
      }
    } catch {
      // Stripe unreachable: try again next time.
    }
  }
  return { paid, failed };
}

/**
 * Charges saved cards for dues that came up (owner, 2026-12-11): one payment per membership for what is
 * owed. A refused card is tried again after 1, 3 and 7 days; the member is emailed a link to update
 * their card after the first refusal and after the last. Access still stops after the business's
 * past-due days, as for dues paid by hand.
 */
export async function runMembershipAutopay(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string, max = 40): Promise<{ paid: number; failed: number }> {
  const book = membershipBook(db, crypto, stripe, publicUrl);
  const businesses = (
    await db.query<{ id: string; stripe_secret_enc: string }>(
      `SELECT DISTINCT b.id, b.stripe_secret_enc FROM businesses b JOIN member_accounts a ON a.business_id = b.id
        WHERE a.payment = 'card' AND b.stripe_secret_enc IS NOT NULL AND b.closed_at IS NULL`,
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const b of businesses) {
    if (paid + failed >= max) break;
    const today = await businessToday(db, b.id);
    await catchUp(db, b.id, today);
    const accounts = (
      await db.query<{ id: string; stripe_customer_id: string; stripe_payment_method_id: string; card_funding: string | null; pm_type: string }>(
        `SELECT a.id, a.stripe_customer_id, a.stripe_payment_method_id, a.card_funding, a.pm_type FROM member_accounts a
          WHERE a.business_id = $1 AND a.payment = 'card' AND a.stripe_customer_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM membership_charges ch WHERE ch.account_id = a.id AND ch.status = 'due' AND ch.due_date <= $2
                          AND ch.auto_attempts < $3 AND (ch.next_try_on IS NULL OR ch.next_try_on <= $2))
            AND NOT EXISTS (SELECT 1 FROM membership_payments mp WHERE mp.account_id = a.id AND mp.status = 'paying' AND (mp.created_at > now() - interval '1 day' OR mp.processing_at IS NOT NULL))
          LIMIT $4`,
        [b.id, today, MAX_AUTO_ATTEMPTS, max - paid - failed],
      )
    ).rows;
    if (!accounts.length) continue;
    const secret = crypto.decrypt(b.stripe_secret_enc);
    const bps = (await loadSurcharge(db, b.id)).bpsToday;
    for (const a of accounts) {
      // What is owed today and not waiting for its next try's day.
      const charges = (
        await db.query<DueCharge>(
          `SELECT id, kind, cents, taxable, due_date::text, auto_attempts FROM membership_charges
            WHERE account_id = $1 AND status = 'due' AND due_date <= $2 AND auto_attempts < $3 AND (next_try_on IS NULL OR next_try_on <= $2) ORDER BY due_date, created_at`,
          [a.id, today, MAX_AUTO_ATTEMPTS],
        )
      ).rows;
      if (!charges.length) continue;
      const priced = await priceCharges(db, b.id, charges);
      // The credit card surcharge: a credit card only, never a bank account or Cash App.
      const fee = a.pm_type === "card" ? cardFeeCents(priced.amountCents, bps, a.card_funding ?? "unknown") : 0;
      const paymentId = (
        await db.query<{ id: string }>(
          "INSERT INTO membership_payments (business_id, account_id, kind, charge_ids, amount_cents, tax_cents, fee_cents, fee_bps, method_type) VALUES ($1,$2,'auto',$3,$4,$5,$6,$7,$8) RETURNING id",
          [b.id, a.id, charges.map((c) => c.id), priced.amountCents, priced.taxCents, fee, fee ? bps : 0, a.pm_type],
        )
      ).rows[0]!.id;
      let intent: StripeIntent | null = null;
      let cardRefused = false;
      try {
        intent = await stripe.chargeSaved(secret, {
          amountCents: priced.amountCents + fee, customerId: a.stripe_customer_id, paymentMethodId: a.stripe_payment_method_id, orderId: paymentId,
          idempotencyKey: `mauto-${paymentId}`, surchargeCents: fee, methodType: a.pm_type,
        });
        await db.query("UPDATE membership_payments SET payment_intent_id = $2 WHERE id = $1", [paymentId, intent.id]);
      } catch (err) {
        cardRefused = err instanceof StripeError && (err.type === "card_error" || (err.status === 400 && /surcharg/i.test(err.message)));
      }
      if (intent?.status === "succeeded") {
        try {
          await book.settle(paymentId, { intent });
          paid++;
        } catch {
          // Recorded by the next check of waiting payments.
          await db.query("UPDATE membership_payments SET kind = 'page' WHERE id = $1 AND status = 'paying'", [paymentId]);
        }
        continue;
      }
      if (intent && intent.status === "processing") {
        // A bank account: clearing (3-5 business days); the background check records it once it clears.
        await book.settle(paymentId, { intent });
        continue;
      }
      await db.query("UPDATE membership_payments SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'paying'", [paymentId]);
      failed++;
      if (!intent && !cardRefused) {
        // Stripe couldn't be reached (or refused for another reason): not counted as a try; again tomorrow.
        await db.query("UPDATE membership_charges SET next_try_on = $2 WHERE id = ANY($1)", [charges.map((c) => c.id), addDays(today, 1)]);
        continue;
      }
      let first = false;
      let last = false;
      for (const ch of charges) {
        const n = ch.auto_attempts + 1;
        if (n === 1) first = true;
        if (n >= MAX_AUTO_ATTEMPTS) last = true;
        await db.query("UPDATE membership_charges SET auto_attempts = $2, next_try_on = $3 WHERE id = $1", [ch.id, n, nextTryOn(ch.due_date, n, today)]);
      }
      await recordAudit(db, { action: "membership.autopay", outcome: "failure", actorUserId: null, businessId: b.id, resourceType: "membership", resourceId: a.id, metadata: { paymentId } });
      if (first || last) await emailMember(db, crypto, b.id, a.id, "failed", { amountCents: priced.amountCents + fee, final: last }, publicUrl);
    }
  }
  return { paid, failed };
}

/** The yearly renewal reminder, 30 days before a yearly membership renews (once per renewal). */
export async function sendMembershipRenewals(db: Db, crypto: FieldCrypto, publicUrl?: string, max = 40): Promise<{ sent: number; failed: number }> {
  const businesses = (
    await db.query<{ id: string }>(
      `SELECT DISTINCT a.business_id AS id FROM member_accounts a JOIN businesses b ON b.id = a.business_id
        WHERE a.period = 'year' AND a.cancelled_at IS NULL AND a.frozen_at IS NULL AND a.periods_charged > 0 AND b.closed_at IS NULL AND b.smtp_host IS NOT NULL`,
    )
  ).rows;
  let sent = 0;
  let failed = 0;
  for (const b of businesses) {
    const today = await businessToday(db, b.id);
    const rows = (
      await db.query<{ id: string; billing_anchor: string; periods_charged: number; renewal_notice_for: string | null; price_cents: number; addon_cents: number; family: PlanFamily; people: number }>(
        `SELECT a.id, a.billing_anchor::text, a.periods_charged, a.renewal_notice_for::text, a.price_cents, a.addon_cents, p.family,
                (SELECT COUNT(*) FROM membership_members mm WHERE mm.account_id = a.id AND mm.removed_at IS NULL)::int AS people
           FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id
          WHERE a.business_id = $1 AND a.period = 'year' AND a.cancelled_at IS NULL AND a.frozen_at IS NULL AND a.periods_charged > 0`,
        [b.id],
      )
    ).rows;
    for (const a of rows) {
      if (sent + failed >= max) return { sent, failed };
      const renews = periodStart(a.billing_anchor, "year", a.periods_charged);
      if (renews <= today || addDays(renews, -30) > today || a.renewal_notice_for === renews) continue;
      // Claimed first, so it is never sent twice.
      const claimed = await db.query("UPDATE member_accounts SET renewal_notice_for = $2 WHERE id = $1 AND renewal_notice_for IS DISTINCT FROM $2", [a.id, renews]);
      if (!claimed.rowCount) continue;
      const cents = periodCents({ priceCents: a.price_cents, family: a.family, addonCents: a.addon_cents }, a.people);
      if (await emailMember(db, crypto, b.id, a.id, "renewal", { date: renews, amountCents: cents }, publicUrl)) sent++;
      else failed++;
    }
  }
  return { sent, failed };
}
