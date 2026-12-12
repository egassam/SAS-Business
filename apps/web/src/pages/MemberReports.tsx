import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { MEMBER_STATUS_LABEL, WEEKDAY_LONG, WEEKDAY_SHORT, formatCents, hourLabel, monthLabel, toCsv, type MemberStatus } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { memberReports, type AtRiskReport, type BusyReport, type ClassStats, type ClassesReport, type MembersReport, type ReportId } from "../lib/member-reports";

/**
 * Member reports (owner, 2026-12-11): members and dues, busy hours, classes, and members who haven't come in
 * for a while. Owner, admins and managers. Each report downloads as a spreadsheet (CSV).
 */
const PERIODS = [30, 90, 180, 365] as const;
const STATUS_ORDER: MemberStatus[] = ["active", "past_due", "stopped", "frozen", "not_started"];

function download(file: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const money = (c: number) => (c / 100).toFixed(2);
const errText = (e: unknown, what: string) => (e instanceof ApiError ? e.message : `Could not load ${what}.`);

export function MemberReports() {
  const { business } = useCurrentBusiness();
  const allowed = ["owner", "admin", "manager"].includes(business?.role ?? "");
  const owner = business?.permissions.includes("business:manage") ?? false;
  const [days, setDays] = useState<number>(90);
  const [members, setMembers] = useState<MembersReport | null>(null);
  const [busy, setBusy] = useState<BusyReport | null>(null);
  const [cls, setCls] = useState<ClassesReport | null>(null);
  const [risk, setRisk] = useState<AtRiskReport | null>(null);
  const [riskDays, setRiskDays] = useState<number | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ReportId, string>>>({});
  const [note, setNote] = useState<string | null>(null);
  const fail = (id: ReportId, what: string) => (e: unknown) => setErrors((x) => ({ ...x, [id]: errText(e, what) }));

  useEffect(() => {
    if (!business || !allowed) return;
    memberReports.members(business.id).then(setMembers).catch(fail("members", "members and dues"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business, allowed]);
  useEffect(() => {
    if (!business || !allowed) return;
    memberReports.busy(business.id, days).then(setBusy).catch(fail("busy", "busy hours"));
    memberReports.classes(business.id, days).then(setCls).catch(fail("classes", "class reports"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business, allowed, days]);
  useEffect(() => {
    if (!business || !allowed) return;
    memberReports
      .atRisk(business.id, riskDays ?? undefined)
      .then((r) => {
        setRisk(r);
        if (riskDays === null) setRiskDays(r.days);
      })
      .catch(fail("at_risk", "members to check on"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business, allowed, riskDays]);

  if (!business) return null;
  if (!allowed) return <Alert kind="error">Member reports are for the owner, admins and managers.</Alert>;

  function exportCsv(report: ReportId, file: string, header: string[], rows: Array<Array<string | number | null>>) {
    download(file, toCsv(header, rows));
    memberReports.exported(business!.id, report, rows.length).catch(() => {});
  }

  async function saveRiskDays() {
    if (!riskDays) return;
    try {
      await memberReports.saveSettings(business!.id, riskDays);
      setRisk((r) => (r ? { ...r, savedDays: riskDays } : r));
      setNote(`${riskDays} days is now the usual setting.`);
    } catch (e) {
      setNote(errText(e, "the setting"));
    }
  }

  return (
    <div className="stack">
      <p>
        <Link to="/classes">
          <span aria-hidden="true">‹ </span>Group classes
        </Link>{" "}
        ·{" "}
        <Link to="/memberships">Memberships</Link>
      </p>
      <PageTitle>Member reports</PageTitle>

      {/* Members and dues */}
      <Section id="members" title="Members and dues" error={errors.members}>
        {members && (
          <>
            <ul className="stat-row plain-list" aria-label="Memberships now">
              {STATUS_ORDER.filter((s) => s === "active" || members.now[s] > 0).map((s) => (
                <li key={s} className="card stat">
                  <span className="stat-value">{members.now[s]}</span>
                  <span className="hint">{MEMBER_STATUS_LABEL[s]}</span>
                </li>
              ))}
              <li className="card stat">
                <span className="stat-value">{formatCents(members.owedCents)}</span>
                <span className="hint">Owed now</span>
              </li>
            </ul>
            <Table caption="By month (last 12 months)" head={["Month", "New", "Lost", "Members", "Dues", "Card failed"]}>
              {[...members.months].reverse().map((m) => (
                <tr key={m.month}>
                  <th scope="row">
                    <abbr title={monthLabel(m.month)}>{monthLabel(m.month).slice(0, 3)}</abbr> {m.month.slice(0, 4)}
                  </th>
                  <td className="num">{m.gained}</td>
                  <td className="num">{m.lost}</td>
                  <td className="num">{m.members}</td>
                  <td className="num">{formatCents(m.duesCents)}</td>
                  <td className="num">{m.failedPayments ? `${m.failedPayments} (${formatCents(m.failedCents)})` : 0}</td>
                </tr>
              ))}
            </Table>
            <DownloadButton
              label="members and dues"
              onClick={() =>
                exportCsv(
                  "members",
                  `members-and-dues-${members.today}.csv`,
                  ["Month", "Gained", "Lost", "Members", "Dues collected", "Failed card payments", "Failed amount"],
                  members.months.map((m) => [monthLabel(m.month), m.gained, m.lost, m.members, money(m.duesCents), m.failedPayments, money(m.failedCents)]),
                )
              }
            />
          </>
        )}
      </Section>

      <div className="field" style={{ maxWidth: "20rem" }}>
        <label htmlFor="mr-days">Busy hours and classes for</label>
        <select id="mr-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map((d) => (
            <option key={d} value={d}>
              The last {d} days
            </option>
          ))}
        </select>
      </div>

      {/* Busy hours */}
      <Section id="busy" title="Busy hours" error={errors.busy}>
        {busy && <BusyHours r={busy} onDownload={(rows) => exportCsv("busy", `busy-hours-${busy.from}-to-${busy.to}.csv`, ["Hour", ...WEEKDAY_LONG], rows)} />}
      </Section>

      {/* Classes */}
      <Section id="classes" title="Classes" error={errors.classes}>
        {cls &&
          (cls.classes.length === 0 ? (
            <p className="muted">No classes were held in these days.</p>
          ) : (
            <>
              <p className="hint">
                {shortDate(cls.from)} – {shortDate(cls.to)}. Fill rate counts everyone who held a spot (came, no-show, or booked and not marked). Waitlist is people still waiting when class started.
              </p>
              <ClassTable caption="By class" rows={cls.classes} />
              <ClassTable caption="By instructor" rows={cls.instructors} />
              <DownloadButton
                label="class reports"
                onClick={() =>
                  exportCsv(
                    "classes",
                    `classes-${cls.from}-to-${cls.to}.csv`,
                    ["Type", "Name", "Classes held", "Came", "Average per class", "Fill rate %", "No-shows", "No-show %", "Late cancels", "Waitlist"],
                    [...cls.classes.map((c) => ["Class", ...classRow(c)]), ...cls.instructors.map((c) => ["Instructor", ...classRow(c)])],
                  )
                }
              />
            </>
          ))}
      </Section>

      {/* At risk */}
      <Section id="at_risk" title="Members to check on" error={errors.at_risk}>
        {risk && (
          <>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <div className="field">
                <label htmlFor="mr-risk">Haven't come in for</label>
                <select id="mr-risk" value={riskDays ?? risk.days} onChange={(e) => setRiskDays(Number(e.target.value))}>
                  {risk.choices.map((d) => (
                    <option key={d} value={d}>
                      {d} days or more
                    </option>
                  ))}
                </select>
              </div>
              {owner && riskDays !== null && riskDays !== risk.savedDays && (
                <button type="button" className="btn btn-secondary" onClick={saveRiskDays}>
                  Make this the usual
                </button>
              )}
            </div>
            {note && <Alert kind="info">{note}</Alert>}
            {risk.members.length === 0 ? (
              <p className="muted">Everyone has been in within the last {risk.days} days.</p>
            ) : (
              <>
                <p>
                  {risk.members.length} member{risk.members.length === 1 ? "" : "s"} who can come in but haven't in {risk.days} days or more. A call or text often brings them back.
                </p>
                <Table caption="Members to check on, longest away first" head={["Member", "Plan", "Last visit", "Days away"]}>
                  {risk.members.map((m) => (
                    <tr key={`${m.accountId}-${m.clientId}`}>
                      <th scope="row">
                        <Link to={`/clients/${m.clientId}`}>{m.name}</Link>
                        {m.pastDue ? <span className="hint"> · Past due</span> : null}
                      </th>
                      <td>{m.planName}</td>
                      <td>{m.lastVisit ? shortDate(m.lastVisit) : "Never"}</td>
                      <td className="num">{m.daysAway}</td>
                    </tr>
                  ))}
                </Table>
                <DownloadButton
                  label="members to check on"
                  onClick={() =>
                    exportCsv(
                      "at_risk",
                      `members-to-check-on-${risk.today}.csv`,
                      ["Member", "Plan", "Last visit", "Days away", "Past due"],
                      risk.members.map((m) => [m.name, m.planName, m.lastVisit ?? "Never", m.daysAway, m.pastDue ? "Yes" : "No"]),
                    )
                  }
                />
              </>
            )}
          </>
        )}
      </Section>
    </div>
  );
}

const classRow = (c: ClassStats): Array<string | number> => [c.name, c.held, c.attended, c.averagePerClass, c.fillPercent, c.noShows, c.noShowPercent, c.lateCancels, c.waitlisted];

function Section({ id, title, error, children }: { id: string; title: string; error?: string; children: ReactNode }) {
  return (
    <section className="card stack" aria-labelledby={`mr-${id}`}>
      <h2 id={`mr-${id}`}>{title}</h2>
      {error ? <Alert kind="error">{error}</Alert> : children ?? <p role="status">Loading…</p>}
    </section>
  );
}

function Table({ caption, head, children }: { caption: string; head: string[]; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={`${caption} table`} tabIndex={0}>
      <table className="report-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={i === 0 ? undefined : "num"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function ClassTable({ caption, rows }: { caption: string; rows: ClassStats[] }) {
  return (
    <Table caption={caption} head={[caption === "By class" ? "Class" : "Instructor", "Held", "Came", "Average", "Fill rate", "No-shows", "Late cancels", "Waitlist"]}>
      {rows.map((c) => (
        <tr key={c.id}>
          <th scope="row">{c.name}</th>
          <td className="num">{c.held}</td>
          <td className="num">{c.attended}</td>
          <td className="num">{c.averagePerClass}</td>
          <td className="num">{c.fillPercent}%</td>
          <td className="num">
            {c.noShows}
            {c.noShows ? ` (${c.noShowPercent}%)` : ""}
          </td>
          <td className="num">{c.lateCancels}</td>
          <td className="num">{c.waitlisted}</td>
        </tr>
      ))}
    </Table>
  );
}

function DownloadButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="row">
      <button type="button" className="btn btn-secondary" onClick={onClick}>
        Download spreadsheet<span className="visually-hidden"> of {label}</span>
      </button>
    </div>
  );
}

/**
 * Check-ins as a heat map that is also the table: hours down the side (phone first), days across. One hue,
 * lighter for fewer and darker for more, and every count is written in its cell, so nothing depends on color.
 */
function BusyHours({ r, onDownload }: { r: BusyReport; onDownload: (rows: Array<Array<string | number>>) => void }) {
  if (r.total === 0) return <p className="muted">No check-ins in these days yet.</p>;
  const max = Math.max(...r.grid.flat());
  const used = Array.from({ length: 24 }, (_, h) => h).filter((h) => r.grid.some((d) => d[h]! > 0));
  const hours = Array.from({ length: used.at(-1)! - used[0]! + 1 }, (_, i) => used[0]! + i);
  const top = r.grid
    .flatMap((d, w) => d.map((n, h) => ({ w, h, n })))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 3);
  // Four steps of the one hue; the strongest stays light enough for the text color on it.
  const shade = (n: number) => (n === 0 ? undefined : `color-mix(in srgb, var(--primary) ${10 * Math.ceil((n / max) * 4)}%, transparent)`);
  return (
    <>
      <p>
        {r.total} check-in{r.total === 1 ? "" : "s"} from {shortDate(r.from)} to {shortDate(r.to)}. Busiest: {top.map((x) => `${WEEKDAY_LONG[x.w]} ${hourLabel(x.h)} (${x.n})`).join(", ")}.
      </p>
      <p className="hint">Darker means busier. Class check-ins count at the class's start time.</p>
      <div className="table-wrap" role="region" aria-label="Check-ins by hour and day table" tabIndex={0}>
        <table className="report-table busy-table">
          <caption>Check-ins by hour and day</caption>
          <thead>
            <tr>
              <th scope="col">Hour</th>
              {WEEKDAY_SHORT.map((d, i) => (
                <th key={d} scope="col" className="num">
                  <abbr title={WEEKDAY_LONG[i]}>{d}</abbr>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {hours.map((h) => (
              <tr key={h}>
                <th scope="row">{hourLabel(h)}</th>
                {r.grid.map((d, w) => (
                  <td key={w} className="num" style={{ background: shade(d[h]!) }} title={`${WEEKDAY_LONG[w]} ${hourLabel(h)}: ${d[h]} check-in${d[h] === 1 ? "" : "s"}`}>
                    {d[h]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <DownloadButton label="busy hours" onClick={() => onDownload(Array.from({ length: 24 }, (_, h) => [hourLabel(h), ...r.grid.map((d) => d[h]!)]))} />
    </>
  );
}
