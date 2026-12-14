import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatCents } from "@sas/core";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { api, ApiError, downloadFile } from "../lib/api";
import { longDate } from "../lib/dates";

interface StatementData {
  business: { name: string; address: string; phone: string; taxId: string; npi: string };
  client: { name: string; dateOfBirth: string };
  from: string;
  to: string;
  lines: Array<{ date: string; service: string; provider: string; providerLicense: string; providerNpi: string; amountCents: number; note: string }>;
  totalCents: number;
}

export interface StatementAsk {
  clientId: string;
  from: string;
  to: string;
}

const localToday = () => new Intl.DateTimeFormat("en-CA").format(new Date());

/**
 * Statements for insurance (owner, 2026-12-14): the client picks whose statement (when several people
 * share the sign-in) and the dates, then sees it to print or save as a PDF.
 */
export function StatementForm(props: { clients: Array<{ id: string; name: string }>; onShow: (ask: StatementAsk) => void }) {
  const today = localToday();
  const several = props.clients.length > 1;
  const [clientId, setClientId] = useState(props.clients[0]?.id ?? "");
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [error, setError] = useState<string | null>(null);

  function show(e: FormEvent) {
    e.preventDefault();
    if (!from || !to) return setError("Choose the first and last dates.");
    if (from > to) return setError("The first date must be on or before the last date.");
    setError(null);
    props.onShow({ clientId, from, to });
  }

  return (
    <section className="card stack" aria-labelledby="statement-title">
      <h2 id="statement-title">Statements for insurance</h2>
      <p className="hint" style={{ margin: 0 }}>
        Your services, dates and what you paid, with a total, to send to your insurance. Print it or save it as a PDF.
      </p>
      <form className="stack" onSubmit={show} noValidate>
        {several && (
          <fieldset>
            <legend className="legend">Whose statement?</legend>
            <div className="choice-list compact-list">
              {props.clients.map((c) => (
                <label key={c.id} className="choice compact">
                  <input type="radio" name="statement-client" checked={clientId === c.id} onChange={() => setClientId(c.id)} />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div className="row">
          <Field label="From" type="date" max={today} value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: "12rem" }} />
          <Field label="To" type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: "12rem" }} />
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        <button className="btn" type="submit" style={{ justifySelf: "start" }}>
          Show statement
        </button>
      </form>
    </section>
  );
}

export function PortalStatement(props: { slug: string; ask: StatementAsk; onBack: () => void; signedOut: (err: unknown) => boolean }) {
  const { slug, ask } = props;
  const [s, setS] = useState<StatementData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const query = `clientId=${ask.clientId}&from=${ask.from}&to=${ask.to}`;

  useEffect(() => {
    api<StatementData>(`/api/portal/${slug}/statement?${query}`)
      .then(setS)
      .catch((err) => {
        if (!props.signedOut(err)) setError(err instanceof ApiError ? err.message : "The statement couldn't be loaded.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, query]);
  useEffect(() => {
    if (s) headingRef.current?.focus();
  }, [s]);

  return (
    <div className="stack">
      <div className="row no-print">
        <button className="btn btn-secondary" type="button" onClick={props.onBack}>
          Back to your client portal
        </button>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!s ? (
        !error && <p role="status">Loading…</p>
      ) : (
        <>
          <div className="row no-print">
            <button className="btn" type="button" onClick={() => window.print()}>
              Print
            </button>
            <a
              className="btn btn-secondary"
              href={`/api/portal/${slug}/statement/pdf?${query}`}
              onClick={(e) => {
                e.preventDefault();
                setError(null);
                downloadFile(`/api/portal/${slug}/statement/pdf?${query}`, "statement.pdf").catch((err) => {
                  if (!props.signedOut(err)) setError(err instanceof ApiError ? err.message : "The PDF couldn't be saved. Please try again.");
                });
              }}
            >
              Save as PDF
            </a>
          </div>
          <article className="card stack statement" aria-labelledby="statement-doc-title">
            <header className="stack" style={{ gap: "0.15rem" }}>
              <strong style={{ fontSize: "1.15rem" }}>{s.business.name}</strong>
              {s.business.address && <span style={{ whiteSpace: "pre-line" }}>{s.business.address}</span>}
              {s.business.phone && <span>{s.business.phone}</span>}
              {s.business.taxId && <span>Tax ID: {s.business.taxId}</span>}
              {s.business.npi && <span>NPI: {s.business.npi}</span>}
            </header>
            <h2 id="statement-doc-title" ref={headingRef} tabIndex={-1} style={{ margin: 0 }}>
              Statement for insurance
            </h2>
            <dl className="answers">
              <dt>Client</dt>
              <dd>{s.client.name}</dd>
              {s.client.dateOfBirth && (
                <>
                  <dt>Date of birth</dt>
                  <dd>{longDate(s.client.dateOfBirth)}</dd>
                </>
              )}
              <dt>Dates of service</dt>
              <dd>
                {longDate(s.from)} to {longDate(s.to)}
              </dd>
            </dl>
            {s.lines.length === 0 ? (
              <p>No services in these dates.</p>
            ) : (
              <table className="statement-table">
                <caption className="visually-hidden">Services</caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Service</th>
                    <th scope="col">Provider</th>
                    <th scope="col" className="num">
                      Paid
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {s.lines.map((l, i) => (
                    <tr key={i}>
                      <td data-label="Date">{longDate(l.date)}</td>
                      <td data-label="Service">
                        {l.service}
                        {l.note && <span className="hint" style={{ display: "block" }}>{l.note}</span>}
                      </td>
                      <td data-label="Provider">
                        {l.provider || "—"}
                        {l.providerLicense && <span style={{ display: "block" }}>License {l.providerLicense}</span>}
                        {l.providerNpi && <span style={{ display: "block" }}>NPI {l.providerNpi}</span>}
                      </td>
                      <td data-label="Paid" className="num">
                        {formatCents(l.amountCents)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={3}>
                      Total paid
                    </th>
                    <td className="num">
                      <strong>{formatCents(s.totalCents)}</strong>
                    </td>
                  </tr>
                </tfoot>
              </table>
            )}
            {s.lines.length === 0 && (
              <p style={{ margin: 0 }}>
                <strong>Total paid: {formatCents(s.totalCents)}</strong>
              </p>
            )}
            <p className="hint" style={{ margin: 0 }}>
              Amounts are what was paid, after discounts and less any refunds. Prepared by {s.business.name}.
            </p>
          </article>
        </>
      )}
    </div>
  );
}
