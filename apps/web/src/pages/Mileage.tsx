import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatCents, formatMiles, formatRate, mileageCents, parseMiles, parseRateCents, reportPeriods } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { accounting, type Trip } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";

/** Business trips: miles and why, at the standard mileage rate, for taxes. */
export function Mileage() {
  const { business } = useCurrentBusiness();
  const today = todayIn(business?.timezone);
  const periods = reportPeriods(today);
  const [periodId, setPeriodId] = useState("this-year");
  const period = periods.find((p) => p.id === periodId) ?? periods[0]!;
  const [list, setList] = useState<{ trips: Trip[]; milesTenths: number; deductionCents: number } | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  const [rateText, setRateText] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [miles, setMiles] = useState("");
  const [roundTrip, setRoundTrip] = useState(false);
  const [purpose, setPurpose] = useState("");
  const formTitle = useRef<HTMLHeadingElement>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    accounting
      .trips(businessId, period.from, period.to)
      .then(setList)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load trips." }));
  }, [businessId, period.from, period.to]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!businessId) return;
    accounting.mileageRate(businessId).then((r) => {
      setRate(r.rateTenthCents);
      setRateText(String(r.rateTenthCents / 10));
    });
  }, [businessId]);

  if (!business || rate === null) return <p role="status">Loading…</p>;
  const canWrite = business.permissions.includes("finance:write");
  const oneWay = parseMiles(miles);
  const total = oneWay === null ? null : roundTrip ? oneWay * 2 : oneWay;

  function reset() {
    setEditing(null);
    setDate(today);
    setMiles("");
    setRoundTrip(false);
    setPurpose("");
  }

  async function saveRate(e: FormEvent) {
    e.preventDefault();
    const r = parseRateCents(rateText);
    if (r === null) return setMessage({ kind: "error", text: "Enter the rate in cents per mile, like 70 or 72.5." });
    try {
      await accounting.setMileageRate(business!.id, r);
      setRate(r);
      setMessage({ kind: "success", text: `Rate saved: ${formatRate(r)} a mile for new trips. Trips already logged keep their rate.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!date || total === null || purpose.trim().length < 2) return setMessage({ kind: "error", text: "Enter the date, the miles (like 12.5) and where you went and why." });
    const body = { date, milesTenths: total, purpose: purpose.trim() };
    try {
      if (editing) await accounting.changeTrip(business!.id, editing, body);
      else await accounting.addTrip(business!.id, body);
      setMessage({ kind: "success", text: `${editing ? "Saved" : "Logged"}: ${formatMiles(total)} miles on ${shortDate(date)}.` });
      reset();
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  function startEdit(t: Trip) {
    setMessage(null);
    setEditing(t.id);
    setDate(t.date);
    setMiles(formatMiles(t.milesTenths).replace(/,/g, ""));
    setRoundTrip(false);
    setPurpose(t.purpose);
    setTimeout(() => formTitle.current?.focus(), 0);
  }

  async function remove(t: Trip) {
    await accounting.removeTrip(business!.id, t.id).catch(() => {});
    setConfirmDelete(null);
    if (editing === t.id) reset();
    setMessage({ kind: "success", text: `Removed the ${formatMiles(t.milesTenths)}-mile trip on ${shortDate(t.date)}.` });
    load();
  }

  return (
    <div className="stack">
      <p>
        <Link to="/accounting">
          <span aria-hidden="true">‹ </span>Accounting
        </Link>
      </p>
      <PageTitle sub="Business trips, for the standard mileage deduction. Commuting to your regular workplace does not count.">Mileage log</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {canWrite && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="trip-form-title">
          <h2 id="trip-form-title" ref={formTitle} tabIndex={-1}>
            {editing ? "Change trip" : "Log a trip"}
          </h2>
          <div className="row">
            <Field label="Date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            <Field label="Miles" hint="One decimal, like 12.5." inputMode="decimal" value={miles} onChange={(e) => setMiles(e.target.value)} />
          </div>
          {!editing && (
            <label className="choice">
              <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} />
              <span>Round trip (double the miles)</span>
            </label>
          )}
          <Field label="Where and why" hint="For example: home visit, supply run to the store, continuing education class." value={purpose} onChange={(e) => setPurpose(e.target.value)} autoComplete="off" />
          {total !== null && (
            <p className="hint" style={{ margin: 0 }} aria-live="polite">
              {formatMiles(total)} miles at {formatRate(rate)} = {formatCents(mileageCents(total, rate))}
            </p>
          )}
          <div className="row">
            <button className="btn" type="submit">
              {editing ? "Save changes" : "Log trip"}
            </button>
            {editing && (
              <button className="btn btn-secondary" type="button" onClick={reset}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      <section className="stack" aria-labelledby="trips-title">
        <h2 id="trips-title">
          {period.label}: {list ? `${formatMiles(list.milesTenths)} miles, ${formatCents(list.deductionCents)}` : "…"}
        </h2>
        <div className="chip-row" role="group" aria-label="Period">
          {periods.map((p) => (
            <button key={p.id} className="chip" aria-pressed={p.id === periodId} onClick={() => setPeriodId(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        {!list && <p role="status">Loading…</p>}
        {list && list.trips.length === 0 && <p className="muted">No trips in this period.</p>}
        {list && list.trips.length > 0 && (
          <ul className="visit-list">
            {list.trips.map((t) => {
              const what = `${formatMiles(t.milesTenths)}-mile trip on ${shortDate(t.date)}`;
              return (
                <li key={t.id} className="card stack" style={{ gap: "0.5rem" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{formatMiles(t.milesTenths)} miles</strong> · {formatCents(t.deductionCents)}
                      <br />
                      <span className="hint">
                        {shortDate(t.date)} · {t.purpose} · {formatRate(t.rateTenthCents)} a mile
                      </span>
                    </span>
                    {canWrite && (
                      <span className="row">
                        <button className="btn btn-secondary" onClick={() => startEdit(t)}>
                          Change<span className="visually-hidden"> {what}</span>
                        </button>
                        <button className="btn btn-secondary" aria-expanded={confirmDelete === t.id} onClick={() => setConfirmDelete(confirmDelete === t.id ? null : t.id)}>
                          Remove<span className="visually-hidden"> {what}</span>
                        </button>
                      </span>
                    )}
                  </div>
                  {confirmDelete === t.id && (
                    <div className="row">
                      <span>Remove this trip?</span>
                      <button className="btn btn-danger" onClick={() => remove(t)}>
                        Yes, remove
                      </button>
                      <button className="btn btn-secondary" onClick={() => setConfirmDelete(null)}>
                        Keep it
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/accounting/reports/mileage">
          Mileage log report (print or download)
        </Link>
      </section>

      {canWrite && (
        <form className="card stack" onSubmit={saveRate} noValidate aria-labelledby="rate-title">
          <h2 id="rate-title">Mileage rate</h2>
          <Field
            label="Cents per mile"
            hint="Use the IRS standard mileage rate for business for the year (it changes most years). New trips use it; trips already logged keep theirs."
            inputMode="decimal"
            value={rateText}
            onChange={(e) => setRateText(e.target.value)}
            style={{ maxWidth: "8rem" }}
          />
          <button className="btn btn-secondary" type="submit" style={{ justifySelf: "start" }}>
            Save rate
          </button>
        </form>
      )}
    </div>
  );
}
