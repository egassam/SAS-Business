import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { SURCHARGE_RATES, surcharge, thirtyDaysFrom, type SurchargeSettings as Settings } from "../lib/surcharge";

const pct = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/**
 * The credit card surcharge (owner, 2026-12-11): one rate for QR checkout, invoice pay links and
 * gift certificates sold online, from a start date, with the notices customers see and a sign to print.
 */
export function SurchargeSettings() {
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const owner = (business?.permissions ?? []).includes("business:manage");
  const [s, setS] = useState<Settings | null>(null);
  const [bps, setBps] = useState(0);
  const [startsOn, setStartsOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!businessId) return;
    let current = true;
    surcharge
      .load(businessId)
      .then((r) => {
        if (!current) return;
        setS(r);
        setBps(r.bps);
        setStartsOn(r.startsOn ?? thirtyDaysFrom(r.today));
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load."));
    return () => {
      current = false;
    };
  }, [businessId]);

  if (!business || (!s && !error)) return <p role="status">Loading…</p>;
  if (!s) return <Alert kind="error">{error}</Alert>;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    if (bps > 0 && !startsOn) return setError("Enter the date the surcharge starts.");
    setBusy(true);
    try {
      const r = await surcharge.save(business!.id, { bps, startsOn: bps > 0 ? startsOn : null });
      setS({ ...s!, ...r });
      setSaved(r.bps === 0 ? "Saved. No surcharge is added." : r.chargingNow ? "Saved. The surcharge is added from today." : `Saved. The surcharge starts ${longDate(r.startsOn!)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle>Credit card surcharge</PageTitle>
      <p>
        Add up to 3% to payments made with a credit card. It's added to card payments by QR code at checkout, invoices paid by card online, and gift certificates sold
        online. Debit cards, prepaid cards, cash and other payments never get it. Customers see it as its own line before they pay, and on the receipt.
      </p>

      <section className="card stack" aria-labelledby="surcharge-now-title">
        <h2 id="surcharge-now-title">Right now</h2>
        <p style={{ margin: 0 }} role="status">
          {s.bps === 0
            ? "No surcharge is added."
            : s.chargingNow
              ? `A ${pct(s.bps)} surcharge is added to credit card payments.`
              : `A ${pct(s.bps)} surcharge starts ${longDate(s.startsOn!)}. Until then, customers see the notice but aren't charged it.`}
        </p>
        {!s.stripeConnected && (
          <p className="hint" style={{ margin: 0 }}>
            Card payments go through Stripe. <Link to="/online-gifts">Connect Stripe</Link> to take cards.
          </p>
        )}
      </section>

      {owner && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="surcharge-set-title">
          <h2 id="surcharge-set-title">Rate and start date</h2>
          <div className="field">
            <label htmlFor="surcharge-rate">Surcharge on credit cards</label>
            <select id="surcharge-rate" value={bps} onChange={(e) => setBps(Number(e.target.value))}>
              {SURCHARGE_RATES.map((r) => (
                <option key={r} value={r}>
                  {r === 0 ? "No surcharge" : `${pct(r)} (${formatCents(r)} on $100)`}
                </option>
              ))}
            </select>
          </div>
          {bps > 0 && (
            <Field
              label="Starts on"
              type="date"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
              hint="Visa and Mastercard need 30 days' notice before you start (tell Stripe; it records the notice). The notices below show from today, with this date."
            />
          )}
          {bps > 0 && startsOn && startsOn < s.today && <p className="hint" style={{ margin: 0 }}>That date has passed: the surcharge is added from today.</p>}
          {error && <Alert kind="error">{error}</Alert>}
          {saved && <Alert kind="success">{saved}</Alert>}
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </form>
      )}

      <section className="card stack" aria-labelledby="surcharge-notice-title">
        <h2 id="surcharge-notice-title">What customers are told</h2>
        {s.notice ? (
          <>
            <p style={{ margin: 0 }}>
              <strong>{s.notice}</strong>
            </p>
            <p className="hint" style={{ margin: 0 }}>
              Shown on your online booking page, in booking confirmation emails, in invoice emails with a card link, and on the card pay pages before Pay.
            </p>
            <div>
              <Link className="btn btn-secondary" to="/surcharge/sign">
                Print the sign
              </Link>
            </div>
          </>
        ) : (
          <p style={{ margin: 0 }}>Nothing: there is no surcharge.</p>
        )}
      </section>
    </div>
  );
}

/** A sign for the front desk and entrance, saying the same as the notices. */
export function SurchargeSign() {
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!businessId) return;
    surcharge
      .load(businessId)
      .then(setS)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load."));
  }, [businessId]);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!s) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <div className="no-print stack">
        <PageTitle>Surcharge sign</PageTitle>
        <p style={{ margin: 0 }}>Print this for the front desk and the entrance.</p>
        <div className="row">
          <button type="button" className="btn" onClick={() => window.print()} disabled={!s.notice}>
            Print
          </button>
          <Link className="btn btn-secondary" to="/surcharge">
            Back to Credit card surcharge
          </Link>
        </div>
      </div>
      {s.notice ? (
        <section className="surcharge-sign" aria-labelledby="sign-title">
          <p className="sign-business">{s.business}</p>
          <h2 id="sign-title">Credit card surcharge</h2>
          <p className="sign-rule">{s.notice}</p>
        </section>
      ) : (
        <Alert kind="info">There is no surcharge, so there's nothing to print.</Alert>
      )}
    </div>
  );
}
