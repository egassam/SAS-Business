import { useEffect, useRef, useState } from "react";
import { loadStripe, type StripeElements, type StripeJs } from "./stripe-js";

/**
 * Stripe's card form for saving a card for later charges (memberships): with an amount, the first
 * payment is charged and the card kept; with none, the card is only saved. Card numbers go to Stripe only.
 */
export function useStripeCard(publishableKey: string | null | undefined, amountCents: number | null, save = true, methodTypes?: string[] | null) {
  const ref = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<{ stripe: StripeJs; elements: StripeElements } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mode = amountCents && amountCents > 0 ? "payment" : "setup";
  /** Cards, plus a bank account and Cash App Pay where the business takes them (owner, 2026-12-22). */
  const types = methodTypes?.length ? methodTypes : ["card"];
  const typesKey = types.join(",");

  useEffect(() => {
    if (!publishableKey || !ref.current) return;
    let current = true;
    const target = ref.current;
    loadStripe(publishableKey)
      .then((stripe) => {
        if (!current) return;
        const elements = stripe.elements(
          mode === "payment"
            ? { mode: "payment", amount: amountCents, currency: "usd", ...(save ? { setupFutureUsage: "off_session" as const } : {}), paymentMethodCreation: "manual", paymentMethodTypes: types }
            : { mode: "setup", currency: "usd", setupFutureUsage: "off_session", paymentMethodCreation: "manual", paymentMethodTypes: types },
        );
        // Link (Stripe's saved checkout) is off, so the form asks only for the card, country and ZIP.
        const card = elements.create("payment", { layout: "tabs", wallets: { link: "never" } });
        card.on("change", (e) => setReady(e.complete));
        card.mount(target);
        stripeRef.current = { stripe, elements };
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
      stripeRef.current = null;
      target.replaceChildren();
    };
    // The form is made again only when paying turns into saving (or back).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishableKey, mode, typesKey]);

  useEffect(() => {
    if (mode === "payment" && amountCents && amountCents > 0) stripeRef.current?.elements.update({ amount: amountCents });
  }, [amountCents, mode]);

  /** The confirmation token for the card typed in (what our server charges or saves). */
  async function token(): Promise<string> {
    const s = stripeRef.current;
    if (!s) throw new Error("The card form is still loading.");
    const submitted = await s.elements.submit();
    if (submitted.error) throw new Error(submitted.error.message ?? "Check your card details.");
    const t = await s.stripe.createConfirmationToken({ elements: s.elements });
    if (!t.confirmationToken) throw new Error(t.error?.message ?? "Check your card details.");
    return t.confirmationToken.id;
  }

  /** The card's bank asks to confirm (3-D Secure), in Stripe's window. */
  async function confirm(clientSecret: string): Promise<void> {
    const s = stripeRef.current;
    if (!s) throw new Error("The card form is still loading.");
    const next = await s.stripe.handleNextAction({ clientSecret });
    if (next.error) throw new Error(next.error.message ?? "The payment wasn't confirmed, so nothing was charged.");
  }

  return { ref, ready, error, token, confirm };
}
