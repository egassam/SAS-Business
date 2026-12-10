import { useCallback, useEffect, useState, type FormEvent } from "react";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { plan, type AdminView } from "../lib/plan";

const STATUS: Record<AdminView["businesses"][number]["status"], string> = {
  none: "Free trial",
  active: "Subscribed",
  past_due: "Payment failed",
  canceled: "Canceled",
  comped: "Never billed",
};

/** For the No SAS Business admin only: its own Stripe account, the prices, and every business's plan. */
export function PlatformAdmin() {
  const [v, setV] = useState<AdminView | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [pk, setPk] = useState("");
  const [sk, setSk] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    plan.admin().then(setV).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError && e.status === 403 ? "Only the No SAS Business admin can open this page." : e instanceof ApiError ? e.message : "Could not load." }));
  }, []);
  useEffect(load, [load]);

  async function connect(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      await plan.connect(pk.trim(), sk.trim());
      setSk("");
      setMessage({ kind: "success", text: "No SAS Business's Stripe account is connected, and the plan's prices are set up in it." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not connect." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Only you can see this page">No SAS Business admin</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {v && (
        <>
          <form className="card stack" onSubmit={connect} noValidate aria-labelledby="platform-stripe">
            <h2 id="platform-stripe">No SAS Business's Stripe account</h2>
            <p className="hint" style={{ margin: 0 }}>
              Subscriptions are paid into No SAS Business's own Stripe account, kept apart from BCS Wellness's. Use the keys from that account (Developers, then API keys).
            </p>
            {v.stripe.connected && (
              <p style={{ margin: 0 }}>
                Connected ({v.stripe.live ? "live keys: real payments" : "test keys: no real money"}), publishable key {v.stripe.publishableKey.slice(0, 12)}…
              </p>
            )}
            <Field label="Publishable key" hint="Starts with pk_live_ or pk_test_" autoComplete="off" value={pk} onChange={(e) => setPk(e.target.value)} />
            <Field label="Secret key" hint="Starts with sk_live_ or sk_test_. Stored encrypted; never shown again." type="password" autoComplete="off" value={sk} onChange={(e) => setSk(e.target.value)} />
            <button className="btn" type="submit" disabled={busy || !pk || !sk}>
              {busy ? "Checking with Stripe…" : v.stripe.connected ? "Replace keys" : "Connect"}
            </button>
          </form>

          <section className="card stack" aria-labelledby="platform-prices">
            <h2 id="platform-prices">Prices</h2>
            <p className="hint" style={{ margin: 0 }}>Each month, for up to {v.prices.baseUsers} users and 1 location:</p>
            <dl className="totals">
              <dt>First year, with a {v.prices.introMonths}-month commitment</dt>
              <dd>{formatCents(v.prices.introBaseCents)}</dd>
              <dt>After the first year, or with no commitment</dt>
              <dd>{formatCents(v.prices.baseCents)}</dd>
            </dl>
            <p className="hint" style={{ margin: 0 }}>Added to either price, each month:</p>
            <dl className="totals">
              <dt>{v.prices.baseUsers + 1} to {v.prices.firstTierMaxUsers} users</dt>
              <dd>+{formatCents(v.prices.userTierCents)}</dd>
              <dt>Each {v.prices.tierUsers} more users after that</dt>
              <dd>+{formatCents(v.prices.userTierCents)}</dd>
              <dt>Each extra location</dt>
              <dd>+{formatCents(v.prices.extraLocationCents)}</dd>
            </dl>
            <dl className="totals">
              <dt>Free trial</dt>
              <dd>{v.prices.trialDays} days</dd>
              <dt>Time to fix a failed card before read-only</dt>
              <dd>{v.prices.graceDays} days</dd>
            </dl>
            <p className="hint" style={{ margin: 0 }}>
              {v.prices.placeholder ? "Placeholders: tell Claude your real prices and they're changed in one place. " : ""}
              A price change applies to new subscriptions. Businesses already subscribed keep their price until they're moved.
            </p>
          </section>

          <section className="stack" aria-labelledby="platform-businesses">
            <h2 id="platform-businesses">Businesses ({v.businesses.length})</h2>
            <ul className="visit-list">
              {v.businesses.map((b) => (
                <li key={b.id} className="card">
                  <p style={{ margin: 0 }}>
                    <strong>{b.name}</strong>
                  </p>
                  <p style={{ margin: "0.25rem 0 0" }}>
                    {STATUS[b.status]}
                    {b.status === "none" && (b.access.readOnly ? ": ended, so it's read-only" : `: ${b.access.daysLeft} ${b.access.daysLeft === 1 ? "day" : "days"} left`)}
                    {b.access.readOnly && b.status !== "none" ? ", so it's read-only" : ""}
                  </p>
                  <p className="hint" style={{ margin: "0.25rem 0 0" }}>
                    {b.users} {b.users === 1 ? "user" : "users"}
                    {b.status === "comped"
                      ? ""
                      : b.status === "none"
                        ? ` · will pay ${formatCents(b.monthlyCents)} a month, or less on the first-year price`
                        : ` · pays ${formatCents(b.monthlyCents)} a month${b.term === "intro" && b.introEndsAt ? ` (first-year price until ${shortDate(b.introEndsAt.slice(0, 10))})` : ""}`}
                    {` · joined ${shortDate(b.createdAt.slice(0, 10))}`}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
