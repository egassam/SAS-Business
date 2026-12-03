import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AGING_BUCKETS, AGING_BUCKET_LABELS, formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { invoices, type Aging } from "../lib/invoices";

/** Unpaid invoices by age: what each client owes, and how late it is. */
export function InvoiceAging() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<Aging | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  const allowed = Boolean(business?.permissions.includes("finance:read") && business.permissions.includes("phi:read"));

  useEffect(() => {
    if (!businessId || !allowed) return;
    invoices
      .aging(businessId)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load unpaid invoices."));
  }, [businessId, allowed]);

  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <p>
        <Link to="/invoices">
          <span aria-hidden="true">‹ </span>Invoices
        </Link>
      </p>
      <PageTitle sub={data ? `Who owes you, and how late it is, as of ${longDate(data.today)}.` : "Who owes you, and how late it is."}>Unpaid by age</PageTitle>
      {!allowed && <Alert kind="info">Only the owner and managers who can see clients and the books can see invoices.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {allowed && !data && !error && <p role="status">Loading…</p>}
      {data && (
        <>
          <dl className="summary-cards">
            <div className="summary-card">
              <dt>Total owed</dt>
              <dd>{formatCents(data.totalCents)}</dd>
            </div>
            {AGING_BUCKETS.map((b) => (
              <div key={b} className={`summary-card${b !== "current" && b !== "d1_30" && data.totals[b] > 0 ? " is-bad" : ""}`}>
                <dt>{AGING_BUCKET_LABELS[b]}</dt>
                <dd>{formatCents(data.totals[b])}</dd>
              </div>
            ))}
          </dl>
          <section className="stack" aria-labelledby="aging-clients">
            <h2 id="aging-clients">By client</h2>
            {data.rows.length === 0 ? (
              <p className="muted">Nobody owes you anything right now.</p>
            ) : (
              <ul className="visit-list">
                {data.rows.map((r) => (
                  <li key={r.clientId}>
                    <Link className="card more-link" to={`/invoices?client=${r.clientId}&show=open`}>
                      <strong>
                        {r.clientName} · {formatCents(r.totalCents)}
                      </strong>
                      <span className="hint">
                        {r.invoiceCount} {r.invoiceCount === 1 ? "invoice" : "invoices"}
                        {r.oldestDaysPastDue > 0 ? ` · oldest ${r.oldestDaysPastDue} ${r.oldestDaysPastDue === 1 ? "day" : "days"} late` : " · not yet due"}
                      </span>
                      <span className="hint">
                        {AGING_BUCKETS.filter((b) => r.buckets[b] > 0)
                          .map((b) => `${AGING_BUCKET_LABELS[b]}: ${formatCents(r.buckets[b])}`)
                          .join(" · ")}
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
