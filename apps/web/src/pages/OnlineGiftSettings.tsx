import { useEffect, useState, type FormEvent } from "react";
import { formatCents, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { onlineGifts, type OnlineGiftSettings as Settings } from "../lib/online-gifts";

const FEES = [0, 100, 200, 250, 275, 300];
const dollars = (c: number) => (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2));

/** Selling gift certificates online, paid by card through the owner's own Stripe account. */
export function OnlineGiftSettings() {
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const [s, setS] = useState<Settings | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  // Stripe keys (never shown again once saved).
  const [pk, setPk] = useState("");
  const [sk, setSk] = useState("");
  const [connecting, setConnecting] = useState(false);
  // What's for sale.
  const [enabled, setEnabled] = useState(false);
  const [amountsText, setAmountsText] = useState("");
  const [anyAmount, setAnyAmount] = useState(false);
  const [minText, setMinText] = useState("25");
  const [maxText, setMaxText] = useState("500");
  const [services, setServices] = useState(true);
  const [feeBps, setFeeBps] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!businessId) return;
    let current = true;
    onlineGifts
      .settings(businessId)
      .then((r) => {
        if (!current) return;
        setS(r);
        setEnabled(r.enabled);
        setAmountsText(r.amountsCents.map(dollars).join(", "));
        setAnyAmount(r.minCents !== null);
        if (r.minCents !== null) setMinText(dollars(r.minCents));
        if (r.maxCents !== null) setMaxText(dollars(r.maxCents));
        setServices(r.services);
        setFeeBps(r.feeBps);
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load."));
    return () => {
      current = false;
    };
  }, [businessId, version]);

  if (!business) return <p role="status">Loading…</p>;
  if (error && !s) return <Alert kind="error">{error}</Alert>;
  if (!s) return <p role="status">Loading…</p>;
  const pageUrl = s.pagePath ? `${window.location.origin}${s.pagePath}` : null;

  async function connect(e: FormEvent) {
    e.preventDefault();
    setConnecting(true);
    setError(null);
    setSaved(null);
    try {
      await onlineGifts.connect(business!.id, { publishableKey: pk.trim(), secretKey: sk.trim() });
      setPk("");
      setSk("");
      setSaved("Stripe is connected.");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't connect Stripe.");
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    setError(null);
    setSaved(null);
    try {
      await onlineGifts.disconnect(business!.id);
      setSaved("Stripe is disconnected. Gift certificates are no longer sold online.");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't disconnect.");
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    const parts = amountsText.split(/[,\s]+/).filter(Boolean);
    const amounts = parts.map(parseDollars);
    if (amounts.some((a) => a === null)) return setError("Write the set amounts as dollars, like 50, 75, 100.");
    const min = anyAmount ? parseDollars(minText) : null;
    const max = anyAmount ? parseDollars(maxText) : null;
    if (anyAmount && (min === null || max === null)) return setError("Enter the lowest and highest amount in dollars.");
    setBusy(true);
    try {
      await onlineGifts.save(business!.id, { enabled, amountsCents: amounts as number[], minCents: min, maxCents: max, services, feeBps });
      setSaved(enabled ? "Saved. Gift certificates are on sale online." : "Saved. Gift certificates are not on sale online.");
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Anyone can buy a gift certificate on your own page and pay by card. It's emailed to them or the person it's for, and shows in your sales and gift certificates.">
        Sell gift certificates online
      </PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {saved && <Alert kind="success">{saved}</Alert>}

      <section className="card stack" aria-labelledby="stripe-title">
        <h2 id="stripe-title">1. Stripe (card payments)</h2>
        {s.stripeConnected ? (
          <>
            <p>
              Connected{s.publishableKey.startsWith("pk_test_") ? " in test mode (no real money moves)" : ""}. Payments go into your Stripe account, and Stripe pays them out to your bank.
            </p>
            <div>
              <button className="btn btn-secondary" type="button" onClick={disconnect}>
                Disconnect Stripe
              </button>
            </div>
          </>
        ) : (
          <form className="stack" onSubmit={connect} noValidate>
            <ol className="stack" style={{ paddingLeft: "1.25rem", margin: 0 }}>
              <li>Open stripe.com and sign up or sign in (Stripe asks for your business and bank details so it can pay you).</li>
              <li>In Stripe, open Developers, then API keys.</li>
              <li>Copy the Publishable key and the Secret key below. Both start with live (or test, to try it first).</li>
            </ol>
            <Field label="Publishable key" autoComplete="off" spellCheck={false} placeholder="pk_live_…" value={pk} onChange={(e) => setPk(e.target.value)} />
            <Field
              label="Secret key"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              hint="Stored encrypted. It is never shown again. Don't send it to anyone."
              placeholder="sk_live_…"
              value={sk}
              onChange={(e) => setSk(e.target.value)}
            />
            <div>
              <button className="btn" type="submit" disabled={connecting || !pk.trim() || !sk.trim()}>
                {connecting ? "Checking with Stripe…" : "Connect Stripe"}
              </button>
            </div>
          </form>
        )}
      </section>

      <form className="card stack" onSubmit={save} noValidate aria-labelledby="sell-title">
        <h2 id="sell-title">2. What's for sale</h2>
        <Field label="Set amounts in dollars" hint="Separate with commas, like 50, 75, 100. Leave empty for none." inputMode="decimal" autoComplete="off" value={amountsText} onChange={(e) => setAmountsText(e.target.value)} />
        <label className="choice">
          <input type="checkbox" checked={anyAmount} onChange={(e) => setAnyAmount(e.target.checked)} />
          <span>Also let buyers type any amount</span>
        </label>
        {anyAmount && (
          <div className="row">
            <Field label="Lowest, in dollars" inputMode="decimal" autoComplete="off" value={minText} onChange={(e) => setMinText(e.target.value)} />
            <Field label="Highest, in dollars" inputMode="decimal" autoComplete="off" value={maxText} onChange={(e) => setMaxText(e.target.value)} />
          </div>
        )}
        <label className="choice">
          <input type="checkbox" checked={services} onChange={(e) => setServices(e.target.checked)} aria-describedby="gift-services-hint" />
          <span>Offer my services (a certificate for the service's price)</span>
        </label>
        <p className="hint" id="gift-services-hint">
          Services you take online bookings for, that have a price.
        </p>
        <div className="field">
          <label htmlFor="card-fee">Card fee paid by the buyer</label>
          <span className="hint" id="card-fee-hint">
            Added for credit cards only, never debit cards, and shown with the total before they pay. It's sent to Stripe as a surcharge, and Stripe won't charge it on a
            card where it isn't allowed. Before you turn it on: give the card networks (or your acquirer) 30 days' notice yourself, since Stripe doesn't do it for
            you, and check your state allows it. Stripe charges you about 2.9% + 30¢ per sale.
          </span>
          <select id="card-fee" aria-describedby="card-fee-hint" value={feeBps} onChange={(e) => setFeeBps(Number(e.target.value))}>
            {FEES.map((f) => (
              <option key={f} value={f}>
                {f === 0 ? "No card fee" : `${Number((f / 100).toFixed(2))}% (${formatCents(Math.round(f))} on $100)`}
              </option>
            ))}
          </select>
        </div>
        <label className="choice">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!s.stripeConnected} aria-describedby={!s.stripeConnected ? "gift-on-hint" : undefined} />
          <span>Sell gift certificates online</span>
        </label>
        {!s.stripeConnected && (
          <p className="hint" id="gift-on-hint">
            Connect Stripe first.
          </p>
        )}
        <div>
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>

      {s.enabled && pageUrl && (
        <section className="card stack" aria-labelledby="gift-page-title">
          <h2 id="gift-page-title">3. Your gift certificate page</h2>
          <p>Share this link on your website, social media and emails. It's also linked from your online booking page.</p>
          <p>
            <a href={s.pagePath!} target="_blank" rel="noreferrer">
              {pageUrl}
            </a>
          </p>
        </section>
      )}
    </div>
  );
}
