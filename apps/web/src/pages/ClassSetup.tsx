import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { LATE_ACTIONS, MAX_CANCEL_HOURS, MAX_CLASSES_BOOKED, MAX_CLASS_DAYS_AHEAD, WEEKDAY_LONG, describeDropin, formatCents, parseDollars, validateClass, type LateAction, type Weekday } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { classes, type ClassBody, type ClassSettings, type GymClass } from "../lib/classes";
import { minuteToTime, shortDate, timeToMinute } from "../lib/dates";
import { ClassPackTypes } from "./ClassPacks";

interface Form {
  name: string;
  description: string;
  instructorUserId: string;
  roomId: string;
  weekdays: number[];
  time: string;
  duration: string;
  capacity: string;
  dropin: string;
  startsOn: string;
  endsOn: string;
}

const dollars = (c: number) => (c ? (c / 100).toFixed(2) : "");
const CANCEL_HOURS = [0, 1, 2, 3, 4, 6, 8, 12, 24, 48, 72].filter((h) => h <= MAX_CANCEL_HOURS);
const DAYS_AHEAD = [1, 2, 3, 7, 14, 21, 30, 60, 90].filter((d) => d <= MAX_CLASS_DAYS_AHEAD);
const REMINDER_HOURS = [0, 1, 2, 3, 4, 6, 12, 24, 48, 72];
const MAX_BOOKED = [0, 1, 2, 3, 4, 5, 7, 10, 15, 20, 30].filter((d) => d <= MAX_CLASSES_BOOKED);

/** Classes and rules (owner): weekly classes with an instructor and room, and the booking rules. */
export function ClassSetup() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<ClassSettings | null>(null);
  const [list, setList] = useState<GymClass[] | null>(null);
  const [today, setToday] = useState("");
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [rules, setRules] = useState<{ cancelHours: number; lateAction: LateAction; lateFee: string; daysAhead: number; maxBooked: number; online: boolean; reminderHours: number } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);

  const load = () => {
    if (!business) return;
    classes
      .settings(business.id)
      .then((r) => {
        setS(r);
        setRules({ cancelHours: r.cancelHours, lateAction: r.lateAction, lateFee: dollars(r.lateFeeCents), daysAhead: r.daysAhead, maxBooked: r.maxBooked, online: r.online, reminderHours: r.reminderHours });
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the settings." }));
    classes
      .list(business.id)
      .then((r) => {
        setList(r.classes);
        setToday(r.today);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load classes." }));
  };
  useEffect(load, [business]);
  useEffect(() => {
    if (editing) formHeading.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (message) messageRef.current?.focus();
  }, [message]);

  if (!business) return null;
  if (!s || !rules || !list) return message ? <Alert kind="error">{message.text}</Alert> : <p role="status">Loading…</p>;
  if (!s.canManage) return <Alert kind="error">Only the owner sets up classes.</Alert>;

  const startNew = () => {
    setMessage(null);
    setEditing("new");
    setForm({ name: "", description: "", instructorUserId: s.instructors[0]?.id ?? "", roomId: "", weekdays: [], time: "06:00", duration: "45", capacity: "20", dropin: "", startsOn: today, endsOn: "" });
  };
  const startEdit = (c: GymClass) => {
    setMessage(null);
    setEditing(c.id);
    setForm({
      name: c.name, description: c.description, instructorUserId: c.instructorUserId, roomId: c.roomId ?? "", weekdays: c.weekdays, time: minuteToTime(c.startMinute),
      duration: String(c.durationMinutes), capacity: String(c.capacity), dropin: dollars(c.dropinCents), startsOn: c.startsOn, endsOn: c.endsOn ?? "",
    });
  };
  const set = (p: Partial<Form>) => setForm((f) => (f ? { ...f, ...p } : f));

  function toBody(f: Form): { body: ClassBody } | { problem: string } {
    const start = timeToMinute(f.time);
    if (start === null) return { problem: "Choose the start time." };
    const price = f.dropin.trim() ? parseDollars(f.dropin) : 0;
    if (price === null) return { problem: "Enter the drop-in price in dollars, like 15.00, or leave it empty for free." };
    if (!f.instructorUserId) return { problem: "Choose the instructor." };
    const body: ClassBody = {
      name: f.name.trim(), description: f.description.trim(), instructorUserId: f.instructorUserId, roomId: f.roomId || null, weekdays: [...f.weekdays].sort(),
      startMinute: start, durationMinutes: Number(f.duration) || 0, capacity: Number(f.capacity) || 0, dropinCents: price, startsOn: f.startsOn, endsOn: f.endsOn || null,
    };
    const problem = validateClass({ ...body, weekdays: body.weekdays as Weekday[] });
    return problem ? { problem } : { body };
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !editing) return;
    const r = toBody(form);
    if ("problem" in r) return setMessage({ kind: "error", text: r.problem });
    setBusy(true);
    setMessage(null);
    try {
      if (editing === "new") await classes.add(business!.id, r.body);
      else await classes.save(business!.id, editing, r.body);
      setMessage({ kind: "success", text: `${r.body.name} saved.` });
      setEditing(null);
      setForm(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the class." });
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: GymClass) {
    if (!window.confirm(`Delete ${c.name}?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      await classes.remove(business!.id, c.id);
      setMessage({ kind: "success", text: `${c.name} deleted.` });
      setEditing(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not delete the class." });
    } finally {
      setBusy(false);
    }
  }

  async function saveRules(next: typeof rules) {
    if (!next) return;
    const fee = next.lateAction === "fee" ? parseDollars(next.lateFee || "") : 0;
    if (fee === null || (next.lateAction === "fee" && fee <= 0)) return setMessage({ kind: "error", text: "Enter the fee in dollars, like 10.00." });
    setBusy(true);
    setMessage(null);
    try {
      await classes.saveSettings(business!.id, { cancelHours: next.cancelHours, lateAction: next.lateAction, lateFeeCents: fee, daysAhead: next.daysAhead, maxBooked: next.maxBooked, online: next.online, reminderHours: next.reminderHours });
      setMessage({ kind: "success", text: "Rules saved." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the rules." });
    } finally {
      setBusy(false);
    }
  }

  const current = list.filter((c) => !c.ended);
  const ended = list.filter((c) => c.ended);

  return (
    <div className="stack">
      <PageTitle>Classes and rules</PageTitle>
      <div ref={messageRef} tabIndex={-1}>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
      </div>

      <section className="stack" aria-labelledby="cs-classes">
        <h2 id="cs-classes">Classes</h2>
        <p className="hint">Each class repeats every week on its days. Change single dates (a substitute, another room or time, or cancelling) from the class's date on the schedule.</p>
        {current.length === 0 && <p className="muted">No classes yet.</p>}
        <ul className="visit-list" aria-label="Classes">
          {current.map((c) => (
            <li key={c.id} className="card stack" style={{ gap: "0.25rem" }}>
              <strong>{c.name}</strong>
              <span>{c.when}</span>
              <span className="hint">
                {c.instructor}
                {c.room ? ` · ${c.room}` : ""} · Up to {c.capacity} · {describeDropin(c.dropinCents)}
                {c.endsOn ? ` · Last class ${shortDate(c.endsOn)}` : ""}
              </span>
              <div className="row">
                <button type="button" className="btn btn-secondary" onClick={() => startEdit(c)}>
                  Change<span className="visually-hidden"> {c.name}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
        {ended.length > 0 && (
          <details>
            <summary>Ended classes ({ended.length})</summary>
            <ul className="plain-list">
              {ended.map((c) => (
                <li key={c.id}>
                  {c.name}: {c.when}, last class {shortDate(c.endsOn!)}{" "}
                  <button type="button" className="btn btn-secondary" onClick={() => startEdit(c)}>
                    Change<span className="visually-hidden"> {c.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {!editing && (
          <div className="row">
            <button type="button" className="btn" onClick={startNew} disabled={!s.instructors.length}>
              Add a class
            </button>
          </div>
        )}
      </section>

      {editing && form && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="cs-form">
          <h2 id="cs-form" ref={formHeading} tabIndex={-1}>
            {editing === "new" ? "New class" : `Change ${form.name || "class"}`}
          </h2>
          <Field label="Class name" value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} hint="Like Spin, Yoga or Boot camp." />
          <TextArea label="Description (optional)" rows={3} maxLength={1000} value={form.description} onChange={(e) => set({ description: e.target.value })} hint="Shown to people booking." />
          <div className="field">
            <label htmlFor="cs-instructor">Instructor</label>
            <select id="cs-instructor" value={form.instructorUserId} onChange={(e) => set({ instructorUserId: e.target.value })}>
              {s.instructors.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </select>
            <span className="hint">From your team. Add instructors on the Team page.</span>
          </div>
          <div className="field">
            <label htmlFor="cs-room">Room</label>
            <select id="cs-room" value={form.roomId} onChange={(e) => set({ roomId: e.target.value })}>
              <option value="">No room</option>
              {s.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            {s.rooms.length === 0 && (
              <span className="hint">
                No rooms yet. <Link to="/rooms">Add rooms</Link> to keep two things from using one room at once.
              </span>
            )}
          </div>
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">Days</legend>
            <div className="choice-list">
              {WEEKDAY_LONG.map((d, i) => (
                <label key={d} className="choice">
                  <input
                    type="checkbox"
                    checked={form.weekdays.includes(i)}
                    onChange={(e) => set({ weekdays: e.target.checked ? [...form.weekdays, i] : form.weekdays.filter((x) => x !== i) })}
                  />
                  <span>{d}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Start time" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
          <Field label="Length in minutes" type="number" inputMode="numeric" min={5} max={720} value={form.duration} onChange={(e) => set({ duration: e.target.value })} />
          <Field label="Most people" type="number" inputMode="numeric" min={1} max={500} value={form.capacity} onChange={(e) => set({ capacity: e.target.value })} hint="When it's full, people can join the waitlist." />
          <Field label="Drop-in price" inputMode="decimal" value={form.dropin} onChange={(e) => set({ dropin: e.target.value })} hint="What non-members pay. Leave empty for free." />
          <Field label="First date" type="date" value={form.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />
          <Field label="Last date (optional)" type="date" value={form.endsOn} onChange={(e) => set({ endsOn: e.target.value })} hint="Leave empty to keep it going every week." />
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              Save class
            </button>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                setEditing(null);
                setForm(null);
              }}
            >
              Cancel
            </button>
            {editing !== "new" && (
              <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => remove(list.find((c) => c.id === editing)!)}>
                Delete class
              </button>
            )}
          </div>
        </form>
      )}

      <section className="card stack" aria-labelledby="cs-rules">
        <h2 id="cs-rules">Booking rules</h2>
        <div className="field">
          <label htmlFor="cs-ahead">Members can book up to</label>
          <select id="cs-ahead" value={rules.daysAhead} onChange={(e) => setRules({ ...rules, daysAhead: Number(e.target.value) })}>
            {DAYS_AHEAD.map((d) => (
              <option key={d} value={d}>
                {d} day{d === 1 ? "" : "s"} ahead
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cs-max">Most classes a member can have booked at once</label>
          <select id="cs-max" value={rules.maxBooked} onChange={(e) => setRules({ ...rules, maxBooked: Number(e.target.value) })}>
            {MAX_BOOKED.map((d) => (
              <option key={d} value={d}>
                {d === 0 ? "No limit" : d}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cs-cutoff">Members can't cancel themselves within</label>
          <select id="cs-cutoff" value={rules.cancelHours} onChange={(e) => setRules({ ...rules, cancelHours: Number(e.target.value) })}>
            {CANCEL_HOURS.map((h) => (
              <option key={h} value={h}>
                {h === 0 ? "No cutoff: until class starts" : `${h} hour${h === 1 ? "" : "s"} of class`}
              </option>
            ))}
          </select>
          <span className="hint">After that, staff can still cancel for them, as a late cancel.</span>
        </div>
        <fieldset className="stack" style={{ gap: "0.5rem" }}>
          <legend className="legend">A late cancel or no-show costs a member</legend>
          <div className="choice-list">
            {LATE_ACTIONS.map((a) => (
              <label key={a.id} className="choice">
                <input type="radio" name="cs-late" checked={rules.lateAction === a.id} onChange={() => setRules({ ...rules, lateAction: a.id })} />
                <span>
                  <strong>{a.label}</strong>
                  {a.id === "visit" && <span className="hint">Only for plans with a set number of visits a month.</span>}
                  {a.id === "fee" && <span className="hint">Added to what the membership owes (charged with the next card payment, or paid at checkout).</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {rules.lateAction === "fee" && <Field label="Fee" inputMode="decimal" value={rules.lateFee} onChange={(e) => setRules({ ...rules, lateFee: e.target.value })} />}
        <div className="field">
          <label htmlFor="cs-remind">Reminder email before class</label>
          <select id="cs-remind" value={rules.reminderHours} onChange={(e) => setRules({ ...rules, reminderHours: Number(e.target.value) })}>
            {(REMINDER_HOURS.includes(rules.reminderHours) ? REMINDER_HOURS : [...REMINDER_HOURS, rules.reminderHours].sort((a, b) => a - b)).map((h) => (
              <option key={h} value={h}>
                {h === 0 ? "No reminders" : `${h} hour${h === 1 ? "" : "s"} before`}
              </option>
            ))}
          </select>
          <span className="hint">Sent to everyone booked (members, drop-ins and class packs), with a link to cancel. Not to the waitlist.</span>
        </div>
        <label className="choice">
          <input type="checkbox" checked={rules.online} onChange={(e) => setRules({ ...rules, online: e.target.checked })} />
          <span>
            <strong>Public class page for drop-ins</strong>
            <span className="hint">
              Non-members see the schedule and book online{s.cardPayments ? ", paying the drop-in price by card" : ", paying at the desk (connect Stripe in Payments to take cards)"}. Members book
              from their own membership page.
            </span>
          </span>
        </label>
        {s.online && s.publicPath && (
          <p>
            Class page: <a href={s.publicPath} style={{ overflowWrap: "anywhere" }}>{`${window.location.origin}${s.publicPath}`}</a>
          </p>
        )}
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => saveRules(rules)}>
            Save rules
          </button>
        </div>
        {rules.lateAction === "fee" && s.lateFeeCents > 0 && <p className="hint">Now: {formatCents(s.lateFeeCents)} for a late cancel or no-show.</p>}
      </section>

      <ClassPackTypes businessId={business.id} cardPayments={s.cardPayments} />
    </div>
  );
}
