import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { EST_FILING_STATUSES, EST_FILING_STATUS_LABELS, formatCents, parseDollars, parsePercentBps, type EstFilingStatus, type EstTaxMethod } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { ApiError } from "../lib/api";
import { shortDate } from "../lib/dates";
import { estTax, type EstTaxPersonResult, type EstTaxSummary } from "../lib/estimated-tax";

type Msg = { kind: "success" | "error" | "info"; text: string } | null;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const dollars = (cents: number) => (cents ? (cents / 100).toFixed(2) : "");
const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const wrap = { whiteSpace: "normal", maxWidth: "100%", overflowWrap: "anywhere" } as const;

/** The tax year to open first: last year's until its January payment is due, then this year's. */
export function estTaxDefaultYear(today: string): number {
  const y = Number(today.slice(0, 4));
  return today.slice(5) <= "01-15" ? y - 1 : y;
}

/**
 * Quarterly estimated taxes (Replace QuickBooks part 7, owner 2026-12-16): what to pay each quarter, worked out
 * from this year's profit or last year's tax, the due dates, and the payments made. An estimate, not tax advice.
 */
export function EstTaxView({ businessId, today, canWrite }: { businessId: string; today: string; canWrite: boolean }) {
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(estTaxDefaultYear(today));
  const [data, setData] = useState<EstTaxSummary | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [formKey, setFormKey] = useState(0);
  const load = useCallback(() => {
    setData(null);
    estTax
      .summary(businessId, year)
      .then(setData)
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not work out your estimated taxes.") }));
  }, [businessId, year]);
  useEffect(load, [load]);
  const done = (text: string) => {
    setMsg({ kind: "success", text });
    setFormKey((k) => k + 1);
    load();
  };
  const corp = data?.entityType === "c_corp";

  return (
    <>
      <Alert kind="info">
        An estimate, not tax advice. It leaves out credits and most deductions, so check the amounts with your accountant before you pay. Pay the IRS at
        irs.gov/payments (Direct Pay or EFTPS).
      </Alert>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="field">
        <label htmlFor="est-year">Tax year</label>
        <select id="est-year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[thisYear + 1, thisYear, thisYear - 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      {!data && <p role="status">Loading…</p>}
      {data && (
        <>
          {!data.tableExact && (
            <p className="hint" style={{ margin: 0 }}>
              Uses the {data.tableYear} federal brackets and standard deduction until the {data.year} figures are added.
            </p>
          )}
          <dl className="summary-cards">
            <div className="summary-card">
              <dt>Profit so far ({data.basis === "cash" ? "cash" : "accrual"} basis)</dt>
              <dd>{formatCents(data.profitSoFar)}</dd>
            </div>
            <div className="summary-card">
              <dt>{data.days >= data.daysInYear ? "Profit for the year" : "Projected for the year"}</dt>
              <dd>{formatCents(data.projectedProfit)}</dd>
            </div>
          </dl>
          <p className="hint" style={{ margin: 0 }}>
            {data.days === 0
              ? "The year hasn't started yet, so there's no profit to project. The safe harbor works from last year's tax."
              : data.days >= data.daysInYear
                ? `The whole year's taxable profit from your books.`
                : `Taxable profit from your books through ${shortDate(data.through)} (${data.days} of ${data.daysInYear} days), stretched to the full year.`}
          </p>
          {data.needsOwners && (
            <Alert kind="info">
              Add the {data.entityType === "partnership" ? "partners" : "shareholders"} and their shares in <Link to="/accounting/books/settings">Books settings</Link> first: each
              one's tax is worked out on their share.
            </Alert>
          )}
          {data.entityType === "s_corp" && data.people.length > 0 && (
            <p className="hint" style={{ margin: 0 }}>
              S corporation owners pay income tax on their share of the profit, with no self-employment tax on it. Tax on your wages is withheld through payroll.
            </p>
          )}
          {data.people.map((p) => (
            <PersonCard key={p.idx} p={p} data={data} />
          ))}
          {canWrite && data.people.length > 0 && <SettingsForm key={`s-${year}-${formKey}`} businessId={businessId} data={data} onDone={done} />}
          {canWrite && data.people.length > 0 && <PaymentForm key={`p-${year}-${formKey}`} businessId={businessId} data={data} today={today} onDone={done} />}
          <Payments businessId={businessId} data={data} canWrite={canWrite} corp={corp} onDone={done} onError={(text) => setMsg({ kind: "error", text })} />
        </>
      )}
    </>
  );
}

function PersonCard({ p, data }: { p: EstTaxPersonResult; data: EstTaxSummary }) {
  const corp = data.entityType === "c_corp";
  const many = data.people.length > 1;
  const headId = `est-person-${p.idx}`;
  return (
    <section className="card stack" aria-labelledby={headId}>
      <h2 id={headId} style={{ margin: 0 }}>
        {corp ? "The corporation's tax" : many ? `${p.name} (${pct(p.shareBps)} share)` : "Your tax"}
      </h2>
      <dl className="stack" style={{ margin: 0 }}>
        <Row label={corp ? "Profit for the year" : many ? "Their share of the profit" : "Your profit for the year"} value={formatCents(p.businessIncome)} />
        {!corp && data.entityType !== "s_corp" && <Row label="Self-employment tax (Social Security and Medicare)" value={formatCents(p.seTax)} />}
        <Row label={corp ? "Corporate income tax (21%)" : `Income tax on it (${EST_FILING_STATUS_LABELS[p.choices.status].toLowerCase()})`} value={formatCents(p.incomeTax)} />
        <Row label="Federal for the year, from this year's profit" value={formatCents(p.projectedTax)} />
        <Row label="Federal for the year, safe harbor" value={p.safeHarborTax === null ? "Enter last year's tax" : formatCents(p.safeHarborTax)} />
        {data.settings.stateRateBps > 0 && <Row label={`State for the year (${pct(data.settings.stateRateBps)})`} value={formatCents(p.stateAnnual)} />}
      </dl>
      <p className="hint" style={{ margin: 0 }}>
        {p.usedMethod === "safe_harbor"
          ? "Using the safe harbor: paying this on time avoids the IRS underpayment penalty even if this year's profit is higher."
          : data.settings.method === "safe_harbor"
            ? "Using this year's profit until last year's tax is entered."
            : "Using this year's profit. As the year goes on, the amounts follow your books."}
      </p>
      <h3 style={{ margin: 0 }}>Each quarter</h3>
      <ul className="visit-list">
        {p.federal.map((q, i) => {
          const st = p.state[i]!;
          return (
            <li key={q.quarter} className="card stack">
              <strong>
                Quarter {q.quarter}: due {shortDate(q.due)}
                {q.due < data.today && q.paid === 0 && q.suggested > 0 ? " (past due)" : ""}
              </strong>
              <span>
                Federal: {formatCents(q.suggested)} suggested{q.paid ? `, ${formatCents(q.paid)} paid` : ""}
              </span>
              {data.settings.stateRateBps > 0 && (
                <span>
                  State: {formatCents(st.suggested)} suggested{st.paid ? `, ${formatCents(st.paid)} paid` : ""}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "0 1rem" }}>
      <dt style={{ minWidth: 0, overflowWrap: "anywhere" }}>{label}</dt>
      <dd style={{ margin: 0, fontWeight: 600 }}>{value}</dd>
    </div>
  );
}

function SettingsForm({ businessId, data, onDone }: { businessId: string; data: EstTaxSummary; onDone: (t: string) => void }) {
  const corp = data.entityType === "c_corp";
  const [method, setMethod] = useState<EstTaxMethod>(data.settings.method);
  const [state, setState] = useState(data.settings.stateRateBps ? String(data.settings.stateRateBps / 100) : "");
  const [people, setPeople] = useState(
    data.people.map((p) => ({
      idx: p.idx,
      name: p.name,
      status: p.choices.status,
      otherIncome: dollars(p.choices.otherIncome),
      otherDeductions: dollars(p.choices.otherDeductions),
      lastYearTax: p.choices.lastYearTax === null ? "" : (p.choices.lastYearTax / 100).toFixed(2),
      lastYearIncome: dollars(p.choices.lastYearIncome),
      withholding: dollars(p.choices.withholding),
    })),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (i: number, k: string, v: string) => setPeople((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const many = people.length > 1;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const stateRateBps = state.trim() === "" ? 0 : parsePercentBps(state);
    if (stateRateBps === null || stateRateBps > 2000) return setError("Enter your state's rate from 0 to 20, like 4.5, or leave it empty.");
    const out = [];
    for (const p of people) {
      const who = many ? ` for ${p.name}` : "";
      const amt = (v: string, what: string) => {
        if (!v.trim()) return 0;
        const c = parseDollars(v);
        if (c === null) throw new Error(`Enter ${what}${who} in dollars, or leave it empty.`);
        return c;
      };
      try {
        out.push({
          idx: p.idx,
          status: p.status,
          otherIncome: amt(p.otherIncome, "other income"),
          otherDeductions: amt(p.otherDeductions, "other deductions"),
          lastYearTax: p.lastYearTax.trim() ? amt(p.lastYearTax, "last year's tax") : null,
          lastYearIncome: amt(p.lastYearIncome, "last year's income"),
          withholding: amt(p.withholding, "tax withheld"),
        });
      } catch (err) {
        return setError((err as Error).message);
      }
    }
    if (method === "safe_harbor" && out.some((p) => p.lastYearTax === null)) return setError(`Enter last year's total tax${many ? " for everyone" : ""} to use the safe harbor.`);
    setBusy(true);
    try {
      await estTax.save(businessId, data.year, { method, stateRateBps, people: out });
      onDone(`Saved your ${data.year} estimated tax choices.`);
    } catch (err) {
      setError(errText(err, "Could not save."));
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="est-settings-title">
      <h2 id="est-settings-title" style={{ margin: 0 }}>
        Your {data.year} choices
      </h2>
      {!data.settings.saved && (
        <p className="hint" style={{ margin: 0 }}>
          Save once to get a reminder email 7 days before each due date, and a card on your home screen until it's paid.
        </p>
      )}
      <form className="stack" onSubmit={save} noValidate>
        <fieldset className="stack">
          <legend>How to work it out</legend>
          <label className="choice">
            <input type="radio" name="est-method" value="projection" checked={method === "projection"} onChange={() => setMethod("projection")} />
            <span>From this year's profit so far, projected to the full year</span>
          </label>
          <label className="choice">
            <input type="radio" name="est-method" value="safe_harbor" checked={method === "safe_harbor"} onChange={() => setMethod("safe_harbor")} />
            <span>{corp ? "Safe harbor: last year's tax, split in four" : "Safe harbor: last year's total tax (110% if your income was over $150,000), split in four"}</span>
          </label>
        </fieldset>
        <Field id="est-state" label="State income tax rate (%), optional" hint="Leave empty if your state has none or you pay it another way." inputMode="decimal" value={state} onChange={(e) => setState(e.target.value)} autoComplete="off" />
        {people.map((p, i) => (
          <fieldset key={p.idx} className="stack">
            <legend>{corp ? "The corporation" : many ? p.name : "You"}</legend>
            {!corp && (
              <div className="field">
                <label htmlFor={`est-status-${p.idx}`}>Filing status</label>
                <select id={`est-status-${p.idx}`} value={p.status} onChange={(e) => set(i, "status", e.target.value as EstFilingStatus)}>
                  {EST_FILING_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {EST_FILING_STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {!corp && (
              <Field id={`est-other-${p.idx}`} label="Other income this year (optional)" hint="A spouse's wages, interest. Only the extra tax your business adds is counted." inputMode="decimal" value={p.otherIncome} onChange={(e) => set(i, "otherIncome", e.target.value)} autoComplete="off" />
            )}
            {!corp && (
              <Field id={`est-deduct-${p.idx}`} label="Deductions beyond the standard deduction (optional)" hint="Like retirement savings or the 20% business income deduction, if your accountant says so." inputMode="decimal" value={p.otherDeductions} onChange={(e) => set(i, "otherDeductions", e.target.value)} autoComplete="off" />
            )}
            <Field id={`est-last-${p.idx}`} label={corp ? "Last year's total tax" : "Last year's total federal tax"} hint={corp ? undefined : "The total tax line of last year's Form 1040."} inputMode="decimal" value={p.lastYearTax} onChange={(e) => set(i, "lastYearTax", e.target.value)} autoComplete="off" />
            {!corp && (
              <Field id={`est-agi-${p.idx}`} label="Last year's adjusted gross income" hint="Decides 100% or 110% for the safe harbor." inputMode="decimal" value={p.lastYearIncome} onChange={(e) => set(i, "lastYearIncome", e.target.value)} autoComplete="off" />
            )}
            {!corp && (
              <Field id={`est-withheld-${p.idx}`} label="Federal tax withheld this year from a job (optional)" hint="Counts toward the safe harbor." inputMode="decimal" value={p.withholding} onChange={(e) => set(i, "withholding", e.target.value)} autoComplete="off" />
            )}
          </fieldset>
        ))}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-block" disabled={busy}>
          {busy ? "Saving…" : "Save choices"}
        </button>
      </form>
    </section>
  );
}

function PaymentForm({ businessId, data, today, onDone }: { businessId: string; data: EstTaxSummary; today: string; onDone: (t: string) => void }) {
  const next = data.people[0]!.federal.find((q) => q.paid === 0 && q.suggested > 0)?.quarter ?? 1;
  const [quarter, setQuarter] = useState(String(next));
  const [owner, setOwner] = useState(String(data.people[0]!.idx));
  const [kind, setKind] = useState<"federal" | "state">("federal");
  const [paidOn, setPaidOn] = useState(today);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const person = data.people.find((p) => String(p.idx) === owner) ?? data.people[0]!;
  const suggested = (kind === "federal" ? person.federal : person.state)[Number(quarter) - 1]?.suggested ?? 0;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollars(amount);
    if (!cents || cents <= 0) return setError("Enter the amount paid.");
    if (!paidOn) return setError("Choose the date paid.");
    setBusy(true);
    try {
      await estTax.addPayment(businessId, data.year, { quarter: Number(quarter), ownerIdx: person.idx, kind, paidOn, amountCents: cents });
      onDone(`Recorded ${formatCents(cents)} ${kind} for quarter ${quarter} of ${data.year}.`);
    } catch (err) {
      setError(errText(err, "Could not record the payment."));
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="est-pay-title">
      <h2 id="est-pay-title" style={{ margin: 0 }}>
        Record a payment
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        This keeps track of what's paid. If it came from the business account, also record it as owner money taken out (or sort the bank line that way).
      </p>
      <form className="stack" onSubmit={save} noValidate>
        <div className="row">
          <div className="field">
            <label htmlFor="est-pay-quarter">Quarter</label>
            <select id="est-pay-quarter" value={quarter} onChange={(e) => setQuarter(e.target.value)}>
              {data.dues.map((d, i) => (
                <option key={d} value={i + 1}>
                  Quarter {i + 1} (due {shortDate(d)})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="est-pay-kind">Paid to</label>
            <select id="est-pay-kind" value={kind} onChange={(e) => setKind(e.target.value as "federal" | "state")}>
              <option value="federal">The IRS (federal)</option>
              <option value="state">The state</option>
            </select>
          </div>
        </div>
        {data.people.length > 1 && (
          <div className="field">
            <label htmlFor="est-pay-owner">Whose payment</label>
            <select id="est-pay-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
              {data.people.map((p) => (
                <option key={p.idx} value={p.idx}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="row">
          <Field id="est-pay-date" label="Date paid" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          <Field id="est-pay-amount" label="Amount paid" hint={suggested ? `Suggested: ${formatCents(suggested)}` : undefined} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
        </div>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-block" disabled={busy} style={wrap}>
          {busy ? "Saving…" : "Record payment"}
        </button>
      </form>
    </section>
  );
}

function Payments({ businessId, data, canWrite, corp, onDone, onError }: { businessId: string; data: EstTaxSummary; canWrite: boolean; corp: boolean; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const name = (idx: number) => data.people.find((p) => p.idx === idx)?.name ?? "";
  async function remove(id: string) {
    setBusy(id);
    try {
      await estTax.removePayment(businessId, data.year, id);
      onDone("Removed the payment.");
    } catch (err) {
      onError(errText(err, "Could not remove the payment."));
    }
    setBusy(null);
  }
  return (
    <section className="stack" aria-labelledby="est-paid-title">
      <h2 id="est-paid-title" style={{ margin: 0 }}>
        Payments made for {data.year}
      </h2>
      {data.payments.length === 0 ? (
        <p className="muted">None recorded yet.</p>
      ) : (
        <ul className="visit-list">
          {data.payments.map((x) => (
            <li key={x.id} className="card row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
              <span>
                {shortDate(x.paidOn)}: {formatCents(x.amountCents)} {x.kind === "federal" ? "federal" : "state"}, quarter {x.quarter}
                {!corp && data.people.length > 1 ? ` (${name(x.ownerIdx)})` : ""}
              </span>
              {canWrite && (
                <button type="button" className="btn btn-secondary" disabled={busy === x.id} onClick={() => remove(x.id)} aria-label={`Remove the ${formatCents(x.amountCents)} payment of ${shortDate(x.paidOn)}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
