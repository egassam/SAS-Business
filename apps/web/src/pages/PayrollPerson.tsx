import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  AZ_PERCENTS,
  DEFAULT_W4,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
  NO_STATE_W4,
  PAYROLL_STATES,
  STATE_FORMS,
  formatCents,
  ownIncomeRate,
  ownRateText,
  parseDollars,
  pickableRates,
  type FederalW4,
  type FilingStatus,
  type OwnTaxRate,
  type PayKind,
  type StateW4,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { payroll } from "../lib/payroll";
import { team, type TeamMember } from "../lib/team";

const dollars = (c: number) => (c ? (c / 100).toFixed(2) : "");

interface Form {
  kind: PayKind;
  name: string;
  email: string;
  address: string;
  tin: string;
  workState: string;
  userId: string;
  hourly: string;
  salary: string;
  perService: string;
  commission: string;
  tipsThroughPayroll: boolean;
  w4: { form: "2020" | "2019"; filingStatus: FilingStatus; multipleJobs: boolean; exempt: boolean; dependents: string; otherIncome: string; deductions: string; extra: string; allowances: string };
  st: {
    onFile: boolean;
    status: string;
    allowances: string;
    allowances2: string;
    allowances3: string;
    allowances4: string;
    allowanceAmount: string;
    percentBps: string;
    extra: string;
    exempt: boolean;
    locality: string;
    localExtra: string;
    rateTable: string;
    ownTaxes: string[];
    ownExtra: string;
    ownExempt: boolean;
  };
  hireDate: string;
  endDate: string;
}

const stForm = (w: StateW4): Form["st"] => ({
  onFile: w.onFile,
  status: w.status,
  allowances: w.allowances ? String(w.allowances) : "",
  allowances2: w.allowances2 ? String(w.allowances2) : "",
  allowances3: w.allowances3 ? String(w.allowances3) : "",
  allowances4: w.allowances4 ? String(w.allowances4) : "",
  allowanceAmount: dollars(w.allowanceCents),
  percentBps: w.percentBps ? String(w.percentBps) : "",
  extra: dollars(w.extraCents),
  exempt: w.exempt,
  locality: w.locality ?? "",
  localExtra: dollars(w.localExtraCents ?? 0),
  rateTable: w.rateTable ?? "",
  ownTaxes: w.ownTaxes ?? [],
  ownExtra: dollars(w.ownExtraCents ?? 0),
  ownExempt: w.ownExempt ?? false,
});

const w4Form = (w: FederalW4): Form["w4"] => ({
  form: w.form,
  filingStatus: w.filingStatus,
  multipleJobs: w.multipleJobs,
  exempt: w.exempt,
  dependents: dollars(w.dependentsCents),
  otherIncome: dollars(w.otherIncomeCents),
  deductions: dollars(w.deductionsCents),
  extra: dollars(w.extraCents),
  allowances: w.allowances ? String(w.allowances) : "",
});

const EMPTY: Form = {
  kind: "employee",
  name: "",
  email: "",
  address: "",
  tin: "",
  workState: "",
  userId: "",
  hourly: "",
  salary: "",
  perService: "",
  commission: "",
  tipsThroughPayroll: true,
  w4: w4Form(DEFAULT_W4),
  st: stForm(NO_STATE_W4),
  hireDate: "",
  endDate: "",
};

/** Add or change someone you pay: who they are, where they work, how they're paid, and their W-4. */
export function PayrollPerson() {
  const { personId } = useParams();
  const isNew = !personId;
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [f, setF] = useState<Form | null>(isNew ? EMPTY : null);
  const [tinMasked, setTinMasked] = useState("");
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [rates, setRates] = useState<OwnTaxRate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  // Loads once per person; a late answer from an earlier load is dropped, so typing is kept.
  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return;
    let current = true;
    team
      .list(businessId)
      .then((t) => current && setMembers(t.members))
      .catch(() => current && setMembers([]));
    payroll
      .ownRates(businessId)
      .then((r) => current && setRates(r.rates))
      .catch(() => current && setRates([]));
    if (isNew) return;
    payroll
      .person(businessId, personId)
      .then((p) => {
        if (!current) return;
        setTinMasked(p.tinMasked ?? "");
        setF({
          kind: p.kind,
          name: p.name,
          email: p.email,
          address: p.address,
          tin: "",
          workState: p.workState,
          userId: p.userId ?? "",
          hourly: dollars(p.hourlyCents),
          salary: dollars(p.salaryCents),
          perService: dollars(p.perServiceCents),
          commission: p.commissionBps ? String(p.commissionBps / 100) : "",
          tipsThroughPayroll: p.tipsThroughPayroll,
          w4: w4Form(p.w4),
          st: stForm(p.stateW4 ?? NO_STATE_W4),
          hireDate: p.hireDate ?? "",
          endDate: p.endDate ?? "",
        });
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load this person."));
    return () => {
      current = false;
    };
  }, [businessId, isNew, personId]);

  if (!business) return <p role="status">Loading…</p>;
  const set = (patch: Partial<Form>) => {
    setSaved(false);
    setF((cur) => (cur ? { ...cur, ...patch } : cur));
  };
  const setW4 = (patch: Partial<Form["w4"]>) => f && set({ w4: { ...f.w4, ...patch } });
  const setSt = (patch: Partial<Form["st"]>) => f && set({ st: { ...f.st, ...patch } });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f || !business) return;
    setError(null);
    const money = (label: string, v: string) => {
      const c = parseDollars(v || "0");
      if (c === null) throw new Error(`Enter ${label} in dollars, like 25.00.`);
      return c;
    };
    let body;
    try {
      if (!f.workState) throw new Error("Choose the state they work in.");
      const pct = Number(f.commission || "0");
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error("Enter the commission as a percent from 0 to 100.");
      const allowances = Number(f.w4.allowances || "0");
      if (!Number.isInteger(allowances) || allowances < 0) throw new Error("Enter allowances as a whole number.");
      const whole = (label: string, v: string) => {
        const n = Number(v || "0");
        if (!Number.isInteger(n) || n < 0 || n > 99) throw new Error(`Enter ${label} as a whole number from 0 to 99.`);
        return n;
      };
      const sf = STATE_FORMS[f.workState];
      const stateW4: StateW4 =
        f.kind === "employee" && sf?.form && f.st.onFile
          ? {
              ...NO_STATE_W4,
              onFile: true,
              status: sf.statuses.length ? f.st.status : "",
              allowances: whole("allowances", f.st.allowances),
              allowances2: whole("allowances", f.st.allowances2),
              allowances3: whole("allowances", f.st.allowances3),
              allowances4: whole("allowances", f.st.allowances4),
              allowanceCents: money("the allowance amount", f.st.allowanceAmount),
              percentBps: f.st.exempt ? 0 : Number(f.st.percentBps || "0"),
              extraCents: money("extra state withholding", f.st.extra),
              exempt: f.st.exempt,
              locality: sf.localities ? f.st.locality : "",
              localExtraCents: sf.localExtra && f.st.locality ? money("extra local withholding", f.st.localExtra) : 0,
              rateTable: sf.fields.some((x) => x.field === "rateTable") ? f.st.rateTable : "",
            }
          : f.kind === "employee" && sf?.localities && f.st.locality
            ? { ...NO_STATE_W4, locality: f.st.locality }
            : NO_STATE_W4;
      const pickable = new Set(pickableRates(f.workState, rates).map((r) => r.id));
      const ownIncome = ownIncomeRate(f.workState, rates);
      const withOwn: StateW4 = {
        ...stateW4,
        ownTaxes: f.kind === "employee" ? f.st.ownTaxes.filter((id) => pickable.has(id)) : [],
        ownExtraCents: f.kind === "employee" && ownIncome && !f.st.ownExempt ? money(`extra state withholding`, f.st.ownExtra) : 0,
        ownExempt: f.kind === "employee" && !!ownIncome && f.st.ownExempt,
      };
      body = {
        kind: f.kind,
        name: f.name.trim(),
        email: f.email.trim(),
        address: f.address.trim(),
        tin: f.tin.trim(),
        workState: f.workState,
        userId: f.userId || null,
        hourlyCents: money("the hourly rate", f.hourly),
        salaryCents: money("the yearly salary", f.salary),
        perServiceCents: money("the amount per service", f.perService),
        commissionBps: Math.round(pct * 100),
        tipsThroughPayroll: f.tipsThroughPayroll,
        w4: {
          form: f.w4.form,
          filingStatus: f.w4.filingStatus,
          multipleJobs: f.w4.form === "2020" && f.w4.multipleJobs,
          exempt: f.w4.exempt,
          dependentsCents: f.w4.form === "2020" ? money("the dependents amount", f.w4.dependents) : 0,
          otherIncomeCents: f.w4.form === "2020" ? money("other income", f.w4.otherIncome) : 0,
          deductionsCents: f.w4.form === "2020" ? money("deductions", f.w4.deductions) : 0,
          extraCents: money("extra withholding", f.w4.extra),
          allowances: f.w4.form === "2019" ? allowances : 0,
        },
        stateW4: withOwn,
        hireDate: f.hireDate || null,
        endDate: f.endDate || null,
      };
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setBusy(true);
    try {
      if (isNew) {
        await payroll.addPerson(business.id, body);
        navigate("/payroll");
      } else {
        await payroll.savePerson(business.id, personId, body);
        setSaved(true);
        if (body.tin) {
          setTinMasked(`•••-••-${body.tin.replace(/\D/g, "").slice(-4)}`);
          set({ tin: "" });
          setSaved(true);
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const state = f?.workState ? PAYROLL_STATES.find((s) => s.code === f.workState) : null;
  const ownIncome = state ? ownIncomeRate(state.code, rates) : null;
  const stateRates = state ? rates.filter((r) => r.state === state.code && r.kind === "other") : [];
  return (
    <div className="stack">
      <Link to="/payroll">← Payroll</Link>
      <PageTitle>{isNew ? "Add someone you pay" : (f?.name ?? "Person")}</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {saved && <Alert kind="success">Saved.</Alert>}
      {!f && !error && <p role="status">Loading…</p>}
      {f && (
        <form className="stack" onSubmit={save} noValidate>
          <fieldset className="card stack">
            <legend className="legend">How they're paid</legend>
            <label className="choice">
              <input type="radio" name="kind" checked={f.kind === "employee"} onChange={() => set({ kind: "employee" })} />
              <span>
                <strong>Employee</strong>
                <span className="hint">Taxes are taken out of each paycheck and you pay employer taxes. They get a W-2.</span>
              </span>
            </label>
            <label className="choice">
              <input type="radio" name="kind" checked={f.kind === "contractor"} onChange={() => set({ kind: "contractor" })} />
              <span>
                <strong>Contractor</strong>
                <span className="hint">Paid in full; they handle their own taxes. They get a 1099-NEC if paid $2,000 or more in a year.</span>
              </span>
            </label>
          </fieldset>

          <section className="card stack" aria-labelledby="pp-who">
            <h2 id="pp-who">Who they are</h2>
            <Field label="Legal name" value={f.name} maxLength={120} autoComplete="off" onChange={(e) => set({ name: e.target.value })} hint="As it appears on their Social Security card." />
            <Field
              label={f.kind === "employee" ? "Social Security number" : "Social Security number or EIN"}
              value={f.tin}
              inputMode="numeric"
              autoComplete="off"
              onChange={(e) => set({ tin: e.target.value })}
              hint={tinMasked ? `On file: ${tinMasked}. Leave empty to keep it.` : "Kept encrypted, and never shown in full again."}
            />
            <Field label="Email (optional)" type="email" value={f.email} maxLength={254} autoComplete="off" onChange={(e) => set({ email: e.target.value })} />
            <TextArea label="Home address" rows={2} maxLength={300} value={f.address} onChange={(e) => set({ address: e.target.value })} hint="Printed on their W-2 or 1099." />
            <div className="field">
              <label htmlFor="pp-state">State they work in</label>
              {state && (
                <span id="pp-state-hint" className="hint">
                  {f.kind !== "employee"
                    ? "Nothing is withheld for contractors, in any state."
                    : ownIncome
                      ? `Your own ${state.name} income tax rate (${ownRateText(ownIncome.ratePpm)}) is used, in place of the app's calculation for ${state.name}.`
                      : state.status === "ready"
                        ? state.note
                        : `The app doesn't calculate ${state.name} yet. Enter your own ${state.name} income tax rate under Payroll → Tax tables to pay employees here.`}
                </span>
              )}
              <select id="pp-state" aria-describedby={state ? "pp-state-hint" : undefined} value={f.workState} onChange={(e) => set({ workState: e.target.value, st: stForm(NO_STATE_W4) })}>
                <option value="">Choose a state</option>
                {PAYROLL_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                    {s.status === "ready" || ownIncomeRate(s.code, rates) ? "" : " (needs your own rate for employees)"}
                  </option>
                ))}
              </select>
            </div>
            {members.length > 0 && (
              <div className="field">
                <label htmlFor="pp-member">On your team as</label>
                <span id="pp-member-hint" className="hint">
                  Links their checkouts, so services, sales and tips fill in on each pay run.
                </span>
                <select id="pp-member" aria-describedby="pp-member-hint" value={f.userId} onChange={(e) => set({ userId: e.target.value })}>
                  <option value="">Not linked</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field-pair">
              <Field label="First day (optional)" type="date" value={f.hireDate} onChange={(e) => set({ hireDate: e.target.value })} />
              <Field label="Last day (optional)" type="date" value={f.endDate} onChange={(e) => set({ endDate: e.target.value })} hint="Once set, they're left off later pay runs." />
            </div>
          </section>

          <section className="card stack" aria-labelledby="pp-pay">
            <h2 id="pp-pay">Pay</h2>
            <p className="hint" style={{ margin: 0 }}>
              Fill in any that apply; leave the rest empty.
            </p>
            <div className="field-pair">
              <Field label="Hourly rate ($)" inputMode="decimal" value={f.hourly} onChange={(e) => set({ hourly: e.target.value })} hint="Overtime is paid at 1.5 times this." />
              <Field label="Yearly salary ($)" inputMode="decimal" value={f.salary} onChange={(e) => set({ salary: e.target.value })} />
            </div>
            <div className="field-pair">
              <Field label="Per service ($)" inputMode="decimal" value={f.perService} onChange={(e) => set({ perService: e.target.value })} />
              <Field label="Commission (%)" inputMode="decimal" value={f.commission} onChange={(e) => set({ commission: e.target.value })} hint="A share of what their services sell for." />
            </div>
            <label className="choice">
              <input type="checkbox" checked={f.tipsThroughPayroll} onChange={() => set({ tipsThroughPayroll: !f.tipsThroughPayroll })} />
              <span>
                <strong>Pay card tips on their paycheck</strong>
                <span className="hint">Tips clients paid through the business are added to their pay (tips are taxed as wages).</span>
              </span>
            </label>
          </section>

          {f.kind === "employee" && (
            <section className="card stack" aria-labelledby="pp-w4">
              <h2 id="pp-w4">Form W-4</h2>
              <p className="hint" style={{ margin: 0 }}>
                Copy what they wrote on their W-4. Keep the signed form with your records.
              </p>
              <div className="field-pair">
                <div className="field">
                  <label htmlFor="pp-w4-form">Which form</label>
                  <select id="pp-w4-form" value={f.w4.form} onChange={(e) => setW4({ form: e.target.value as "2020" | "2019" })}>
                    <option value="2020">2020 or later</option>
                    <option value="2019">2019 or earlier (with allowances)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="pp-w4-status">Filing status (Step 1c)</label>
                  <select id="pp-w4-status" value={f.w4.filingStatus} onChange={(e) => setW4({ filingStatus: e.target.value as FilingStatus })}>
                    {FILING_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {FILING_STATUS_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {f.w4.form === "2020" ? (
                <>
                  <label className="choice">
                    <input type="checkbox" checked={f.w4.multipleJobs} onChange={() => setW4({ multipleJobs: !f.w4.multipleJobs })} />
                    <span>
                      <strong>Step 2(c) is checked</strong>
                      <span className="hint">Two jobs, or married filing jointly with a spouse who works.</span>
                    </span>
                  </label>
                  <div className="field-pair">
                    <Field label="Step 3: dependents ($ per year)" inputMode="decimal" value={f.w4.dependents} onChange={(e) => setW4({ dependents: e.target.value })} />
                    <Field label="Step 4(a): other income ($ per year)" inputMode="decimal" value={f.w4.otherIncome} onChange={(e) => setW4({ otherIncome: e.target.value })} />
                  </div>
                  <div className="field-pair">
                    <Field label="Step 4(b): deductions ($ per year)" inputMode="decimal" value={f.w4.deductions} onChange={(e) => setW4({ deductions: e.target.value })} />
                    <Field label="Step 4(c): extra withholding ($ per paycheck)" inputMode="decimal" value={f.w4.extra} onChange={(e) => setW4({ extra: e.target.value })} />
                  </div>
                </>
              ) : (
                <div className="field-pair">
                  <Field label="Allowances (line 5)" inputMode="numeric" value={f.w4.allowances} onChange={(e) => setW4({ allowances: e.target.value })} />
                  <Field label="Extra withholding (line 6, $ per paycheck)" inputMode="decimal" value={f.w4.extra} onChange={(e) => setW4({ extra: e.target.value })} />
                </div>
              )}
              <label className="choice">
                <input type="checkbox" checked={f.w4.exempt} onChange={() => setW4({ exempt: !f.w4.exempt })} />
                <span>
                  <strong>They wrote "Exempt"</strong>
                  <span className="hint">No federal income tax is taken out. Social Security and Medicare still are. An exempt W-4 must be renewed each year by February 15.</span>
                </span>
              </label>
            </section>
          )}

          {f.kind === "employee" && state && ownIncome && <OwnIncomeSection name={state.name} rate={ownIncome} st={f.st} setSt={setSt} />}
          {f.kind === "employee" && state && !ownIncome && STATE_FORMS[state.code] && <StateFormSection name={state.name} code={state.code} st={f.st} setSt={setSt} />}
          {f.kind === "employee" && state && stateRates.length > 0 && <OwnRatesSection name={state.name} rates={stateRates} st={f.st} setSt={setSt} />}

          <div>
            <button className="btn btn-block" type="submit" disabled={busy}>
              {isNew ? "Add to payroll" : "Save changes"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Where the business entered its own state income tax rate: the employee's extra amount and exempt. */
function OwnIncomeSection({ name, rate, st, setSt }: { name: string; rate: OwnTaxRate; st: Form["st"]; setSt: (p: Partial<Form["st"]>) => void }) {
  return (
    <section className="card stack" aria-labelledby="pp-own-income">
      <h2 id="pp-own-income">{name} withholding</h2>
      <p style={{ margin: 0 }}>
        Your own rate: {ownRateText(rate.ratePpm)} of each paycheck. Change it under Payroll → Tax tables.
      </p>
      <label className="choice">
        <input type="checkbox" checked={st.ownExempt} onChange={() => setSt({ ownExempt: !st.ownExempt })} />
        <span>
          <strong>No {name} income tax for them</strong>
          <span className="hint">Only if they've given you a state form saying they're exempt. Check with them each year that it still applies.</span>
        </span>
      </label>
      {!st.ownExempt && <Field label={`Extra ${name} withholding ($ per paycheck)`} inputMode="decimal" value={st.ownExtra} onChange={(e) => setSt({ ownExtra: e.target.value })} hint="Added to your rate, if they asked for more to be taken out." />}
    </section>
  );
}

/** The business's other rates in this state: those taken from everyone, and those picked per person. */
function OwnRatesSection({ name, rates, st, setSt }: { name: string; rates: OwnTaxRate[]; st: Form["st"]; setSt: (p: Partial<Form["st"]>) => void }) {
  const everyone = rates.filter((r) => r.everyone);
  const pickable = rates.filter((r) => !r.everyone);
  const detail = (r: OwnTaxRate) => `${ownRateText(r.ratePpm)} of pay${r.wageBaseCents ? `, on the first ${formatCents(r.wageBaseCents)} a year` : ""}`;
  const toggle = (id: string) => setSt({ ownTaxes: st.ownTaxes.includes(id) ? st.ownTaxes.filter((x) => x !== id) : [...st.ownTaxes, id] });
  return (
    <section className="card stack" aria-labelledby="pp-own-rates">
      <h2 id="pp-own-rates">Your other {name} rates</h2>
      {everyone.length > 0 && (
        <div>
          <p style={{ margin: 0 }}>Taken from everyone who works in {name}:</p>
          <ul style={{ margin: 0 }}>
            {everyone.map((r) => (
              <li key={r.id}>
                {r.label}: {detail(r)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {pickable.length > 0 && (
        <fieldset className="stack">
          <legend className="legend">Also take out of their pay</legend>
          {pickable.map((r) => (
            <label className="choice" key={r.id}>
              <input type="checkbox" checked={st.ownTaxes.includes(r.id)} onChange={() => toggle(r.id)} />
              <span>
                <strong>{r.label}</strong>
                <span className="hint">{detail(r)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}

/** The employee's state withholding form (or, for a state that uses the federal W-4, a note saying so). */
function StateFormSection({ name, code, st, setSt }: { name: string; code: string; st: Form["st"]; setSt: (p: Partial<Form["st"]>) => void }) {
  const sf = STATE_FORMS[code]!;
  const id = `pp-st-${code}`;
  if (!sf.form) {
    return (
      <section className="card stack" aria-labelledby={id}>
        <h2 id={id}>{name} withholding</h2>
        <p style={{ margin: 0 }}>{sf.noForm} There's no separate state form to fill in.</p>
      </section>
    );
  }
  const isAz = code === "AZ";
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id}>
        {name} Form {sf.form}
      </h2>
      <label className="choice">
        <input type="checkbox" checked={st.onFile} onChange={() => setSt({ onFile: !st.onFile })} />
        <span>
          <strong>They filled out Form {sf.form}</strong>
          <span className="hint">{sf.noForm}</span>
        </span>
      </label>
      {st.onFile && (
        <>
          {sf.statuses.length > 0 && (
            <div className="field">
              <label htmlFor={`${id}-status`}>{sf.statusLabel ?? "Filing status"} on Form {sf.form}</label>
              <select id={`${id}-status`} value={st.status} onChange={(e) => setSt({ status: e.target.value })}>
                <option value="">Choose</option>
                {sf.statuses.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {isAz && !st.exempt && (
            <div className="field">
              <label htmlFor={`${id}-pct`}>Percentage chosen on Form A-4</label>
              <select id={`${id}-pct`} value={st.percentBps} onChange={(e) => setSt({ percentBps: e.target.value })}>
                <option value="">Choose</option>
                {AZ_PERCENTS.map((p) => (
                  <option key={p} value={String(p)}>
                    {(p / 100).toFixed(1)}%
                  </option>
                ))}
              </select>
            </div>
          )}
          {sf.fields.some((x) => x.field === "rateTable") && (
            <div className="field">
              <label htmlFor={`${id}-rate`}>{sf.fields.find((x) => x.field === "rateTable")!.label}</label>
              <select id={`${id}-rate`} aria-describedby={`${id}-rate-hint`} value={st.rateTable} onChange={(e) => setSt({ rateTable: e.target.value })}>
                <option value="">None (go by filing status)</option>
                {["A", "B", "C", "D", "E"].map((r) => (
                  <option key={r} value={r}>
                    Rate {r}
                  </option>
                ))}
              </select>
              <p className="hint" id={`${id}-rate-hint`}>
                {sf.fields.find((x) => x.field === "rateTable")!.hint}
              </p>
            </div>
          )}
          {sf.fields.some((x) => x.field !== "percent" && x.field !== "rateTable") && (
            <div className="field-pair">
              {sf.fields.map((x) =>
                x.field === "allowances" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances} hint={x.hint} onChange={(e) => setSt({ allowances: e.target.value })} />
                ) : x.field === "allowances2" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances2} hint={x.hint} onChange={(e) => setSt({ allowances2: e.target.value })} />
                ) : x.field === "allowances3" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances3} hint={x.hint} onChange={(e) => setSt({ allowances3: e.target.value })} />
                ) : x.field === "allowances4" ? (
                  <Field key={x.field} label={x.label} inputMode="numeric" value={st.allowances4} hint={x.hint} onChange={(e) => setSt({ allowances4: e.target.value })} />
                ) : x.field === "allowanceCents" ? (
                  <Field key={x.field} label={x.label} inputMode="decimal" value={st.allowanceAmount} hint={x.hint} onChange={(e) => setSt({ allowanceAmount: e.target.value })} />
                ) : null,
              )}
            </div>
          )}
          {sf.localExtra && st.locality && <Field label={`${sf.localExtra}, $ per paycheck`} inputMode="decimal" value={st.localExtra} onChange={(e) => setSt({ localExtra: e.target.value })} />}
          {sf.extra && <Field label={`Extra ${name} withholding ($ per paycheck)`} inputMode="decimal" value={st.extra} onChange={(e) => setSt({ extra: e.target.value })} />}
          {sf.exempt && (
            <label className="choice">
              <input type="checkbox" checked={st.exempt} onChange={() => setSt({ exempt: !st.exempt })} />
              <span>
                <strong>{isAz ? "They chose zero withholding" : `They claimed exempt on Form ${sf.form}`}</strong>
                <span className="hint">No {name} income tax is taken out. Check with them each year that it still applies.</span>
              </span>
            </label>
          )}
        </>
      )}
      {sf.localities && sf.localities.length > 6 && (
        <div className="field">
          <label htmlFor={`${id}-local`}>{sf.localityLabel ?? "Local income tax"}</label>
          <select id={`${id}-local`} value={st.locality} required={sf.localityRequired} onChange={(e) => setSt({ locality: e.target.value })}>
            <option value="">Choose</option>
            {sf.localities.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {sf.localities && sf.localities.length <= 6 && (
        <fieldset className="stack">
          <legend className="legend">{sf.localityLabel ?? "Local income tax"}</legend>
          {sf.localities.map((l) => (
            <label className="choice" key={l.id}>
              <input type="radio" name={`${id}-local`} checked={st.locality === l.id} onChange={() => setSt({ locality: l.id })} />
              <span>
                <strong>{l.label}</strong>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}
