import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { GIFT_DESIGNS, formatCents, giftExpiresOn, giftExpiryRule, parseDollars, seasonalGiftDesign, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { GiftCard } from "../components/GiftCard";
import { TextArea } from "../components/TextArea";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { onlineGifts, type BuyResult, type GiftChoice, type GiftShop } from "../lib/online-gifts";
import { loadStripe, type StripeElements, type StripeJs } from "../lib/stripe-js";

// The design for this time of year first, then the ones that suit any time.
const SEASONAL = seasonalGiftDesign(new Date().toLocaleDateString("en-CA"));
const DESIGNS = [...GIFT_DESIGNS.filter((d) => d.id === SEASONAL), ...GIFT_DESIGNS.filter((d) => d.id !== SEASONAL && (d.group === "spa" || d.group === "elegant" || d.group === "everyday"))];
type Pick = { kind: "amount"; cents: number } | { kind: "service"; id: string } | { kind: "other" };
interface Quote {
  tokenId: string;
  amountCents: number;
  feeCents: number;
  totalCents: number;
  feeLabel: string;
}

/** The public page where anyone can buy a gift certificate, paid by card through Stripe. No sign-in. */
export function GiftBuyPage() {
  const { slug = "" } = useParams();
  const [search] = useSearchParams();
  const [shop, setShop] = useState<GiftShop | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [otherText, setOtherText] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [deliver, setDeliver] = useState<"recipient" | "me">("recipient");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [deliverOn, setDeliverOn] = useState("");
  const [fromName, setFromName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [message, setMessage] = useState("");
  const [design, setDesign] = useState<string>("classic");
  const [website, setWebsite] = useState("");
  const [cardReady, setCardReady] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Extract<BuyResult, { status: "paid" }> | null>(null);
  const stripeRef = useRef<{ stripe: StripeJs; elements: StripeElements } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const reviewRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    document.title = "Buy a gift certificate";
    onlineGifts
      .shop(slug)
      .then((r) => {
        if (!current) return;
        setShop(r);
        document.title = `Gift certificates from ${r.name}`;
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Gift certificates aren't available here right now."));
    return () => {
      current = false;
    };
  }, [slug]);

  // Coming back from a bank's check that opened another page: finish the order.
  const returning = search.get("order");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    onlineGifts
      .finish(slug, returning)
      .then((r) => (r.status === "paid" ? setDone(r) : setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Please check your email in a few minutes.")))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the payment."));
  }, [slug, returning]);

  const valueCents = !shop || !pick ? null : pick.kind === "amount" ? pick.cents : pick.kind === "service" ? (shop.services.find((s) => s.id === pick.id)?.priceCents ?? null) : parseDollars(otherText);

  // Stripe's card form, once the page has loaded.
  useEffect(() => {
    if (!shop || !cardRef.current || stripeRef.current) return;
    let current = true;
    loadStripe(shop.publishableKey)
      .then((stripe) => {
        if (!current || !cardRef.current) return;
        const elements = stripe.elements({ mode: "payment", amount: 5000, currency: "usd", paymentMethodCreation: "manual", paymentMethodTypes: ["card"] });
        // Link (Stripe's saved-checkout) is off, so the form asks only for the card, country and ZIP:
        // no buyer email or phone goes to Stripe. (Telling it to never collect email made Stripe refuse
        // every card unless the page passed one in.)
        const card = elements.create("payment", { layout: "tabs", wallets: { link: "never" } });
        card.on("change", (e) => setCardReady(e.complete));
        card.mount(cardRef.current);
        stripeRef.current = { stripe, elements };
      })
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [shop]);

  useEffect(() => {
    if (valueCents && valueCents > 0) stripeRef.current?.elements.update({ amount: valueCents });
    setQuote(null);
  }, [valueCents]);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  useEffect(() => {
    if (quote) reviewRef.current?.focus();
  }, [quote]);

  if (error && !shop) return <main className="booking stack" id="main"><Alert kind="error">{error}</Alert></main>;
  if (!shop) return <main className="booking stack" id="main"><p role="status">Loading…</p></main>;
  const choice: GiftChoice | null = !pick || !valueCents ? null : pick.kind === "service" ? { serviceId: pick.id } : { amountCents: valueCents };
  const hasRange = shop.minCents !== null && shop.maxCents !== null;
  const fee = shop.feeBps ? `${Number((shop.feeBps / 100).toFixed(2))}%` : null;

  function problem(): string | null {
    if (!choice) return pick?.kind === "other" ? `Enter an amount from ${formatCents(shop!.minCents!)} to ${formatCents(shop!.maxCents!)}.` : "Choose an amount.";
    if (pick?.kind === "other" && (valueCents! < shop!.minCents! || valueCents! > shop!.maxCents!)) return `Enter an amount from ${formatCents(shop!.minCents!)} to ${formatCents(shop!.maxCents!)}.`;
    if (!recipientName.trim()) return "Enter who the gift certificate is for.";
    if (deliver === "recipient" && !recipientEmail.trim()) return "Enter their email, or choose to have it emailed to you.";
    if (!fromName.trim()) return "Enter your name.";
    if (!buyerEmail.trim()) return "Enter your email.";
    if (!cardReady) return "Enter your card details.";
    return null;
  }

  async function review(e: FormEvent) {
    e.preventDefault();
    const p = problem();
    if (p) return setError(p);
    const s = stripeRef.current;
    if (!s) return setError("The card form is still loading.");
    setBusy(true);
    setError(null);
    try {
      const submitted = await s.elements.submit();
      if (submitted.error) throw new Error(submitted.error.message ?? "Check your card details.");
      const t = await s.stripe.createConfirmationToken({ elements: s.elements });
      if (!t.confirmationToken) throw new Error(t.error?.message ?? "Check your card details.");
      const q = await onlineGifts.quote(slug, { confirmationTokenId: t.confirmationToken.id, choice: choice! });
      setQuote({ tokenId: t.confirmationToken.id, ...q });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      let r = await onlineGifts.buy(slug, {
        confirmationTokenId: quote.tokenId, choice, recipientName, recipientEmail: deliver === "recipient" ? recipientEmail : "", fromName, buyerEmail, message, design, deliver,
        deliverOn: deliver === "recipient" ? deliverOn : "", expectedTotalCents: quote.totalCents, website,
      });
      if (r.status === "action") {
        // The card's bank asks the buyer to confirm (3-D Secure), in Stripe's window.
        const next = await stripeRef.current!.stripe.handleNextAction({ clientSecret: r.clientSecret });
        if (next.error) throw new Error(next.error.message ?? "Your bank didn't confirm the payment. Your card wasn't charged.");
        r = await onlineGifts.finish(slug, r.orderId);
      }
      if (r.status === "paid") setDone(r);
      else {
        setQuote(null);
        setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Please check your email in a few minutes.");
      }
    } catch (err) {
      setQuote(null);
      setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={shop.palette} />
      <header className="booking-head">
        {shop.logoUrl && <img src={shop.logoUrl} alt="" className="business-logo" />}
        <h1>Gift certificates from {shop.name}</h1>
      </header>

      {done ? (
        <section className="card stack" aria-labelledby="gift-done-title">
          <h2 id="gift-done-title" ref={doneRef} tabIndex={-1}>
            Thank you! Your gift certificate is paid.
          </h2>
          <p>
            {done.deliverOn
              ? `It will be emailed to ${done.deliveredTo} on ${longDate(done.deliverOn)}.`
              : done.deliveredTo === "you"
                ? "It was emailed to you, to print or forward."
                : `It was emailed to ${done.deliveredTo}.`}{" "}
            Your receipt was emailed to you{buyerEmail ? ` at ${buyerEmail}` : ""}.
          </p>
          {shop.phone && <p>Questions? {ReachBy(shop.phoneVia, shop.phone)}.</p>}
        </section>
      ) : (
        <form className="stack" onSubmit={review} noValidate>
          <fieldset className="card stack" disabled={!!quote}>
            <legend className="legend">1. Choose an amount</legend>
            <div className="choice-list">
              {shop.amountsCents.map((c) => (
                <label key={c} className="choice">
                  <input type="radio" name="gift-value" checked={pick?.kind === "amount" && pick.cents === c} onChange={() => setPick({ kind: "amount", cents: c })} />
                  <span>
                    <strong>{formatCents(c)}</strong>
                  </span>
                </label>
              ))}
              {shop.services.map((s) => (
                <label key={s.id} className="choice">
                  <input type="radio" name="gift-value" checked={pick?.kind === "service" && pick.id === s.id} onChange={() => setPick({ kind: "service", id: s.id })} />
                  <span>
                    <strong>{s.name}</strong>
                    <span className="hint">{formatCents(s.priceCents)}</span>
                  </span>
                </label>
              ))}
              {hasRange && (
                <label className="choice">
                  <input type="radio" name="gift-value" checked={pick?.kind === "other"} onChange={() => setPick({ kind: "other" })} />
                  <span>
                    <strong>Another amount</strong>
                    <span className="hint">
                      {formatCents(shop.minCents!)} to {formatCents(shop.maxCents!)}
                    </span>
                  </span>
                </label>
              )}
            </div>
            {pick?.kind === "other" && (
              <Field label="Amount in dollars" inputMode="decimal" autoComplete="off" value={otherText} onChange={(e) => setOtherText(e.target.value)} />
            )}
          </fieldset>

          <fieldset className="card stack" disabled={!!quote}>
            <legend className="legend">2. Who is it for?</legend>
            <Field label="Their name" autoComplete="off" maxLength={80} value={recipientName} onChange={(e) => setRecipientName(e.target.value)} />
            <fieldset className="stack">
              <legend className="legend">How should it arrive?</legend>
              <label className="choice">
                <input type="radio" name="gift-deliver" checked={deliver === "recipient"} onChange={() => setDeliver("recipient")} />
                <span>Email it to them</span>
              </label>
              <label className="choice">
                <input type="radio" name="gift-deliver" checked={deliver === "me"} onChange={() => setDeliver("me")} />
                <span>Email it to me, to print or forward</span>
              </label>
            </fieldset>
            {deliver === "recipient" && (
              <>
                <Field label="Their email" type="email" autoComplete="off" maxLength={254} value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} />
                <Field label="Send it on (optional)" type="date" min={shop.today} hint="Leave empty to send it right away." value={deliverOn} onChange={(e) => setDeliverOn(e.target.value)} />
              </>
            )}
            <TextArea label="Message (optional)" maxLength={300} value={message} onChange={(e) => setMessage(e.target.value)} />
            <fieldset className="stack">
              <legend className="legend">Design</legend>
              <div className="choice-list">
                {DESIGNS.map((d) => (
                  <label key={d.id} className="choice">
                    <input type="radio" name="gift-design" checked={design === d.id} onChange={() => setDesign(d.id)} />
                    <span>
                      <span className="swatch" style={{ background: d.accent }} aria-hidden="true" /> {d.label}: “{d.headline}”
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </fieldset>

          <fieldset className="card stack" disabled={!!quote}>
            <legend className="legend">3. From you</legend>
            <Field label="Your name" autoComplete="name" maxLength={80} value={fromName} onChange={(e) => setFromName(e.target.value)} />
            <Field label="Your email" type="email" autoComplete="email" hint="Your receipt is sent here." maxLength={254} value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} />
            {/* Hidden from people; spam robots fill it in. */}
            <div className="visually-hidden" aria-hidden="true">
              <label>
                Website
                <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
              </label>
            </div>
          </fieldset>

          <section className="card stack gift-preview" aria-labelledby="gift-preview-title">
            <h2 id="gift-preview-title" className="legend">
              How it will look
            </h2>
            <GiftCard
              design={design}
              brandColor={shop.brandColor}
              business={shop.name}
              logoUrl={shop.logoUrl}
              headline={DESIGNS.find((d) => d.id === design)?.headline ?? ""}
              amountCents={valueCents && valueCents > 0 ? valueCents : null}
              goodFor={pick?.kind === "service" ? (shop.services.find((x) => x.id === pick.id)?.name ?? "") : ""}
              recipient={recipientName.trim()}
              from={fromName.trim()}
              message={message.trim()}
              code={null}
              phone={shop.phone || null}
              phoneVia={shop.phoneVia}
              expiresOn={giftExpiresOn(shop.today, shop.expireYears)}
            />
            <p className="hint" style={{ margin: 0 }}>
              It changes as you fill in the form. The code is made when you pay; it's emailed as a PDF to print or keep on a phone.
            </p>
          </section>

          <section className="card stack" aria-labelledby="gift-card-title">
            <h2 id="gift-card-title" className="legend">
              4. Card
            </h2>
            <p className="hint">
              Paid securely through Stripe; your card number never reaches {shop.name}.
              {fee ? ` A ${fee} card fee is added for credit cards (not debit cards). You'll see the total before you pay.` : ""}
              {shop.expireYears ? ` ${giftExpiryRule(shop.expireYears)}` : ""}
            </p>
            <div ref={cardRef} />
          </section>

          {error && <Alert kind="error">{error}</Alert>}

          {quote ? (
            <section className="card stack" aria-labelledby="gift-review-title">
              <h2 id="gift-review-title" ref={reviewRef} tabIndex={-1}>
                Review and pay
              </h2>
              <dl className="totals">
                <div>
                  <dt>Gift certificate for {recipientName}</dt>
                  <dd>{formatCents(quote.amountCents)}</dd>
                </div>
                {quote.feeCents > 0 && (
                  <div>
                    <dt>{quote.feeLabel}</dt>
                    <dd>{formatCents(quote.feeCents)}</dd>
                  </div>
                )}
                <div>
                  <dt>
                    <strong>Total</strong>
                  </dt>
                  <dd>
                    <strong>{formatCents(quote.totalCents)}</strong>
                  </dd>
                </div>
              </dl>
              <button className="btn btn-block" type="button" onClick={pay} disabled={busy}>
                {busy ? "Paying…" : `Pay ${formatCents(quote.totalCents)}`}
              </button>
              <button className="btn btn-secondary btn-block" type="button" onClick={() => setQuote(null)} disabled={busy}>
                Change something
              </button>
            </section>
          ) : (
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Checking…" : "Review"}
            </button>
          )}
        </form>
      )}
      {shop.bookingPath && (
        <p className="hint">
          Want to book a visit? <a href={shop.bookingPath}>Book online</a>.
        </p>
      )}
      <PoweredBy />
    </main>
  );
}
