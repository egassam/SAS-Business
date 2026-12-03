import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { PAY_FREQUENCIES, PAY_FREQUENCY_LABELS, formatCents, parseDollars, type PayFrequency } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, shortDate, todayIn } from "../lib/dates";
import { payroll, payText, tablesToApprove, type PayrollOverview, type StateAccount, type TaxTables } from "../lib/payroll";

type Message = { kind: "success" | "error"; text: string } | null;
const PERIOD_DAYS: Record<PayFrequency, number> = { weekly: 7, biweekly: 14, semimonthly: 15, monthly: 30 };
const STATUS_LABELS = { draft: "Draft", approved: "Approved", void: "Void" } as const;

/** Payroll home: the business's payroll details, its states, the people it pays, and pay runs. */
export function Payroll() {
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [data, setData] = useState<PayrollOverview | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [editing, setEditing] = useState(false);
  const [taxes, setTaxes] = useState<TaxTables | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    payroll
      .taxTables(business.id)
      .then(setTaxes)
      .catch(() => setTaxes(null));
    payroll
      .overview(business.id)
      .then((d) => {
        setData(d);
        if (!d.settings.saved) setEditing(true);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load payroll." }));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("payroll:manage")) return <Alert kind="error">Only the owner can see payroll.</Alert>;
  const businessId = business.id;
  const today = todayIn(business.timezone);
  const usedStates = data ? [...new Set([...data.people.filter((p) => p.active && p.kind === "employee").map((p) => p.workState), ...data.states.map((s) => s.state)])].sort() : [];
  const stateName = (code: string) => data?.stateList.find((s) => s.code === code)?.name ?? code;

  return (
    <div className="stack">
      <PageTitle sub="Pay your team, with the taxes worked out for you.">Payroll</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data && !message && <p role="status">Loading…</p>}
      {data && (
        <>
          <p className="hint" style={{ margin: 0 }}>
            Federal taxes for {data.years.join(", ")} are built in. State income tax is being added state by state; the list of states shows which are ready. Have your accountant check your
            first pay run.
          </p>
          {taxes && <TaxTablesCard taxes={taxes} />}

          <section className="card stack" aria-labelledby="pr-business">
            <h2 id="pr-business">Your business</h2>
            {editing ? (
              <BusinessForm
                businessId={businessId}
                initial={data.settings}
                onSaved={() => {
                  setEditing(false);
                  setMessage({ kind: "success", text: "Payroll details saved." });
                  load();
                }}
                onCancel={data.settings.saved ? () => setEditing(false) : undefined}
              />
            ) : (
              <>
                <p style={{ margin: 0 }}>
                  <strong>{data.settings.legalName}</strong> · {data.settings.taxIdKind === "ssn" ? `Owner's Social Security number ${data.settings.taxIdMasked}` : `EIN ${data.settings.ein}`}
                  <br />
                  Pays {PAY_FREQUENCY_LABELS[data.settings.payFrequency].toLowerCase()} · Federal taxes deposited {data.settings.depositSchedule === "monthly" ? "monthly" : "semiweekly"}
                </p>
                {data.settings.taxIdKind === "ssn" && (
                  <p className="hint" style={{ margin: 0 }}>
                    {data.people.some((p) => p.active && p.kind === "employee")
                      ? "To pay employees you need an EIN: the IRS doesn't accept a Social Security number on Form 941 or W-2s. Apply free at irs.gov, then enter it here."
                      : "Fine for paying contractors. If you hire employees, you'll need an EIN (free at irs.gov)."}
                  </p>
                )}
                <div>
                  <button className="btn btn-secondary" onClick={() => setEditing(true)}>
                    Change business details
                  </button>
                </div>
              </>
            )}
          </section>

          {data.settings.saved && (
            <>
              <section className="stack" aria-labelledby="pr-people">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h2 id="pr-people">People you pay</h2>
                  <Link className="btn" to="/payroll/people/new">
                    Add a person
                  </Link>
                </div>
                {data.people.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>
                    No one yet. Add employees (paid with taxes taken out) and contractors (paid in full, with a 1099 at year end).
                  </p>
                ) : (
                  <ul className="visit-list">
                    {data.people.map((p) => (
                      <li key={p.id}>
                        <Link className="card more-link" to={`/payroll/people/${p.id}`}>
                          <strong>
                            {p.name}
                            {!p.active && " (no longer paid)"}
                          </strong>
                          <span className="hint">
                            {p.kind === "employee" ? "Employee" : "Contractor"} · {p.workState} · {payText(p.pay)}
                            {p.kind === "employee" && !p.ready && p.active && ` · ${stateName(p.workState)} isn't ready yet`}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {usedStates.length > 0 && (
                <section className="stack" aria-labelledby="pr-states">
                  <h2 id="pr-states">State unemployment</h2>
                  <p className="hint" style={{ margin: 0 }}>
                    Each state gives you your own unemployment tax rate and the year's taxable wage base on a rate notice. Enter them here; the employer pays this tax, not the employee.
                  </p>
                  {usedStates.map((code) => (
                    <StateForm
                      key={code}
                      businessId={businessId}
                      name={stateName(code)}
                      note={data.stateList.find((s) => s.code === code)?.note ?? ""}
                      initial={data.states.find((s) => s.state === code) ?? { state: code, withholdingAccount: "", unemploymentAccount: "", suiRateBps: 0, suiWageBaseCents: 0 }}
                      onDone={(m) => {
                        setMessage(m);
                        if (m?.kind === "success") load();
                      }}
                    />
                  ))}
                </section>
              )}

              <section className="stack" aria-labelledby="pr-runs">
                <h2 id="pr-runs">Pay runs</h2>
                {data.people.some((p) => p.active) && (
                  <RunForm
                    frequency={data.settings.payFrequency}
                    today={today}
                    onStart={async (r) => {
                      try {
                        const { id } = await payroll.startRun(businessId, r);
                        navigate(`/payroll/runs/${id}`);
                      } catch (err) {
                        setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not start the pay run." });
                      }
                    }}
                  />
                )}
                {data.runs.length > 0 && (
                  <ul className="visit-list">
                    {data.runs.map((r) => (
                      <li key={r.id}>
                        <Link className="card more-link" to={`/payroll/runs/${r.id}`}>
                          <strong>
                            Paid {shortDate(r.payDate)} · {STATUS_LABELS[r.status]}
                          </strong>
                          <span className="hint">
                            {shortDate(r.periodStart)} – {shortDate(r.periodEnd)} · {r.people} {r.people === 1 ? "person" : "people"} · {formatCents(r.grossCents)} gross, {formatCents(r.netCents)} take-home
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}

function BusinessForm({ businessId, initial, onSaved, onCancel }: { businessId: string; initial: PayrollOverview["settings"]; onSaved: () => void; onCancel?: () => void }) {
  const [f, setF] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await payroll.saveSettings(businessId, f);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate>
      {error && <Alert kind="error">{error}</Alert>}
      <Field
        label="Legal business name"
        value={f.legalName}
        maxLength={160}
        onChange={(e) => setF({ ...f, legalName: e.target.value })}
        hint={f.taxIdKind === "ssn" ? "Your own name, then DBA and your business name, like Pat Lee DBA Healing Hands." : "As it appears on your IRS letter."}
      />
      <fieldset className="stack">
        <legend className="legend">Business tax ID</legend>
        <label className="choice">
          <input type="radio" name="pr-taxid" checked={f.taxIdKind === "ein"} onChange={() => setF({ ...f, taxIdKind: "ein", ein: initial.taxIdKind === "ein" ? initial.ein : "" })} />
          <span>
            <strong>EIN (Employer Identification Number)</strong>
            <span className="hint">Needed to pay employees. Free from the IRS at irs.gov, in about 10 minutes.</span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="pr-taxid" checked={f.taxIdKind === "ssn"} onChange={() => setF({ ...f, taxIdKind: "ssn", ein: "" })} />
          <span>
            <strong>My Social Security number</strong>
            <span className="hint">For a sole owner (including a DBA) who pays only contractors. It goes on their 1099-NECs.</span>
          </span>
        </label>
      </fieldset>
      {f.taxIdKind === "ein" ? (
        <Field label="EIN" value={f.ein} inputMode="numeric" autoComplete="off" onChange={(e) => setF({ ...f, ein: e.target.value })} hint="Like 12-3456789." />
      ) : (
        <Field
          label="Your Social Security number"
          value={f.ein}
          inputMode="numeric"
          autoComplete="off"
          onChange={(e) => setF({ ...f, ein: e.target.value })}
          hint={initial.taxIdKind === "ssn" && initial.taxIdMasked ? `On file: ${initial.taxIdMasked}. Leave empty to keep it.` : "Kept encrypted, and never shown in full again."}
        />
      )}
      <TextArea label="Business address" rows={2} maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <div className="field-pair">
        <div className="field">
          <label htmlFor="pr-frequency">How often you pay</label>
          <select id="pr-frequency" value={f.payFrequency} onChange={(e) => setF({ ...f, payFrequency: e.target.value as PayFrequency })}>
            {PAY_FREQUENCIES.map((v) => (
              <option key={v} value={v}>
                {PAY_FREQUENCY_LABELS[v]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pr-deposits">Federal tax deposits</label>
          <span id="pr-deposits-hint" className="hint">
            New employers deposit monthly. The IRS tells you if you must deposit semiweekly.
          </span>
          <select id="pr-deposits" aria-describedby="pr-deposits-hint" value={f.depositSchedule} onChange={(e) => setF({ ...f, depositSchedule: e.target.value as "monthly" | "semiweekly" })}>
            <option value="monthly">Monthly</option>
            <option value="semiweekly">Semiweekly</option>
          </select>
        </div>
      </div>
      <div className="row">
        <button className="btn" type="submit" disabled={busy}>
          Save business details
        </button>
        {onCancel && (
          <button className="btn btn-secondary" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

function StateForm({ businessId, name, note, initial, onDone }: { businessId: string; name: string; note: string; initial: StateAccount; onDone: (m: Message) => void }) {
  const [rate, setRate] = useState(initial.suiRateBps ? String(initial.suiRateBps / 100) : "");
  const [base, setBase] = useState(initial.suiWageBaseCents ? String(initial.suiWageBaseCents / 100) : "");
  const [account, setAccount] = useState(initial.unemploymentAccount);
  const [withholding, setWithholding] = useState(initial.withholdingAccount);
  async function save(e: FormEvent) {
    e.preventDefault();
    const pct = Number(rate);
    const baseCents = parseDollars(base || "0");
    if (!rate || !Number.isFinite(pct) || pct < 0 || pct > 20) return onDone({ kind: "error", text: `Enter your ${name} unemployment rate in percent, like 2.7.` });
    if (baseCents === null) return onDone({ kind: "error", text: `Enter the ${name} taxable wage base in dollars, like 9000.` });
    try {
      await payroll.saveState(businessId, { state: initial.state, withholdingAccount: withholding.trim(), unemploymentAccount: account.trim(), suiRateBps: Math.round(pct * 100), suiWageBaseCents: baseCents });
      onDone({ kind: "success", text: `${name} saved.` });
    } catch (err) {
      onDone({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  return (
    <form className="card stack" onSubmit={save} noValidate aria-label={name}>
      <h3 style={{ margin: 0 }}>{name}</h3>
      <p className="hint" style={{ margin: 0 }}>
        {note}
      </p>
      <div className="field-pair">
        <Field label={`${initial.state} unemployment rate (%)`} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        <Field label={`${initial.state} taxable wage base ($)`} inputMode="decimal" value={base} onChange={(e) => setBase(e.target.value)} />
      </div>
      <div className="field-pair">
        <Field label={`${initial.state} unemployment account number`} autoComplete="off" value={account} onChange={(e) => setAccount(e.target.value)} />
        <Field label={`${initial.state} withholding account number (if any)`} autoComplete="off" value={withholding} onChange={(e) => setWithholding(e.target.value)} />
      </div>
      <div>
        <button className="btn btn-secondary" type="submit">
          Save {name}
        </button>
      </div>
    </form>
  );
}

function RunForm({ frequency, today, onStart }: { frequency: PayFrequency; today: string; onStart: (r: { periodStart: string; periodEnd: string; payDate: string }) => Promise<void> }) {
  const [periodEnd, setPeriodEnd] = useState(today);
  const [periodStart, setPeriodStart] = useState(addDays(today, -(PERIOD_DAYS[frequency] - 1)));
  const [payDate, setPayDate] = useState(today);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card stack"
      noValidate
      aria-labelledby="pr-run-title"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onStart({ periodStart, periodEnd, payDate });
        setBusy(false);
      }}
    >
      <h3 id="pr-run-title" style={{ margin: 0 }}>
        Run payroll
      </h3>
      <div className="field-pair">
        <Field label="Pay period starts" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
        <Field label="Pay period ends" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
      </div>
      <Field label="Pay date" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} hint="The day people get paid. Taxes count in this date's year." />
      <div>
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Starting…" : "Start pay run"}
        </button>
      </div>
    </form>
  );
}

/** Which tax tables still need approving, with a link to look them over. */
function TaxTablesCard({ taxes }: { taxes: TaxTables }) {
  const waiting = tablesToApprove(taxes);
  return (
    <section className="card stack" aria-labelledby="pr-taxes">
      <h2 id="pr-taxes">Tax tables</h2>
      {taxes.updateReady.length > 0 && (
        <p style={{ margin: 0 }}>
          <strong>An update with newer tax tables is ready: {taxes.updateReady.join(", ")}.</strong> Run "Update (Windows).bat".
        </p>
      )}
      <p style={{ margin: 0 }}>
        {waiting.length
          ? `Approve before your next pay run: ${waiting.map((t) => t.name).join(", ")}.`
          : "The tax tables your payroll uses are approved."}{" "}
        You or your accountant look over each version, where it came from, and its worked examples.
      </p>
      {taxes.nextYear && (
        <p className="hint" style={{ margin: 0 }}>
          {taxes.nextYear.year} tables not in the app yet: {taxes.nextYear.names.join(", ")}. Update the app and approve them before your first {taxes.nextYear.year} pay date.
        </p>
      )}
      <div>
        <Link className={waiting.length ? "btn" : "btn btn-secondary"} to="/payroll/tax-tables">
          {waiting.length ? "Look over and approve" : "See tax tables"}
        </Link>
      </div>
    </section>
  );
}
