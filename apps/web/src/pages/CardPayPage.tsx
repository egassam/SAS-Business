import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { cardPay, type CardPay, type CardPayResult } from "../lib/card-pay";
import { loadStripe, type StripeElements, type StripeJs } from "../lib/stripe-js";

/** The page a client opens on their own phone by scanning the QR code at checkout, to pay by card. No sign-in. */
export function CardPayPage() {
  const { token = "" } = useParams();
  const [search] = useSearchParams();
  const [info, setInfo] = useState<CardPay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paid, setPaid] = useState(false);
  const stripeRef = useRef<{ stripe: StripeJs; elements: StripeElements } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    document.title = "Pay by card";
    cardPay
      .load(token)
      .then((r) => {
        if (!current) return;
        setInfo(r);
        document.title = `Pay ${formatCents(r.amountCents)}: ${r.business}`;
        if (r.status === "paid") setPaid(true);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "This payment page isn't available right now."));
    return () => {
      current = false;
    };
  }, [token]);

  // Coming back from a bank's check that opened another page: finish the payment.
  const returning = search.has("payment_intent");
  useEffect(() => {
    if (!returning) return;
    cardPay
      .finish(token)
      .then((r) => (r.status === "paid" ? setPaid(true) : setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a minute.")))
      .catch(() => undefined);
  }, [token, returning]);

  // Stripe's card form, for exactly this amount.
  useEffect(() => {
    if (!info?.publishableKey || info.status !== "open" || !cardRef.current || stripeRef.current) return;
    let current = true;
    loadStripe(info.publishableKey)
      .then((stripe) => {
        if (!current || !cardRef.current) return;
        const elements = stripe.elements({ mode: "payment", amount: info.amountCents, currency: "usd", paymentMethodCreation: "manual", paymentMethodTypes: ["card"] });
        // Link (Stripe's saved checkout) is off: only the card, country and ZIP; no email or phone goes to Stripe.
        const card = elements.create("payment", { layout: "tabs", wallets: { link: "never" } });
        card.on("change", (e) => setCardReady(e.complete));
        card.mount(cardRef.current);
        stripeRef.current = { stripe, elements };
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [info]);

  useEffect(() => {
    if (paid) doneRef.current?.focus();
  }, [paid]);

  async function pay(e: FormEvent) {
    e.preventDefault();
    if (!info) return;
    if (!cardReady) return setError("Enter your card details.");
    const s = stripeRef.current;
    if (!s) return setError("The card form is still loading.");
    setBusy(true);
    setError(null);
    try {
      const submitted = await s.elements.submit();
      if (submitted.error) throw new Error(submitted.error.message ?? "Check your card details.");
      const t = await s.stripe.createConfirmationToken({ elements: s.elements });
      if (!t.confirmationToken) throw new Error(t.error?.message ?? "Check your card details.");
      let r: CardPayResult = await cardPay.pay(token, t.confirmationToken.id);
      if (r.status === "action") {
        // The card's bank asks the client to confirm (3-D Secure), in Stripe's window.
        const next = await s.stripe.handleNextAction({ clientSecret: r.clientSecret });
        if (next.error) throw new Error(next.error.message ?? "Your bank didn't confirm the payment. Your card wasn't charged.");
        r = await cardPay.finish(token);
      }
      if (r.status === "paid") setPaid(true);
      else setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a minute.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (error && !info) return <main className="booking stack" id="main"><Alert kind="error">{error}</Alert></main>;
  if (!info) return <main className="booking stack" id="main"><p role="status">Loading…</p></main>;

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>Pay {info.business}</h1>
      </header>

      {paid ? (
        <section className="card stack" aria-labelledby="card-done-title">
          <h2 id="card-done-title" ref={doneRef} tabIndex={-1}>
            Thank you! Your payment went through.
          </h2>
          <p>{formatCents(info.amountCents)} was paid by card. You can close this page.</p>
        </section>
      ) : (
        <>
          <section className="card stack" aria-labelledby="card-amount-title">
            <h2 id="card-amount-title">Amount</h2>
            <p className="total" style={{ fontSize: "2rem", margin: 0 }}>
              <strong>{formatCents(info.amountCents)}</strong>
            </p>
            {(info.status === "canceled" || info.status === "expired") && <Alert kind="info">This payment code was canceled or is too old. Ask for a new one.</Alert>}
            {info.status === "paying" && <Alert kind="info">A card payment for this is being finished. Wait a moment and reload this page.</Alert>}
          </section>
          {info.status === "open" && info.publishableKey && (
            <form className="card stack" onSubmit={pay} noValidate aria-labelledby="card-form-title">
              <h2 id="card-form-title">Card</h2>
              <p className="hint">Paid securely through Stripe; your card number never reaches {info.business}.</p>
              <div ref={cardRef} />
              {error && <Alert kind="error">{error}</Alert>}
              <button className="btn btn-block" type="submit" disabled={busy}>
                {busy ? "Paying…" : `Pay ${formatCents(info.amountCents)}`}
              </button>
            </form>
          )}
          {error && info.status !== "open" && <Alert kind="error">{error}</Alert>}
          {info.phone && <p className="hint">Questions? {ReachBy(info.phoneVia, info.phone)}.</p>}
        </>
      )}
      <PoweredBy />
    </main>
  );
}
