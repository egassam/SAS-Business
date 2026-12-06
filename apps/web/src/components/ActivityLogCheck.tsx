import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";

export interface CheckStatus {
  dailyCheck: boolean;
  lastCheck: { checkedAt: string; kind: "daily" | "now"; ok: boolean; firstBadEntry: number | null } | null;
}

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const BROKEN_TEXT = (entry: number | null) =>
  `The activity log check found entries that were changed or are missing${entry ? ` (from entry #${entry})` : ""}. Entries can only be added, so someone or something changed the records directly. Don't delete anything; contact No SAS Business support and your security officer.`;

/**
 * Activity log: when the log was last checked (every chain of entries recomputed),
 * whether everything checked out, and Check now for this business's entries.
 */
export function ActivityLogCheck({ businessId }: { businessId: string }) {
  const [status, setStatus] = useState<CheckStatus | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<CheckStatus>(`/api/businesses/${businessId}/audit/check`)
      .then(setStatus)
      .catch(() => setMessage({ kind: "error", text: "Could not load the last check." }));
  }, [businessId]);
  useEffect(load, [load]);

  async function checkNow() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<CheckStatus>(`/api/businesses/${businessId}/audit/check`, { body: {} });
      setStatus(r);
      setMessage(r.lastCheck?.ok ? { kind: "success", text: "Checked just now: every entry is as it was recorded." } : { kind: "error", text: BROKEN_TEXT(r.lastCheck?.firstBadEntry ?? null) });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The check didn't run. Try again in a minute." });
    } finally {
      setBusy(false);
    }
  }

  const last = status?.lastCheck;
  return (
    <section className="card stack" aria-labelledby="check-title">
      <h2 id="check-title">Activity log check</h2>
      <p className="muted" style={{ margin: 0 }}>
        Each entry is sealed to the one before it, so a changed or removed entry shows up.{" "}
        {status?.dailyCheck ? "The app checks every entry once a day and emails your business's mailbox if anything is wrong." : "The daily check is off on this install; use Check now."}
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!status && !message && <p className="muted">Loading…</p>}
      {status && !message && (
        last ? (
          last.ok ? (
            <p style={{ margin: 0 }}>
              <span className="badge badge-done">Checks out</span> Last checked {when(last.checkedAt)}{last.kind === "daily" ? " (daily check)" : ""}: every entry is as it was recorded.
            </p>
          ) : (
            <Alert kind="error">
              <strong>Checked {when(last.checkedAt)}:</strong> {BROKEN_TEXT(last.firstBadEntry)}
            </Alert>
          )
        ) : (
          <p style={{ margin: 0 }}>Not checked yet.</p>
        )
      )}
      <div>
        <button className="btn btn-secondary" onClick={checkNow} aria-disabled={busy}>
          {busy ? "Checking…" : "Check now"}
        </button>
      </div>
    </section>
  );
}

/** Home screen: a warning for people who can see the activity log, only when the last check found a problem. */
export function ActivityCheckWarning({ businessId }: { businessId: string }) {
  const [status, setStatus] = useState<CheckStatus | null>(null);
  useEffect(() => {
    api<CheckStatus>(`/api/businesses/${businessId}/audit/check`).then(setStatus).catch(() => {});
  }, [businessId]);
  const last = status?.lastCheck;
  if (!last || last.ok) return null;
  return (
    <Alert kind="error">
      <strong>Action needed:</strong> {BROKEN_TEXT(last.firstBadEntry)} <Link to="/activity">See the activity log check</Link>.
    </Alert>
  );
}
