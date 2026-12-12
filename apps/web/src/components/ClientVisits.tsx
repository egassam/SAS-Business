import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { ApiError } from "../lib/api";
import { longDate, minuteToTime } from "../lib/dates";
import { scheduling, type ClientVisit, type ClientVisits as Data, type StaffMember } from "../lib/scheduling";
import { Alert } from "./Alert";

const STATUS: Record<ClientVisit["status"], string> = {
  booked: "Booked",
  past: "Past",
  checked_out: "Checked out",
  no_show: "No-show",
  late_cancel: "Late cancel",
  cancelled: "Cancelled",
  skipped: "Cancelled or moved",
};

/** Every visit of one client, upcoming then past, each opening on the schedule (owner, 2026-12-12). */
export function ClientVisits({ businessId, clientId, clientName, headingLevel = 2 }: { businessId: string; clientId: string; clientName: string; headingLevel?: 2 | 3 }) {
  const [data, setData] = useState<Data | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showAllPast, setShowAllPast] = useState(false);

  useEffect(() => {
    let current = true;
    setData(null);
    setError(null);
    scheduling
      .clientVisits(businessId, clientId)
      .then((r) => current && setData(r))
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load the visits."));
    scheduling
      .staff(businessId)
      .then((r) => current && setStaff(r.staff))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [businessId, clientId]);

  const staffName = useMemo(() => (id: string) => staff.find((s) => s.id === id)?.name ?? "A staff member", [staff]);
  const H = headingLevel === 2 ? "h3" : "h4";
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading visits…</p>;
  const past = showAllPast ? data.past : data.past.slice(0, 10);

  const list = (items: ClientVisit[], label: string) => (
    <ul className="device-list" aria-label={label}>
      {items.map((v) => {
        const gone = v.status === "cancelled" || v.status === "skipped" || v.status === "late_cancel";
        return (
          <li key={`${v.appointmentId}:${v.date}`} className="stack" style={{ gap: "0.25rem", minWidth: 0, overflowWrap: "anywhere" }}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              {gone ? (
                <strong>
                  {longDate(v.date)}, {minuteToTime(v.startMinute)}
                </strong>
              ) : (
                <Link to={`/schedule?date=${v.date}&view=day&open=${v.appointmentId}`}>
                  <strong>
                    {longDate(v.date)}, {minuteToTime(v.startMinute)}
                  </strong>
                  <span className="visually-hidden"> with {clientName}: open on the schedule</span>
                </Link>
              )}
              {v.status !== "booked" && <span className="badge">{STATUS[v.status]}</span>}
            </div>
            <span className="hint">
              {[v.serviceName ?? "Visit", `${v.durationMinutes} min`, `with ${staffName(v.staffUserId)}`, v.repeats].filter(Boolean).join(" · ")}
            </span>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="stack">
      <H style={{ margin: 0 }}>Upcoming ({data.upcoming.length})</H>
      {data.upcoming.length ? list(data.upcoming, `Upcoming visits for ${clientName}`) : <p className="hint" style={{ margin: 0 }}>Nothing booked.</p>}
      <H style={{ margin: 0 }}>Past ({data.past.length})</H>
      {data.past.length ? list(past, `Past visits for ${clientName}`) : <p className="hint" style={{ margin: 0 }}>No past visits.</p>}
      {data.past.length > 10 && (
        <div>
          <button className="btn btn-secondary" type="button" onClick={() => setShowAllPast(!showAllPast)}>
            {showAllPast ? "Show the 10 most recent" : `Show all ${data.past.length} past visits`}
          </button>
        </div>
      )}
      {data.more && <p className="hint" style={{ margin: 0 }}>Only the nearest 300 visits in each list are shown. Repeating visits are listed up to a year ahead.</p>}
      {!data.more && data.upcoming.some((v) => v.repeats) && <p className="hint" style={{ margin: 0 }}>Repeating visits are listed up to a year ahead.</p>}
    </div>
  );
}
