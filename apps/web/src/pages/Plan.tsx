import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { formatCents, planPriceText, type PlanTerm } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, longDate } from "../lib/dates";
import { plan, type PlanInfo } from "../lib/plan";

/** The business's No SAS Business subscription: trial, price, subscribing, and Stripe's billing page. */
export function Plan() {
  const { business, reload } = useCurrentBusiness();
  const [params, setParams] = useSearchParams();
  const [p, setP] = useState<PlanInfo | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [term, setTerm] = useState<PlanTerm | null>(null);
  const [switching, setSwitching] = useState(false);
  const finished = useRef(false);

  const load = useCallback(() => {
    if (!business) return;
    const show = () => plan.get(business.id).then(setP).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load your plan." }));
    // A subscribed business: read it again from Stripe first, so a change made on Stripe's billing page
    // (a cancel, a new card) shows even when Stripe's page was closed without its return link (phones).
    const subscribed = business.plan && ["active", "past_due", "canceled"].includes(business.plan.status);
    if (subscribed) plan.refresh(business.id).catch(() => {}).finally(() => void show());
    else void show();
  }, [business]);

  // Coming back to the app from Stripe's page (closed with its X): read the plan again.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [load]);

  // Back from Stripe: record the new subscription (once), or read the plan again after Stripe's billing page.
  useEffect(() => {
    if (!business || finished.current) return;
    const session = params.get("session");
    const back = params.get("back");
    if (!session && !back) return load();
    finished.current = true;
    const step = session ? plan.finish(business.id, session) : plan.refresh(business.id);
    step
      .then(() => session && setMessage({ kind: "success", text: "You're subscribed. Thank you!" }))
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not check with Stripe." }))
      .finally(() => {
        setParams({}, { replace: true });
        load();
        reload();
      });
  }, [business, params, setParams, load, reload]);

  async function go(to: "checkout" | "portal") {
    setMessage(null);
    setBusy(true);
    try {
      const r = to === "checkout" ? await plan.checkout(business!.id, chosen) : await plan.portal(business!.id);
      window.location.assign(r.url);
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not open Stripe." });
      setBusy(false);
    }
  }

  async function switchTo(to: PlanTerm) {
    setMessage(null);
    setBusy(true);
    try {
      const r = await plan.switchTerm(business!.id, to);
      setP(await plan.get(business!.id));
      setSwitching(false);
      setMessage({
        kind: "success",
        text:
          to === p?.term
            ? "Your plan stays yearly."
            : r.when === "later"
              ? "Your plan changes to month to month when the year you've paid for ends."
              : `Your plan is now paid ${to === "yearly" ? "for the year" : "month to month"}.${r.emailed ? " We emailed you the details." : ""}`,
      });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Couldn't reach Stripe. Reload to see your plan before trying again." });
    } finally {
      setBusy(false);
    }
  }

  if (!business) return <p role="status">Loading…</p>;
  const a = p?.access;
  // Plain dates show as they are; saved moments show as the day they fall on here.
  const day = (v: string) => longDate(v.length === 10 ? v : dayIn(v, business?.timezone));
  const chosen: PlanTerm = term ?? "monthly";
  const yearly = p?.term === "yearly";
  // Subscribed during the free trial, which is still running: nothing has been paid yet.
  const onTrial = !!p && Date.parse(p.trialEndsAt) > Date.now();
  const status = !p
    ? ""
    : p.status === "comped" || p.status === "practice"
      ? "This business is never billed."
      : p.status === "active"
        ? [
            p.periodEnd ? `Subscribed${yearly ? ", paid for the year" : ""}. Paid through ${day(p.periodEnd)}.` : "Subscribed.",
            p.nextTerm === "monthly" && p.periodEnd && !p.cancelAt ? `It changes to month to month on ${day(p.periodEnd)}.` : "",
            p.cancelAt ? `Your plan is set to end on ${day(p.cancelAt)}.` : "",
          ].filter(Boolean).join(" ")
        : p.status === "past_due"
          ? a?.readOnly ? "The last payment didn't go through, so the business is read-only. Update your card to keep going." : `The last payment didn't go through. Update your card within ${a?.daysLeft} ${a?.daysLeft === 1 ? "day" : "days"}, or the business becomes read-only.`
          : p.status === "canceled"
            ? a?.readOnly ? "Your plan was canceled, so the business is read-only. Subscribe again any time." : `Your plan was canceled. It keeps working until ${p.periodEnd ? day(p.periodEnd) : "the end of the month"}.`
            : a?.readOnly
              ? "Your free trial has ended, so the business is read-only. You can still see and download everything. Subscribe to keep adding and changing things."
              : `Free trial: ${a?.daysLeft} ${a?.daysLeft === 1 ? "day" : "days"} left (until ${longDate(dayIn(p.trialEndsAt, business?.timezone))}).`;
  const canSubscribe = p && p.status !== "comped" && (!p.subscribed || p.status === "canceled");
  const shown = p ? (canSubscribe ? p.choices[chosen] : p.price) : null;
  const perYear = canSubscribe ? chosen === "yearly" : yearly;
  const planLabel = shown?.plan === "solo" ? "Solo" : "Team";

  return (
    <div className="stack" style={{ maxWidth: "40rem" }}>
      <PageTitle sub="Your No SAS Business subscription">Your plan</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!p ? (
        !message && <p role="status">Loading…</p>
      ) : (
        <>
          <section className="card stack" aria-labelledby="plan-status">
            <h2 id="plan-status">Where it stands</h2>
            <p style={{ margin: 0 }}>{status}</p>
          </section>

          {p.status !== "comped" && (
            <section className="card stack" aria-labelledby="plan-price">
              <h2 id="plan-price">Your price</h2>
              <p style={{ margin: 0 }}>
                <strong>{planLabel}</strong>: {p.users} {p.users === 1 ? "person" : "people"} and {p.locations} {p.locations === 1 ? "location" : "locations"}.
                {p.freeAccountants > 0 ? ` Your ${p.freeAccountants === 1 ? "accountant joins" : `${p.freeAccountants} accountants join`} free.` : ""}
              </p>
              <p className="hint" style={{ margin: 0 }}>It changes when people join or leave your team: Solo is 1 person, Team is 2 or more.</p>
              {canSubscribe && (
                <fieldset className="stack">
                  <legend className="legend">How to pay</legend>
                  <div className="choice-list">
                    <label className="choice">
                      <input type="radio" name="plan-term" checked={chosen === "monthly"} onChange={() => setTerm("monthly")} />
                      <span>
                        {formatCents(p.choices.monthly.totalCents)} a month
                        <span className="hint">Cancel any time; the plan ends at the end of the month you've paid for.</span>
                      </span>
                    </label>
                    <label className="choice">
                      <input type="radio" name="plan-term" checked={chosen === "yearly"} onChange={() => setTerm("yearly")} />
                      <span>
                        {formatCents(p.choices.yearly.totalCents)} for the year, paid up front: 2 months free
                        <span className="hint">
                          Paid on {day(p.firstPaymentOn)}, then once a year. Cancel any time; it ends at the end of the year you've paid for. People added during the year are charged then.
                        </span>
                      </span>
                    </label>
                  </div>
                </fieldset>
              )}
              <dl className="totals">
                {shown!.lines.map((l) => (
                  <div key={l.kind} style={{ display: "contents" }}>
                    <dt>{l.label}</dt>
                    <dd>{formatCents(l.cents)}</dd>
                  </div>
                ))}
                <dt className="total">{perYear ? "Each year" : "Each month"}</dt>
                <dd className="total">{formatCents(shown!.totalCents)}</dd>
              </dl>
              <p style={{ margin: 0 }}>
                Included: forms, notes, accounting, HR, every other tool and the live bank connection. <Link to="/texting">Texting</Link> is the one add-on. No fees on your clients. Card payments your clients
                make go through Stripe at its usual fee, with nothing added by us.
              </p>
              {p.salesTax && <p style={{ margin: 0 }}>Plus sales tax where your state requires it, shown on each bill.</p>}
              {p.taxAddressNeeded && (
                <Alert kind="info">Stripe needs your business's billing address to work out sales tax. Add it in Manage billing below.</Alert>
              )}
              <p className="hint" style={{ margin: 0 }}>
                {planPriceText(p.prices)}
                {p.prices.placeholder ? " These prices aren't final yet." : ""} <Link to="/fees">Every price and fee</Link>
              </p>
              {canSubscribe && (
                <p className="hint" style={{ margin: 0 }}>
                  Read the <Link to="/terms">subscription terms</Link>. Questions: <a href={`mailto:${p.contact}`}>{p.contact}</a>
                </p>
              )}
              {canSubscribe &&
                (p.ready ? (
                  <button className="btn" onClick={() => go("checkout")} disabled={busy}>
                    {busy ? "Opening Stripe…" : p.status === "none" && !a?.readOnly ? "Subscribe (your free days stay free)" : "Subscribe"}
                  </button>
                ) : (
                  <p className="hint" style={{ margin: 0 }}>Subscribing opens soon.</p>
                ))}
              {p.subscribed && p.status === "active" && !p.cancelAt && (
                p.nextTerm === "monthly" ? (
                  <button className="btn btn-secondary" onClick={() => switchTo("yearly")} disabled={busy}>
                    Stay on the yearly plan
                  </button>
                ) : !switching ? (
                  <button className="btn btn-secondary" onClick={() => setSwitching(true)} disabled={busy}>
                    {yearly ? "Switch to month to month" : "Switch to paying for the year: 2 months free"}
                  </button>
                ) : (
                  <div className="stack" role="group" aria-labelledby="switch-title">
                    <h3 id="switch-title" style={{ margin: 0 }}>
                      {yearly ? "Switch to month to month?" : "Pay for the year?"}
                    </h3>
                    <p style={{ margin: 0 }}>
                      {onTrial
                        ? `Nothing is charged today. ${formatCents(p.choices[yearly ? "monthly" : "yearly"].totalCents)} ${yearly ? "a month" : "for the year"} starts when your free trial ends.`
                        : yearly
                          ? `Your plan stays as it is until ${p.periodEnd ? day(p.periodEnd) : "the end of the year you've paid for"}, then it's ${formatCents(p.choices.monthly.totalCents)} a month. You can change your mind until then.`
                          : `Your card is charged ${formatCents(p.choices.yearly.totalCents)} today, less what's left of the month you've already paid. It renews once a year, and there are no refunds for partial years.`}
                      {p.salesTax ? " Plus sales tax where it applies." : ""}
                    </p>
                    <div className="row">
                      <button className="btn" onClick={() => switchTo(yearly ? "monthly" : "yearly")} disabled={busy}>
                        {busy ? "Switching…" : yearly ? "Yes, switch to month to month" : "Yes, pay for the year"}
                      </button>
                      <button className="btn btn-secondary" onClick={() => setSwitching(false)} disabled={busy}>
                        Keep it as it is
                      </button>
                    </div>
                  </div>
                )
              )}
              {p.subscribed && p.status !== "canceled" && (
                <button className="btn btn-secondary" onClick={() => go("portal")} disabled={busy}>
                  Manage billing: card, invoices, cancel
                </button>
              )}
              <p className="hint" style={{ margin: 0 }}>Payments go through Stripe. Your clients' information is never sent to Stripe.</p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
