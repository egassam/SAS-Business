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
  last_payment_error?: { message?: string; code?: string } | null;
  /** The card used (with setup_future_usage, the one saved for later charges). */
  payment_method?: string | null;
}

/** A SetupIntent: saves a card for later charges without charging it now. */
export interface StripeSetupIntent {
  id: string;
  status: string; // succeeded, requires_action, requires_payment_method, processing, canceled
  client_secret: string | null;
  payment_method?: string | null;
  last_setup_error?: { message?: string } | null;
}

/** What the app keeps about a saved card: its brand, last 4 digits and kind (credit, debit, prepaid). */
export interface StripeCard {
  brand: string;
  last4: string;
  funding: string;
  /** card, us_bank_account or cashapp (owner, 2026-12-22). For a bank account, brand is the bank's name. */
  type: string;
}

/** Stripe's payment method types the app sends (cards, a bank account, Cash App Pay). */
const typesForm = (types: readonly string[] | undefined) => Object.fromEntries((types?.length ? types : ["card"]).map((t, i) => [`payment_method_types[${i}]`, t]));

export interface StripeApi {
  /** Checks a secret key works (a harmless read). */
  checkKey(secret: string): Promise<void>;
  /** The card's type, from the token Stripe's form made: credit, debit, prepaid or unknown (or "unknown" for a bank account or Cash App). */
  cardFunding(secret: string, confirmationTokenId: string): Promise<string>;
  /** What the client chose in Stripe's form: card, us_bank_account or cashapp, and a card's kind. */
  tokenPreview(secret: string, confirmationTokenId: string): Promise<{ type: string; funding: string }>;
  /** Charges the card now. Same idempotency key, same answer (a double click never charges twice). */
  /**
   * surchargeCents: the card fee inside amountCents, flagged to Stripe as a surcharge (credit cards only,
   * at most what Stripe allows; Stripe refuses the charge otherwise). Uses Stripe's surcharge API version.
   */
  charge(
    secret: string,
    p: { amountCents: number; confirmationTokenId: string; returnUrl: string; orderId: string; idempotencyKey: string; surchargeCents?: number; customerId?: string; saveCard?: boolean; methodTypes?: readonly string[] },
  ): Promise<StripeIntent>;
  /** Charges a saved card with nobody present (memberships). Declines come back as StripeError card_error. */
  chargeSaved(secret: string, p: { amountCents: number; customerId: string; paymentMethodId: string; orderId: string; idempotencyKey: string; surchargeCents?: number; methodType?: string }): Promise<StripeIntent>;
  /** Saves a card for later without charging it (the card form's confirmation token). */
  saveCard(secret: string, p: { customerId: string; confirmationTokenId: string; returnUrl: string; orderId: string; idempotencyKey: string; methodTypes?: readonly string[] }): Promise<StripeSetupIntent>;
  setupIntent(secret: string, id: string): Promise<StripeSetupIntent>;
  /** A Stripe customer to keep a saved card on. Only our id goes to Stripe (no name, email or phone). */
  createCustomer(secret: string, p: { ref: string; idempotencyKey: string }): Promise<{ id: string }>;
  card(secret: string, paymentMethodId: string): Promise<StripeCard>;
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

export function stripeApi(base = "https://api.stripe.com", fetchFn: typeof fetch = fetch, answered?: (ok: boolean) => void): StripeApi {
  async function call<T>(secret: string, method: "GET" | "POST", path: string, form?: Record<string, string>, idempotencyKey?: string, version = STRIPE_VERSION): Promise<T> {
    // No answer at all, or an error on Stripe's side, counts against Stripe; a refused card or key doesn't.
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
    }).catch((err: unknown) => {
      answered?.(false);
      throw err;
    });
    answered?.(res.status < 500);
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
    async tokenPreview(secret, id) {
      const t = await call<{ payment_method_preview?: { type?: string; card?: { funding?: string } } }>(secret, "GET", `/v1/confirmation_tokens/${encodeURIComponent(id)}`);
      return { type: t.payment_method_preview?.type ?? "card", funding: t.payment_method_preview?.card?.funding ?? "unknown" };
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
          ...typesForm(p.methodTypes),
          return_url: p.returnUrl,
          "metadata[order]": p.orderId,
          ...(p.customerId ? { customer: p.customerId } : {}),
          ...(p.saveCard ? { setup_future_usage: "off_session" } : {}),
          // Stripe's surcharge fields: the total above includes the fee, and Stripe checks the fee is allowed.
          ...(p.surchargeCents ? { "amount_details[surcharge][amount]": String(p.surchargeCents), "amount_details[surcharge][enforce_validation]": "enabled" } : {}),
        },
        p.idempotencyKey,
        p.surchargeCents ? STRIPE_SURCHARGE_VERSION : STRIPE_VERSION,
      );
    },
    async chargeSaved(secret, p) {
      return call<StripeIntent>(
        secret,
        "POST",
        "/v1/payment_intents",
        {
          amount: String(p.amountCents),
          currency: "usd",
          confirm: "true",
          off_session: "true",
          customer: p.customerId,
          payment_method: p.paymentMethodId,
          ...typesForm([p.methodType ?? "card"]),
          "metadata[order]": p.orderId,
          ...(p.surchargeCents ? { "amount_details[surcharge][amount]": String(p.surchargeCents), "amount_details[surcharge][enforce_validation]": "enabled" } : {}),
        },
        p.idempotencyKey,
        p.surchargeCents ? STRIPE_SURCHARGE_VERSION : STRIPE_VERSION,
      );
    },
    async saveCard(secret, p) {
      return call<StripeSetupIntent>(
        secret,
        "POST",
        "/v1/setup_intents",
        { confirm: "true", customer: p.customerId, confirmation_token: p.confirmationTokenId, usage: "off_session", ...typesForm(p.methodTypes), return_url: p.returnUrl, "metadata[order]": p.orderId },
        p.idempotencyKey,
      );
    },
    async setupIntent(secret, id) {
      return call<StripeSetupIntent>(secret, "GET", `/v1/setup_intents/${encodeURIComponent(id)}`);
    },
    async createCustomer(secret, p) {
      return call<{ id: string }>(secret, "POST", "/v1/customers", { "metadata[ref]": p.ref }, p.idempotencyKey);
    },
    async card(secret, id) {
      const pm = await call<{ type?: string; card?: { brand?: string; last4?: string; funding?: string }; us_bank_account?: { bank_name?: string; last4?: string }; cashapp?: { cashtag?: string } }>(
        secret,
        "GET",
        `/v1/payment_methods/${encodeURIComponent(id)}`,
      );
      if (pm.type === "us_bank_account") return { type: "us_bank_account", brand: pm.us_bank_account?.bank_name ?? "Bank account", last4: pm.us_bank_account?.last4 ?? "", funding: "bank" };
      if (pm.type === "cashapp") return { type: "cashapp", brand: "Cash App", last4: "", funding: "cashapp" };
      return { type: "card", brand: pm.card?.brand ?? "card", last4: pm.card?.last4 ?? "", funding: pm.card?.funding ?? "unknown" };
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
