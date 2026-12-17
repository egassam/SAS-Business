import { useState } from "react";
import { ApiError } from "../lib/api";
import { rememberBusiness, useCurrentBusiness } from "../lib/business";
import { practice } from "../lib/practice";

/**
 * On every screen of the practice business (owner, 2026-12-17): says nothing here is real or leaves the app, and lets
 * its owners reset it to fresh fake data (with a confirm step).
 */
export function PracticeBanner() {
  const { business } = useCurrentBusiness();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!business || business.plan?.status !== "practice") return null;
  const owner = business.permissions.includes("business:manage");

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      const r = await practice.reset(business!.id);
      rememberBusiness(r.id);
      window.location.assign("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reset it. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="alert alert-info no-print stack" role="region" aria-label="Practice business">
      <p style={{ margin: 0 }}>
        <strong>Practice business:</strong> nothing here is real, and nothing leaves the app (no email, texts, card payments or bank connections).
      </p>
      {owner &&
        (confirming ? (
          <div className="stack">
            <p style={{ margin: 0 }}>Start over? Everything in the practice business is erased and replaced with fresh fake data. Everyone on its team stays.</p>
            <div className="row">
              <button type="button" className="btn btn-danger" onClick={reset} disabled={busy}>
                {busy ? "Starting over…" : "Yes, start over"}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirming(false)} disabled={busy}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={() => setConfirming(true)}>
              Reset to fresh fake data
            </button>
          </div>
        ))}
      {error && (
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
    </div>
  );
}
