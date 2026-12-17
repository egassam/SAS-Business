import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatMinute } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { classes, type ClassSession } from "../lib/classes";
import { addDays, longDate } from "../lib/dates";

/**
 * Group classes (owner, 2026-12-11): the week's classes with spots taken and people waiting. Each opens its
 * roster, where staff book people, check them in and mark no-shows. The owner sets up classes and rules.
 */
export function Classes() {
  const { business } = useCurrentBusiness();
  const [from, setFrom] = useState<string | null>(null);
  const [data, setData] = useState<{ today: string; from: string; to: string; sessions: ClassSession[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const owner = business?.permissions.includes("business:manage") ?? false;
  const reports = ["owner", "admin", "manager"].includes(business?.role ?? "");

  useEffect(() => {
    if (!business) return;
    setError(null);
    classes
      .schedule(business.id, from ?? "", 7)
      .then((r) => {
        setData(r);
        if (!from) setFrom(r.from);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load classes."));
  }, [business, from]);

  if (!business) return null;
  const days = data ? Array.from({ length: 7 }, (_, i) => addDays(data.from, i)) : [];

  return (
    <div className="stack">
      <PageTitle>Group classes</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="row">
        {owner && (
          <Link className="btn btn-secondary" to="/classes/setup">
            Classes and rules
          </Link>
        )}
        <Link className="btn btn-secondary" to="/classes/packs">
          Class packs
        </Link>
        {reports && (
          <Link className="btn btn-secondary" to="/member-reports">
            Member reports
          </Link>
        )}
      </div>
      {data && (
        <div className="row" role="group" aria-label="Week">
          <button type="button" className="btn btn-secondary" disabled={data.from <= data.today} onClick={() => setFrom(addDays(data.from, -7))}>
            Earlier week
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setFrom(addDays(data.from, 7))}>
            Next week
          </button>
          {data.from !== data.today && (
            <button type="button" className="btn btn-secondary" onClick={() => setFrom(data.today)}>
              This week
            </button>
          )}
        </div>
      )}
      {!data ? (
        !error && <p role="status">Loading…</p>
      ) : data.sessions.length === 0 ? (
        <p className="muted">{owner ? "No classes this week. Set up a class in Classes and rules." : "No classes this week."}</p>
      ) : (
        days.map((d) => {
          const list = data.sessions.filter((s) => s.date === d);
          if (!list.length) return null;
          return (
            <section key={d} className="stack" aria-labelledby={`cl-${d}`}>
              <h2 id={`cl-${d}`}>{d === data.today ? `Today, ${longDate(d)}` : longDate(d)}</h2>
              <ul className="visit-list" aria-label={`Classes on ${longDate(d)}`}>
                {list.map((s) => (
                  <li key={`${s.classId}-${s.date}`}>
                    <Link className="card more-link" to={`/classes/${s.classId}/${s.date}`}>
                      <strong>
                        {formatMinute(s.startMinute)} {s.name}
                      </strong>
                      <span>
                        {s.instructor}
                        {s.room ? ` · ${s.room}` : ""} · {s.durationMinutes} min
                      </span>
                      <span className={s.cancelled ? "error-text" : "hint"}>
                        {s.cancelled
                          ? "Cancelled"
                          : `${s.booked} of ${s.capacity} booked${s.waiting ? ` · ${s.waiting} waiting` : ""}${s.changed ? " · Changed for this date" : ""}${s.started ? " · Started" : ""}`}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
