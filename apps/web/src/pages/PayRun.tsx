import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { formatCents, parseDollars, type PayWork, type Paycheck } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate, shortDate } from "../lib/dates";
import { payroll, type PayRun as Run, type PayRunLine } from "../lib/payroll";

type Message = { kind: "success" | "error"; text: string } | null;
const STATUS = { draft: "Draft: nothing is paid until you approve it.", approved: "Approved.", void: "Voided. Its expenses were taken out of Accounting." } as const;

/** One pay run: what each person did, their taxes and take-home pay, then approve. */
export function PayRun() {
  const { runId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [run, setRun] = useState<Run | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!business) return;
    payroll
      .run(business.id, runId)
      .then(setRun)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load this pay run." }));
  }, [business, runId]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const businessId = business.id;

  async function act(what: "approve" | "void" | "remove") {
    if (!run) return;
    const ask = { approve: "Approve this pay run? Pay amounts can't be changed after this.", void: "Void this pay run? Its expenses come out of Accounting.", remove: "Delete this draft pay run?" }[what];
    if (!window.confirm(ask)) return;
    setBusy(true);
    setMessage(null);
    try {
      if (what === "approve") {
        setRun(await payroll.approve(businessId, run.id));
        setMessage({ kind: "success", text: "Approved. Wages and employer taxes are now in Accounting as expenses." });
      } else if (what === "void") {
        await payroll.void(businessId, run.id);
        load();
        setMessage({ kind: "success", text: "Pay run voided." });
      } else {
        await payroll.remove(businessId, run.id);
        navigate("/payroll");
      }
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <Link to="/payroll">← Payroll</Link>
      <PageTitle sub={run ? `${shortDate(run.periodStart)} – ${shortDate(run.periodEnd)}` : undefined}>{run ? `Pay run for ${longDate(run.payDate)}` : "Pay run"}</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!run && !message && <p role="status">Loading…</p>}
      {run && (
        <>
          <p style={{ margin: 0 }}>
            <strong>{STATUS[run.status]}</strong>
          </p>
          {run.lines.map((l) => (
            <PersonLine
              key={l.personId}
              line={l}
              runId={run.id}
              editable={run.status === "draft"}
              onSave={async (work) => {
                try {
                  setRun(await payroll.saveLine(businessId, run.id, l.personId, work));
                  setMessage({ kind: "success", text: `${l.name}'s pay updated.` });
                } catch (err) {
                  setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
                }
              }}
            />
          ))}

          <section className="card stack" aria-labelledby="run-totals">
            <h2 id="run-totals">Totals</h2>
            <div className="table-wrap">
              <table className="report-table">
                <tbody>
                  <Row label="Gross pay" cents={run.totals.grossCents} />
                  <Row label="Taken out of pay" cents={run.totals.withheldCents} />
                  <Row label="Take-home pay to send" cents={run.totals.netCents} strong />
                  <Row label="Employer taxes" cents={run.totals.employerTaxesCents} />
                  <Row label="Federal deposit (income tax, Social Security and Medicare)" cents={run.totals.federalDepositCents} />
                  <Row label="Federal unemployment (FUTA)" cents={run.totals.futaCents} />
                  <Row label="State unemployment" cents={run.totals.suiCents} />
                  <Row label="Total cost of this run" cents={run.totals.grossCents + run.totals.employerTaxesCents} strong />
                </tbody>
              </table>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              Pay people by direct deposit from your bank, check or Zelle. Pay the federal deposit through EFTPS (eftps.gov, free) by its due date; FUTA is paid each quarter once it passes $500.
            </p>
          </section>

          <div className="row">
            {run.status === "draft" && (
              <>
                <button className="btn" disabled={busy} onClick={() => act("approve")}>
                  Approve pay run
                </button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => act("remove")}>
                  Delete draft
                </button>
              </>
            )}
            {run.status === "approved" && (
              <button className="btn btn-danger" disabled={busy} onClick={() => act("void")}>
                Void pay run
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, cents, strong }: { label: string; cents: number; strong?: boolean }) {
  return (
    <tr className={strong ? "is-subtotal" : undefined}>
      <th scope="row">{label}</th>
      <td className="num">{formatCents(cents)}</td>
    </tr>
  );
}

const num = (n: number) => (n ? String(n) : "");
const money = (c: number) => (c ? (c / 100).toFixed(2) : "");

function PersonLine({ line, runId, editable, onSave }: { line: PayRunLine; runId: string; editable: boolean; onSave: (w: PayWork) => Promise<void> }) {
  const r = line.rates;
  const [hours, setHours] = useState(num(line.work.hours));
  const [overtime, setOvertime] = useState(num(line.work.overtimeHours));
  const [services, setServices] = useState(num(line.work.services));
  const [sales, setSales] = useState(money(line.work.serviceSalesCents));
  const [tips, setTips] = useState(money(line.work.tipsCents));
  const [bonus, setBonus] = useState(money(line.work.bonusCents));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = line.check;
  const id = `line-${line.personId}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const h = Number(hours || "0");
    const o = Number(overtime || "0");
    const s = Number(services || "0");
    const cents = [parseDollars(sales || "0"), parseDollars(tips || "0"), parseDollars(bonus || "0")];
    if (![h, o].every((n) => Number.isFinite(n) && n >= 0 && n <= 744)) return setError("Enter hours as a number, like 38.5.");
    if (!Number.isInteger(s) || s < 0) return setError("Enter services as a whole number.");
    if (cents.some((v) => v === null)) return setError("Enter dollar amounts like 125.00.");
    setBusy(true);
    await onSave({ hours: h, overtimeHours: o, services: s, serviceSalesCents: cents[0]!, tipsCents: cents[1]!, bonusCents: cents[2]! });
    setBusy(false);
  }

  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id}>{line.name}</h2>
      <p className="hint" style={{ margin: 0 }}>
        {line.kind === "employee" ? `Employee · ${line.workState}` : "Contractor · nothing withheld"}
      </p>
      {editable && (
        <form className="stack" onSubmit={save} noValidate aria-label={`${line.name}'s work`}>
          {error && <Alert kind="error">{error}</Alert>}
          <div className="field-pair">
            {r.hourlyCents > 0 && <Field label={`${line.name}: hours`} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} />}
            {r.hourlyCents > 0 && line.kind === "employee" && (
              <Field label={`${line.name}: overtime hours`} inputMode="decimal" value={overtime} onChange={(e) => setOvertime(e.target.value)} hint="Over 40 in a week." />
            )}
            {(r.perServiceCents > 0 || r.commissionBps > 0) && <Field label={`${line.name}: services done`} inputMode="numeric" value={services} onChange={(e) => setServices(e.target.value)} />}
            {r.commissionBps > 0 && <Field label={`${line.name}: what those services sold for ($)`} inputMode="decimal" value={sales} onChange={(e) => setSales(e.target.value)} />}
            {line.tipsThroughPayroll && <Field label={`${line.name}: tips ($)`} inputMode="decimal" value={tips} onChange={(e) => setTips(e.target.value)} />}
            <Field label={`${line.name}: bonus or other pay ($)`} inputMode="decimal" value={bonus} onChange={(e) => setBonus(e.target.value)} />
          </div>
          <div>
            <button className="btn btn-secondary" type="submit" disabled={busy}>
              Update {line.name}'s pay
            </button>
          </div>
        </form>
      )}
      <CheckTable check={c} caption={`${line.name}'s paycheck`} />
      <div className="no-print">
        <Link to={`/payroll/runs/${runId}/stub/${line.personId}`}>
          {line.name}'s pay stub<span className="visually-hidden"> (printable)</span>
        </Link>
      </div>
    </section>
  );
}

/** The earnings, what's taken out, and take-home pay. Shared with the pay stub. */
export function CheckTable({ check: c, caption }: { check: Paycheck; caption: string }) {
  const earn: [string, number][] = [
    ["Regular hours", c.regularCents],
    ["Overtime", c.overtimeCents],
    ["Salary", c.salaryCents],
    ["Per service", c.perServiceCents],
    ["Commission", c.commissionCents],
    ["Tips", c.tipsCents],
    ["Bonus and other", c.bonusCents],
  ];
  const taken: [string, number][] = [
    ["Federal income tax", c.federalIncomeTaxCents],
    ["Social Security", c.socialSecurityCents],
    ["Medicare", c.medicareCents + c.additionalMedicareCents],
    ["State income tax", c.stateIncomeTaxCents],
    // Disability, family leave and city income tax (older checks have none).
    ...(c.stateDeductions ?? []).map((d): [string, number] => [d.label, d.cents]),
  ];
  return (
    <div className="table-wrap">
      <table className="report-table">
        <caption className="visually-hidden">{caption}</caption>
        <tbody>
          {earn
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <Row key={k} label={k} cents={v} />
            ))}
          <Row label="Gross pay" cents={c.grossCents} strong />
          {taken
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <Row key={k} label={k} cents={-v} />
            ))}
          <Row label="Take-home pay" cents={c.netCents} strong />
        </tbody>
      </table>
    </div>
  );
}
