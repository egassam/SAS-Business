import { cardFeeCents, formatCents, isOnlineType, ONLINE_TYPE_LABELS, onlineTypes, ReachBy, type OnlineType } from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendClientMail, sendMail } from "./email.js";
import type { StripeApi } from "./stripe.js";

/**
 * Bank account (ACH) and Cash App Pay besides cards (owner, 2026-12-22: "Build ach and cash app"), on
 * invoice pay links, the client portal and memberships. Each business turns them on (More, Payments).
 * A bank payment counts as paid only when Stripe says it cleared (3-5 business days); meanwhile it's
 * "Bank payment pending", and if it fails the client and the business are emailed. No card surcharge.
 *
 * HIPAA: the emails say only the business, an amount and an invoice number or "membership payment".
 */

type Q = { query: Db["query"] };

/** The ways this business takes online: cards, plus a bank account and Cash App Pay where turned on. */
export async function businessOnlineTypes(q: Q, businessId: string): Promise<OnlineType[]> {
  const b = (await q.query<{ ach_payments: boolean; cashapp_payments: boolean }>("SELECT ach_payments, cashapp_payments FROM businesses WHERE id = $1", [businessId])).rows[0];
  return onlineTypes({ achPayments: !!b?.ach_payments, cashAppPayments: !!b?.cashapp_payments });
}

/**
 * What the client chose in Stripe's form, checked against what the business takes, and the credit card
 * surcharge for it (a credit card only; never a bank account or Cash App).
 */
export async function paymentChoice(stripe: StripeApi, secret: string, tokenId: string, amountCents: number, bps: number, allowed: readonly OnlineType[]): Promise<{ type: OnlineType; feeCents: number }> {
  let preview: { type: string; funding: string };
  try {
    preview = await stripe.tokenPreview(secret, tokenId);
  } catch {
    throw new HttpError(502, "stripe_unavailable", "Couldn't reach the payment processor. Please try again.");
  }
  const type = isOnlineType(preview.type) ? preview.type : null;
  if (!type || !allowed.includes(type)) throw new HttpError(400, "method_off", "This business doesn't take that way to pay online. Please choose another.");
  return { type, feeCents: type === "card" && bps > 0 ? cardFeeCents(amountCents, bps, preview.funding) : 0 };
}

/** "card payment", "bank payment" or "Cash App payment", for emails and messages. */
export const paymentWord = (t: string | null | undefined) => (t === "us_bank_account" ? "bank payment" : t === "cashapp" ? "Cash App payment" : "card payment");

/** Shown on the page while a bank payment clears. */
export const BANK_PENDING_MESSAGE = "Your bank payment was sent. Bank payments take 3 to 5 business days to clear; it counts as paid once it clears, and you'll get an email then.";

/** How long the background check keeps asking about a payment: bank payments take days to clear. */
export const BANK_CHECK_DAYS = 14;

/** A bank payment failed after it started clearing: the client and the business both get an email (no service or health details). */
export async function emailBankFailed(
  db: Db,
  crypto: FieldCrypto,
  p: { businessId: string; clientEmail: string | null; amountCents: number; what: string; payLink?: string | null },
): Promise<void> {
  const settings = await mailSettings(db, crypto, p.businessId);
  if (!settings) return;
  const b = (await db.query("SELECT name, display_name, contact_phone, phone_contact FROM businesses WHERE id = $1", [p.businessId])).rows[0];
  const business = b.display_name || b.name;
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const html = (lines: string[]) => `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:560px">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}</div>`;
  if (p.clientEmail) {
    const lines = [
      `Your bank payment of ${formatCents(p.amountCents)} to ${business} for ${p.what} didn't go through. Your bank sent it back, so nothing was taken.`,
      p.payLink ? `Please pay again here, with another account or a card: ${p.payLink}` : `Please pay again, with another account or a card.`,
      ...(b.contact_phone ? [`Questions? ${ReachBy(b.phone_contact, b.contact_phone)}.`] : []),
    ];
    await sendClientMail(settings, p.clientEmail, `Payment didn't go through: ${business}`, lines.join("\n\n"), html(lines)).catch(() => {});
  }
  const notice = [`A client's bank payment of ${formatCents(p.amountCents)} for ${p.what} didn't go through, so it was not recorded. ${p.clientEmail ? "They were emailed to pay again." : "There's no email address for them: please contact them."}`];
  await sendMail(settings, settings.fromAddress, `Bank payment didn't go through (${formatCents(p.amountCents)})`, notice.join("\n\n"), html(notice)).catch(() => {});
}

export { ONLINE_TYPE_LABELS };
