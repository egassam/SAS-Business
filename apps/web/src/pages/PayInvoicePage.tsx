import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { SurchargeReview, type SurchargeQuote } from "../components/SurchargeReview";
import { BrandTheme } from "../components/BrandTheme";
import { PortalReturn } from "../components/PortalReturn";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { invoicePay, type PayInvoice, type PayResult } from "../lib/invoice-pay";
import { loadStripe, type StripeElements, type StripeJs } from "../lib/stripe-js";

/** The page a client opens from an invoice email to pay it by card, through the business's Stripe account. No sign-in. */
export function PayInvoicePage() {
  const { token = "" } = useParams();
  const [search] = useSearchParams();
  const [inv, setInv] = useState<PayInvoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cardReady, setCardReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paid, setPaid] = useState<{ amountCents: number; balanceCents: number } | null>(null);
  /** A bank payment sent and clearing (3-5 business days). */
  const [sent, setSent] = useState<string | null>(null);
  /** With a surcharge: the card's total, shown before Pay. */
  const [quote, setQuote] = useState<(SurchargeQuote & { tokenId: string }) | null>(null);
  const stripeRef = useRef<{ stripe: StripeJs; elements: StripeElements } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    document.title = "Pay an invoice";
    invoicePay
      .load(token)
      .then((r) => {
        if (!current) return;
        setInv(r);
        document.title = `Pay invoice ${r.invoiceNumber}: ${r.business}`;
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "This payment page isn't available right now."));
    return () => {
      current = false;
    };
  }, [token]);

  // Coming back from a bank's check that opened another page: finish the payment.
  const returning = search.get("attempt");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    invoicePay
      .finish(token, returning)
      .then((r) =>
        r.status === "paid"
          ? setPaid({ amountCents: 0, balanceCents: r.balanceCents })
          : r.status === "pending"
            ? setSent(r.message)
            : setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a few minutes."),
      )
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the payment."));
  }, [token, returning]);

  // Stripe's card form, for exactly what is owed.
  useEffect(() => {
    if (!inv?.publishableKey || inv.balanceCents <= 0 || inv.void || (inv.bankPendingCents ?? 0) > 0 || !cardRef.current || stripeRef.current) return;
    let current = true;
    loadStripe(inv.publishableKey)
      .then((stripe) => {
        if (!current || !cardRef.current) return;
        const elements = stripe.elements({ mode: "payment", amount: inv.balanceCents, currency: "usd", paymentMethodCreation: "manual", paymentMethodTypes: inv.methodTypes?.length ? inv.methodTypes : ["card"] });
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
  }, [inv]);

  useEffect(() => {
    if (paid || sent) doneRef.current?.focus();
  }, [paid, sent]);
  const choices = inv?.methodTypes && inv.methodTypes.length > 1;

  /** Card entered: with a surcharge, show the total for this card first; otherwise pay now. */
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!inv) return;
    if (!cardReady) return setError(choices ? "Enter your payment details." : "Enter your card details.");
    const s = stripeRef.current;
    if (!s) return setError("The card form is still loading.");
    setBusy(true);
    setError(null);
    try {
      const submitted = await s.elements.submit();
      if (submitted.error) throw new Error(submitted.error.message ?? "Check your card details.");
      const t = await s.stripe.createConfirmationToken({ elements: s.elements });
      if (!t.confirmationToken) throw new Error(t.error?.message ?? "Check your card details.");
      if (inv.feeBps > 0) {
        const q = await invoicePay.quote(token, t.confirmationToken.id);
        // A bank account, Cash App or a card without a surcharge: nothing more to show, pay now.
        if (q.feeCents > 0) {
          setQuote({ tokenId: t.confirmationToken.id, ...q });
          setBusy(false);
          return;
        }
      }
      await pay(t.confirmationToken.id, inv.balanceCents, inv.balanceCents);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
      setBusy(false);
    }
  }

  async function pay(tokenId: string, amountCents: number, totalCents: number) {
    const s = stripeRef.current!;
    setBusy(true);
    setError(null);
    try {
      let r: PayResult = await invoicePay.pay(token, { confirmationTokenId: tokenId, expectedCents: amountCents, expectedTotalCents: totalCents });
      if (r.status === "action") {
        // The card's bank asks the client to confirm (3-D Secure), in Stripe's window.
        const next = await s.stripe.handleNextAction({ clientSecret: r.clientSecret });
        if (next.error) throw new Error(next.error.message ?? "The payment wasn't confirmed, so nothing was charged.");
        r = await invoicePay.finish(token, r.attemptId);
      }
      if (r.status === "paid") setPaid({ amountCents: totalCents, balanceCents: r.balanceCents });
      else if (r.status === "pending") setSent(r.message);
      else {
        setQuote(null);
        setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Reload this page in a few minutes.");
      }
    } catch (err) {
      setQuote(null);
      setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (error && !inv) return <main className="booking stack" id="main"><Alert kind="error">{error}</Alert></main>;
  if (!inv) return <main className="booking stack" id="main"><p role="status">Loading…</p></main>;

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={inv.palette} />
      <header className="booking-head">
        {inv.logoUrl && <img src={inv.logoUrl} alt="" className="business-logo" />}
        <h1>Pay {inv.business}</h1>
      </header>

      {sent ? (
        <section className="card stack" aria-labelledby="pay-done-title">
          <h2 id="pay-done-title" ref={doneRef} tabIndex={-1}>
            Bank payment pending
          </h2>
          <p>{sent}</p>
          {inv.phone && <p>Questions? {ReachBy(inv.phoneVia, inv.phone)}.</p>}
          <PortalReturn />
        </section>
      ) : paid ? (
        <section className="card stack" aria-labelledby="pay-done-title">
          <h2 id="pay-done-title" ref={doneRef} tabIndex={-1}>
            Thank you! Your payment went through.
          </h2>
          <p>
            {paid.amountCents ? `${formatCents(paid.amountCents)} was paid on invoice ${inv.invoiceNumber}. ` : `Invoice ${inv.invoiceNumber} is updated. `}
            {paid.balanceCents > 0 ? `Still owed: ${formatCents(paid.balanceCents)}.` : "It's paid in full."} A receipt is on its way by email.
          </p>
          {inv.phone && <p>Questions? {ReachBy(inv.phoneVia, inv.phone)}.</p>}
          <PortalReturn />
        </section>
      ) : (
        <>
          <section className="card stack" aria-labelledby="pay-invoice-title">
            <h2 id="pay-invoice-title">Invoice {inv.invoiceNumber}</h2>
            <dl className="totals">
              <div>
                <dt>Due</dt>
                <dd>{longDate(inv.dueDate)}</dd>
              </div>
              <div>
                <dt className="total">Amount owed</dt>
                <dd className="total">{formatCents(inv.balanceCents)}</dd>
              </div>
            </dl>
            {inv.void && <Alert kind="info">This invoice was canceled, so nothing is owed.</Alert>}
            {!inv.void && inv.balanceCents === 0 && <Alert kind="success">This invoice is paid. Thank you!</Alert>}
            {!inv.void && inv.balanceCents > 0 && (inv.bankPendingCents ?? 0) > 0 && (
              <Alert kind="info">
                Bank payment pending: {formatCents(inv.bankPendingCents!)} was sent from a bank account and is clearing (3 to 5 business days). It counts as paid once it clears.
              </Alert>
            )}
            {!inv.void && inv.balanceCents > 0 && inv.cardsOn && inv.surchargeNotice && (
              <p className="hint" style={{ margin: 0 }}>
                {inv.surchargeNotice} You'll see the total before you pay.
              </p>
            )}
            {!inv.void && inv.balanceCents > 0 && !inv.cardsOn && (
              <Alert kind="info">{inv.business} isn't taking card payments online right now.{inv.phone ? ` ${ReachBy(inv.phoneVia, inv.phone)} to pay.` : " Please contact them to pay."}</Alert>
            )}
          </section>

          {!inv.void && inv.balanceCents > 0 && inv.cardsOn && !(inv.bankPendingCents ?? 0) && (
            <form className="card stack" onSubmit={submit} noValidate aria-labelledby="pay-card-title">
              <h2 id="pay-card-title">{choices ? "How to pay" : "Card"}</h2>
              <p className="hint">
                {choices
                  ? `Paid securely through Stripe; your card or account number never reaches ${inv.business}.${inv.methodTypes!.includes("us_bank_account") ? " A bank payment takes 3 to 5 business days to clear. No surcharge on a bank account or Cash App." : " No surcharge on Cash App."}`
                  : `Paid securely through Stripe; your card number never reaches ${inv.business}.`}
              </p>
              <fieldset disabled={!!quote} style={{ border: 0, padding: 0, margin: 0 }}>
                <div ref={cardRef} />
              </fieldset>
              {error && <Alert kind="error">{error}</Alert>}
              {!quote && (
                <button className="btn btn-block" type="submit" disabled={busy}>
                  {busy ? (inv.feeBps > 0 ? "Checking…" : "Paying…") : inv.feeBps > 0 ? "Review" : `Pay ${formatCents(inv.balanceCents)}`}
                </button>
              )}
            </form>
          )}
          {quote && inv && (
            <SurchargeReview
              itemLabel={`Invoice ${inv.invoiceNumber}`}
              quote={quote}
              busy={busy}
              onPay={() => pay(quote.tokenId, quote.amountCents, quote.totalCents)}
              onBack={() => setQuote(null)}
            />
          )}
          {inv.phone && <p className="hint">Questions about this invoice? {ReachBy(inv.phoneVia, inv.phone)}.</p>}
          <PortalReturn />
        </>
      )}
      <PoweredBy />
    </main>
  );
}
