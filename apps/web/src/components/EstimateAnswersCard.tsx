import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents, formatEstimateNumber } from "@sas/core";
import { estimates, type EstimateRow } from "../lib/estimates";
import { Alert } from "./Alert";

/** Home: estimates a client answered, until the job is booked, the invoice made, or the note is put away (owner, 2026-12-24). */
export function EstimateAnswersCard({ businessId }: { businessId: string }) {
  const [rows, setRows] = useState<EstimateRow[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    estimates.answered(businessId).then(setRows).catch(() => setRows([]));
  }, [businessId]);
  if (!rows.length) return null;
  const putAway = async (id: string) => {
    setError(false);
    try {
      await estimates.seen(businessId, id);
      setRows((r) => r.filter((x) => x.id !== id));
    } catch {
      setError(true);
    }
  };
  return (
    <section className="card stack" aria-labelledby="estimate-answers-title">
      <h2 id="estimate-answers-title">Estimates answered</h2>
      {error && <Alert kind="error">That didn't save. Try again.</Alert>}
      <ul className="visit-list">
        {rows.map((e) => {
          const name = `${formatEstimateNumber(e.number ?? 0)} · ${e.clientName}`;
          return (
            <li key={e.id} className="stack" style={{ gap: "0.5rem" }}>
              <span>
                <strong>{name}</strong>
                <br />
                {e.status === "approved" ? "Approved" : "Declined"}, {formatCents(e.totalCents)}
                {e.status === "approved" && e.depositCents > 0 ? (e.depositPaid ? `, ${formatCents(e.depositCents)} deposit paid` : ", deposit not paid yet") : ""}
              </span>
              <span className="row">
                <Link className="btn" to={`/estimates/${e.id}`}>
                  {e.status === "approved" ? "Book or invoice it" : "See it"}
                  <span className="visually-hidden">: {name}</span>
                </Link>
                <button className="btn btn-secondary" onClick={() => putAway(e.id)}>
                  Put away<span className="visually-hidden">: {name}</span>
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
