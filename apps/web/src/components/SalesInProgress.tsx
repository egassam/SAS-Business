import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { ApiError } from "../lib/api";
import { draftLink, saleDrafts, type DraftSummary } from "../lib/sale-drafts";
import { Alert } from "./Alert";

function ago(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/**
 * Sales in progress (owner, 2026-12-20): sales started on Checkout or Quick sale and not finished,
 * for anyone who takes sales to pick up or throw away. Kept 7 days. Shows nothing when there are none.
 */
export function SalesInProgress({ businessId, exceptId }: { businessId: string; exceptId?: string | null }) {
  const [drafts, setDrafts] = useState<DraftSummary[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    saleDrafts
      .list(businessId)
      .then((r) => setDrafts(r.drafts))
      .catch(() => setDrafts([]));
  }, [businessId]);

  const shown = (drafts ?? []).filter((d) => d.id !== exceptId);
  if (!shown.length && !message) return null;
  const label = (d: DraftSummary) => `${d.clientName ?? "No client"}, ${formatCents(d.totalCents)}`;

  async function throwAway(d: DraftSummary) {
    try {
      await saleDrafts.remove(businessId, d.id);
      setDrafts((ds) => (ds ?? []).filter((x) => x.id !== d.id));
      setMessage({ kind: "success", text: `Threw away the sale for ${label(d)}.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not throw it away." });
    } finally {
      setConfirm(null);
    }
  }

  return (
    <section className="card stack" aria-labelledby="sales-in-progress-title">
      <h2 id="sales-in-progress-title" style={{ margin: 0 }}>
        Sales in progress
      </h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {shown.length > 0 && (
        <p className="hint" style={{ margin: 0 }}>
          Started and not finished. Kept for 7 days.
        </p>
      )}
      <ul className="visit-list">
        {shown.map((d) => (
          <li key={d.id} className="stack" style={{ gap: "0.5rem" }}>
            <span>
              <strong>{d.clientName ?? "No client"}</strong> · {formatCents(d.totalCents)}
              <span className="hint" style={{ display: "block" }}>
                {d.screen === "quick_sale" ? "Quick sale" : "Checkout"}, started by {d.startedBy}, changed {ago(d.updatedAt)}
              </span>
            </span>
            {confirm === d.id ? (
              <div className="row" role="group" aria-label={`Throw away the sale for ${label(d)}?`}>
                <span>Throw it away?</span>
                <button type="button" className="btn btn-danger" onClick={() => throwAway(d)}>
                  Yes, throw it away
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
                  Keep it
                </button>
              </div>
            ) : (
              <div className="row">
                <Link className="btn btn-secondary" to={draftLink(d)}>
                  Pick up <span className="visually-hidden">the sale for {label(d)}</span>
                </Link>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(d.id)}>
                  Throw away <span className="visually-hidden">the sale for {label(d)}</span>
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
