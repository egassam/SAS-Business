import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { emergency, reasonLabel, type EmergencyUse } from "../lib/emergency";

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
  "business.setup_update": "Getting started checklist changed",
  "audit.view": "Activity log viewed",
  "ai.coach": "AI coach used",
  "emergency_access.find": "Emergency access: client search",
  "emergency_access.start": "Emergency access opened",
  "emergency_access.end": "Emergency access ended",
  "emergency_access.list": "Emergency access uses viewed",
  "emergency_access.review": "Emergency access reviewed",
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
      {business?.permissions.includes("audit:read") && <EmergencyReview businessId={business.id} />}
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

/**
 * Emergency access uses (owners and admins): who opened which client's record, when, why and
 * how much they looked at. Each use is reviewed: it was appropriate, or it needs follow-up.
 */
function EmergencyReview({ businessId }: { businessId: string }) {
  const [uses, setUses] = useState<EmergencyUse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    emergency
      .uses(businessId)
      .then((r) => setUses(r.uses))
      .catch(() => setError("Couldn't load emergency access uses."));
  }, [businessId]);
  useEffect(load, [load]);

  async function review(u: EmergencyUse, outcome: "appropriate" | "follow_up") {
    setError(null);
    setDone(null);
    try {
      await emergency.review(businessId, u.id, outcome);
      setDone(outcome === "appropriate" ? `Marked ${u.person}'s use as appropriate.` : `Marked ${u.person}'s use for follow-up.`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't save the review.");
    }
  }

  const toReview = uses?.filter((u) => !u.review).length ?? 0;
  const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  return (
    <section className="card stack" aria-labelledby="ea-review-title">
      <h2 id="ea-review-title">Emergency access</h2>
      <p className="muted" style={{ margin: 0 }}>
        When a provider opens a client who isn't theirs, it shows here. Look at each one and mark it appropriate, or for follow-up if it wasn't needed.
      </p>
      {done && <Alert kind="success">{done}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!uses && !error && <p role="status">Loading…</p>}
      {uses && uses.length === 0 && <p style={{ margin: 0 }}>No one has used emergency access.</p>}
      {uses && uses.length > 0 && (
        <>
          <p style={{ margin: 0 }}>
            <strong>{toReview === 0 ? "Everything is reviewed." : `${toReview} to review.`}</strong>
          </p>
          <ul className="visit-list">
            {uses.map((u) => (
              <li key={u.id} className="card stack" style={{ gap: "0.4rem" }}>
                <strong>
                  {u.person}
                  {u.isYou ? " (you)" : ""} opened {u.clientId ? <Link to={`/clients/${u.clientId}`}>{u.client}</Link> : u.client}
                </strong>
                <span className="hint">
                  {when(u.startedAt)}
                  {u.open ? `, open until ${when(u.endsAt)}` : `, until ${when(u.endsAt)}`}
                  {u.providers.length > 0 && ` · Client's provider: ${u.providers.join(", ")}`}
                </span>
                <span>Reason: {reasonLabel(u.reason)}</span>
                {u.note && <span>Their words: {u.note}</span>}
                <span>
                  Opened the client's information {u.views} {u.views === 1 ? "time" : "times"}
                </span>
                {u.review ? (
                  <span>
                    {u.review === "appropriate" ? "Reviewed: appropriate" : "Reviewed: needs follow-up"}
                    {u.reviewer && ` (${u.reviewer}, ${when(u.reviewedAt!)})`}
                  </span>
                ) : u.canReview ? (
                  <div className="row">
                    <button type="button" className="btn btn-secondary" onClick={() => review(u, "appropriate")}>
                      Appropriate<span className="visually-hidden">: {u.person}, {when(u.startedAt)}</span>
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => review(u, "follow_up")}>
                      Needs follow-up<span className="visually-hidden">: {u.person}, {when(u.startedAt)}</span>
                    </button>
                  </div>
                ) : (
                  <span className="hint">Another owner or admin reviews your own use.</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
