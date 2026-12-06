import { useEffect, useState } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

interface AuditEvent {
  seq: number;
  occurredAt: string;
  actorUserId: string | null;
  action: string;
  outcome: string;
}

interface CheckStatus {
  checkedAt: string | null;
  ok: boolean | null;
  brokenSince: string | null;
}

const LABELS: Record<string, string> = {
  "audit.check": "Activity log checked",
  "business.create": "Business created",
  "business.modules_update": "Tools changed",
  "audit.view": "Activity log viewed",
  "ai.coach": "AI coach used",
};

/** The audit log: who did what, and when. Required for HIPAA. */
export function Activity() {
  const { business } = useCurrentBusiness();
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    api<{ events: AuditEvent[] }>(`/api/businesses/${business.id}/audit`)
      .then((r) => setEvents(r.events))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the activity log."));
  }, [business]);

  return (
    <div className="stack">
      <PageTitle sub="Every sign-in, change and view of protected information is recorded here and cannot be edited.">Activity log</PageTitle>
      {business && <LogCheck businessId={business.id} />}
      {error && <Alert kind="error">{error}</Alert>}
      {!events && !error && <p role="status">Loading…</p>}
      {events && (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Activity log entries">
          <table>
            <caption className="visually-hidden">Most recent activity first</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">What happened</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.seq}>
                  <td>{new Date(e.occurredAt).toLocaleString()}</td>
                  <td>{LABELS[e.action] ?? e.action}</td>
                  <td>{e.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * The activity log check: the app checks every entry once a day (each links to the one
 * before it, so a change made outside the app shows), and the owner can check now.
 */
function LogCheck({ businessId }: { businessId: string }) {
  const [status, setStatus] = useState<CheckStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    api<CheckStatus>(`/api/businesses/${businessId}/audit/check`)
      .then(setStatus)
      .catch(() => setError("Couldn't load when the activity log was last checked."));
  }, [businessId]);

  async function checkNow() {
    setBusy(true);
    setError(null);
    setChecked(false);
    try {
      setStatus(await api<CheckStatus>(`/api/businesses/${businessId}/audit/check`, { method: "POST" }));
      setChecked(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't check the activity log. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="log-check-title">
      <h2 id="log-check-title">Log check</h2>
      {status?.ok === false ? (
        <Alert kind="error">
          <strong>An entry in this log was changed or removed outside the app</strong> (found {new Date(status.brokenSince ?? status.checkedAt ?? Date.now()).toLocaleString()}). Leave this computer and its backups as they are,
          treat it as a possible security incident, and contact the person who looks after your computer or account. Owners and admins were emailed if email is set up.
        </Alert>
      ) : status?.ok ? (
        <p>
          Every entry checks out. Last checked {new Date(status.checkedAt!).toLocaleString()}.
        </p>
      ) : status ? (
        <p>Not checked yet. The app checks every entry once a day.</p>
      ) : null}
      {checked && status?.ok && <Alert kind="success">Checked just now: every entry checks out.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      <p className="muted">Each entry is linked to the one before it, so any change made outside the app shows up. The app checks the whole log every day and emails owners and admins if something is wrong.</p>
      <div>
        <button type="button" className="btn" onClick={checkNow} disabled={busy}>
          {busy ? "Checking…" : "Check now"}
        </button>
      </div>
    </section>
  );
}
