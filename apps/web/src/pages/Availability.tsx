import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatMinute } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { VideoTimes } from "../components/VideoTimes";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DAY_NAMES, minuteToTime, shortDate, timeToMinute, todayIn } from "../lib/dates";
import { scheduling, type StaffMember } from "../lib/scheduling";
import { useSession } from "../lib/session";

interface Period {
  start: string;
  end: string;
}

/** A day's working times: one period, or several with breaks between (for example 9:15 to 11:30, then 2:00 to 6:00). */
interface DayHours {
  works: boolean;
  periods: Period[];
}

const MAX_PERIODS = 4;

/** "Add a break": splits the last period with an hour off in the middle, or adds a period after it when it is short. */
function withBreak(periods: Period[]): Period[] {
  const last = periods[periods.length - 1]!;
  const s0 = timeToMinute(last.start) ?? 540;
  const e0 = timeToMinute(last.end) ?? 1020;
  if (e0 - s0 >= 180) {
    const breakStart = Math.round((s0 + (e0 - s0 - 60) / 2) / 15) * 15;
    return [...periods.slice(0, -1), { start: last.start, end: minuteToTime(breakStart) }, { start: minuteToTime(breakStart + 60), end: last.end }];
  }
  const start = Math.min(e0 + 60, 1380);
  return [...periods, { start: minuteToTime(start), end: minuteToTime(Math.min(start + 180, 1439)) }];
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

const emptyWeek = (): DayHours[] => DAY_NAMES.map(() => ({ works: false, periods: [{ start: "09:00", end: "17:00" }] }));

/** Working hours (optional) and time off for each staff member. */
export function Availability() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [userId, setUserId] = useState("");
  const [week, setWeek] = useState<DayHours[]>(emptyWeek());
  const [hoursSet, setHoursSet] = useState(false);
  /** Whose hours are on screen; until they have loaded, the form waits so a change can't be overwritten. */
  const [loadedFor, setLoadedFor] = useState("");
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

  // Reloads only when the business or person changes (a background refresh must not undo ticks),
  // and a late answer from an earlier load is dropped.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId || !userId) return;
    let current = true;
    api<{ hours: Array<{ weekday: number; startMinute: number; endMinute: number }> }>(`/api/businesses/${businessId}/staff/${userId}/hours`).then((r) => {
      if (!current) return;
      const next = emptyWeek();
      for (const h of r.hours) {
        const period = { start: minuteToTime(h.startMinute), end: minuteToTime(h.endMinute === 1440 ? 1439 : h.endMinute) };
        const day = next[h.weekday]!;
        next[h.weekday] = day.works ? { works: true, periods: [...day.periods, period] } : { works: true, periods: [period] };
      }
      setWeek(next);
      setHoursSet(r.hours.length > 0);
      setLoadedFor(userId);
    });
    api<{ timeOff: TimeOff[] }>(`/api/businesses/${businessId}/time-off`).then((r) => current && setTimeOff(r.timeOff.filter((t) => t.userId === userId)));
    return () => {
      current = false;
    };
  }, [businessId, userId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const today = todayIn(business.timezone);

  async function saveHours(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const hours = week.flatMap((d, weekday) =>
      d.works ? d.periods.map((p) => ({ weekday, startMinute: timeToMinute(p.start) ?? 0, endMinute: timeToMinute(p.end) ?? 0 })).sort((a, b) => a.startMinute - b.startMinute) : [],
    );
    try {
      await api(`/api/businesses/${business!.id}/staff/${userId}/hours`, { method: "PUT", body: { hours } });
      setMessage({ kind: "success", text: hours.length ? "Working hours saved." : "Working hours cleared. This person can be booked any time." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  const setDay = (i: number, day: DayHours) => setWeek(week.map((w, j) => (j === i ? day : w)));
  const setPeriod = (i: number, k: number, change: Partial<Period>) => setDay(i, { ...week[i]!, periods: week[i]!.periods.map((p, n) => (n === k ? { ...p, ...change } : p)) });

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
        <p className="hint">Take a break in the middle of the day? Use Add a break, then set when you stop and when you come back. Remove break joins the times again.</p>
        {loadedFor !== userId ? (
          <p role="status">Loading…</p>
        ) : (
          <>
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
              <div className="stack">
                {d.periods.map((p, k) => {
                  const n = k === 0 ? "" : ` ${k + 1}`;
                  const prev = d.periods[k - 1];
                  return (
                    <div key={k} className="stack">
                      {prev && (
                        <div className="row">
                          <span className="hint">
                            Break{prev.end && p.start && prev.end < p.start ? `: ${formatMinute(timeToMinute(prev.end) ?? 0)} to ${formatMinute(timeToMinute(p.start) ?? 0)}` : ""}
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => setDay(i, { ...d, periods: d.periods.flatMap((x, m) => (m === k ? [] : m === k - 1 ? [{ ...x, end: p.end }] : [x])) })}
                          >
                            Remove break<span className="visually-hidden">{`${d.periods.length > 2 ? ` ${k}` : ""} on ${DAY_NAMES[i]}`}</span>
                          </button>
                        </div>
                      )}
                      <div className="row">
                        <Field label={`${DAY_NAMES[i]} start${n}`} type="time" step={300} value={p.start} onChange={(e) => setPeriod(i, k, { start: e.target.value })} />
                        <Field label={`${DAY_NAMES[i]} end${n}`} type="time" step={300} value={p.end} onChange={(e) => setPeriod(i, k, { end: e.target.value })} />
                      </div>
                    </div>
                  );
                })}
                {d.periods.length < MAX_PERIODS && (
                  <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setDay(i, { ...d, periods: withBreak(d.periods) })}>
                    Add a break<span className="visually-hidden">{` on ${DAY_NAMES[i]}`}</span>
                  </button>
                )}
              </div>
            )}
          </fieldset>
        ))}
        <button className="btn" type="submit">
          Save working hours
        </button>
          </>
        )}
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
      {userId && <VideoTimes businessId={business.id} userId={userId} />}
    </div>
  );
}
