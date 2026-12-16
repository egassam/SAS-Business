import { useEffect, useState } from "react";
import { Link } from "react-router";
import { REPORTS, formatCents, reportPeriods, type ReportDoc } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { accounting } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { BasisSetting } from "../components/BusinessRules";
import { todayIn } from "../lib/dates";

/** Accounting home: this month at a glance, and one button for each report. */
export function Accounting() {
  const { business } = useCurrentBusiness();
  const [month, setMonth] = useState<ReportDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  const canRead = business?.permissions.includes("finance:read") ?? false;
  const today = todayIn(business?.timezone);

  useEffect(() => {
    if (!businessId || !canRead) return;
    const p = reportPeriods(today)[0]!;
    accounting
      .report(businessId, "profit-loss", p.from, p.to)
      .then(setMonth)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load this month's numbers."));
  }, [businessId, canRead, today]);

  if (!business) return <p role="status">Loading…</p>;
  if (!canRead) {
    return (
      <div className="stack">
        <PageTitle>Accounting</PageTitle>
        <Alert kind="info">Only the owner, managers, bookkeepers and accountants can see the books.</Alert>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const canSeeClients = business.permissions.includes("phi:read");
  const monthName = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${today}T00:00:00Z`));

  return (
    <div className="stack">
      <PageTitle sub="See how your business is doing. Every report is one tap.">Accounting</PageTitle>

      <section className="stack" aria-labelledby="glance-title">
        <h2 id="glance-title">{monthName} so far</h2>
        {error && <Alert kind="error">{error}</Alert>}
        {!month && !error && <p role="status">Loading…</p>}
        {month && <SummaryCards doc={month} />}
      </section>

      <div className="row">
        <Link className="btn" to="/accounting/expenses">
          {canWrite ? "Add or see expenses" : "See expenses"}
        </Link>
        {canSeeClients && (
          <Link className="btn btn-secondary" to="/invoices">
            Invoices
          </Link>
        )}
        <Link className="btn btn-secondary" to="/accounting/mileage">
          Mileage log
        </Link>
        <Link className="btn btn-secondary" to="/accounting/books">
          Books
        </Link>
      </div>

      <BasisSetting />
      <section className="stack" aria-labelledby="reports-title">
        <h2 id="reports-title">Reports</h2>
        <ul className="report-grid">
          {REPORTS.filter((r) => r.id !== "top-clients" || canSeeClients).map((r) => (
            <li key={r.id}>
              <Link className="report-tile" to={`/accounting/reports/${r.id}`}>
                <span className="report-icon" aria-hidden="true">
                  {r.icon}
                </span>
                <strong>{r.title}</strong>
                <span className="hint">{r.description}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function SummaryCards({ doc }: { doc: ReportDoc }) {
  return (
    <dl className="summary-cards">
      {doc.summary.map((s) => (
        <div key={s.label} className={`summary-card${s.tone ? ` is-${s.tone}` : ""}`}>
          <dt>{s.label}</dt>
          <dd>
            {s.tone && <span aria-hidden="true">{s.tone === "good" ? "▲ " : "▼ "}</span>}
            {s.count ? s.cents.toLocaleString("en-US") : formatCents(s.cents)}
          </dd>
        </div>
      ))}
    </dl>
  );
}
