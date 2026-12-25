import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { PAYMENT_METHOD_LABELS, formatCents, type PaymentMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { SalesInProgress } from "../components/SalesInProgress";
import { CardsToCharge } from "../components/CardsToCharge";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, longDate, shortDate, todayIn } from "../lib/dates";
import { pos, type SaleRow, type SaleSummary } from "../lib/pos";

type Range = "day" | "week" | "month";

/** Sales for a day (end of day), week or month, with totals by payment method. */
export function Sales() {
  const { business } = useCurrentBusiness();
  const removedTest = (useLocation().state as { removedTest?: number } | null)?.removedTest;
  const today = todayIn(business?.timezone);
  const [day, setDay] = useState(today);
  const [range, setRange] = useState<Range>("day");
  const [data, setData] = useState<{ sales: SaleRow[]; summary: SaleSummary } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stripeConnected, setStripeConnected] = useState(false);
  useEffect(() => {
    if (business?.permissions.includes("sales:write")) pos.settings(business.id).then((st) => setStripeConnected(!!st.stripeConnected)).catch(() => {});
  }, [business]);

  const from = range === "day" ? day : range === "week" ? addDays(day, -6) : `${day.slice(0, 8)}01`;
  const to = day;

  useEffect(() => {
    if (!business) return;
    pos
      .sales(business.id, from, to)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load sales."));
  }, [business, from, to]);

  if (!business) return <p role="status">Loading…</p>;
  const canSell = business.permissions.includes("sales:write");
  const title = range === "day" ? longDate(day) : range === "week" ? `${shortDate(from)} – ${shortDate(to)}` : `Month to ${shortDate(to)}`;

  return (
    <div className="stack">
      <PageTitle sub={title}>Sales</PageTitle>
      {canSell && <SalesInProgress businessId={business.id} />}
      {canSell && <CardsToCharge businessId={business.id} stripeConnected={stripeConnected} canWriteOff={business.permissions.includes("finance:write")} />}
      {canSell && (
        <div className="row">
          <Link className="btn" to="/quick-sale">
            Quick sale
          </Link>
          <Link className="btn btn-secondary" to="/checkout">
            New sale (detailed)
          </Link>
        </div>
      )}
      {business.permissions.includes("finance:read") && (
        <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/accounting">
          Accounting and reports
        </Link>
      )}
      <div className="row" role="group" aria-label="Choose dates">
        <button className="btn btn-secondary" onClick={() => setDay(addDays(day, -1))}>
          <span aria-hidden="true">‹ </span>Previous day
        </button>
        <button className="btn btn-secondary" onClick={() => setDay(today)}>
          Today
        </button>
        <button className="btn btn-secondary" onClick={() => setDay(addDays(day, 1))} disabled={day >= today}>
          Next day<span aria-hidden="true"> ›</span>
        </button>
      </div>
      <div className="row" role="group" aria-label="Period">
        {(["day", "week", "month"] as Range[]).map((r) => (
          <button key={r} className="btn btn-secondary" aria-pressed={range === r} onClick={() => setRange(r)}>
            {r === "day" ? "Day" : r === "week" ? "Last 7 days" : "Month to date"}
          </button>
        ))}
      </div>
      {removedTest && <Alert kind="success">{`Test purchase removed: receipt #${removedTest} is gone, with its gift certificate.`}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && (
        <>
          <section className="card stack" aria-labelledby="summary-title">
            <h2 id="summary-title">{range === "day" ? "End of day" : "Summary"}</h2>
            <dl className="totals">
              {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[])
                .filter((m) => m !== "package" && m !== "gift" && data.summary.byMethod[m] !== 0)
                .map((m) => (
                  <div key={m} style={{ display: "contents" }}>
                    <dt>{PAYMENT_METHOD_LABELS[m]}</dt>
                    <dd>{formatCents(data.summary.byMethod[m] ?? 0)}</dd>
                  </div>
                ))}
              {data.summary.tipCents > 0 && (
                <>
                  <dt>Tips (included above)</dt>
                  <dd>{formatCents(data.summary.tipCents)}</dd>
                </>
              )}
              {data.summary.taxCents > 0 && (
                <>
                  <dt>Sales tax collected</dt>
                  <dd>{formatCents(data.summary.taxCents)}</dd>
                </>
              )}
              {data.summary.refundedCents > 0 && (
                <>
                  <dt>Refunds</dt>
                  <dd>−{formatCents(data.summary.refundedCents)}</dd>
                </>
              )}
              <dt className="total">Total taken in</dt>
              <dd className="total">{formatCents(data.summary.netCents)}</dd>
            </dl>
            {(data.summary.giftSoldCents > 0 || data.summary.giftUsedCents > 0 || data.summary.giftOutstandingCents > 0) && (
              <dl className="totals">
                <dt>Gift certificates sold (not yet earned)</dt>
                <dd>{formatCents(data.summary.giftSoldCents)}</dd>
                <dt>Gift certificates used (earned)</dt>
                <dd>{formatCents(data.summary.giftUsedCents)}</dd>
                <dt>
                  <Link to="/gift-certificates">Owed on gift certificates now</Link>
                </dt>
                <dd>{formatCents(data.summary.giftOutstandingCents)}</dd>
              </dl>
            )}
            {(data.summary.packagesSoldCents > 0 || data.summary.packageSessionsUsedCents > 0 || data.summary.prepaidOwedCents > 0) && (
              <dl className="totals">
                <dt>Packages sold (prepaid, not yet earned)</dt>
                <dd>{formatCents(data.summary.packagesSoldCents)}</dd>
                <dt>Package sessions used (earned)</dt>
                <dd>{formatCents(data.summary.packageSessionsUsedCents)}</dd>
                <dt>
                  <Link to="/packages">Prepaid balance owed to clients now</Link>
                </dt>
                <dd>{formatCents(data.summary.prepaidOwedCents)}</dd>
              </dl>
            )}
            <p className="muted" style={{ margin: 0 }}>
              {data.summary.count} sale{data.summary.count === 1 ? "" : "s"}. Cash shows what should be in the drawer, after change and refunds.
            </p>
          </section>
          <section className="stack" aria-labelledby="list-title">
            <h2 id="list-title">Sales</h2>
            {data.sales.length === 0 ? (
              <p className="muted">No sales.</p>
            ) : (
              <ul className="visit-list">
                {data.sales.map((s) => (
                  <li key={s.id}>
                    <Link className="card more-link" to={`/sales/${s.id}`}>
                      <strong>
                        #{s.receiptNumber} · {formatCents(s.totalCents)}
                        {s.refundedCents > 0 && ` (refunded ${formatCents(s.refundedCents)})`}
                      </strong>
                      <span className="hint">
                        {[s.clientName, s.methods.map((m) => PAYMENT_METHOD_LABELS[m as PaymentMethod] ?? m).join(" + "), range !== "day" ? shortDate(s.saleDate) : null, s.leftOut ? "In your other books, not in these totals" : null].filter(Boolean).join(" · ")}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
