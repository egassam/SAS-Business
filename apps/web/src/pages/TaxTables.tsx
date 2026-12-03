import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { payroll, tablesToApprove, type TaxTable, type TaxTableKeep, type TaxTables as Data } from "../lib/payroll";

const whenText = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const byText = (a: { byYou: boolean; role: string }) => (a.byYou ? "you" : a.role === "bookkeeper" ? "your accountant" : a.role === "owner" ? "the owner" : a.role);
const money = (c: number | null) => (c === null ? "Not worked out" : formatCents(c));

/** The tax tables payroll uses: what's in each version, where it came from, its examples rerun live, and approval by the owner or their accountant. */
export function TaxTables() {
  const { business } = useCurrentBusiness();
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);

  const load = useCallback(() => {
    if (!business) return;
    payroll
      .taxTables(business.id)
      .then(setData)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the tax tables." }));
  }, [business]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("payroll:taxes")) return <Alert kind="error">Only the owner and their accountant can see the tax tables.</Alert>;
  const owner = business.permissions.includes("payroll:manage");
  const needed = data?.tables.filter((t) => t.needed) ?? [];
  const others = data?.tables.filter((t) => !t.needed) ?? [];
  const waiting = data ? tablesToApprove(data) : [];

  return (
    <div className="stack">
      {owner ? <Link to="/payroll">← Payroll</Link> : <Link to="/more">← More</Link>}
      <PageTitle sub="Payroll uses each version of the tax tables only after you or your accountant approve it.">Tax tables</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!data && !message && <p role="status">Loading…</p>}
      {data && (
        <>
          <p style={{ margin: 0 }}>
            The business is responsible for withholding the right amounts. Each version below shows where its numbers came from, and reruns the publication's own worked examples so you can see
            they match. Look them over, or have your accountant do it, before approving.
          </p>
          {data.updateReady.length > 0 && (
            <Alert kind="info">
              An update with newer tax tables is ready: {data.updateReady.join(", ")}. Run "Update (Windows).bat" on the computer that runs the app (or ask whoever set it up), then approve them
              here.
            </Alert>
          )}
          {data.nextYear && (
            <Alert kind="info">
              {data.nextYear.year} tables aren't in the app yet: {data.nextYear.names.join(", ")}. They're added in an app update once each government publishes them (the IRS usually does in
              December). Update the app and approve them here before your first {data.nextYear.year} pay date.
            </Alert>
          )}
          <p style={{ margin: 0 }}>
            <strong>{waiting.length === 0 ? "Everything your payroll needs is approved." : `${waiting.length} ${waiting.length === 1 ? "version needs" : "versions need"} your approval.`}</strong>
          </p>
          {data.keep.map((k) => (
            <KeepCard key={k.id} k={k} businessId={business.id} onKept={(text) => { setMessage({ kind: "success", text }); load(); }} onError={(text) => setMessage({ kind: "error", text })} />
          ))}
          {needed.map((t) => (
            <TableCard key={t.id} t={t} businessId={business.id} onApproved={(name) => { setMessage({ kind: "success", text: `${name} approved.` }); load(); }} onError={(text) => setMessage({ kind: "error", text })} />
          ))}
          {others.length > 0 && (
            <details className="card">
              <summary>
                Other tables in the app ({others.length}), for states where you have no employees now
              </summary>
              <div className="stack" style={{ marginTop: "1rem" }}>
                {others.map((t) => (
                  <TableCard key={t.id} t={t} businessId={business.id} onApproved={(name) => { setMessage({ kind: "success", text: `${name} approved.` }); load(); }} onError={(text) => setMessage({ kind: "error", text })} />
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function TableCard({ t, businessId, onApproved, onError }: { t: TaxTable; businessId: string; onApproved: (name: string) => void; onError: (text: string) => void }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = `tt-${t.id}`;
  const approved = t.approval?.current;
  const hasPrevious = t.checks.some((c) => c.previousCents !== null);

  async function approve() {
    if (!checked) return onError(`Tick the box to say you've looked over ${t.name} first.`);
    setBusy(true);
    try {
      await payroll.approveTaxTable(businessId, t.id, t.revision);
      onApproved(t.name);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not approve.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id} style={{ margin: 0 }}>
        {t.name}
      </h2>
      <p style={{ margin: 0 }}>
        {approved ? (
          <strong>Approved {whenText(t.approval!.at)} by {byText(t.approval!)}.</strong>
        ) : t.approval ? (
          <strong>Updated since it was approved. Waiting for approval.</strong>
        ) : (
          <strong>Waiting for approval.</strong>
        )}
        <br />
        <span className="hint">
          Version {t.revision}, added to the app {whenText(`${t.added}T12:00:00`)}.
        </span>
      </p>
      <p style={{ margin: 0 }}>
        From: {t.source}.{" "}
        <a href={t.url} target="_blank" rel="noopener noreferrer">
          Read the publication<span className="visually-hidden"> for {t.name} (opens in a new tab)</span>
        </a>
      </p>
      <div>
        <h3 style={{ margin: "0 0 0.25rem" }}>What's in it</h3>
        <ul style={{ margin: 0 }}>
          {t.summary.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </div>
      <div>
        <h3 style={{ margin: "0 0 0.25rem" }}>What changed from {t.year - 1}</h3>
        {t.changes.length ? (
          <ul style={{ margin: 0 }}>
            {t.changes.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : t.carriedFrom ? null : (
          <p style={{ margin: 0 }}>This is the first year of these tables in the app.</p>
        )}
        {t.carriedFrom && <p style={{ margin: 0 }}>No changes: the same numbers as {t.carriedFrom}. The link above is the state's notice saying so.</p>}
      </div>
      <div className="stack">
        <h3 style={{ margin: 0 }}>Worked examples, rerun now</h3>
        <p className="hint" style={{ margin: 0 }}>
          {t.allMatch ? `The app's answer matches all ${t.checks.length} to the cent.` : "Some answers don't match. Don't approve; these tables will be corrected in an update."}
        </p>
        {t.closerLook && (
          <p style={{ margin: 0 }}>
            <strong>Look at these more closely.</strong> The publication prints no worked examples, so these were worked by hand from its tables. They catch copying slips, not a misread table:
            compare the numbers under "What's in it" with the publication before approving.
          </p>
        )}
        <div className="table-wrap">
          <table className="report-table">
            <caption className="visually-hidden">Worked examples for {t.name}</caption>
            <thead>
              <tr>
                <th scope="col">Paycheck</th>
                <th scope="col">Expected</th>
                {hasPrevious && <th scope="col">{t.year - 1} tables</th>}
                <th scope="col">App</th>
              </tr>
            </thead>
            <tbody>
              {t.checks.map((c) => (
                <tr key={c.label}>
                  <th scope="row">
                    {c.label}
                    <br />
                    <span className="hint">{c.official ? "From the publication" : "Worked by hand from its tables"}</span>
                  </th>
                  <td>{money(c.expectedCents)}</td>
                  {hasPrevious && <td>{money(c.previousCents)}</td>}
                  <td>
                    {money(c.gotCents)} {c.matches ? "✓ matches" : "✗ doesn't match"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {!approved && t.allMatch && (
        <>
          <label className="choice">
            <input type="checkbox" checked={checked} onChange={() => setChecked(!checked)} />
            <span>
              <strong>I've looked over {t.name}</strong>
              <span className="hint">You (or your accountant) approve these numbers for this business's payroll.</span>
            </span>
          </label>
          <div>
            <button className="btn btn-block" type="button" disabled={busy} onClick={approve}>
              Approve {t.name}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** A state with no tables in the app for a year yet: keep using last year's until new ones arrive. */
function KeepCard({ k, businessId, onKept, onError }: { k: TaxTableKeep; businessId: string; onKept: (text: string) => void; onError: (text: string) => void }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const id = `tk-${k.id}`;
  const [state, year] = [k.name.replace(/ \d{4}$/, ""), k.name.slice(-4)];

  async function keep() {
    if (!checked) return onError(`Tick the box to say ${state} hasn't published ${year} tables, or says they haven't changed.`);
    setBusy(true);
    try {
      await payroll.keepTaxTable(businessId, k.id);
      onKept(`${k.fromName} will be used for ${year} pay dates.`);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id} style={{ margin: 0 }}>
        {k.name}: not in the app yet
      </h2>
      {k.kept && k.keptBy ? (
        <p style={{ margin: 0 }}>
          <strong>
            Using {k.fromName} for {year} pay dates, chosen {whenText(k.keptBy.at)} by {byText(k.keptBy)}.
          </strong>{" "}
          When {k.name} arrives in an update, you'll be asked to approve it, and payroll uses it from then on.
        </p>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            Payroll for {year} pay dates in {state} waits for {k.name}. Many states keep the same tables from year to year. If {state} hasn't published {year} tables, or says they haven't
            changed, you can keep using {k.fromName} until new ones arrive in an update.
          </p>
          <p style={{ margin: 0 }}>
            <strong>Check first.</strong> If {state} did change its tables, keeping {k.fromName} withholds the wrong amount, and the business must make up the difference. Ask your accountant, or
            look on {state}'s revenue department website.
          </p>
          {!k.fromApproved ? (
            <p style={{ margin: 0 }}>Approve {k.fromName} below first.</p>
          ) : (
            <>
              <label className="choice">
                <input type="checkbox" checked={checked} onChange={() => setChecked(!checked)} />
                <span>
                  <strong>
                    {state} hasn't published {year} tables, or says they haven't changed
                  </strong>
                  <span className="hint">You (or your accountant) choose this for this business's payroll.</span>
                </span>
              </label>
              <div>
                <button className="btn btn-block btn-secondary" type="button" disabled={busy} onClick={keep}>
                  Keep using {k.fromName}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
