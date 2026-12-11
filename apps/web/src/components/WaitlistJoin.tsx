import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { WAITLIST_TIMES } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { addDays, longDate } from "../lib/dates";
import { Alert } from "./Alert";
import { Field } from "./Field";

/**
 * "Join the waitlist" on the booking page, when no time fits (owner, 2026-12-11). The person says which days,
 * which part of the day and, if they like, who with. If a time that fits opens up, everyone waiting who fits
 * is emailed at once and the first to book gets it.
 */
export function WaitlistJoin(props: {
  slug: string;
  business: string;
  serviceId: string;
  serviceName: string;
  staff: Array<{ id: string; name: string }>;
  today: string;
  daysAhead: number;
  /** The day they were looking at. */
  date: string;
  onClose: () => void;
}) {
  const last = addDays(props.today, props.daysAhead);
  const [fromDate, setFromDate] = useState(props.date);
  const [toDate, setToDate] = useState(props.date > addDays(last, -6) ? last : addDays(props.date, 6));
  const [times, setTimes] = useState<string[]>([]);
  const [staffId, setStaffId] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ emailed: boolean } | null>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const staffSelect = useId();

  useEffect(() => headRef.current?.focus(), []);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  async function join(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ emailed: boolean }>(`/api/book/${props.slug}/waitlist`, {
        body: { serviceId: props.serviceId, ...(staffId ? { staffId } : {}), fromDate, toDate, times, name, email, phone, website },
      });
      setDone(r);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section className="card stack" aria-labelledby="wl-done">
        <h2 id="wl-done" ref={doneRef} tabIndex={-1}>
          You're on the waitlist
        </h2>
        <p>
          If a time for <strong>{props.serviceName}</strong> opens up between <strong>{longDate(fromDate)}</strong> and <strong>{longDate(toDate)}</strong>, we'll email{" "}
          {email} right away with a link to book it. The first person to book an opening gets it.
        </p>
        {done.emailed && <p>We sent you an email to confirm.</p>}
      </section>
    );
  }

  return (
    <form className="card stack" onSubmit={join} noValidate aria-labelledby="wl-title">
      <h2 id="wl-title" ref={headRef} tabIndex={-1}>
        Join the waitlist
      </h2>
      <p className="hint">For {props.serviceName}. If a time that fits opens up, we'll email you a link to book it. The first to book gets it.</p>
      {error && <Alert kind="error">{error}</Alert>}
        <Field label="From" type="date" min={props.today} max={last} value={fromDate} onChange={(e) => e.target.value && setFromDate(e.target.value)} />
        <Field label="To" type="date" min={fromDate} max={last} value={toDate} onChange={(e) => e.target.value && setToDate(e.target.value)} />
      <fieldset className="stack" style={{ gap: "0.5rem" }}>
        <legend className="legend">What times work?</legend>
        <span className="hint">Leave all unticked for any time.</span>
        <div className="choice-list">
          {WAITLIST_TIMES.map((t) => (
            <label key={t.id} className="choice">
              <input type="checkbox" checked={times.includes(t.id)} onChange={(e) => setTimes((v) => (e.target.checked ? [...v, t.id] : v.filter((x) => x !== t.id)))} />
              <span>
                <strong>{t.label}</strong>
                <span className="hint">{t.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {props.staff.length > 1 && (
        <div className="field">
          <label htmlFor={staffSelect}>With</label>
          <select id={staffSelect} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Anyone</option>
            {props.staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <Field label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
      <Field label="Email" type="email" autoComplete="email" hint="Openings are emailed here." value={email} onChange={(e) => setEmail(e.target.value)} />
      <Field label="Phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      {/* Hidden from people; spam robots fill it in. */}
      <div className="visually-hidden" aria-hidden="true">
        <label>
          Website
          <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>
      <p className="hint">Please do not include health details here.</p>
      <div className="row">
        <button className="btn" type="submit" disabled={busy || !name || !email || !phone}>
          {busy ? "Joining…" : "Join the waitlist"}
        </button>
        <button className="btn btn-secondary" type="button" onClick={props.onClose}>
          Back to times
        </button>
      </div>
    </form>
  );
}
