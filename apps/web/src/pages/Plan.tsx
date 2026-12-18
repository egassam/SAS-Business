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
  const [agreed, setAgreed] = useState(false);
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
      const r = to === "checkout" ? await plan.checkout(business!.id, chosen, agreed) : await plan.portal(business!.id);
      window.location.assign(r.url);
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not open Stripe." });
      setBusy(false);
    }
  }

  if (!business) return <p role="status">Loading…</p>;
  const a = p?.access;
  // Plain dates show as they are; saved moments show as the day they fall on here.
  const day = (v: string) => longDate(v.length === 10 ? v : dayIn(v, business?.timezone));
  const onIntro = p?.term === "intro" && !!p.introEndsAt;
  const chosen: PlanTerm = term ?? (p?.introAvailable ? "intro" : "monthly");
  const status = !p
    ? ""
    : p.status === "comped" || p.status === "practice"
      ? "This business is never billed."
      : p.status === "active"
        ? [
            p.periodEnd ? `Subscribed. Paid through ${day(p.periodEnd)}.` : "Subscribed.",
            onIntro ? `First-year price until ${day(p.introEndsAt!)}, then ${formatCents(p.choices.monthly.totalCents)} a month.` : "",
            p.cancelAt ? `Your plan is set to end on ${day(p.cancelAt)}${onIntro ? ", when your 1-year commitment is up. It keeps working, and billing, until then" : ""}.` : "",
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
              <h2 id="plan-price">Your price each month</h2>
              <p className="hint" style={{ margin: 0 }}>
                For {p.users} {p.users === 1 ? "user" : "users"} and {p.locations} {p.locations === 1 ? "location" : "locations"}. It changes when people join or leave your team.
              </p>
              {canSubscribe && (
                <fieldset className="stack">
                  <legend className="legend">How to pay</legend>
                  <div className="choice-list">
                    {p.introAvailable && (
                      <label className="choice">
                        <input type="radio" name="plan-term" checked={chosen === "intro"} onChange={() => setTerm("intro")} />
                        <span>
                          {formatCents(p.choices.intro.totalCents)} a month for the first year, with a 1-year commitment
                          <span className="hint">
                            12 monthly payments, the first on {day(p.introPreview.firstPaymentOn)}. You can't cancel or close the business before {day(p.introPreview.endsOn)}. Then{" "}
                            {formatCents(p.choices.monthly.totalCents)} a month, cancel any time.
                          </span>
                        </span>
                      </label>
                    )}
                    <label className="choice">
                      <input type="radio" name="plan-term" checked={chosen === "monthly"} onChange={() => setTerm("monthly")} />
                      <span>
                        {formatCents(p.choices.monthly.totalCents)} a month, no commitment
                        <span className="hint">Cancel any time; the plan ends at the end of the month you've paid for.</span>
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
                <dt className="total">Each month</dt>
                <dd className="total">{formatCents(shown!.totalCents)}</dd>
              </dl>
              {p.salesTax && <p style={{ margin: 0 }}>Plus sales tax where your state requires it, shown on each bill.</p>}
              {p.taxAddressNeeded && (
                <Alert kind="info">Stripe needs your business's billing address to work out sales tax. Add it in Manage billing below.</Alert>
              )}
              <p className="hint" style={{ margin: 0 }}>
                {planPriceText(p.prices)}
                {p.prices.placeholder ? " These prices aren't final yet." : ""}
              </p>
              {canSubscribe && p.ready && chosen === "intro" && (
                <label className="choice">
                  <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                  <span>
                    I agree to a 1-year commitment: 12 monthly payments of {formatCents(p.choices.intro.totalCents)} (more if my team grows), the first on {day(p.introPreview.firstPaymentOn)}. I can't cancel the plan or
                    close the business before {day(p.introPreview.endsOn)}; if I ask to cancel sooner, billing continues until then. No refunds for partial months.
                  </span>
                </label>
              )}
              {canSubscribe && (
                <p className="hint" style={{ margin: 0 }}>
                  Read the <Link to="/terms">subscription terms</Link>. Questions: <a href={`mailto:${p.contact}`}>{p.contact}</a>
                </p>
              )}
              {canSubscribe &&
                (p.ready ? (
                  <button className="btn" onClick={() => go("checkout")} disabled={busy || (chosen === "intro" && !agreed)}>
                    {busy ? "Opening Stripe…" : p.status === "none" && !a?.readOnly ? "Subscribe (your free days stay free)" : "Subscribe"}
                  </button>
                ) : (
                  <p className="hint" style={{ margin: 0 }}>Subscribing opens soon.</p>
                ))}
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
