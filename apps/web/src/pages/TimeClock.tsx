import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { hoursLabel, SHORT_BREAK_MINUTES, WEEKLY_OVERTIME_HOURS, workweekStart } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TimeClockCard } from "../components/TimeClockCard";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, dayIn, shortDate, timeIn, todayIn } from "../lib/dates";
import { timeClock, type PersonHours, type Shift } from "../lib/timeClock";

const errText = (e: unknown, other: string) => (e instanceof ApiError ? e.message : other);
const minutesOf = (iso: string, tz: string) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)).split(":").map(Number);
  return h! * 60 + m!;
};
const clockValue = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const unpaidMinutes = (s: Shift) => Math.round(s.breaks.filter((b) => !b.paid).reduce((t, b) => t + (b.endedAt ? Date.parse(b.endedAt) : Date.now()) - Date.parse(b.startedAt), 0) / 60_000);

/** Time clock (review idea 19): clock in and out, your own hours, and for owners and admins everyone's, with corrections. */
export function TimeClock() {
  const { business } = useCurrentBusiness();
  const tz = business?.timezone ?? "UTC";
  const manages = !!business?.permissions.includes("members:manage");
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [people, setPeople] = useState<PersonHours[] | null>(null);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  /** Counts saved on/off changes, so the clock at the top looks again. */
  const [turned, setTurned] = useState(0);
  const id = business?.id;
  useEffect(() => {
    if (!business) return;
    const from = workweekStart(todayIn(business.timezone));
    setRange({ from, to: addDays(from, 6) });
  }, [business]);
  const load = useCallback(() => {
    if (!id || !range?.from || !range.to) return;
    timeClock
      .hours(id, range.from, range.to, manages)
      .then((r) => setPeople(r.people))
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load the hours.") }));
  }, [id, range, manages]);
  useEffect(load, [load]);
  if (!business || !range) return <p role="status">Loading…</p>;

  const shown = (people ?? []).filter((p) => !manages || p.on || p.shifts.length > 0);
  const saved = (text: string) => {
    setMsg({ kind: "success", text });
    load();
  };
  async function turn(p: PersonHours, on: boolean) {
    // The box changes right away, and goes back if it couldn't be saved.
    const show = (v: boolean) => setPeople((list) => list && list.map((x) => (x.userId === p.userId ? { ...x, on: v } : x)));
    show(on);
    try {
      await timeClock.setOn(business!.id, p.userId, on);
      setTurned((n) => n + 1);
      saved(`The time clock is ${on ? "on" : "off"} for ${p.name}.`);
    } catch (err) {
      show(!on);
      setMsg({ kind: "error", text: errText(err, "Could not save.") });
    }
  }
  function download() {
    const cell = (v: string | number) => {
      const t = String(v);
      return `"${(typeof v === "string" && /^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`;
    };
    const rows = [["Name", "From", "To", "Regular hours", "Overtime hours"], ...shown.map((p) => [p.name, range!.from, range!.to, p.regular, p.overtime])];
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `hours-${range!.from}-to-${range!.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="stack">
      <PageTitle sub="Hours worked, for people paid by the hour.">Time clock</PageTitle>
      <TimeClockCard key={`${business.id}-${turned}`} businessId={business.id} timezone={tz} onChange={load} />
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <section className="stack" aria-labelledby="hours-title">
        <h2 id="hours-title" style={{ margin: 0 }}>
          {manages ? "Everyone's hours" : "Your hours"}
        </h2>
        <div className="row">
          <Field label="From" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
          <Field label="Through" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Overtime is over {WEEKLY_OVERTIME_HOURS} hours in a week, Sunday to Saturday. Unpaid breaks of {SHORT_BREAK_MINUTES} minutes or less count as paid time (federal law). Some states have more rules, like overtime after 8 hours in a day in California; check yours.
        </p>
        {people && shown.length === 0 && <p className="muted">Nobody uses the time clock yet. Turn it on for someone below.</p>}
        {shown.map((p) => (
          <Person key={p.userId} businessId={business.id} p={p} tz={tz} manages={manages} onSaved={saved} />
        ))}
        {manages && shown.length > 0 && (
          <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={download}>
            Download for payroll (CSV)
          </button>
        )}
      </section>
      {manages && people && (
        <fieldset className="card stack">
          <legend>Who uses the time clock</legend>
          <p className="hint" style={{ margin: 0 }}>They get a Clock in button on their home screen, and see only their own hours.</p>
          {people
            .filter((p) => !p.left)
            .map((p) => (
              <label key={p.userId} className="choice">
                <input type="checkbox" checked={p.on} onChange={(e) => turn(p, e.target.checked)} />
                <span>{p.name}</span>
              </label>
            ))}
        </fieldset>
      )}
    </div>
  );
}

function Person({ businessId, p, tz, manages, onSaved }: { businessId: string; p: PersonHours; tz: string; manages: boolean; onSaved: (text: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = (s: Shift) => `${shortDate(dayIn(s.startedAt, tz))}, ${timeIn(s.startedAt, tz)} to ${s.endedAt ? timeIn(s.endedAt, tz) : "now"}`;
  const done = (text: string) => {
    setEditing(null);
    setAsking(null);
    onSaved(text);
  };
  async function remove(s: Shift) {
    try {
      await timeClock.remove(businessId, s.id);
      done("Shift removed.");
    } catch (err) {
      setError(errText(err, "Could not remove it."));
    }
  }
  return (
    <section className="card stack" aria-labelledby={`person-${p.userId}`}>
      <h3 id={`person-${p.userId}`} style={{ margin: 0 }}>
        {p.name}
      </h3>
      <p style={{ margin: 0 }}>
        <strong>{hoursLabel(p.regular + p.overtime)}</strong>
        {p.overtime > 0 && `, with ${hoursLabel(p.overtime)} of it overtime`} ({(p.regular + p.overtime).toFixed(2)} hours)
      </p>
      {error && <Alert kind="error">{error}</Alert>}
      {p.shifts.length > 0 && (
        <ul className="setup-list">
          {p.shifts.map((s) => (
            <li key={s.id} className="stack" style={{ gap: "0.25rem" }}>
              <span>
                {label(s)}
                {!s.endedAt && " (clocked in)"}
              </span>
              {(s.breaks.length > 0 || s.changed) && (
                <span className="hint">
                  {[...s.breaks.map((b) => `${b.paid ? "Paid" : "Unpaid"} break ${timeIn(b.startedAt, tz)} to ${b.endedAt ? timeIn(b.endedAt, tz) : "now"}`), ...(s.changed ? ["Entered or corrected by hand"] : [])].join(" · ")}
                </span>
              )}
              {manages &&
                (editing === s.id ? (
                  <ShiftForm businessId={businessId} p={p} s={s} tz={tz} onDone={done} onCancel={() => setEditing(null)} />
                ) : asking === s.id ? (
                  <div className="row" role="group" aria-label={`Remove ${label(s)}?`}>
                    <span>Remove this shift?</span>
                    <button className="btn btn-secondary" type="button" autoFocus onClick={() => remove(s)}>
                      Yes, remove it
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => setAsking(null)}>
                      Keep it
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    <button className="btn btn-secondary" type="button" onClick={() => setEditing(s.id)}>
                      Fix<span className="visually-hidden"> {p.name}, {label(s)}</span>
                    </button>
                    <button className="btn btn-secondary" type="button" onClick={() => setAsking(s.id)}>
                      Remove<span className="visually-hidden"> {p.name}, {label(s)}</span>
                    </button>
                  </div>
                ))}
            </li>
          ))}
        </ul>
      )}
      {manages &&
        !p.left &&
        (editing === "new" ? (
          <ShiftForm businessId={businessId} p={p} tz={tz} onDone={done} onCancel={() => setEditing(null)} />
        ) : (
          <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setEditing("new")}>
            Add a shift<span className="visually-hidden"> for {p.name}</span>
          </button>
        ))}
    </section>
  );
}

function ShiftForm({ businessId, p, s, tz, onDone, onCancel }: { businessId: string; p: PersonHours; s?: Shift; tz: string; onDone: (text: string) => void; onCancel: () => void }) {
  const [date, setDate] = useState(s ? dayIn(s.startedAt, tz) : todayIn(tz));
  const [start, setStart] = useState(s ? clockValue(minutesOf(s.startedAt, tz)) : "");
  const [end, setEnd] = useState(s?.endedAt ? clockValue(minutesOf(s.endedAt, tz)) : "");
  const [rest, setRest] = useState(String(s ? unpaidMinutes(s) : 0));
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const toMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!date || !start || !end) return setError("Fill in the date, when they started and when they finished.");
    if (!/^\d{1,3}$/.test(rest.trim() || "0")) return setError("Enter the unpaid break in whole minutes, like 30.");
    const body = { date, startMinute: toMin(start), endMinute: toMin(end), unpaidBreakMinutes: Number(rest.trim() || 0) };
    try {
      if (s) await timeClock.change(businessId, s.id, body);
      else await timeClock.add(businessId, p.userId, body);
      onDone(s ? "Shift fixed." : "Shift added.");
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={s ? `Fix a shift for ${p.name}` : `Add a shift for ${p.name}`}>
      {error && <Alert kind="error">{error}</Alert>}
      <Field ref={first} label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <Field label="Started" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
      <Field label="Finished" hint="Earlier than the start means the next day." type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
      <Field label="Unpaid break, in minutes" hint={`${SHORT_BREAK_MINUTES} minutes or less counts as paid time.`} inputMode="numeric" value={rest} onChange={(e) => setRest(e.target.value)} />
      <div className="row">
        <button className="btn" type="submit">
          Save shift
        </button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
