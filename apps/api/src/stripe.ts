/**
 * The few Stripe calls the app makes, with the business's own secret key (owner, 2026-12-07:
 * "Set up with stripe"). Card numbers never reach the app: the buyer types them into Stripe's
 * own form, which gives back a confirmation token. Only amounts and our order id are sent.
 */
export interface StripeIntent {
  id: string;
  status: string; // succeeded, requires_action, requires_payment_method, processing, ...
  amount: number;
  client_secret: string | null;
  metadata?: Record<string, string>;
  last_payment_error?: { message?: string } | null;
}

export interface StripeApi {
  /** Checks a secret key works (a harmless read). */
  checkKey(secret: string): Promise<void>;
  /** The card's type, from the token Stripe's form made: credit, debit, prepaid or unknown. */
  cardFunding(secret: string, confirmationTokenId: string): Promise<string>;
  /** Charges the card now. Same idempotency key, same answer (a double click never charges twice). */
  /**
   * surchargeCents: the card fee inside amountCents, flagged to Stripe as a surcharge (credit cards only,
   * at most what Stripe allows; Stripe refuses the charge otherwise). Uses Stripe's surcharge API version.
   */
  charge(secret: string, p: { amountCents: number; confirmationTokenId: string; returnUrl: string; orderId: string; idempotencyKey: string; surchargeCents?: number }): Promise<StripeIntent>;
  intent(secret: string, id: string): Promise<StripeIntent>;
  /** Refunds a payment (in full, or the amount given). Same idempotency key, same refund (never refunded twice). */
  refund(secret: string, p: { paymentIntentId: string; orderId: string; idempotencyKey: string; amountCents?: number }): Promise<{ id: string; status: string }>;
  /** Any other call (No SAS Business's own subscriptions: prices, Checkout, subscriptions, the billing portal). */
  request<T>(secret: string, method: "GET" | "POST", path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<T>;
}

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Stripe's error type: card_error means the buyer's card was refused. */
    readonly type?: string,
    /** Stripe's error code, e.g. charge_already_refunded. */
    readonly code?: string,
  ) {
    super(message);
  }
}

const STRIPE_VERSION = "2025-03-31.basil";
/** Surcharges are only in this (public preview) version (docs.stripe.com/payments/cards/surcharge, checked 2026-12-08). */
export const STRIPE_SURCHARGE_VERSION = "2026-03-25.preview";

export function stripeApi(base = "https://api.stripe.com", fetchFn: typeof fetch = fetch): StripeApi {
  async function call<T>(secret: string, method: "GET" | "POST", path: string, form?: Record<string, string>, idempotencyKey?: string, version = STRIPE_VERSION): Promise<T> {
    const res = await fetchFn(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${secret}`,
        "stripe-version": version,
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; type?: string; code?: string } } & T;
    if (!res.ok) throw new StripeError(body.error?.message ?? `Stripe answered ${res.status}.`, res.status, body.error?.type, body.error?.code);
    return body;
  }
  return {
    async checkKey(secret) {
      await call(secret, "GET", "/v1/payment_intents?limit=1");
    },
    async cardFunding(secret, id) {
      const t = await call<{ payment_method_preview?: { type?: string; card?: { funding?: string } } }>(secret, "GET", `/v1/confirmation_tokens/${encodeURIComponent(id)}`);
      return t.payment_method_preview?.card?.funding ?? "unknown";
    },
    async charge(secret, p) {
      return call<StripeIntent>(
        secret,
        "POST",
        "/v1/payment_intents",
        {
          amount: String(p.amountCents),
          currency: "usd",
          confirm: "true",
          confirmation_token: p.confirmationTokenId,
          "payment_method_types[0]": "card",
          return_url: p.returnUrl,
          "metadata[order]": p.orderId,
          // Stripe's surcharge fields: the total above includes the fee, and Stripe checks the fee is allowed.
          ...(p.surchargeCents ? { "amount_details[surcharge][amount]": String(p.surchargeCents), "amount_details[surcharge][enforce_validation]": "enabled" } : {}),
        },
        p.idempotencyKey,
        p.surchargeCents ? STRIPE_SURCHARGE_VERSION : STRIPE_VERSION,
      );
    },
    async intent(secret, id) {
      return call<StripeIntent>(secret, "GET", `/v1/payment_intents/${encodeURIComponent(id)}`);
    },
    async request<T>(secret: string, method: "GET" | "POST", path: string, form?: Record<string, string>, idempotencyKey?: string) {
      return call<T>(secret, method, path, form, idempotencyKey);
    },
    async refund(secret, p) {
      return call<{ id: string; status: string }>(secret, "POST", "/v1/refunds", { payment_intent: p.paymentIntentId, "metadata[order]": p.orderId, ...(p.amountCents ? { amount: String(p.amountCents) } : {}) }, p.idempotencyKey);
    },
  };
}
