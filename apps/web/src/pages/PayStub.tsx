import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { payroll, type PayRun } from "../lib/payroll";
import { CheckTable } from "./PayRun";

/** A printable pay stub for one person on one pay run. */
export function PayStub() {
  const { runId = "", personId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [run, setRun] = useState<PayRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    payroll
      .run(business.id, runId)
      .then(setRun)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load this pay stub."));
  }, [business, runId]);

  const line = run?.lines.find((l) => l.personId === personId);
  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <div className="no-print">
        <Link to={`/payroll/runs/${runId}`}>← Pay run</Link>
      </div>
      <PageTitle>{line ? `Pay stub: ${line.name}` : "Pay stub"}</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {!run && !error && <p role="status">Loading…</p>}
      {run && !line && <Alert kind="error">This person isn't on this pay run.</Alert>}
      {run && line && (
        <article className="card stack" aria-label="Pay stub">
          <p style={{ margin: 0 }}>
            <strong>{run.business}</strong>
            <br />
            Paid to {line.name} on {longDate(run.payDate)}
            <br />
            Pay period {shortDate(run.periodStart)} – {shortDate(run.periodEnd)}
            {run.status !== "approved" && <> · {run.status === "draft" ? "Draft" : "Void"}</>}
          </p>
          <CheckTable check={line.check} caption={`${line.name}'s paycheck`} />
          {line.kind === "employee" && (
            <p className="hint" style={{ margin: 0 }}>
              Your employer also paid {formatCents(line.check.employer.totalCents)} in employer taxes for you (Social Security, Medicare and unemployment).
            </p>
          )}
          <div className="no-print">
            <button className="btn" onClick={() => window.print()}>
              Print
            </button>
          </div>
        </article>
      )}
    </div>
  );
}
