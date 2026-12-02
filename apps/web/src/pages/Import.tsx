import { useEffect, useState, type ChangeEvent } from "react";
import { unzipSync } from "fflate";
import {
  describeSchedule,
  detectClientColumns,
  findHeaderRow,
  matchClientByTitle,
  parseCsv,
  parseIcs,
  readXls,
  rowsToClients,
  sameClientName,
  XlsError,
  type ClientColumns,
  type ImportedClient,
  type ImportedEvent,
  formatCents,
  parseCustomerBalances,
  type CustomerBalance,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { balances as balanceApi, credit as creditApi } from "../lib/pos";
import { scheduling, type Client, type StaffMember } from "../lib/scheduling";
import { useSession } from "../lib/session";

/**
 * Imports from QuickBooks (customer list) and Google Calendar (export file).
 * Files are read here, in the browser. Only the rows the person approves are
 * sent to No SAS Business.
 */
export function Import() {
  const { business } = useCurrentBusiness();
  const [clients, setClients] = useState<Client[]>([]);
  const reloadClients = () => business && scheduling.clients(business.id).then((r) => setClients(r.clients));
  useEffect(() => {
    void reloadClients();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);
  if (!business) return <p role="status">Loading…</p>;
  return (
    <div className="stack">
      <PageTitle sub="Your files are read on this device. Nothing is saved until you choose Import, and only the rows you keep are saved.">Import</PageTitle>
      <ClientImport businessId={business.id} existing={clients} onImported={reloadClients} />
      <CalendarImport businessId={business.id} timezone={business.timezone} clients={clients} onImported={reloadClients} />
      {(business.permissions.includes("business:manage") || business.permissions.includes("finance:write")) && (
        <CreditImport businessId={business.id} timezone={business.timezone} clients={clients} />
      )}
    </div>
  );
}

// ---- Clients from QuickBooks -------------------------------------------------------

const COLUMN_FIELDS: Array<[keyof ClientColumns, string]> = [
  ["name", "Name column"],
  ["firstName", "First name column (if names are split)"],
  ["lastName", "Last name column (if names are split)"],
  ["phone", "Phone column"],
  ["email", "Email column"],
];

/** Rows of an HTML table (some programs save "Excel" files as a web page). */
function htmlTableRows(text: string): string[][] {
  const doc = new DOMParser().parseFromString(text, "text/html");
  return [...doc.querySelectorAll("tr")].map((tr) => [...tr.querySelectorAll("th,td")].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim()));
}

/** Rows of an Excel 2003 XML spreadsheet (SpreadsheetML). */
function spreadsheetMlRows(text: string): string[][] {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const rows: string[][] = [];
  for (const row of [...doc.getElementsByTagName("*")].filter((e) => e.localName === "Row")) {
    const out: string[] = [];
    for (const cell of [...row.children].filter((e) => e.localName === "Cell")) {
      const index = cell.getAttribute("ss:Index") ?? cell.getAttributeNS("urn:schemas-microsoft-com:office:spreadsheet", "Index");
      if (index) while (out.length < Number(index) - 1) out.push("");
      out.push(([...cell.children].find((e) => e.localName === "Data")?.textContent ?? "").trim());
    }
    rows.push(out);
  }
  return rows;
}

/**
 * Reads a customer list. QuickBooks and other programs save lists as CSV,
 * .xlsx, or ".xls" files that may really be a web page, an Excel 2003 XML
 * file or a genuine old Excel file, so the content is checked, not the name.
 */
async function readSpreadsheet(file: File): Promise<string[][]> {
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // .xlsx (even if named .xls)
  const isOldExcel = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (isZip) {
    const { readSheet } = await import("read-excel-file/browser");
    const data = await readSheet(file);
    return data.map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell))));
  }
  if (isOldExcel) {
    try {
      return readXls(new Uint8Array(await file.arrayBuffer()));
    } catch (err) {
      throw new Error(
        `${err instanceof XlsError ? err.message : "This Excel file could not be read."} If it keeps happening, upload the file to Google Sheets and choose File, Download, CSV, then choose the CSV file here.`,
      );
    }
  }
  const text = await file.text();
  const head = text.slice(0, 2000).toLowerCase();
  if (head.includes("urn:schemas-microsoft-com:office:spreadsheet")) return spreadsheetMlRows(text);
  if (head.includes("<table") || head.includes("<html")) return htmlTableRows(text);
  return parseCsv(text);
}

function ClientImport({ businessId, existing, onImported }: { businessId: string; existing: Client[]; onImported: () => void }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [columns, setColumns] = useState<ClientColumns | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setMessage(null);
    setRows(null);
    if (!file) return;
    try {
      const data = await readSpreadsheet(file);
      const h = Math.max(0, findHeaderRow(data));
      setRows(data);
      setHeaderRow(h);
      setColumns(detectClientColumns(data[h] ?? []));
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That file could not be read." });
    }
  }

  const header = rows?.[headerRow] ?? [];
  const found: ImportedClient[] = rows && columns ? rowsToClients(rows, headerRow, columns) : [];
  const isDuplicate = (c: ImportedClient) => existing.some((x) => sameClientName(x.name, c.name));
  const fresh = found.filter((c) => !isDuplicate(c));

  async function importClients() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api<{ created: unknown[]; skipped: string[] }>(`/api/businesses/${businessId}/clients/import`, { body: { clients: fresh } });
      setMessage({ kind: "success", text: `${res.created.length} client${res.created.length === 1 ? "" : "s"} imported${res.skipped.length ? `, ${res.skipped.length} already here` : ""}.` });
      setRows(null);
      onImported();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The import did not finish. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="import-clients-title">
      <h2 id="import-clients-title">Clients from QuickBooks</h2>
      <details>
        <summary>How to get the file from QuickBooks</summary>
        <ol>
          <li>QuickBooks Online: go to Sales, then Customers. Choose the export button (Export to Excel) above the list.</li>
          <li>QuickBooks Desktop: open the Customer Center, choose Excel, then Export Customer List, and save as a CSV file.</li>
        </ol>
      </details>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="field">
        <label htmlFor="client-file">Customer list file (CSV or Excel)</label>
        <input id="client-file" type="file" accept=".csv,.txt,.xlsx,.xls,.xml,.htm,.html" onChange={choose} />
      </div>
      {rows && columns && (
        <>
          <fieldset className="stack">
            <legend className="legend">Which columns hold what</legend>
            {COLUMN_FIELDS.map(([key, label]) => (
              <div className="field" key={key}>
                <label htmlFor={`col-${key}`}>{label}</label>
                <select id={`col-${key}`} value={columns[key] ?? ""} onChange={(e) => setColumns({ ...columns, [key]: e.target.value === "" ? null : Number(e.target.value) })}>
                  <option value="">None</option>
                  {header.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </fieldset>
          <p role="status">
            <strong>{fresh.length}</strong> new client{fresh.length === 1 ? "" : "s"} found
            {found.length > fresh.length && `, ${found.length - fresh.length} already in No SAS Business (skipped)`}.
          </p>
          <ul className="visit-list" aria-label="Clients to import">
            {found.slice(0, 50).map((c) => (
              <li key={c.name} className="card">
                <strong>{c.name}</strong>
                {isDuplicate(c) && <span className="badge" style={{ marginLeft: "0.5rem" }}>Already here</span>}
                {(c.phone || c.email) && <p className="hint" style={{ margin: 0 }}>{[c.phone, c.email].filter(Boolean).join(" · ")}</p>}
              </li>
            ))}
          </ul>
          {found.length > 50 && <p className="hint">Showing the first 50 of {found.length}.</p>}
          <button className="btn" type="button" disabled={busy || fresh.length === 0} onClick={importClients}>
            {busy ? "Importing…" : `Import ${fresh.length} client${fresh.length === 1 ? "" : "s"}`}
          </button>
        </>
      )}
    </section>
  );
}

// ---- Balances from QuickBooks (credit and what people owe) ---------------------------

function CreditImport({ businessId, timezone, clients }: { businessId: string; timezone: string; clients: Client[] }) {
  const [balances, setBalances] = useState<CustomerBalance[] | null>(null);
  const [asOf, setAsOf] = useState(todayIn(timezone));
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setMessage(null);
    setBalances(null);
    if (!file) return;
    try {
      const found = parseCustomerBalances(await readSpreadsheet(file));
      if (!found) return setMessage({ kind: "error", text: "No balance column was found. Use the Customer Balance Summary report from QuickBooks (see the steps above)." });
      setBalances(found);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That file could not be read." });
    }
  }

  // QuickBooks shows credit as a minus balance, and what a customer owes as a plus balance.
  const matched = (balances ?? []).map((b) => ({ ...b, client: clients.find((c) => sameClientName(c.name, b.name)) ?? null }));
  const credits = matched.filter((m) => m.client && m.cents < 0);
  const owing = matched.filter((m) => m.client && m.cents > 0);
  const missing = matched.filter((m) => !m.client);
  const creditTotal = credits.reduce((t, m) => t - m.cents, 0);
  const owedTotal = owing.reduce((t, m) => t + m.cents, 0);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const what = [credits.length ? `${plural(credits.length, "credit", "credits")} (${formatCents(creditTotal)})` : "", owing.length ? `${plural(owing.length, "owed balance", "owed balances")} (${formatCents(owedTotal)})` : ""]
    .filter(Boolean)
    .join(" and ");

  async function importBalances() {
    setBusy(true);
    setMessage(null);
    const done: string[] = [];
    try {
      if (credits.length) {
        const r = await creditApi.import(businessId, { asOf, entries: credits.map((m) => ({ clientId: m.client!.id, amountCents: -m.cents })) });
        done.push(`${plural(r.imported, "credit", "credits")} imported (${formatCents(r.totalCents)})${r.skipped.length ? `, ${r.skipped.length} skipped because those clients already have credit brought over` : ""}`);
      }
      if (owing.length) {
        const r = await balanceApi.importOwed(businessId, { asOf, entries: owing.map((m) => ({ clientId: m.client!.id, amountCents: m.cents })) });
        done.push(`${plural(r.imported, "owed balance", "owed balances")} imported (${formatCents(r.totalCents)})${r.skipped.length ? `, ${r.skipped.length} skipped because those clients already have a balance brought over` : ""}`);
      }
      setMessage({ kind: "success", text: `${done.join("; ")}. Each client's page shows them under Balance; owed balances are also under Invoices.` });
      setBalances(null);
    } catch (err) {
      const text = err instanceof ApiError ? err.message : "The import did not finish.";
      setMessage({ kind: "error", text: done.length ? `${done.join("; ")}. Then: ${text}` : `${text} Nothing was changed.` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="import-credit-title">
      <h2 id="import-credit-title">Balances from QuickBooks</h2>
      <p className="hint" style={{ margin: 0 }}>
        Bring over what each customer has in credit (a minus balance in QuickBooks) and what they owe you (a plus balance). Credit can be used at checkout or on invoices. What
        they owe becomes an invoice marked &ldquo;carried over from QuickBooks&rdquo;, so you can record payments on it. It isn&rsquo;t counted as income again here. Import your
        clients first.
      </p>
      <details>
        <summary>How to get the file from QuickBooks</summary>
        <ol>
          <li>QuickBooks Online: Reports, then search for Customer Balance Summary. Open it, then choose Export (the arrow icon) and Export to Excel.</li>
          <li>QuickBooks Desktop: Reports, Customers &amp; Receivables, Customer Balance Summary. Choose Excel, then Create New Worksheet, and save it.</li>
        </ol>
      </details>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="field">
        <label htmlFor="credit-file">Customer balance file (Excel or CSV)</label>
        <input id="credit-file" type="file" accept=".csv,.txt,.xlsx,.xls,.xml,.htm,.html" onChange={choose} />
      </div>
      {balances && (
        <>
          <p role="status">
            {credits.length || owing.length ? `Found ${what}` : "No balances found for clients in your list"}
            {missing.length > 0 && `; ${missing.length} not in your client list`}.
          </p>
          {credits.length + owing.length > 0 && (
            <ul className="visit-list" aria-label="Balances to import">
              {[...owing, ...credits].slice(0, 100).map((m) => (
                <li key={m.name} className="card">
                  <strong>{m.client!.name}</strong>: {m.cents > 0 ? `owes you ${formatCents(m.cents)}` : `${formatCents(-m.cents)} credit`}
                </li>
              ))}
            </ul>
          )}
          {missing.length > 0 && (
            <Alert kind="info">
              Not in your client list, so not imported: {missing.map((m) => `${m.name} (${m.cents > 0 ? `owes ${formatCents(m.cents)}` : `${formatCents(-m.cents)} credit`})`).join(", ")}. Import or add those clients, then choose the file again.
            </Alert>
          )}
          <Field label="Balance as of" type="date" hint="The date of your QuickBooks report." value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          <button className="btn" type="button" disabled={busy || credits.length + owing.length === 0 || !asOf} onClick={importBalances}>
            {busy ? "Importing…" : `Import ${what || "balances"}`}
          </button>
        </>
      )}
    </section>
  );
}

// ---- Appointments from Google Calendar ------------------------------------------------

const NEW = "__new__";
const SKIP = "";

interface Row {
  event: ImportedEvent;
  include: boolean;
  client: string; // client id, NEW (create from the title) or SKIP
}

interface Outcome {
  title: string;
  ok: boolean;
  text: string;
}

function CalendarImport({ businessId, timezone, clients, onImported }: { businessId: string; timezone: string; clients: Client[]; onImported: () => void }) {
  const { me } = useSession();
  const [calendars, setCalendars] = useState<Array<{ name: string; text: string }>>([]);
  const [chosen, setChosen] = useState(0);
  const [fromDate, setFromDate] = useState(todayIn(timezone));
  const [rows, setRows] = useState<Row[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [staffId, setStaffId] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);

  useEffect(() => {
    scheduling.staff(businessId).then((r) => {
      setStaff(r.staff);
      setStaffId(r.staff.find((s) => s.id === me?.user.id)?.id ?? r.staff[0]?.id ?? "");
    });
  }, [businessId, me?.user.id]);

  // Re-read when the file, the start date or the client list changes.
  useEffect(() => {
    const cal = calendars[chosen];
    if (!cal) return setRows([]);
    try {
      const events = parseIcs(cal.text, timezone, fromDate);
      setRows(
        events.map((event) => {
          const match = matchClientByTitle(event.title, clients);
          return { event, include: !event.problem && !!match, client: match?.id ?? SKIP };
        }),
      );
    } catch {
      setMessage({ kind: "error", text: "That calendar file could not be read." });
    }
  }, [calendars, chosen, fromDate, timezone, clients]);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setMessage(null);
    setOutcomes(null);
    setCalendars([]);
    if (!file) return;
    try {
      if (file.name.toLowerCase().endsWith(".zip")) {
        const files = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => f.name.toLowerCase().endsWith(".ics") });
        const list = Object.entries(files).map(([name, bytes]) => ({ name: name.split("/").pop()!, text: new TextDecoder().decode(bytes) }));
        if (!list.length) throw new Error("No calendar (.ics) files were found in that .zip file.");
        setCalendars(list);
      } else if (file.name.toLowerCase().endsWith(".ics")) {
        setCalendars([{ name: file.name, text: await file.text() }]);
      } else throw new Error("Use the .zip file Google Calendar exports, or an .ics file.");
      setChosen(0);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That file could not be read." });
    }
  }

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const selected = rows.filter((r) => r.include && r.client !== SKIP && !r.event.problem);

  async function importEvents() {
    setBusy(true);
    setMessage(null);
    try {
      // 1. Create clients named after event titles, all at once.
      const newNames = [...new Set(selected.filter((r) => r.client === NEW).map((r) => r.event.title.slice(0, 120)))];
      const nameToId = new Map(clients.map((c) => [c.name.trim().toLowerCase(), c.id]));
      if (newNames.length) {
        const res = await api<{ created: Array<{ id: string; name: string }> }>(`/api/businesses/${businessId}/clients/import`, { body: { clients: newNames.map((name) => ({ name })) } });
        for (const c of res.created) nameToId.set(c.name.trim().toLowerCase(), c.id);
        // Names that already existed were skipped; find them in the refreshed list.
        if (res.created.length < newNames.length) {
          for (const c of (await scheduling.clients(businessId)).clients) nameToId.set(c.name.trim().toLowerCase(), c.id);
        }
      }
      // 2. Book everything in one request. Working hours are not enforced (the
      // calendar is the record), double-booking always is.
      const items = selected.map((r) => {
        const s = r.event.schedule;
        const clientId = r.client === NEW ? nameToId.get(r.event.title.slice(0, 120).trim().toLowerCase()) : r.client;
        return {
          staffUserId: staffId, clientId, date: s.startDate, startMinute: s.startMinute, durationMinutes: s.durationMinutes,
          recurrence: s.recurrence, skipDates: s.skipDates ?? [], allowOutsideHours: true,
        };
      });
      const { results } = await api<{ results: Array<{ ok: boolean; error?: string; message?: string; conflicts?: Array<{ date: string }> }> }>(
        `/api/businesses/${businessId}/appointments/import`,
        { body: { items } },
      );
      const out: Outcome[] = results.map((r, i) => ({
        title: selected[i]!.event.title,
        ok: r.ok,
        text: r.ok
          ? "Imported"
          : r.error === "conflict"
            ? `Not imported: it would double-book on ${shortDate(r.conflicts?.[0]?.date ?? selected[i]!.event.schedule.startDate)}`
            : `Not imported: ${r.message ?? "something went wrong"}`,
      }));
      setOutcomes(out);
      const ok = out.filter((o) => o.ok).length;
      setMessage({ kind: ok === out.length ? "success" : "error", text: `${ok} of ${out.length} appointment${out.length === 1 ? "" : "s"} imported.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The import did not finish." });
    } finally {
      setBusy(false);
      onImported();
    }
  }

  return (
    <section className="card stack" aria-labelledby="import-cal-title">
      <h2 id="import-cal-title">Appointments from Google Calendar</h2>
      <details>
        <summary>How to get the file from Google Calendar</summary>
        <ol>
          <li>On a computer, open Google Calendar, choose the gear (Settings), then Import &amp; export.</li>
          <li>Choose Export. A .zip file downloads. Choose that file below; there is no need to unzip it.</li>
        </ol>
      </details>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="field">
        <label htmlFor="cal-file">Calendar export (.zip or .ics)</label>
        <input id="cal-file" type="file" accept=".zip,.ics" onChange={choose} />
      </div>
      {calendars.length > 1 && (
        <div className="field">
          <label htmlFor="cal-which">Calendar</label>
          <select id="cal-which" value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
            {calendars.map((c, i) => (
              <option key={c.name} value={i}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {calendars.length > 0 && (
        <>
          <Field label="Import appointments from" type="date" hint="Earlier visits stay in Google Calendar. Repeating appointments keep going from this date on." value={fromDate} onChange={(e) => e.target.value && setFromDate(e.target.value)} />
          {staff.length > 1 && (
            <div className="field">
              <label htmlFor="cal-staff">Whose appointments are these?</label>
              <select id="cal-staff" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p role="status">
            {rows.length} event{rows.length === 1 ? "" : "s"} found; <strong>{selected.length}</strong> selected. Events whose title names a client are selected for you. Choose a client for the others, or leave them out.
          </p>
          <ul className="visit-list" aria-label="Calendar events">
            {rows.map((r, i) => (
              <li key={r.event.key} className="card stack">
                <label className="choice">
                  <input type="checkbox" checked={r.include && !r.event.problem} disabled={!!r.event.problem} onChange={(e) => update(i, { include: e.target.checked })} />
                  <span>
                    <strong>{r.event.title}</strong>
                    <span className="hint">{describeSchedule(r.event.schedule).replace(/^Once on (\S+)/, (_, d: string) => `Once on ${shortDate(d)}`)}</span>
                  </span>
                </label>
                {r.event.problem ? (
                  <p className="error-text" style={{ margin: 0 }}>Cannot import: {r.event.problem}</p>
                ) : (
                  <div className="field">
                    <label htmlFor={`cal-client-${i}`}>Client for “{r.event.title}”</label>
                    <select id={`cal-client-${i}`} value={r.client} onChange={(e) => update(i, { client: e.target.value, include: e.target.value !== SKIP })}>
                      <option value={SKIP}>Leave out (not a client appointment)</option>
                      <option value={NEW}>New client named “{r.event.title.slice(0, 60)}”</option>
                      {clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <button className="btn" type="button" disabled={busy || selected.length === 0 || !staffId} onClick={importEvents}>
            {busy ? "Importing and checking every date…" : `Import ${selected.length} appointment${selected.length === 1 ? "" : "s"}`}
          </button>
          {outcomes && (
            <ul className="visit-list" aria-label="Import results">
              {outcomes.map((o, i) => (
                <li key={i} className={o.ok ? "" : "error-text"}>
                  {o.title}: {o.text}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
