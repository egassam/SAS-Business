import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MAX_CARD_FEE_BPS, cardFeeCents, surchargeBpsOn, surchargeLabel, surchargeNotice, utcToZoned, type Surcharge } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { StripeError, type StripeApi } from "./stripe.js";

/**
 * The credit card surcharge (owner, 2026-12-11): one rate for the whole business, charged from a
 * start date on, on QR checkout, invoice pay links and online gift certificates. Credit cards only
 * (Stripe says which kind of card it is before charging); shown before paying, as its own line.
 */

type Q = { query: Db["query"] };

/** The business's surcharge, today's date for it, and the rate charged today. */
export async function loadSurcharge(q: Q, businessId: string): Promise<Surcharge & { today: string; bpsToday: number; notice: string | null }> {
  const b = (await q.query("SELECT card_fee_bps, surcharge_starts_on::text AS surcharge_starts_on, timezone FROM businesses WHERE id = $1", [businessId])).rows[0];
  const s: Surcharge = { bps: b?.card_fee_bps ?? 0, startsOn: b?.surcharge_starts_on ?? null };
  const today = utcToZoned(Date.now(), b?.timezone ?? "America/Chicago").date;
  return { ...s, today, bpsToday: surchargeBpsOn(s, today), notice: surchargeNotice(s, today) };
}

/** The surcharge for the card behind a Stripe confirmation token (0 for debit, prepaid and unknown cards). */
export async function surchargeForCard(stripe: StripeApi, secret: string, tokenId: string, amountCents: number, bps: number): Promise<number> {
  if (bps <= 0) return 0;
  try {
    return cardFeeCents(amountCents, bps, await stripe.cardFunding(secret, tokenId));
  } catch {
    throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Please try again.");
  }
}

/** Stripe refused the surcharge on this card (its own check): nothing was charged. */
export function surchargeRefused(err: unknown, feeCents: number): HttpError | null {
  if (err instanceof StripeError && feeCents > 0 && err.status === 400 && /surcharg/i.test(err.message)) {
    return new HttpError(402, "surcharge_refused", "The credit card surcharge can't be added for this card, so it wasn't charged. Please try a debit card.");
  }
  return null;
}

/** What a pay page shows once the card is known. */
export const quoteView = (amountCents: number, feeCents: number, bps: number) => ({
  amountCents,
  feeCents,
  totalCents: amountCents + feeCents,
  feeLabel: surchargeLabel(bps),
});

export const SURCHARGE_RATES = [0, 100, 200, 250, 275, 300] as const;

export async function registerSurcharge(app: FastifyInstance, { db }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  app.get<{ Params: { id: string } }>("/api/businesses/:id/surcharge", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    const s = await loadSurcharge(db, m.businessId);
    const b = (await db.query("SELECT name, display_name, stripe_secret_enc IS NOT NULL AS stripe FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return { bps: s.bps, startsOn: s.startsOn, today: s.today, chargingNow: s.bpsToday > 0, notice: s.notice, stripeConnected: b.stripe, business: b.display_name || b.name };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/surcharge", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const b = z
      .object({
        bps: z.number().int().min(0).max(MAX_CARD_FEE_BPS, "The surcharge can be at most 3%."),
        startsOn: z.union([z.null(), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the start date.")]),
      })
      .parse(req.body);
    if (!(SURCHARGE_RATES as readonly number[]).includes(b.bps)) throw new HttpError(400, "invalid_input", "Choose one of the rates.");
    if (b.bps > 0 && !b.startsOn) throw new HttpError(400, "invalid_input", "Enter the date the surcharge starts.");
    if (b.startsOn && Number.isNaN(Date.parse(b.startsOn))) throw new HttpError(400, "invalid_input", "Enter a real date.");
    await db.query("UPDATE businesses SET card_fee_bps = $2, surcharge_starts_on = $3 WHERE id = $1", [m.businessId, b.bps, b.bps > 0 ? b.startsOn : null]);
    await recordAudit(db, { action: "surcharge.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { bps: b.bps, startsOn: b.bps > 0 ? b.startsOn : null } });
    const s = await loadSurcharge(db, m.businessId);
    return { bps: s.bps, startsOn: s.startsOn, chargingNow: s.bpsToday > 0, notice: s.notice };
  });
}
