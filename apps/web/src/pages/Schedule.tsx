import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { formatMinute, type Weekday } from "@sas/core";
import { Alert } from "../components/Alert";
import { ConflictAlert } from "../components/ConflictAlert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { DAY_NAMES, addDays, longDate, minuteToTime, shortDate, startOfWeek, timeToMinute, todayIn, weekdayIndex } from "../lib/dates";
import { scheduling, type ConflictInfo, type StaffMember, type Visit } from "../lib/scheduling";

type View = "day" | "week";
type Action = "cancel" | "move" | "stop" | "repeat" | "change" | null;

export function Schedule() {
  const { business } = useCurrentBusiness();
  const [params, setParams] = useSearchParams();
  const today = todayIn(business?.timezone);
  const date = params.get("date") ?? today;
  const view: View = params.get("view") === "week" ? "week" : "day";
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const [timeOff, setTimeOff] = useState<Array<{ id: string; userId: string; startDate: string; endDate: string; label: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(params.get("saved") ? "Appointment booked." : null);
  const [open, setOpen] = useState<string | null>(null);

  const from = view === "week" ? startOfWeek(date) : date;
  const to = view === "week" ? addDays(from, 6) : date;

  const load = useCallback(() => {
    if (!business) return;
    scheduling
      .visits(business.id, from, to)
      .then((r) => {
        setVisits(r.visits);
        setTimeOff(r.timeOff ?? []);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the schedule."));
  }, [business, from, to]);

  useEffect(load, [load]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  useEffect(() => {
    if (business) scheduling.staff(business.id).then((r) => setStaff(r.staff)).catch(() => {});
  }, [business]);

  if (!business) return <p role="status">Loading…</p>;
  const staffName = (id: string) => staff.find((s) => s.id === id)?.name ?? "A staff member";

  const go = (next: Partial<{ date: string; view: View }>) => {
    setNotice(null);
    setOpen(null);
    setParams({ date: next.date ?? date, view: next.view ?? view });
  };
  const step = view === "week" ? 7 : 1;
  const days = view === "week" ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [date];
  const canWrite = business.permissions.includes("schedule:write");

  return (
    <div className="stack">
      <PageTitle sub={view === "week" ? `Week of ${shortDate(from)}` : longDate(date)}>Schedule</PageTitle>

      <div className="row" role="group" aria-label="Choose dates">
        <button className="btn btn-secondary" onClick={() => go({ date: addDays(date, -step) })}>
          <span aria-hidden="true">‹ </span>Previous {view}
        </button>
        <button className="btn btn-secondary" onClick={() => go({ date: today })} aria-current={date === today ? "date" : undefined}>
          Today
        </button>
        <button className="btn btn-secondary" onClick={() => go({ date: addDays(date, step) })}>
          Next {view}
          <span aria-hidden="true"> ›</span>
        </button>
      </div>
      <div className="row">
        <div className="row" role="group" aria-label="View">
          <button className="btn btn-secondary" aria-pressed={view === "day"} onClick={() => go({ view: "day" })}>
            Day
          </button>
          <button className="btn btn-secondary" aria-pressed={view === "week"} onClick={() => go({ view: "week" })}>
            Week
          </button>
        </div>
        <div className="field" style={{ flex: "1 1 10rem" }}>
          <label htmlFor="goto">Go to date</label>
          <input id="goto" type="date" value={date} onChange={(e) => e.target.value && go({ date: e.target.value })} />
        </div>
      </div>

      {canWrite && (
        <Link className="btn" to={`/schedule/new?date=${date}`}>
          New appointment
        </Link>
      )}
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!visits && !error && <p role="status">Loading…</p>}

      {visits &&
        days.map((day) => {
          const list = visits.filter((v) => v.date === day);
          return (
            <section key={day} aria-labelledby={`day-${day}`} className="stack">
              <h2 id={`day-${day}`}>
                {longDate(day)}
                {day === today && <span className="badge" style={{ marginLeft: "0.5rem" }}>Today</span>}
              </h2>
              {timeOff
                .filter((t) => t.startDate <= day && day <= t.endDate)
                .map((t) => (
                  <p key={t.id} className="time-off-note">
                    <span aria-hidden="true">🌴 </span>
                    {staffName(t.userId)} is off{t.label ? `: ${t.label}` : ""}
                  </p>
                ))}
              {list.length === 0 ? (
                <p className="muted">No appointments.</p>
              ) : (
                <ul className="visit-list">
                  {list.map((v) => {
                    const key = `${v.appointmentId}:${v.date}`;
                    return (
                      <li key={key} className="card visit">
                        <button className="visit-summary" aria-expanded={open === key} aria-controls={`visit-${key}`} onClick={() => setOpen(open === key ? null : key)}>
                          <span className="visit-time">
                            {formatMinute(v.startMinute)} – {formatMinute(v.startMinute + v.durationMinutes)}
                          </span>
                          <span className="visit-client">{v.clientName}</span>
                          <span className="hint">
                            {v.serviceName ?? `${v.durationMinutes} minutes`}
                            {v.repeating && <> · <span aria-hidden="true">🔁 </span>Repeats</>}
                            {v.duringTimeOff && <> · <strong className="warn-text">During time off</strong></>}
                            {v.saleId && <> · <span aria-hidden="true">✅ </span>Paid</>}
                            {v.note && <> · <span aria-hidden="true">📝 </span>{v.note.signed ? "Note signed" : "Note draft"}</>}
                          </span>
                        </button>
                        {open === key && (
                          <div id={`visit-${key}`}>
                            <VisitActions
                              businessId={business.id}
                              visit={v}
                              canWrite={canWrite}
                              onDone={(msg) => {
                                setOpen(null);
                                setNotice(msg);
                                load();
                              }}
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
    </div>
  );
}

function VisitActions({ businessId, visit, canWrite, onDone }: { businessId: string; visit: Visit; canWrite: boolean; onDone: (message: string) => void }) {
  const [action, setAction] = useState<Action>(null);
  const [newDate, setNewDate] = useState(visit.date);
  const [newTime, setNewTime] = useState(minuteToTime(visit.startMinute));
  const [lastDate, setLastDate] = useState(visit.date);
  const [weeks, setWeeks] = useState(1);
  const weeklyRule = visit.recurrence?.freq === "weekly" ? visit.recurrence : null;
  const [changeTime, setChangeTime] = useState(minuteToTime(visit.startMinute));
  const [changeLength, setChangeLength] = useState(visit.durationMinutes);
  const [changeWeeks, setChangeWeeks] = useState(weeklyRule?.interval ?? 1);
  const singleDay = weeklyRule?.weekdays?.length === 1 ? weeklyRule.weekdays[0]! : null;
  const [changeDay, setChangeDay] = useState<number>(singleDay ?? weekdayIndex(visit.date));
  const [anyway, setAnyway] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ message: string; conflicts: ConflictInfo[] } | null>(null);
  const base = `/api/businesses/${businessId}/appointments/${visit.appointmentId}`;
  const navigate = useNavigate();
  const { business: currentBusiness } = useCurrentBusiness();
  const canWriteNotes = currentBusiness?.permissions.includes("notes:write") ?? false;

  async function startNote() {
    try {
      const r = await api<{ id: string }>(`/api/businesses/${businessId}/notes`, { body: { clientId: visit.clientId, appointmentId: visit.appointmentId, visitDate: visit.date } });
      navigate(`/notes/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "note_exists") navigate(`/notes/${err.data.noteId as string}`);
      else setError(err instanceof ApiError ? err.message : "Could not start the note.");
    }
  }

  async function run(e: FormEvent, call: () => Promise<unknown>, message: string) {
    e.preventDefault();
    setError(null);
    setConflict(null);
    try {
      await call();
      onDone(message);
    } catch (err) {
      if (err instanceof ApiError && err.code === "conflict") setConflict({ message: err.message, conflicts: (err.data.conflicts as ConflictInfo[]) ?? [] });
      else setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  }

  return (
    <div className="stack" style={{ marginTop: "0.75rem" }}>
      <p>{visit.summary}</p>
      <div className="row">
        {visit.note ? (
          <Link className="btn btn-secondary" to={`/notes/${visit.note.id}`}>
            {visit.note.signed ? "View SOAP note" : "Continue SOAP note"}
          </Link>
        ) : (
          canWriteNotes && (
            <button className="btn btn-secondary" onClick={startNote}>
              Write SOAP note
            </button>
          )
        )}
      </div>
      {visit.saleId ? (
        <Link className="btn btn-secondary" to={`/sales/${visit.saleId}`}>
          View receipt
        </Link>
      ) : (
        <Link className="btn" to={`/checkout?appointmentId=${visit.appointmentId}&date=${visit.date}`}>
          Check out
        </Link>
      )}
      {canWrite && (
        <div className="row">
          <button className="btn btn-secondary" aria-pressed={action === "move"} onClick={() => setAction("move")}>
            Move this visit
          </button>
          <button className="btn btn-secondary" aria-pressed={action === "cancel"} onClick={() => setAction("cancel")}>
            Cancel this visit
          </button>
          {visit.repeating ? (
            <>
              <button className="btn btn-secondary" aria-pressed={action === "change"} onClick={() => setAction("change")}>
                Change from this visit on
              </button>
              <button className="btn btn-secondary" aria-pressed={action === "stop"} onClick={() => setAction("stop")}>
                Stop repeating
              </button>
            </>
          ) : (
            <button className="btn btn-secondary" aria-pressed={action === "repeat"} onClick={() => setAction("repeat")}>
              Repeat forever
            </button>
          )}
        </div>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {conflict && <ConflictAlert message={conflict.message} conflicts={conflict.conflicts} />}

      {action === "cancel" && (
        <form className="stack" onSubmit={(e) => run(e, () => api(`${base}/cancel`, { body: { date: visit.date } }), "Visit cancelled.")}>
          <p>{visit.repeating ? "Only this visit is cancelled. The rest of the series keeps going." : "This appointment will be cancelled."}</p>
          <button className="btn" type="submit">
            Cancel visit on {shortDate(visit.date)}
          </button>
        </form>
      )}

      {action === "move" && (
        <form className="stack" onSubmit={(e) => run(e, () => api(`${base}/move`, { body: { date: visit.date, newDate, newStartMinute: timeToMinute(newTime), allowOutsideHours: anyway } }), "Visit moved.")}>
          <Field label="New date" type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
          <Field label="New start time" type="time" step={300} value={newTime} onChange={(e) => setNewTime(e.target.value)} />
          <label className="choice">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
            <span>Allow outside working hours or time off</span>
          </label>
          <button className="btn" type="submit">
            Move visit
          </button>
        </form>
      )}

      {action === "change" && (
        <form
          className="stack"
          onSubmit={(e) => {
            const patternChanged = weeklyRule && (changeWeeks !== weeklyRule.interval || (singleDay !== null && changeDay !== singleDay));
            const recurrence = patternChanged
              ? { ...weeklyRule, interval: changeWeeks, weekdays: singleDay !== null ? [changeDay as Weekday] : weeklyRule!.weekdays }
              : undefined;
            return run(
              e,
              () =>
                api(`${base}/change-from`, {
                  body: { fromDate: visit.date, startMinute: timeToMinute(changeTime), durationMinutes: changeLength, allowOutsideHours: anyway, ...(recurrence ? { recurrence } : {}) },
                }),
              `Visits from ${shortDate(visit.date)} on were changed. Earlier visits are unchanged.`,
            );
          }}
        >
          <Alert kind="info">Changes this visit and every later one. Earlier visits stay as they are. Every future date is checked for double-booking.</Alert>
          <Field label="New start time" type="time" step={300} value={changeTime} onChange={(e) => setChangeTime(e.target.value)} />
          <div className="field">
            <label htmlFor={`len-${visit.appointmentId}`}>Length</label>
            <select id={`len-${visit.appointmentId}`} value={changeLength} onChange={(e) => setChangeLength(Number(e.target.value))}>
              {[15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
          </div>
          {weeklyRule && (
            <div className="field">
              <label htmlFor={`often-${visit.appointmentId}`}>How often</label>
              <select id={`often-${visit.appointmentId}`} value={changeWeeks} onChange={(e) => setChangeWeeks(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "Every week" : `Every ${n} weeks`}
                  </option>
                ))}
              </select>
            </div>
          )}
          {singleDay !== null && (
            <div className="field">
              <label htmlFor={`day-${visit.appointmentId}`}>Day of the week</label>
              <select id={`day-${visit.appointmentId}`} value={changeDay} onChange={(e) => setChangeDay(Number(e.target.value))}>
                {DAY_NAMES.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          )}
          <label className="choice">
            <input type="checkbox" checked={anyway} onChange={(e) => setAnyway(e.target.checked)} />
            <span>Allow outside working hours or time off</span>
          </label>
          <button className="btn" type="submit">
            Change from {shortDate(visit.date)} on
          </button>
        </form>
      )}

      {action === "stop" && (
        <form className="stack" onSubmit={(e) => run(e, () => api(`${base}/stop`, { body: { lastDate } }), "The series will stop after the last visit you chose.")}>
          <Alert kind="info">Visits after the last date are removed. Earlier visits stay.</Alert>
          <Field label="Last visit" type="date" value={lastDate} onChange={(e) => setLastDate(e.target.value)} />
          <button className="btn" type="submit">
            Stop repeating after {lastDate ? shortDate(lastDate) : "this date"}
          </button>
        </form>
      )}

      {action === "repeat" && (
        <form
          className="stack"
          onSubmit={(e) =>
            run(
              e,
              () =>
                api(`${base}/repeat`, {
                  body: { recurrence: { freq: "weekly", interval: weeks, weekdays: [weekdayIndex(visit.date) as Weekday], end: { type: "never" } } },
                }),
              "This appointment now repeats with no end date.",
            )
          }
        >
          <div className="field">
            <label htmlFor={`repeat-${visit.appointmentId}`}>How often</label>
            <select id={`repeat-${visit.appointmentId}`} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? "Every week" : `Every ${n} weeks`}
                </option>
              ))}
            </select>
          </div>
          <p className="hint">It repeats with no end date. Every future date is checked for double-booking first.</p>
          <button className="btn" type="submit">
            Repeat forever
          </button>
        </form>
      )}
    </div>
  );
}
