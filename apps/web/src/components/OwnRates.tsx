import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { formatCents, ownRateText, parseDollars, parsePercentPpm, type OwnTaxRate } from "@sas/core";
import { ApiError } from "../lib/api";
import { payroll, type OwnRates as Data } from "../lib/payroll";
import { Alert } from "./Alert";
import { Field } from "./Field";

type Message = { kind: "error" | "success"; text: string };

/** The business's own state and local tax rates: owners and their accountant (payroll:taxes). */
export function OwnRates({ businessId }: { businessId: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    payroll
      .ownRates(businessId)
      .then(setData)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load your rates." }));
  }, [businessId]);
  useEffect(load, [load]);

  const stateName = (code: string) => data?.states.find((s) => s.code === code)?.name ?? code;
  const missing = data ? data.workStates.filter((s) => !data.states.find((x) => x.code === s)?.ready && !data.rates.some((r) => r.state === s && r.kind === "income")) : [];
  const byState = data ? [...new Set(data.rates.map((r) => r.state))].sort((a, b) => stateName(a).localeCompare(stateName(b))) : [];
  const done = (text: string) => {
    setMessage({ kind: "success", text });
    setAdding(false);
    load();
  };

  return (
    <section className="card stack" aria-labelledby="own-rates-title">
      <h2 id="own-rates-title" style={{ margin: 0 }}>
        Your own rates
      </h2>
      <p style={{ margin: 0 }}>
        Federal income tax, Social Security and Medicare are always worked out by the app. For state and local taxes you can enter your own rates: a state income tax rate replaces what
        the app works out for that state, and other rates (like a city's wage tax) are added on top. You're responsible for these numbers; the app takes that percentage of each paycheck.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data && !message && <p role="status">Loading…</p>}
      {missing.length > 0 && (
        <Alert kind="info">
          The app doesn't calculate {missing.map(stateName).join(", ")} yet. Add a state income tax rate for {missing.length === 1 ? "it" : "them"} to run payroll there.
        </Alert>
      )}
      {data && data.rates.length === 0 && <p className="hint" style={{ margin: 0 }}>No rates of your own yet. The app's tables are used everywhere it has them.</p>}
      {data &&
        byState.map((code) => (
          <div key={code} className="stack" style={{ gap: "0.5rem" }}>
            <h3 style={{ margin: 0 }}>{stateName(code)}</h3>
            <ul className="device-list">
              {data.rates
                .filter((r) => r.state === code)
                .sort((a, b) => Number(a.kind !== "income") - Number(b.kind !== "income") || a.label.localeCompare(b.label))
                .map((r) => (
                  <RateItem key={r.id} businessId={businessId} rate={r} data={data} onDone={done} onError={(text) => setMessage({ kind: "error", text })} />
                ))}
            </ul>
          </div>
        ))}
      {data && !adding && (
        <div>
          <button className="btn btn-secondary" type="button" onClick={() => { setAdding(true); setMessage(null); }}>
            Add a rate
          </button>
        </div>
      )}
      {data && adding && <RateForm businessId={businessId} data={data} onDone={done} onCancel={() => setAdding(false)} />}
    </section>
  );
}

function rateSummary(r: OwnTaxRate, data: Data): string {
  const ready = data.states.find((s) => s.code === r.state)?.ready;
  const parts = [ownRateText(r.ratePpm)];
  if (r.kind === "income") parts.push(ready ? "replaces the app's calculation for the state" : "the app has no calculation for this state");
  else parts.push(r.everyone ? "everyone who works in the state" : "only people you pick on their payroll page");
  if (r.wageBaseCents) parts.push(`on the first ${formatCents(r.wageBaseCents)} of pay each year`);
  return parts.join(" · ");
}

function RateItem({ businessId, rate, data, onDone, onError }: { businessId: string; rate: OwnTaxRate; data: Data; onDone: (text: string) => void; onError: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  async function remove() {
    setBusy(true);
    try {
      await payroll.removeOwnRate(businessId, rate.id);
      onDone(`${rate.label} removed.`);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not remove the rate.");
      setBusy(false);
    }
  }

  return (
    <li className="stack" style={{ gap: "0.5rem", minWidth: 0, overflowWrap: "anywhere" }}>
      <strong>{rate.label}</strong>
      <span className="hint">{rateSummary(rate, data)}</span>
      {!editing && !confirming && (
        <div className="row">
          <button className="btn btn-secondary" type="button" onClick={() => setEditing(true)}>
            Change <span className="visually-hidden">{rate.label}</span>
          </button>
          <button className="btn btn-secondary" type="button" onClick={() => setConfirming(true)}>
            Remove <span className="visually-hidden">{rate.label}</span>
          </button>
        </div>
      )}
      {confirming && (
        <div className="stack" style={{ gap: "0.5rem" }}>
          <p style={{ margin: 0 }}>
            Remove {rate.label}?{" "}
            {rate.kind === "income" ? "Payroll goes back to the app's own calculation for the state, if it has one." : "It's no longer taken out of anyone's pay."}
          </p>
          <div className="row">
            <button className="btn btn-danger" type="button" onClick={remove} disabled={busy}>
              Yes, remove <span className="visually-hidden">{rate.label}</span>
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {editing && <RateForm businessId={businessId} data={data} rate={rate} onDone={onDone} onCancel={() => setEditing(false)} />}
    </li>
  );
}

function RateForm({ businessId, data, rate, onDone, onCancel }: { businessId: string; data: Data; rate?: OwnTaxRate; onDone: (text: string) => void; onCancel: () => void }) {
  const id = useId();
  const firstState = data.workStates[0] ?? "";
  const [state, setState] = useState(rate?.state ?? firstState);
  const [kind, setKind] = useState<OwnTaxRate["kind"]>(rate?.kind ?? "income");
  const [label, setLabel] = useState(rate?.kind === "other" ? rate.label : "");
  const [percent, setPercent] = useState(rate ? String(rate.ratePpm / 10_000) : "");
  const [limit, setLimit] = useState(rate?.wageBaseCents ? (rate.wageBaseCents / 100).toFixed(2) : "");
  const [everyone, setEveryone] = useState(rate?.everyone ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const info = data.states.find((s) => s.code === state);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!state) return setError("Choose a state.");
    const ratePpm = parsePercentPpm(percent);
    if (ratePpm === null || ratePpm > 200_000) return setError("Enter the rate as a percentage from 0 to 20, like 3.75.");
    const wageBaseCents = kind === "other" && limit.trim() ? parseDollars(limit) : 0;
    if (wageBaseCents === null) return setError("Enter the yearly wage limit in dollars, like 184500, or leave it empty.");
    if (kind === "other" && !label.trim()) return setError('Enter what it\'s called, like "Philadelphia wage tax". It\'s shown on pay stubs.');
    const body = { state, kind, label: kind === "other" ? label.trim() : "", ratePpm, wageBaseCents, everyone: kind === "income" || everyone };
    setBusy(true);
    try {
      if (rate) await payroll.saveOwnRate(businessId, rate.id, body);
      else await payroll.addOwnRate(businessId, body);
      const name = kind === "income" ? `${info?.name ?? state} income tax` : label.trim();
      onDone(`${name} ${rate ? "saved" : "added"}: ${ownRateText(ratePpm)}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the rate.");
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label={rate ? `Change ${rate.label}` : "Add a rate"}>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="field">
        <label htmlFor={`${id}-state`}>State</label>
        {info && (
          <span className="hint" id={`${id}-state-hint`}>
            {info.note}
          </span>
        )}
        <select id={`${id}-state`} aria-describedby={info ? `${id}-state-hint` : undefined} value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">Choose a state</option>
          {data.states.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="stack">
        <legend className="legend">What kind of rate</legend>
        <label className="choice">
          <input type="radio" name={`${id}-kind`} checked={kind === "income"} onChange={() => setKind("income")} />
          <span>
            <strong>State income tax</strong>
            <span className="hint">
              {info?.ready
                ? `Replaces everything the app works out for ${info.name}, including any other state or local amounts it takes out. Each employee can still add an extra amount per paycheck.`
                : "Taken from every employee who works in the state. Each employee can add an extra amount per paycheck."}
            </span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name={`${id}-kind`} checked={kind === "other"} onChange={() => setKind("other")} />
          <span>
            <strong>Another tax, like a city's</strong>
            <span className="hint">Added on top of the state's income tax, for everyone in the state or only people you pick.</span>
          </span>
        </label>
      </fieldset>
      {kind === "other" && <Field label="What it's called" value={label} maxLength={60} autoComplete="off" onChange={(e) => setLabel(e.target.value)} hint='Shown on pay stubs, like "Philadelphia wage tax".' />}
      <Field label="Rate (%)" inputMode="decimal" value={percent} autoComplete="off" onChange={(e) => setPercent(e.target.value)} hint="A percentage of each paycheck, up to four decimals, like 3.75." />
      {kind === "other" && (
        <>
          <Field label="Yearly wage limit ($, optional)" inputMode="decimal" value={limit} autoComplete="off" onChange={(e) => setLimit(e.target.value)} hint="Only pay up to this much a year is taxed. Leave empty for no limit." />
          <fieldset className="stack">
            <legend className="legend">Who pays it</legend>
            <label className="choice">
              <input type="radio" name={`${id}-who`} checked={!everyone} onChange={() => setEveryone(false)} />
              <span>
                <strong>Only people I pick</strong>
                <span className="hint">Tick it on each person's payroll page, like a city tax for people who live or work there.</span>
              </span>
            </label>
            <label className="choice">
              <input type="radio" name={`${id}-who`} checked={everyone} onChange={() => setEveryone(true)} />
              <span>
                <strong>Everyone who works in the state</strong>
              </span>
            </label>
          </fieldset>
        </>
      )}
      <div className="row">
        <button className="btn" type="submit" disabled={busy}>
          {rate ? "Save rate" : "Add rate"}
        </button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
