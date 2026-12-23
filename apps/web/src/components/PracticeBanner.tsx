import { useState } from "react";
import { useLocation } from "react-router";
import { ApiError } from "../lib/api";
import { rememberBusiness, useCurrentBusiness } from "../lib/business";
import { ViewAsClient } from "./ViewAsClient";
import { practice } from "../lib/practice";

/**
 * Screens where saving is refused in the practice business (ideas list, 2026-12-18): said up front, so nobody fills
 * one in for nothing. Keep in step with BLOCKED_IN_PRACTICE in apps/api/src/practice.ts.
 */
const REFUSED: Array<{ path: RegExp; what: string }> = [
  { path: /^\/email$/, what: "email settings can't be saved and test emails don't go" },
  { path: /^\/online-gifts$/, what: "a Stripe account can't be connected" },
  { path: /^\/marketing\/social/, what: "social accounts can't be connected" },
  { path: /^\/marketing\/automatic$/, what: "test emails don't go" },
  { path: /^\/calendar-sync$/, what: "calendars can't be connected" },
  { path: /^\/memberships\/settings$/, what: "door settings can't be saved" },
  { path: /^\/accounting\/books\/bank$/, what: "a bank can't be connected. You can still import a bank file" },
  { path: /^\/bank-connect$/, what: "a bank can't be connected" },
  { path: /^\/(checkout|quick-sale)$/, what: "cards can't be charged. Record the payment another way to try it out" },
  { path: /^\/plan$/, what: "there's no plan to pay" },
];

/**
 * On every screen of the practice business (owner, 2026-12-17): says nothing here is real or leaves the app, and lets
 * its owners reset it to fresh fake data (with a confirm step).
 */
export function PracticeBanner() {
  const { business } = useCurrentBusiness();
  const { pathname } = useLocation();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  if (!business || business.plan?.status !== "practice") return null;
  const refused = REFUSED.find((r) => r.path.test(pathname.replace(/\/+$/, "") || "/"));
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

  async function training() {
    setBusy(true);
    setError(null);
    setAdded(null);
    try {
      const r = await practice.training(business!.id);
      setAdded(
        r.missed.length ? `Some of it couldn't be added: ${r.missed.join(", ")}.` : r.appointments ? "Training appointments added. Open the Schedule to see them." : "The training appointments are already there.",
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not add them. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alert alert-info no-print stack" role="region" aria-label="Practice business">
      <p style={{ margin: 0 }}>
        <strong>Practice business:</strong> nothing here is real, and nothing leaves the app (no email, texts, card payments or bank connections).
      </p>
      {refused && (
        <p style={{ margin: 0 }}>
          <strong>On this screen:</strong> {refused.what}.
        </p>
      )}
      {business.permissions.includes("phi:read") && <ViewAsClient businessId={business.id} />}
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
            <button type="button" className="btn btn-secondary" onClick={training} disabled={busy}>
              Add sample training appointments
            </button>
          </div>
        ))}
      <p role="status" style={{ margin: 0 }}>{added}</p>
      {error && (
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
    </div>
  );
}
