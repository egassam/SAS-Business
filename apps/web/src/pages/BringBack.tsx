import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { BackLink } from "../components/BackLink";
import { percent, type RetentionNumbers } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { bookLink, howOften, lateText, retention, type BringBackClient } from "../lib/retention";

/**
 * Customer retention: the clients past their usual time who haven't booked, with one
 * tap to book, call, text or email, and a few numbers on how well clients come back.
 */
export function BringBack() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<{ clients: BringBackClient[]; notSuggested: Array<{ clientId: string; name: string }>; numbers: RetentionNumbers } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    retention
      .list(business.id)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the list."));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("schedule:write")) {
    return (
      <div className="stack">
        <PageTitle>Bring clients back</PageTitle>
        <Alert kind="info">This is for people who book appointments.</Alert>
      </div>
    );
  }

  async function set(c: { clientId: string; name: string }, action: "skip" | "off" | "on") {
    setError(null);
    setDone(null);
    try {
      await retention.set(business!.id, c.clientId, action);
      setDone(action === "skip" ? `${c.name} is skipped for 30 days.` : action === "off" ? `${c.name} won't be suggested.` : `${c.name} can be suggested again.`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That didn't save.");
    }
  }

  const n = data?.numbers;
  return (
    <div className="stack">
      <BackLink fallback="retention" />
      <PageTitle sub="Clients past their usual time who haven't booked. Reach out, book them, or skip.">Bring clients back</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {done && <Alert kind="success">{done}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}

      {n && (
        <section aria-labelledby="retention-numbers-title" className="stack">
          <h2 id="retention-numbers-title">How clients come back</h2>
          <dl className="summary-cards">
            <Stat label="Booked their next visit before leaving" part={n.rebooked} whole={n.visits} of="visits" />
            <Stat label="New clients who came back" part={n.cameBack} whole={n.newClients} of="new clients" />
            <div className="summary-card">
              <dt>Clients seen</dt>
              <dd>{n.activeClients}</dd>
            </div>
          </dl>
          <p className="hint" style={{ margin: 0 }}>
            The last {n.periodDays} days. New clients are those whose first visit was 30 to 120 days ago.
          </p>
        </section>
      )}

      {data && (
        <section aria-labelledby="retention-list-title" className="stack">
          <h2 id="retention-list-title">
            {data.clients.length === 0 ? "Nobody to reach out to" : `${data.clients.length} to reach out to`}
          </h2>
          {data.clients.length === 0 && <p className="muted">Everyone is booked or not due yet.</p>}
          <ul className="visit-list" aria-label="Clients to bring back">
            {data.clients.map((c) => (
              <li key={c.clientId} className="card stack bring-back">
                <div>
                  <Link to={`/clients/${c.clientId}`}>
                    <strong>{c.name}</strong>
                  </Link>
                  <p className="hint" style={{ margin: 0 }}>
                    {c.usualGapDays ? `Usually ${howOften(c.usualGapDays)}` : "Came in once"} · last in {shortDate(c.lastVisit!)}
                  </p>
                  <p style={{ margin: 0 }}>
                    <span className={c.state === "late" ? "badge badge-warn" : "badge"}>{lateText(c.daysLate!)}</span>
                  </p>
                </div>
                <div className="row">
                  <Link className="btn" to={bookLink({ clientId: c.clientId })} aria-label={`Book ${c.name}`}>
                    Book
                  </Link>
                  {c.phone && (
                    <>
                      <a className="btn btn-secondary" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} aria-label={`Call ${c.name}`}>
                        Call
                      </a>
                      <a className="btn btn-secondary" href={`sms:${c.phone.replace(/[^\d+]/g, "")}`} aria-label={`Text ${c.name}`}>
                        Text
                      </a>
                    </>
                  )}
                  {c.email && (
                    <a className="btn btn-secondary" href={`mailto:${c.email}`} aria-label={`Email ${c.name}`}>
                      Email
                    </a>
                  )}
                </div>
                <div className="row">
                  <button className="btn btn-secondary" type="button" onClick={() => set(c, "skip")} aria-label={`Skip for 30 days: ${c.name}`}>
                    Skip for 30 days
                  </button>
                  <button className="btn btn-secondary" type="button" onClick={() => set(c, "off")} aria-label={`Don't suggest ${c.name}`}>
                    Don't suggest
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <p className="hint" style={{ margin: 0 }}>
            Someone not seen in over a year isn't listed here.{" "}
            {business.permissions.includes("marketing:write") && (
              <>
                Send them a <Link to="/marketing/campaigns">"we miss you" email</Link> instead, or let <Link to="/marketing/automatic">automatic emails</Link> reach out for you.
              </>
            )}
          </p>
          {data.notSuggested.length > 0 && (
            <details>
              <summary>Not suggested ({data.notSuggested.length})</summary>
              <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
                {data.notSuggested.map((c) => (
                  <li key={c.clientId} className="row">
                    <span>{c.name}</span>
                    <button className="btn btn-secondary" type="button" onClick={() => set(c, "on")} aria-label={`Suggest again: ${c.name}`}>
                      Suggest again
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}

function Stat({ label, part, whole, of }: { label: string; part: number; whole: number; of: string }) {
  const p = percent(part, whole);
  return (
    <div className="summary-card">
      <dt>{label}</dt>
      <dd>{p === null ? "—" : `${p}%`}</dd>
      <dd className="hint" style={{ fontSize: "0.9rem", fontWeight: 400 }}>
        {whole ? `${part} of ${whole} ${of}` : `No ${of} yet`}
      </dd>
    </div>
  );
}
