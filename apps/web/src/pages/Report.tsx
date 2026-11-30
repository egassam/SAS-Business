import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { REPORTS, formatCents, isReportId, reportPeriods, reportToCsv, type Cell, type ColumnType, type ReportDoc } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { accounting } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { SummaryCards } from "./Accounting";

const show = (c: Cell, type: ColumnType) =>
  c === null ? "" : typeof c === "number" ? (type === "money" ? formatCents(c) : type === "percent" ? `${(c / 10).toFixed(1)}%` : c.toLocaleString("en-US")) : c;

/** One report: period buttons, headline numbers, tables, print and download. */
export function Report() {
  const { reportId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [params, setParams] = useSearchParams();
  const today = todayIn(business?.timezone);
  const periods = reportPeriods(today);
  const meta = REPORTS.find((r) => r.id === reportId);
  const preset = periods.find((p) => p.id === (params.get("period") ?? meta?.period)) ?? null;
  const from = params.get("from") ?? preset?.from ?? periods[0]!.from;
  const to = params.get("to") ?? preset?.to ?? periods[0]!.to;
  const [doc, setDoc] = useState<ReportDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customFrom, setCustomFrom] = useState(from);
  const [customTo, setCustomTo] = useState(to);
  const [showCustom, setShowCustom] = useState(false);
  const businessId = business?.id;

  useEffect(() => {
    if (!businessId || !isReportId(reportId)) return;
    setDoc(null);
    setError(null);
    accounting
      .report(businessId, reportId, from, to)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the report."));
  }, [businessId, reportId, from, to]);

  if (!business) return <p role="status">Loading…</p>;
  if (!meta) return <Alert kind="error">That report doesn't exist.</Alert>;

  function custom(e: FormEvent) {
    e.preventDefault();
    if (!customFrom || !customTo) return;
    setParams({ from: customFrom, to: customTo });
  }

  function download() {
    if (!doc) return;
    const blob = new Blob([reportToCsv(doc)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${doc.id}-${doc.from}-to-${doc.to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const range = from === to ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`;
  const activePreset = !params.get("from") ? preset?.id : periods.find((p) => p.from === from && p.to === to)?.id;

  return (
    <div className="stack report">
      <p className="no-print">
        <Link to="/accounting">
          <span aria-hidden="true">‹ </span>Accounting
        </Link>
      </p>
      <PageTitle sub={range}>{meta.title}</PageTitle>

      <div className="stack no-print" style={{ gap: "0.5rem" }}>
        <div className="chip-row" role="group" aria-label="Period">
          {periods.map((p) => (
            <button key={p.id} className="chip" aria-pressed={activePreset === p.id} onClick={() => { setShowCustom(false); setParams({ period: p.id }); }}>
              {p.label}
            </button>
          ))}
          <button className="chip" aria-pressed={showCustom || (!activePreset && !!params.get("from"))} aria-expanded={showCustom} onClick={() => setShowCustom(!showCustom)}>
            Choose dates
          </button>
        </div>
        {showCustom && (
          <form className="row" onSubmit={custom} style={{ alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 9rem" }}>
              <label htmlFor="rep-from">From</label>
              <input id="rep-from" type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </div>
            <div className="field" style={{ flex: "1 1 9rem" }}>
              <label htmlFor="rep-to">To</label>
              <input id="rep-to" type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </div>
            <button className="btn" type="submit">
              Show report
            </button>
          </form>
        )}
      </div>

      {error && <Alert kind="error">{error}</Alert>}
      {!doc && !error && <p role="status">Loading…</p>}
      {doc && (
        <>
          <SummaryCards doc={doc} />
          {doc.chart && <BarChart chart={doc.chart} />}
          {doc.tables.map((t) => (
            // Wide tables can scroll sideways on a phone: focusable so keyboard users can scroll them too.
            <div key={t.caption} className="table-wrap" role="region" aria-label={`${t.caption} table`} tabIndex={0}>
              <table className="report-table">
                <caption>{t.caption}</caption>
                <thead>
                  <tr>
                    {t.columns.map((c, i) => (
                      <th key={i} scope="col" className={c.type === "text" ? undefined : "num"}>
                        {c.label || <span className="visually-hidden">Item</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {t.rows.map((r, ri) => (
                    <tr key={ri} className={r.style ? `is-${r.style}` : undefined}>
                      {r.cells.map((c, i) =>
                        i === 0 ? (
                          <th key={i} scope="row">
                            {show(c, t.columns[0]!.type)}
                          </th>
                        ) : (
                          <td key={i} className={t.columns[i]!.type === "text" ? undefined : `num${typeof c === "number" && c < 0 ? " is-negative" : ""}`}>
                            {show(c, t.columns[i]!.type)}
                          </td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {doc.notes.map((n) => (
            <p key={n} className="hint">
              {n}
            </p>
          ))}
          <div className="row no-print">
            <button className="btn btn-secondary" onClick={() => window.print()}>
              Print
            </button>
            <button className="btn btn-secondary" onClick={download}>
              Download for Excel (CSV)
            </button>
            {doc.id === "expenses" && business.permissions.includes("finance:write") && (
              <Link className="btn btn-secondary" to="/accounting/expenses">
                Add an expense
              </Link>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Grouped bars (one group per month). The table below holds the same numbers. */
function BarChart({ chart }: { chart: NonNullable<ReportDoc["chart"]> }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...chart.series.flatMap((s) => s.values));
  // A "nice" top for the scale: 1, 2 or 5 times a power of ten (in dollars).
  const step = 10 ** Math.floor(Math.log10(max / 100));
  const top = ([1, 2, 5, 10].map((k) => k * step * 100).find((v) => v >= max) ?? max);
  const ticks = [top, top / 2, 0];
  return (
    <figure className="bar-chart">
      <figcaption id="chart-caption">{chart.caption}</figcaption>
      <ul className="chart-legend" aria-hidden="true">
        {chart.series.map((s, i) => (
          <li key={s.name}>
            <span className={`swatch series-${i}`} />
            {s.name}
          </li>
        ))}
      </ul>
      <div className="chart-plot" role="img" aria-labelledby="chart-caption" aria-describedby="chart-desc">
        <div className="chart-axis" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t}>{formatCents(t).replace(".00", "")}</span>
          ))}
        </div>
        <div className="chart-bars" onPointerLeave={() => setHover(null)}>
          <div className="chart-grid" aria-hidden="true" />
          {chart.labels.map((label, li) => (
            <div key={label} className={`chart-group${hover === li ? " is-hover" : ""}`} onPointerEnter={() => setHover(li)}>
              <div className="chart-cols">
                {chart.series.map((s, si) => (
                  <span key={s.name} className={`chart-bar series-${si}`} style={{ height: `${(s.values[li]! / top) * 100}%` }} />
                ))}
              </div>
              <span className="chart-label" aria-hidden="true">
                {label.slice(0, 1)}
                <span className="chart-label-rest">{label.slice(1, 3)}</span>
              </span>
              {hover === li && (
                <div className="chart-tip" aria-hidden="true">
                  <strong>{label}</strong>
                  {chart.series.map((s, si) => (
                    <span key={s.name}>
                      <span className={`swatch series-${si}`} /> {s.name}: {formatCents(s.values[li]!)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <p id="chart-desc" className="visually-hidden">
        The table below lists the same numbers for each month.
      </p>
    </figure>
  );
}
