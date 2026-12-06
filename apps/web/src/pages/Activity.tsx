import { useEffect, useState } from "react";
import { ActivityLogCheck } from "../components/ActivityLogCheck";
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

const LABELS: Record<string, string> = {
  "business.create": "Business created",
  "business.modules_update": "Tools changed",
  "audit.view": "Activity log viewed",
  "ai.coach": "AI coach used",
  "audit.check": "Activity log checked",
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
      {business && <ActivityLogCheck businessId={business.id} />}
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
