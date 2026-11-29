import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatMinute } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DAY_NAMES, minuteToTime, shortDate, timeToMinute, todayIn } from "../lib/dates";
import { scheduling, type StaffMember } from "../lib/scheduling";
import { useSession } from "../lib/session";

interface DayHours {
  works: boolean;
  start: string;
  end: string;
}

interface TimeOff {
  id: string;
  userId: string;
  startDate: string;
  endDate: string;
  label: string;
}

interface Affected {
  appointmentId: string;
  date: string;
  startMinute: number;
  clientName: string;
}

const emptyWeek = (): DayHours[] => DAY_NAMES.map(() => ({ works: false, start: "09:00", end: "17:00" }));

/** Working hours (optional) and time off for each staff member. */
export function Availability() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [userId, setUserId] = useState("");
  const [week, setWeek] = useState<DayHours[]>(emptyWeek());
  const [hoursSet, setHoursSet] = useState(false);
  const [timeOff, setTimeOff] = useState<TimeOff[]>([]);
  const [offStart, setOffStart] = useState("");
  const [offEnd, setOffEnd] = useState("");
  const [offLabel, setOffLabel] = useState("");
  const [affected, setAffected] = useState<Affected[] | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const canManageOthers = business?.permissions.includes("members:manage") ?? false;

  useEffect(() => {
    if (!business) return;
    scheduling.staff(business.id).then((r) => {
      const visible = canManageOthers ? r.staff : r.staff.filter((s) => s.id === me?.user.id);
      setStaff(visible);
      setUserId((cur) => cur || visible.find((s) => s.id === me?.user.id)?.id || visible[0]?.id || "");
    });
  }, [business, canManageOthers, me?.user.id]);

  const load = useCallback(() => {
    if (!business || !userId) return;
    api<{ hours: Array<{ weekday: number; startMinute: number; endMinute: number }> }>(`/api/businesses/${business.id}/staff/${userId}/hours`).then((r) => {
      const next = emptyWeek();
      for (const h of r.hours) next[h.weekday] = { works: true, start: minuteToTime(h.startMinute), end: minuteToTime(h.endMinute === 1440 ? 1439 : h.endMinute) };
      setWeek(next);
      setHoursSet(r.hours.length > 0);
    });
    api<{ timeOff: TimeOff[] }>(`/api/businesses/${business.id}/time-off`).then((r) => setTimeOff(r.timeOff.filter((t) => t.userId === userId)));
  }, [business, userId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const today = todayIn(business.timezone);

  async function saveHours(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const hours = week.flatMap((d, weekday) => (d.works ? [{ weekday, startMinute: timeToMinute(d.start) ?? 0, endMinute: timeToMinute(d.end) ?? 0 }] : []));
    try {
      await api(`/api/businesses/${business!.id}/staff/${userId}/hours`, { method: "PUT", body: { hours } });
      setMessage({ kind: "success", text: hours.length ? "Working hours saved." : "Working hours cleared. This person can be booked any time." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function addTimeOff(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setAffected(null);
    if (!offStart || !offEnd) return setMessage({ kind: "error", text: "Choose the first and last day off." });
    try {
      const res = await api<{ affected: Affected[] }>(`/api/businesses/${business!.id}/time-off`, { body: { userId, startDate: offStart, endDate: offEnd, label: offLabel } });
      setAffected(res.affected);
      setMessage({ kind: "success", text: "Time off added." });
      setOffLabel("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add time off." });
    }
  }

  async function removeTimeOff(id: string) {
    try {
      await api(`/api/businesses/${business!.id}/time-off/${id}`, { method: "DELETE" });
      setMessage({ kind: "success", text: "Time off removed." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove." });
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Bookings outside working hours or during time off are refused, unless someone chooses to book anyway.">Working hours and time off</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {staff.length > 1 && (
        <div className="field">
          <label htmlFor="who">Staff member</label>
          <select id="who" value={userId} onChange={(e) => setUserId(e.target.value)}>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <form className="card stack" onSubmit={saveHours} aria-labelledby="hours-title">
        <h2 id="hours-title">Working hours</h2>
        {!hoursSet && <p className="hint">No hours set yet, so this person can be booked at any time.</p>}
        {week.map((d, i) => (
          <fieldset key={DAY_NAMES[i]} className="hours-day">
            <legend className="visually-hidden">{DAY_NAMES[i]}</legend>
            <label className="choice">
              <input type="checkbox" checked={d.works} onChange={(e) => setWeek(week.map((w, j) => (j === i ? { ...w, works: e.target.checked } : w)))} />
              <span>
                <strong>{DAY_NAMES[i]}</strong>
              </span>
            </label>
            {d.works && (
              <div className="row">
                <Field label={`${DAY_NAMES[i]} start`} type="time" step={300} value={d.start} onChange={(e) => setWeek(week.map((w, j) => (j === i ? { ...w, start: e.target.value } : w)))} />
                <Field label={`${DAY_NAMES[i]} end`} type="time" step={300} value={d.end} onChange={(e) => setWeek(week.map((w, j) => (j === i ? { ...w, end: e.target.value } : w)))} />
              </div>
            )}
          </fieldset>
        ))}
        <button className="btn" type="submit">
          Save working hours
        </button>
      </form>

      <section className="card stack" aria-labelledby="off-title">
        <h2 id="off-title">Time off</h2>
        {timeOff.length === 0 ? (
          <p className="muted">No upcoming time off.</p>
        ) : (
          <ul className="visit-list">
            {timeOff.map((t) => (
              <li key={t.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {shortDate(t.startDate)}
                  {t.endDate !== t.startDate && ` – ${shortDate(t.endDate)}`}
                  {t.label && ` · ${t.label}`}
                </span>
                <button type="button" className="btn btn-secondary" onClick={() => removeTimeOff(t.id)}>
                  Remove<span className="visually-hidden"> time off starting {shortDate(t.startDate)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="stack" onSubmit={addTimeOff} noValidate>
          <Field label="First day off" type="date" min={today} value={offStart} onChange={(e) => { setOffStart(e.target.value); if (!offEnd || offEnd < e.target.value) setOffEnd(e.target.value); }} />
          <Field label="Last day off" type="date" min={offStart || today} value={offEnd} onChange={(e) => setOffEnd(e.target.value)} />
          <Field label="Note (optional)" hint="For example, Vacation. Do not include health details." value={offLabel} maxLength={80} onChange={(e) => setOffLabel(e.target.value)} />
          <button className="btn" type="submit">
            Add time off
          </button>
        </form>
        {affected && (
          <div className="stack" role="status">
            {affected.length === 0 ? (
              <p>No appointments fall during this time off.</p>
            ) : (
              <>
                <p>
                  <strong>{affected.length} appointment{affected.length === 1 ? "" : "s"} fall during this time off.</strong> They were not changed. Move or cancel them on the schedule:
                </p>
                <ul>
                  {affected.map((a) => (
                    <li key={`${a.appointmentId}:${a.date}`}>
                      <Link to={`/schedule?date=${a.date}`}>
                        {shortDate(a.date)} at {formatMinute(a.startMinute)}: {a.clientName}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
