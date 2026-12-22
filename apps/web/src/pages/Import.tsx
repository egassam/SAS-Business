import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { unzipSync } from "fflate";
import { Link, useNavigate } from "react-router";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_METHODS,
  EXPENSE_METHOD_LABELS,
  IMPORT_FIELDS,
  IMPORT_KINDS,
  IMPORT_KIND_LABELS,
  IMPORT_ORDER,
  XlsError,
  canImport,
  dayAfter,
  describeSchedule,
  isBooksImportKind,
  formatCents,
  formatMinute,
  guessImportSource,
  guessSheet,
  isOfx,
  looksLikeStatement,
  readOfx,
  readStatementRows,
  type Statement,
  mapColumns,
  matchClientByTitle,
  parseCsv,
  parseIcs,
  readAppointments,
  readBalances,
  readClients,
  readExpenses,
  readGifts,
  readPackages,
  readProducts,
  readQbAccounts,
  readQbOpenItems,
  readQbTrialBalance,
  readQbVendors,
  readServices,
  readXls,
  sameClientName,
  type ColumnMap,
  type ExpenseCategory,
  type ExpenseMethod,
  type ImportKind,
  type ImportedEvent,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { handBankFile } from "../lib/bank";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { balances as balanceApi, credit as creditApi } from "../lib/pos";
import { scheduling, type Client, type StaffMember } from "../lib/scheduling";
import { useSession } from "../lib/session";
import { books as booksApi, type LedgerAccount } from "../lib/books";
import { qbImport } from "../lib/qb-import";
import { AccountMatch, QbImports, accountChoices, choicePayload } from "./ImportBooks";

/**
 * One-button import (owner, 2026-12-10): choose one or more files (or a .zip of them) from QuickBooks,
 * Google Calendar, Square, Vagaro, MassageBook, Mindbody, Jane, ClinicSense or any spreadsheet. Each file
 * is recognized (clients, balances, services, products, packages, gift certificates, appointments,
 * expenses), shown with what was found, and imported together in the right order with one button.
 * Files are read here, in the browser; only what the person imports is sent.
 */

type Kind = ImportKind | "calendar";

interface Outcome {
  kind: "success" | "error";
  text: string;
  details?: string[];
}

interface Item {
  id: number;
  fileName: string;
  source: string | null;
  /** null: not recognized yet (the person chooses). */
  kind: Kind | null;
  rows: string[][];
  headerRow: number;
  columns: ColumnMap;
  ics: string;
  include: boolean;
  providerId: string;
  asOf: string;
  fromDate: string;
  method: ExpenseMethod;
  /** Expense row index -> category chosen in place of the guess. */
  categories: Record<number, ExpenseCategory>;
  /** Staff name in the file -> team member. */
  staffMap: Record<string, string>;
  /** Calendar event key -> choice (include, client id / NEW / SKIP). */
  events: Record<string, { include: boolean; client: string }>;
  /** QuickBooks account name -> where it goes (an account id, or "new:<type>"), when changed from the match. */
  accountMap: Record<string, string>;
  outcome: Outcome | null;
}

const NEW = "__new__";
const SKIP = "";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const key = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// ---- Reading files ----------------------------------------------------------------------------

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

/** A spreadsheet date cell: the date, and the time when it has one. */
function excelDate(d: Date): string {
  const iso = d.toISOString();
  return iso.slice(11, 16) === "00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/**
 * Reads a spreadsheet. Programs save lists as CSV, .xlsx, or ".xls" files that may really be a web
 * page, an Excel 2003 XML file or a genuine old Excel file, so the content is checked, not the name.
 */
export async function readSpreadsheet(file: Blob): Promise<string[][]> {
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // .xlsx (even if named .xls)
  const isOldExcel = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (isZip) {
    const { readSheet } = await import("read-excel-file/browser");
    const data = await readSheet(file);
    return data.map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : cell instanceof Date ? excelDate(cell) : String(cell))));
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

const SPREADSHEET = /\.(csv|txt|tsv|xlsx|xls|xml|htm|html)$/i;

/** The header row of a file nothing recognized: the first row with the most filled cells. */
function likelyHeader(rows: string[][]): number {
  let best = 0;
  for (let i = 0; i < Math.min(rows.length, 15); i++) if ((rows[i] ?? []).filter((v) => String(v).trim()).length > (rows[best] ?? []).filter((v) => String(v).trim()).length) best = i;
  return best;
}

// ---- What a file holds ----------------------------------------------------------------------------

function recordsOf(item: Item, tz: string) {
  const { rows, headerRow, columns: c } = item;
  switch (item.kind) {
    case "clients":
      return { clients: readClients(rows, headerRow, c) };
    case "balances":
      return { balances: readBalances(rows, headerRow, c) };
    case "services":
      return { services: readServices(rows, headerRow, c) };
    case "products":
      return { products: readProducts(rows, headerRow, c) };
    case "packages":
      return { packages: readPackages(rows, headerRow, c) };
    case "gifts":
      return { gifts: readGifts(rows, headerRow, c) };
    case "appointments": {
      const read = readAppointments(rows, headerRow, c);
      const upcoming = read.appointments.filter((a) => a.date >= item.fromDate);
      return { appointments: upcoming, earlier: read.appointments.length - upcoming.length, cancelled: read.cancelled, unreadable: read.unreadable };
    }
    case "expenses": {
      const read = readExpenses(rows, headerRow, c, item.method);
      return { expenses: read.expenses.map((e, i) => ({ ...e, category: item.categories[i] ?? e.category })), moneyIn: read.moneyIn };
    }
    case "accounts":
      return { qbAccounts: readQbAccounts(rows, headerRow, c) };
    case "trial_balance":
      return { trial: readQbTrialBalance(rows, headerRow, c) };
    case "vendors":
      return { vendors: readQbVendors(rows, headerRow, c) };
    case "open_invoices":
    case "unpaid_bills":
      return { open: readQbOpenItems(rows, headerRow, c) };
    case "calendar": {
      try {
        return { events: parseIcs(item.ics, tz, item.fromDate) };
      } catch {
        return { events: [] as ImportedEvent[], broken: true };
      }
    }
    default:
      return {};
  }
}

type Records = ReturnType<typeof recordsOf>;

// ---- The page ---------------------------------------------------------------------------------

export function Import() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [items, setItems] = useState<Item[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [readError, setReadError] = useState<string[]>([]);
  // Bank and card statements go to the Bank screen (owner, 2026-12-16), so nothing is counted twice.
  const [bankFiles, setBankFiles] = useState<Array<{ name: string; statement: Statement }>>([]);
  const navigate = useNavigate();
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [finished, setFinished] = useState<Outcome | null>(null);
  const nextId = useRef(1);
  const [ledger, setLedger] = useState<LedgerAccount[]>([]);
  const [qbRefresh, setQbRefresh] = useState(0);
  const qbBatch = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const role = business?.role ?? "";
  const seesClients = !!business?.permissions.includes("phi:read");

  const loadClients = async () => {
    if (!business || !seesClients) return [] as Client[];
    const list = (await scheduling.clients(business.id)).clients;
    setClients(list);
    return list;
  };
  useEffect(() => {
    if (!business) return;
    void loadClients();
    if (business.permissions.includes("schedule:read")) void scheduling.staff(business.id).then((r) => setStaff(r.staff));
    if (business.permissions.includes("finance:read")) void booksApi.accounts(business.id).then((r) => setLedger(r.accounts)).catch(() => setLedger([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business?.id]);

  if (!business) return <p role="status">Loading…</p>;
  const tz = business.timezone;
  const myId = me?.user.id ?? "";
  const mayImportAnything = IMPORT_KINDS.some((k) => canImport(role, k));

  function blank(fileName: string): Item {
    return {
      id: nextId.current++, fileName, source: null, kind: null, rows: [], headerRow: 0, columns: {}, ics: "", include: true, providerId: myId,
      asOf: todayIn(tz), fromDate: todayIn(tz), method: "card", categories: {}, staffMap: {}, events: {}, accountMap: {}, outcome: null,
    };
  }

  /** Recognizes one file (a spreadsheet or a calendar); a client list with balances gives two items. */
  async function itemsFor(name: string, blob: Blob, bankFound: Array<{ name: string; statement: Statement }>): Promise<Item[]> {
    const shortName = name.split("/").pop()!;
    if (/\.ics$/i.test(name)) {
      return [{ ...blank(shortName), kind: "calendar", source: guessImportSource(name, []) ?? "Calendar", ics: await blob.text() }];
    }
    if (/\.(ofx|qfx|qbo)$/i.test(name) || isOfx(await blob.slice(0, 2000).text())) {
      bankFound.push({ name: shortName, statement: readOfx(await blob.text()) });
      return [];
    }
    const rows = await readSpreadsheet(blob);
    const guess = guessSheet(rows);
    // QuickBooks' Open Invoices and Unpaid Bills reports have dates and amounts too: they aren't bank statements.
    if (!(guess && isBooksImportKind(guess.kind)) && looksLikeStatement(rows)) {
      const statement = readStatementRows(rows);
      if (statement) {
        bankFound.push({ name: shortName, statement });
        return [];
      }
    }
    const header = guess && guess.headerRow >= 0 ? rows[guess.headerRow] ?? [] : rows[0] ?? [];
    const base = { ...blank(shortName), rows, source: guessImportSource(name, header) };
    if (!guess) return [{ ...base, headerRow: likelyHeader(rows), include: false }];
    const first = { ...base, kind: guess.kind, headerRow: guess.headerRow, columns: guess.columns };
    first.include = canImport(role, guess.kind);
    if (guess.kind === "trial_balance") {
      // "As of December 31" means the books here start the next day (not after today).
      const asOf = readQbTrialBalance(rows, guess.headerRow, guess.columns).asOf;
      const today = todayIn(tz);
      first.asOf = asOf ? (dayAfter(asOf) > today ? today : dayAfter(asOf)) : `${today.slice(0, 4)}-01-01`;
    }
    if (isBooksImportKind(guess.kind)) first.source = "QuickBooks";
    if (!guess.alsoBalances) return [first];
    return [first, { ...base, id: nextId.current++, kind: "balances", headerRow: guess.headerRow, columns: { name: guess.columns.name ?? null, firstName: guess.columns.firstName ?? null, lastName: guess.columns.lastName ?? null, balance: guess.columns.balance ?? null }, include: canImport(role, "balances") }];
  }

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (!files.length) return;
    setReading(true);
    setFinished(null);
    const found: Item[] = [];
    const bankFound: Array<{ name: string; statement: Statement }> = [];
    const problems: string[] = [];
    for (const file of files) {
      try {
        if (/\.zip$/i.test(file.name)) {
          const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => /\.(ics|ofx|qfx|qbo)$/i.test(f.name) || SPREADSHEET.test(f.name) });
          const names = Object.keys(entries).filter((n) => !n.split("/").pop()!.startsWith("."));
          if (!names.length) problems.push(`${file.name}: no calendars or spreadsheets were found in it.`);
          for (const n of names) {
            try {
              found.push(...(await itemsFor(n, new Blob([entries[n]!]), bankFound)));
            } catch (err) {
              problems.push(`${n.split("/").pop()}: ${err instanceof Error ? err.message : "it could not be read."}`);
            }
          }
        } else found.push(...(await itemsFor(file.name, file, bankFound)));
      } catch (err) {
        problems.push(`${file.name}: ${err instanceof Error ? err.message : "it could not be read."}`);
      }
    }
    setItems((now) => [...now.filter((i) => !i.outcome || i.outcome.kind === "error"), ...found]);
    setBankFiles((now) => [...now, ...bankFound]);
    setReadError(problems);
    setReading(false);
  }

  const update = (id: number, patch: Partial<Item>) => setItems((now) => now.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const remove = (id: number) => setItems((now) => now.filter((i) => i.id !== id));

  // Names of clients in client files about to be imported, so balances and packages can count them as found.
  const incomingNames = items.filter((i) => i.include && i.kind === "clients").flatMap((i) => readClients(i.rows, i.headerRow, i.columns).map((c) => c.name));
  const ready = items.filter((i) => i.include && i.kind && !i.outcome && canImport(role, i.kind));
  // QuickBooks: the Account List's types and numbers help match the Trial Balance's accounts.
  const typesFromList = new Map(
    items.filter((i) => i.kind === "accounts").flatMap((i) => readQbAccounts(i.rows, i.headerRow, i.columns).map((a) => [a.name.trim().toLowerCase(), { qbType: a.qbType, number: a.number }] as const)),
  );
  const trialItem = items.find((i) => i.kind === "trial_balance" && i.include && !i.outcome);

  async function importOne(item: Item): Promise<Outcome> {
    const b = business!.id;
    const recs = recordsOf(item, tz);
    const fresh = async () => (seesClients ? (await scheduling.clients(b)).clients : []);
    const matchClients = (names: string[], list: Client[]) => names.map((n) => list.find((c) => sameClientName(c.name, n)) ?? null);
    switch (item.kind) {
      case "clients": {
        const list = recs.clients!;
        const r = await api<{ created: unknown[]; matched: unknown[]; filled: number }>(`/api/businesses/${b}/clients/import`, {
          body: { clients: list.map((c) => ({ name: c.name, phone: c.phone, email: c.email, birthday: c.birthday })), ...(item.providerId !== myId ? { providerId: item.providerId } : {}) },
        });
        await loadClients();
        return { kind: "success", text: `${plural(r.created.length, "client")} added${r.matched.length ? `; ${r.matched.length} already here${r.filled ? ` (${r.filled} got missing details)` : ""}` : ""}.` };
      }
      case "balances": {
        const list = await fresh();
        const found = matchClients(recs.balances!.map((x) => x.name), list);
        const matched = recs.balances!.map((bal, i) => ({ ...bal, client: found[i] }));
        const credits = matched.filter((m) => m.client && m.cents < 0);
        const owing = matched.filter((m) => m.client && m.cents > 0);
        const missing = matched.filter((m) => !m.client).map((m) => m.name);
        const done: string[] = [];
        if (credits.length) {
          const r = await creditApi.import(b, { asOf: item.asOf, entries: credits.map((m) => ({ clientId: m.client!.id, amountCents: -m.cents })) });
          done.push(`${plural(r.imported, "credit")} (${formatCents(r.totalCents)})${r.skipped.length ? `, ${r.skipped.length} already brought over` : ""}`);
        }
        if (owing.length) {
          const r = await balanceApi.importOwed(b, { asOf: item.asOf, entries: owing.map((m) => ({ clientId: m.client!.id, amountCents: m.cents })) });
          done.push(`${plural(r.imported, "owed balance")} (${formatCents(r.totalCents)})${r.skipped.length ? `, ${r.skipped.length} already brought over` : ""}`);
        }
        return {
          kind: missing.length && !done.length ? "error" : "success",
          text: `${done.length ? `${done.join(" and ")} imported.` : "No balances imported."}${missing.length ? ` ${plural(missing.length, "name")} not in your client list, left out.` : ""}`,
          details: missing.length ? missing.map((n) => `${n}: not in your client list`) : undefined,
        };
      }
      case "services": {
        const r = await api<{ created: number; filled: number; skipped: number }>(`/api/businesses/${b}/import/services`, { body: { services: recs.services } });
        return { kind: "success", text: `${plural(r.created, "service")} added${r.filled ? `; ${r.filled} got a price` : ""}${r.skipped ? `; ${r.skipped} already here` : ""}.` };
      }
      case "products": {
        const r = await api<{ created: number; filled: number; skipped: number }>(`/api/businesses/${b}/import/products`, { body: { products: recs.products } });
        return { kind: "success", text: `${plural(r.created, "product")} added${r.filled ? `; ${r.filled} got a price` : ""}${r.skipped ? `; ${r.skipped} already here` : ""}.` };
      }
      case "packages": {
        const list = await fresh();
        const found = recs.packages!.map((p) => ({ ...p, clientName: p.client, client: list.find((c) => sameClientName(c.name, p.client)) ?? null }));
        const known = found.filter((p) => p.client);
        let text = "No packages imported.";
        if (known.length) {
          const r = await api<{ created: number; skipped: number }>(`/api/businesses/${b}/import/packages`, {
            body: { packages: known.map((p) => ({ clientId: p.client!.id, name: p.name, sessionsLeft: p.sessionsLeft, valueLeftCents: p.valueLeftCents })) },
          });
          text = `${plural(r.created, "package")} added${r.skipped ? `; ${r.skipped} already brought over` : ""}.`;
        }
        const notFound = found.filter((p) => !p.client);
        return {
          kind: notFound.length && !known.length ? "error" : "success",
          text: `${text}${notFound.length ? ` ${plural(notFound.length, "package")} for people not in your client list, left out.` : ""}`,
          details: notFound.length ? notFound.map((p) => `${p.clientName}: ${p.name} (not in your client list)`) : undefined,
        };
      }
      case "gifts": {
        const r = await api<{ created: number; skipped: number; unreadable: string[] }>(`/api/businesses/${b}/import/gifts`, { body: { gifts: recs.gifts } });
        return {
          kind: "success",
          text: `${plural(r.created, "gift certificate")} added${r.skipped ? `; ${r.skipped} already here` : ""}${r.unreadable.length ? `; ${r.unreadable.length} with codes too short to use` : ""}.`,
        };
      }
      case "appointments": {
        const list = recs.appointments!;
        if (!list.length) return { kind: "error", text: "No appointments on or after that date." };
        const staffFor = (name: string) => item.staffMap[name] ?? defaultStaff(name);
        const results: Array<{ ok: boolean; error?: string; message?: string; conflicts?: Array<{ date: string }> }> = [];
        let newClients = 0;
        for (let i = 0; i < list.length; i += 2000) {
          const part = list.slice(i, i + 2000);
          const r = await api<{ results: typeof results; newClients: number }>(`/api/businesses/${b}/appointments/import-named`, {
            body: { items: part.map((a) => ({ clientName: a.client, staffUserId: staffFor(a.staff), serviceName: a.service, date: a.date, startMinute: a.startMinute, durationMinutes: a.durationMinutes })) },
          });
          results.push(...r.results);
          newClients += r.newClients;
        }
        await loadClients();
        const failed = results.map((r, i) => ({ r, a: list[i]! })).filter((x) => !x.r.ok);
        return {
          kind: failed.length ? "error" : "success",
          text: `${results.length - failed.length} of ${plural(results.length, "appointment")} imported${newClients ? `; ${plural(newClients, "new client")} added for them` : ""}.`,
          details: failed.map(({ r, a }) => `${a.client}, ${shortDate(a.date)} ${formatMinute(a.startMinute)}: ${r.error === "conflict" ? "it would double-book" : r.message ?? "not imported"}`),
        };
      }
      case "calendar": {
        const events = recs.events!;
        const chosen = events
          .map((ev) => ({ ev, choice: eventChoice(item, ev, calendarCandidates(clients, incomingNames)) }))
          .filter((x) => x.choice.include && x.choice.client !== SKIP && !x.ev.problem);
        if (!chosen.length) return { kind: "error", text: "No events were chosen." };
        // Clients from a client file imported moments ago are saved now: find them by name.
        const saved = await fresh();
        for (const x of chosen) {
          if (!x.choice.client.startsWith(INCOMING)) continue;
          const name = x.choice.client.slice(INCOMING.length);
          const hit = saved.find((c) => sameClientName(c.name, name));
          x.choice = { ...x.choice, client: hit?.id ?? NEW };
          if (!hit) x.ev = { ...x.ev, title: name };
        }
        const newNames = [...new Set(chosen.filter((x) => x.choice.client === NEW).map((x) => x.ev.title.slice(0, 120)))];
        const nameToId = new Map(saved.map((c) => [key(c.name), c.id]));
        if (newNames.length) {
          const r = await api<{ created: Array<{ id: string; name: string }>; matched: Array<{ id: string; name: string }> }>(`/api/businesses/${b}/clients/import`, { body: { clients: newNames.map((name) => ({ name })) } });
          for (const c of [...r.created, ...r.matched]) nameToId.set(key(c.name), c.id);
        }
        const staffId = item.providerId || myId;
        const { results } = await api<{ results: Array<{ ok: boolean; error?: string; message?: string; conflicts?: Array<{ date: string }> }> }>(`/api/businesses/${b}/appointments/import`, {
          body: {
            items: chosen.map(({ ev, choice }) => ({
              staffUserId: staffId, clientId: choice.client === NEW ? nameToId.get(key(ev.title.slice(0, 120))) : choice.client, date: ev.schedule.startDate, startMinute: ev.schedule.startMinute,
              durationMinutes: ev.schedule.durationMinutes, recurrence: ev.schedule.recurrence, skipDates: ev.schedule.skipDates ?? [], allowOutsideHours: true,
            })),
          },
        });
        await loadClients();
        const failed = results.map((r, i) => ({ r, ev: chosen[i]!.ev })).filter((x) => !x.r.ok);
        return {
          kind: failed.length ? "error" : "success",
          text: `${results.length - failed.length} of ${plural(results.length, "appointment")} imported.`,
          details: failed.map(({ r, ev }) => `${ev.title}: ${r.error === "conflict" ? `it would double-book on ${shortDate(r.conflicts?.[0]?.date ?? ev.schedule.startDate)}` : r.message ?? "not imported"}`),
        };
      }
      case "accounts":
      case "trial_balance": {
        if (item.kind === "accounts" && trialItem && ready.includes(trialItem)) {
          return { kind: "success", text: "Its account types and numbers were used with the trial balance." };
        }
        const withBalances = item.kind === "trial_balance";
        const list = withBalances ? recs.trial!.accounts : recs.qbAccounts!;
        const choices = accountChoices(list, typesFromList, ledger, item.accountMap);
        const r = await qbImport.accounts(b, await qbBatchId(), { withBalances, accounts: choices.map((c) => choicePayload(c, withBalances)) });
        if (business!.permissions.includes("finance:read")) setLedger((await booksApi.accounts(b)).accounts);
        return {
          kind: "success",
          text: `${plural(r.matched, "account")} matched, ${plural(r.added, "new account")} added${withBalances ? (r.posted ? `; opening balances on ${shortDate(qbDate())}` : "; no balances to bring in") : ""}${
            r.foldedCents ? `; ${formatCents(Math.abs(r.foldedCents))} ${r.foldedCents > 0 ? "profit" : "loss"} before then went into Retained earnings` : ""
          }.`,
        };
      }
      case "vendors": {
        const r = await qbImport.vendors(b, await qbBatchId(), recs.vendors!);
        return { kind: "success", text: `${plural(r.added, "vendor")} added${r.skipped ? `; ${r.skipped} already here` : ""}.` };
      }
      case "unpaid_bills": {
        const list = recs.open!.items;
        if (!list.length) return { kind: "error", text: "No unpaid bills were found in this file." };
        const r = await qbImport.bills(b, await qbBatchId(), list.map((x) => ({ vendor: x.party, number: x.number, date: x.date, dueDate: x.dueDate, cents: x.cents })));
        return { kind: "success", text: `${plural(r.added, "unpaid bill")} (${formatCents(r.totalCents)}) added${r.vendorsAdded ? `; ${plural(r.vendorsAdded, "new vendor")}` : ""}${r.skipped ? `; ${r.skipped} already brought over` : ""}.` };
      }
      case "open_invoices": {
        const list = await fresh();
        const rows = recs.open!.items.map((x) => ({ ...x, client: list.find((c) => sameClientName(c.name, x.party)) ?? null }));
        const known = rows.filter((x) => x.client);
        const missing = rows.filter((x) => !x.client);
        let text = "No unpaid invoices imported.";
        if (known.length) {
          const r = await qbImport.invoices(b, await qbBatchId(), known.map((x) => ({ clientId: x.client!.id, number: x.number, dueDate: x.dueDate, cents: x.cents })));
          text = `${plural(r.added, "unpaid invoice")} (${formatCents(r.totalCents)}) added${r.skipped ? `; ${r.skipped} already brought over` : ""}.`;
        }
        return {
          kind: missing.length && !known.length ? "error" : "success",
          text: `${text}${missing.length ? ` ${plural(missing.length, "invoice")} for people not in your client list, left out.` : ""}`,
          details: missing.length ? missing.map((x) => `${x.party}: invoice ${x.number || "(no number)"}, ${formatCents(x.cents)} (not in your client list)`) : undefined,
        };
      }
      case "expenses": {
        const list = recs.expenses!;
        let created = 0, skipped = 0;
        for (let i = 0; i < list.length; i += 10000) {
          const r = await api<{ created: number; skipped: number }>(`/api/businesses/${b}/import/expenses`, { body: { expenses: list.slice(i, i + 10000) } });
          created += r.created;
          skipped += r.skipped;
        }
        return { kind: "success", text: `${plural(created, "expense")} added${skipped ? `; ${skipped} already here` : ""}.` };
      }
      default:
        return { kind: "error", text: "Choose what this file has first." };
    }
  }

  /** The team member a staff name in a file means: the same name, else the person importing. */
  function defaultStaff(name: string): string {
    const n = key(name);
    const hit = n ? staff.find((s) => key(s.name) === n) ?? staff.find((s) => key(s.name).split(" ")[0] === n.split(" ")[0] && n.split(" ").length === 1) : undefined;
    return hit?.id ?? (staff.some((s) => s.id === myId) ? myId : staff[0]?.id ?? myId);
  }

  /** The books start date for this run's QuickBooks files: the trial balance's, else the first one's. */
  function qbDate(): string {
    return (trialItem ?? ready.find((i) => i.kind && isBooksImportKind(i.kind)))?.asOf ?? todayIn(tz);
  }
  /** One QuickBooks import per run of Import, so it can be undone in one step. */
  async function qbBatchId(): Promise<string> {
    if (!qbBatch.current) qbBatch.current = (await qbImport.start(business!.id, qbDate())).id;
    return qbBatch.current;
  }

  async function importAll() {
    setFinished(null);
    qbBatch.current = null;
    const order: Kind[] = [...IMPORT_ORDER.filter((k) => k !== "appointments" && k !== "expenses"), "appointments", "calendar", "expenses"];
    const queue = order.flatMap((k) => ready.filter((i) => i.kind === k));
    let ok = 0;
    let problems = 0;
    for (const item of queue) {
      setRunning(`Importing ${IMPORT_KIND_LABELS[item.kind as ImportKind]?.toLowerCase() ?? "appointments"} from ${item.fileName}…`);
      let outcome: Outcome;
      try {
        outcome = await importOne(item);
      } catch (err) {
        outcome = { kind: "error", text: err instanceof ApiError ? err.message : "This file didn't finish importing. Nothing from it was changed, or only part of it; choosing it again won't double anything." };
      }
      if (outcome.kind === "success") ok++;
      else problems++;
      update(item.id, { outcome });
    }
    setRunning(null);
    if (qbBatch.current) setQbRefresh((n) => n + 1);
    setFinished({
      kind: problems ? "error" : "success",
      text: problems ? `${plural(ok, "file")} imported; ${plural(problems, "file")} had problems. See each one below.` : `All done: ${plural(ok, "file")} imported. See each one below.`,
    });
    requestAnimationFrame(() => resultsHeading.current?.focus());
  }

  return (
    <div className="stack">
      <PageTitle sub="Bring over clients, appointments, services, products, packages, gift certificates, balances, expenses, and your books from QuickBooks. Your files are read on this device; nothing is saved until you choose Import.">
        Import
      </PageTitle>
      {!mayImportAnything ? (
        <Alert kind="info">Only the owner and admins can import. Ask them to bring your information over.</Alert>
      ) : (
        <section className="card stack" aria-labelledby="import-pick-title">
          <h2 id="import-pick-title">Choose your files</h2>
          <p className="hint" style={{ margin: 0 }}>
            Pick one file or several at once, or a .zip of them: client lists, appointment and calendar exports, service menus, product lists, packages, gift certificates, balance reports, bank or card
            statements, and QuickBooks reports for your books. Each file is recognized for you.
          </p>
          <input
            ref={fileInput}
            id="import-files"
            type="file"
            multiple
            accept=".csv,.txt,.tsv,.xlsx,.xls,.xml,.htm,.html,.ics,.zip,.ofx,.qfx,.qbo"
            aria-label="Files to import"
            onChange={choose}
            hidden
          />
          <button className="btn btn-block" type="button" onClick={() => fileInput.current?.click()} disabled={reading || !!running}>
            {reading ? "Reading your files…" : items.length ? "Add more files" : "Choose files to import"}
          </button>
          <HowToGetFiles />
        </section>
      )}

      {readError.length > 0 && (
        <Alert kind="error">
          Some files couldn&rsquo;t be read:
          <ul>
            {readError.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Alert>
      )}

      {bankFiles.length > 0 && (
        <section className="card stack" aria-labelledby="import-bank-title">
          <h2 id="import-bank-title" style={{ margin: 0 }}>
            Bank and card statements
          </h2>
          <p className="hint" style={{ margin: 0 }}>
            These go on the Bank screen in your books, where each line is matched to what&rsquo;s already in the app, so nothing is counted twice.
          </p>
          <ul className="visit-list">
            {bankFiles.map((f, i) => (
              <li key={`${f.name}-${i}`} className="row" style={{ justifyContent: "space-between" }}>
                <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                  <strong>{f.name}</strong>: {f.statement.lines.length} {f.statement.lines.length === 1 ? "line" : "lines"}
                </span>
                {business.permissions.includes("finance:write") ? (
                  <button
                    className="btn btn-secondary"
                    type="button"
                    onClick={() => {
                      handBankFile(f.name, f.statement);
                      setBankFiles((now) => now.filter((_, j) => j !== i));
                      navigate("/accounting/books/bank");
                    }}
                  >
                    Open on the Bank screen<span className="visually-hidden"> for {f.name}</span>
                  </button>
                ) : (
                  <span className="hint">The owner or bookkeeper brings these in.</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {items.length > 0 && (
        <>
          <h2 id="import-found-title" ref={resultsHeading} tabIndex={-1}>
            {finished ? "What was imported" : "What we found"}
          </h2>
          {finished && <Alert kind={finished.kind}>{finished.text}</Alert>}
          {finished && business.permissions.includes("marketing:write") && items.some((i) => i.outcome?.kind === "success" && ["clients", "appointments", "calendar"].includes(i.kind ?? "")) && (
            <section className="card stack" aria-labelledby="import-moved-title">
              <h3 id="import-moved-title" style={{ margin: 0 }}>
                Tell your clients you&rsquo;ve moved
              </h3>
              <p style={{ margin: 0 }}>Clients who booked with your old app still have the old link. There&rsquo;s an email ready with your new booking link; you check it and choose when it goes out.</p>
              <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/marketing/campaigns/new?start=moved">
                Look at the email
              </Link>
            </section>
          )}
          {items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              tz={tz}
              role={role}
              myId={myId}
              staff={staff}
              clients={clients}
              incomingNames={incomingNames}
              seesClients={seesClients}
              ledger={ledger}
              typesFromList={typesFromList}
              hasTrial={!!trialItem}
              update={(patch) => update(item.id, patch)}
              remove={() => remove(item.id)}
              defaultStaff={defaultStaff}
            />
          ))}
          {running && (
            <p role="status" className="hint">
              {running}
            </p>
          )}
          {ready.length > 0 && (
            <button className="btn btn-block" type="button" onClick={importAll} disabled={!!running || reading}>
              {running ? "Importing…" : ready.length === 1 ? "Import this file" : `Import all ${ready.length} files`}
            </button>
          )}
        </>
      )}
      {business.permissions.includes("finance:read") && <QbImports businessId={business.id} canWrite={business.permissions.includes("finance:write")} refresh={qbRefresh} />}
    </div>
  );
}

/** A client in a client file being imported at the same time (not saved yet): "name:" and the name. */
const INCOMING = "name:";

function eventChoice(item: Item, ev: ImportedEvent, clients: Array<{ id: string; name: string }> = []): { include: boolean; client: string } {
  const set = item.events[ev.key];
  if (set) return set;
  const match = clients.length ? matchClientByTitle(ev.title, clients) : null;
  return { include: !ev.problem && !!match, client: match?.id ?? SKIP };
}

/** Saved clients, then names from client files about to be imported that aren't saved yet. */
function calendarCandidates(clients: Client[], incomingNames: string[]): Array<{ id: string; name: string }> {
  const extra = [...new Set(incomingNames)].filter((n) => !clients.some((c) => sameClientName(c.name, n))).map((n) => ({ id: `${INCOMING}${n}`, name: n }));
  return [...clients, ...extra];
}

// ---- One file ---------------------------------------------------------------------------------

interface CardProps {
  item: Item;
  tz: string;
  role: string;
  myId: string;
  staff: StaffMember[];
  clients: Client[];
  incomingNames: string[];
  seesClients: boolean;
  ledger: LedgerAccount[];
  typesFromList: Map<string, { qbType: string; number: string }>;
  hasTrial: boolean;
  update: (patch: Partial<Item>) => void;
  remove: () => void;
  defaultStaff: (name: string) => string;
}

function ItemCard({ item, tz, role, myId, staff, clients, incomingNames, seesClients, ledger, typesFromList, hasTrial, update, remove, defaultStaff }: CardProps) {
  const p = `imp-${item.id}`;
  const recs: Records = useMemo(() => recordsOf(item, tz), [item, tz]);
  const allowed = item.kind ? canImport(role, item.kind) : true;
  const title = item.kind ? (item.kind === "calendar" ? "Calendar appointments" : IMPORT_KIND_LABELS[item.kind]) : "Not recognized";
  const header = item.headerRow >= 0 ? item.rows[item.headerRow] ?? [] : [];
  const known = (name: string) => clients.some((c) => sameClientName(c.name, name)) || incomingNames.some((n) => sameClientName(n, name));
  const providers = staff;

  // Calendar events: the client each one is for (a client named in its title is picked for you).
  const calendarEvents = recs.events ?? [];
  const candidates = calendarCandidates(clients, incomingNames);
  const choiceFor = (ev: ImportedEvent) => eventChoice(item, ev, candidates);

  const summary = (() => {
    switch (item.kind) {
      case "clients": {
        const list = recs.clients!;
        const here = list.filter((c) => clients.some((x) => sameClientName(x.name, c.name))).length;
        return `${plural(list.length, "client")}${here && item.providerId === myId ? `: ${list.length - here} new, ${here} already here (missing details will be added)` : ""}.`;
      }
      case "balances": {
        const list = recs.balances!.filter((x) => known(x.name));
        const credit = list.filter((x) => x.cents < 0);
        const owed = list.filter((x) => x.cents > 0);
        const missing = recs.balances!.length - list.length;
        return `${plural(credit.length, "credit")} (${formatCents(-credit.reduce((t, x) => t + x.cents, 0))}) and ${plural(owed.length, "owed balance")} (${formatCents(owed.reduce((t, x) => t + x.cents, 0))})${missing ? `; ${missing} not in your client list (left out)` : ""}.`;
      }
      case "services":
        return `${plural(recs.services!.length, "service")}.`;
      case "products":
        return `${plural(recs.products!.length, "product")}.`;
      case "packages": {
        const list = recs.packages!;
        const missing = list.filter((x) => !known(x.client)).length;
        return `${plural(list.length, "package")} with ${plural(list.reduce((t, x) => t + x.sessionsLeft, 0), "session")} left, worth ${formatCents(list.reduce((t, x) => t + x.valueLeftCents, 0))}${missing ? `; ${missing} for people not in your client list (left out)` : ""}.`;
      }
      case "gifts":
        return `${plural(recs.gifts!.length, "gift certificate")} with ${formatCents(recs.gifts!.reduce((t, g) => t + g.balanceCents, 0))} left on them.`;
      case "appointments": {
        const parts = [recs.earlier ? `${recs.earlier} earlier ones left out` : "", recs.cancelled ? `${recs.cancelled} cancelled left out` : "", recs.unreadable ? `${recs.unreadable} without a readable date and time` : ""].filter(Boolean);
        return `${plural(recs.appointments!.length, "appointment")} from ${shortDate(item.fromDate)} on${parts.length ? ` (${parts.join("; ")})` : ""}.`;
      }
      case "expenses":
        return `${plural(recs.expenses!.length, "expense")}, ${formatCents(recs.expenses!.reduce((t, e) => t + e.amountCents, 0))}${recs.moneyIn ? `; ${plural(recs.moneyIn, "deposit or payment")} in, left out` : ""}.`;
      case "accounts":
        return hasTrial
          ? `${plural(recs.qbAccounts!.length, "account")}. Their types and numbers are used to match the trial balance's accounts.`
          : `${plural(recs.qbAccounts!.length, "account")}, matched to yours below (no balances: add the Trial Balance report for those).`;
      case "trial_balance": {
        const t = recs.trial!;
        const even = t.debitCents === t.creditCents;
        return `${plural(t.accounts.length, "account")}${t.asOf ? ` as of ${shortDate(t.asOf)}` : ""}: debits ${formatCents(t.debitCents)}, credits ${formatCents(t.creditCents)}${even ? "." : ". They don't match; the difference goes to Opening balance equity."}`;
      }
      case "vendors": {
        const v = recs.vendors!;
        const t = v.filter((x) => x.is1099).length;
        return `${plural(v.length, "vendor")}${t ? `, ${t} marked for 1099` : ""}.`;
      }
      case "unpaid_bills":
      case "open_invoices": {
        const o = recs.open!;
        const word = item.kind === "unpaid_bills" ? "unpaid bill" : "unpaid invoice";
        const missing = item.kind === "open_invoices" ? o.items.filter((x) => !known(x.party)).length : 0;
        return `${plural(o.items.length, word)}, ${formatCents(o.items.reduce((t, x) => t + x.cents, 0))} still owed${o.credits ? `; ${plural(o.credits, "credit")} left out (bring credits in with Balances)` : ""}${
          missing ? `; ${missing} for people not in your client list (left out)` : ""
        }.`;
      }
      case "calendar": {
        const selected = calendarEvents.filter((ev) => !ev.problem && choiceFor(ev).include && choiceFor(ev).client !== SKIP).length;
        return `${plural(calendarEvents.length, "event")}; ${selected} selected. Events whose title names a client are selected for you.`;
      }
      default:
        return "Choose what this file has, below.";
    }
  })();

  const count = (() => {
    switch (item.kind) {
      case "clients": return recs.clients!.length;
      case "balances": return recs.balances!.length;
      case "services": return recs.services!.length;
      case "products": return recs.products!.length;
      case "packages": return recs.packages!.length;
      case "gifts": return recs.gifts!.length;
      case "appointments": return recs.appointments!.length;
      case "expenses": return recs.expenses!.length;
      case "calendar": return calendarEvents.length;
      case "accounts": return recs.qbAccounts!.length;
      case "trial_balance": return recs.trial!.accounts.length;
      case "vendors": return recs.vendors!.length;
      case "open_invoices":
      case "unpaid_bills": return recs.open!.items.length;
      default: return 0;
    }
  })();

  function setKind(kind: ImportKind) {
    const headerRow = item.headerRow >= 0 ? item.headerRow : likelyHeader(item.rows);
    update({ kind, headerRow, columns: mapColumns(kind, item.rows[headerRow] ?? []), include: canImport(role, kind), categories: {}, accountMap: {}, outcome: null });
  }

  const fileStaff = item.kind === "appointments" ? [...new Set(recs.appointments!.map((a) => a.staff))].sort() : [];

  return (
    <section className="card stack" aria-labelledby={`${p}-title`}>
      <div>
        <h3 id={`${p}-title`} style={{ margin: 0 }}>
          {title}
        </h3>
        <p className="hint" style={{ margin: 0 }}>
          {item.fileName}
          {item.source && ` · looks like ${item.source}`}
        </p>
      </div>
      {item.outcome ? (
        <>
          <Alert kind={item.outcome.kind}>{item.outcome.text}</Alert>
          {item.outcome.details && item.outcome.details.length > 0 && (
            <ul className="visit-list" aria-label={`Not imported from ${item.fileName}`}>
              {item.outcome.details.slice(0, 100).map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>{summary}</p>
          {!allowed && (
            <p className="hint">
              {item.kind === "open_invoices"
                ? "Only the owner can bring in unpaid invoices, since they need the client list."
                : item.kind && isBooksImportKind(item.kind)
                  ? "Only the owner or the bookkeeper can bring in the books."
                  : "Only the owner or an admin can import this."}
            </p>
          )}
          {item.kind === null && (
            <div className="field">
              <label htmlFor={`${p}-kind`}>What does this file have?</label>
              <select id={`${p}-kind`} value="" onChange={(e) => e.target.value && setKind(e.target.value as ImportKind)}>
                <option value="">Choose…</option>
                {IMPORT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {IMPORT_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Settings that matter before importing. */}
          {item.kind === "clients" && providers.length > 1 && (
            <div className="field">
              <label htmlFor={`${p}-provider`}>Whose clients are these?</label>
              <select id={`${p}-provider`} value={item.providerId} onChange={(e) => update({ providerId: e.target.value })}>
                {providers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id === myId ? `${s.name} (you)` : s.name}
                  </option>
                ))}
              </select>
              <p className="hint" style={{ margin: 0 }}>Each provider sees only their own clients.</p>
            </div>
          )}
          {item.kind === "balances" && (
            <div className="field">
              <label htmlFor={`${p}-asof`}>Balances as of</label>
              <input id={`${p}-asof`} type="date" value={item.asOf} onChange={(e) => e.target.value && update({ asOf: e.target.value })} aria-describedby={`${p}-asof-hint`} />
              <p className="hint" id={`${p}-asof-hint`} style={{ margin: 0 }}>
                The date of the report. Credit can be used at checkout; what clients owe becomes an invoice marked as carried over (not counted as income again).
              </p>
            </div>
          )}
          {(item.kind === "trial_balance" || (!hasTrial && (item.kind === "open_invoices" || item.kind === "unpaid_bills"))) && allowed && (
            <div className="field">
              <label htmlFor={`${p}-start`}>Books start on</label>
              <input id={`${p}-start`} type="date" value={item.asOf} onChange={(e) => e.target.value && update({ asOf: e.target.value })} aria-describedby={`${p}-start-hint`} />
              <p className="hint" id={`${p}-start-hint`} style={{ margin: 0 }}>
                {item.kind === "trial_balance"
                  ? "The day after the trial balance's date. Opening balances, unpaid invoices and unpaid bills are all brought in on this day; older history stays in QuickBooks."
                  : "What's still owed comes in on this day; it was counted in QuickBooks, so it isn't income or an expense here."}
              </p>
            </div>
          )}
          {(item.kind === "trial_balance" || (item.kind === "accounts" && !hasTrial)) && allowed && (
            <AccountMatch
              p={p}
              ours={ledger}
              withBalances={item.kind === "trial_balance"}
              choices={accountChoices(item.kind === "trial_balance" ? recs.trial!.accounts : recs.qbAccounts!, typesFromList, ledger, item.accountMap)}
              onChange={(name, goesTo) => update({ accountMap: { ...item.accountMap, [name]: goesTo } })}
            />
          )}
          {item.kind === "open_invoices" && !seesClients && <p className="hint">You can&rsquo;t see the client list, so unpaid invoices can&rsquo;t be matched to clients.</p>}
          {(item.kind === "appointments" || item.kind === "calendar") && (
            <div className="field">
              <label htmlFor={`${p}-from`}>Import appointments from</label>
              <input id={`${p}-from`} type="date" value={item.fromDate} onChange={(e) => e.target.value && update({ fromDate: e.target.value })} aria-describedby={`${p}-from-hint`} />
              <p className="hint" id={`${p}-from-hint`} style={{ margin: 0 }}>
                Earlier visits stay in the old program.{item.kind === "calendar" ? " Repeating appointments keep going from this date on." : ""}
              </p>
            </div>
          )}
          {item.kind === "calendar" && providers.length > 1 && (
            <div className="field">
              <label htmlFor={`${p}-whose`}>Whose appointments are these?</label>
              <select id={`${p}-whose`} value={item.providerId} onChange={(e) => update({ providerId: e.target.value })}>
                {providers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id === myId ? `${s.name} (you)` : s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {item.kind === "appointments" && providers.length > 1 && fileStaff.length > 0 && (
            <fieldset className="stack">
              <legend className="legend">Who each appointment is with</legend>
              {fileStaff.map((name, i) => (
                <div className="field" key={name || "none"}>
                  <label htmlFor={`${p}-staff-${i}`}>{name ? `“${name}” in the file` : "No one named in the file"}</label>
                  <select id={`${p}-staff-${i}`} value={item.staffMap[name] ?? defaultStaff(name)} onChange={(e) => update({ staffMap: { ...item.staffMap, [name]: e.target.value } })}>
                    {providers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.id === myId ? `${s.name} (you)` : s.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              <p className="hint" style={{ margin: 0 }}>Clients new to that person are added as their clients.</p>
            </fieldset>
          )}
          {item.kind === "expenses" && (
            <div className="field">
              <label htmlFor={`${p}-method`}>Paid by (when the file doesn&rsquo;t say)</label>
              <select id={`${p}-method`} value={item.method} onChange={(e) => update({ method: e.target.value as ExpenseMethod })}>
                {EXPENSE_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {EXPENSE_METHOD_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
          )}
          {(item.kind === "balances" || item.kind === "packages") && !seesClients && <p className="hint">You can&rsquo;t see the client list, so balances and packages can&rsquo;t be matched to clients.</p>}

          {item.kind !== null && (
            <label className="choice">
              <input type="checkbox" checked={item.include && allowed && count > 0} disabled={!allowed || count === 0} onChange={(e) => update({ include: e.target.checked })} />
              <span>Include this file</span>
            </label>
          )}

          {item.kind !== null && (
            <details>
              <summary>Check and fix</summary>
              <div className="stack" style={{ marginTop: "0.75rem" }}>
                {item.kind !== "calendar" && (
                  <div className="field">
                    <label htmlFor={`${p}-kind2`}>This file has</label>
                    <select id={`${p}-kind2`} value={item.kind} onChange={(e) => setKind(e.target.value as ImportKind)}>
                      {IMPORT_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {IMPORT_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {item.kind !== "calendar" && item.headerRow >= 0 && (
                  <fieldset className="stack">
                    <legend className="legend">Which columns hold what</legend>
                    {IMPORT_FIELDS[item.kind].map((f) => (
                      <div className="field" key={f.id}>
                        <label htmlFor={`${p}-col-${f.id}`}>{f.label}</label>
                        <select
                          id={`${p}-col-${f.id}`}
                          value={item.columns[f.id] ?? ""}
                          onChange={(e) => update({ columns: { ...item.columns, [f.id]: e.target.value === "" ? null : Number(e.target.value) }, categories: {} })}
                        >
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
                )}
                <Preview item={item} recs={recs} p={p} clients={clients} candidates={candidates} known={known} choiceFor={choiceFor} update={update} />
              </div>
            </details>
          )}
          <button className="btn btn-secondary" type="button" onClick={remove} style={{ alignSelf: "flex-start", maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }}>
            Leave out {item.fileName}
          </button>
        </>
      )}
    </section>
  );
}

function Preview({
  item, recs, p, clients, candidates, known, choiceFor, update,
}: {
  item: Item;
  recs: Records;
  p: string;
  clients: Client[];
  candidates: Array<{ id: string; name: string }>;
  known: (name: string) => boolean;
  choiceFor: (ev: ImportedEvent) => { include: boolean; client: string };
  update: (patch: Partial<Item>) => void;
}) {
  const LIMIT = 50;
  const list = (lines: Array<{ k: string; text: string; badge?: string }>, label: string) => (
    <>
      <ul className="visit-list" aria-label={label}>
        {lines.slice(0, LIMIT).map((l) => (
          <li key={l.k} className="card">
            {l.text}
            {l.badge && (
              <span className="badge" style={{ marginLeft: "0.5rem" }}>
                {l.badge}
              </span>
            )}
          </li>
        ))}
      </ul>
      {lines.length > LIMIT && <p className="hint">Showing the first {LIMIT} of {lines.length}.</p>}
    </>
  );
  switch (item.kind) {
    case "clients":
      return list(
        recs.clients!.map((c, i) => ({ k: `${i}`, text: [c.name, c.phone, c.email].filter(Boolean).join(" · "), badge: clients.some((x) => sameClientName(x.name, c.name)) ? "Already here" : undefined })),
        `Clients in ${item.fileName}`,
      );
    case "balances":
      return list(
        recs.balances!.map((b, i) => ({ k: `${i}`, text: `${b.name}: ${b.cents > 0 ? `owes ${formatCents(b.cents)}` : `${formatCents(-b.cents)} credit`}`, badge: known(b.name) ? undefined : "Not in your client list" })),
        `Balances in ${item.fileName}`,
      );
    case "services":
      return list(recs.services!.map((s, i) => ({ k: `${i}`, text: `${s.name} · ${s.durationMinutes} min · ${formatCents(s.priceCents)}` })), `Services in ${item.fileName}`);
    case "products":
      return list(recs.products!.map((s, i) => ({ k: `${i}`, text: `${s.name} · ${formatCents(s.priceCents)}` })), `Products in ${item.fileName}`);
    case "packages":
      return list(
        recs.packages!.map((x, i) => ({ k: `${i}`, text: `${x.client}: ${x.name}, ${plural(x.sessionsLeft, "session")} left, worth ${formatCents(x.valueLeftCents)}`, badge: known(x.client) ? undefined : "Not in your client list" })),
        `Packages in ${item.fileName}`,
      );
    case "gifts":
      return list(
        recs.gifts!.map((g, i) => ({ k: `${i}`, text: `${g.code}: ${formatCents(g.balanceCents)} left, for ${g.recipient}${g.expiresOn ? `, expires ${shortDate(g.expiresOn)}` : ""}` })),
        `Gift certificates in ${item.fileName}`,
      );
    case "appointments":
      return list(
        recs.appointments!.map((a, i) => ({ k: `${i}`, text: `${shortDate(a.date)} ${formatMinute(a.startMinute)} · ${a.durationMinutes} min · ${a.client}${a.service ? ` · ${a.service}` : ""}${a.staff ? ` · with ${a.staff}` : ""}` })),
        `Appointments in ${item.fileName}`,
      );
    case "expenses": {
      const rows = recs.expenses!;
      return (
        <>
          <ul className="visit-list" aria-label={`Expenses in ${item.fileName}`}>
            {rows.slice(0, 200).map((e, i) => (
              <li key={i} className="card stack">
                <span>
                  {shortDate(e.date)} · {formatCents(e.amountCents)}
                  {e.vendor && ` · ${e.vendor}`}
                </span>
                <div className="field">
                  <label htmlFor={`${p}-cat-${i}`}>Category</label>
                  <select id={`${p}-cat-${i}`} value={e.category} onChange={(ev) => update({ categories: { ...item.categories, [i]: ev.target.value as ExpenseCategory } })}>
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </li>
            ))}
          </ul>
          {rows.length > 200 && <p className="hint">Showing the first 200 of {rows.length}; the rest keep the category guessed for them. You can change any expense later.</p>}
        </>
      );
    }
    case "vendors":
      return list(
        recs.vendors!.map((v, i) => ({ k: `${i}`, text: [v.name, v.email, v.phone].filter(Boolean).join(" · "), badge: v.is1099 ? "1099" : undefined })),
        `Vendors in ${item.fileName}`,
      );
    case "open_invoices":
    case "unpaid_bills":
      return list(
        recs.open!.items.map((x, i) => ({
          k: `${i}`,
          text: `${x.party}: ${x.number ? `${item.kind === "unpaid_bills" ? "bill" : "invoice"} ${x.number}, ` : ""}${formatCents(x.cents)} owed, due ${shortDate(x.dueDate)}`,
          badge: item.kind === "open_invoices" && !known(x.party) ? "Not in your client list" : undefined,
        })),
        `${item.kind === "unpaid_bills" ? "Unpaid bills" : "Unpaid invoices"} in ${item.fileName}`,
      );
    case "calendar": {
      const events = recs.events ?? [];
      if (recs.broken) return <Alert kind="error">This calendar file couldn&rsquo;t be read.</Alert>;
      return (
        <ul className="visit-list" aria-label={`Events in ${item.fileName}`}>
          {events.map((ev, i) => {
            const c = choiceFor(ev);
            return (
              <li key={ev.key} className="card stack">
                <label className="choice">
                  <input type="checkbox" checked={c.include && !ev.problem} disabled={!!ev.problem} onChange={(e) => update({ events: { ...item.events, [ev.key]: { ...c, include: e.target.checked } } })} />
                  <span>
                    <strong>{ev.title}</strong>
                    <span className="hint">{describeSchedule(ev.schedule).replace(/^Once on (\S+)/, (_, d: string) => `Once on ${shortDate(d)}`)}</span>
                  </span>
                </label>
                {ev.problem ? (
                  <p className="error-text" style={{ margin: 0 }}>
                    Cannot import: {ev.problem}
                  </p>
                ) : (
                  <div className="field">
                    <label htmlFor={`${p}-ev-${i}`}>Client for “{ev.title}”</label>
                    <select id={`${p}-ev-${i}`} value={c.client} onChange={(e) => update({ events: { ...item.events, [ev.key]: { client: e.target.value, include: e.target.value !== SKIP } } })}>
                      <option value={SKIP}>Leave out (not a client appointment)</option>
                      <option value={NEW}>New client named “{ev.title.slice(0, 60)}”</option>
                      {candidates.map((cl) => (
                        <option key={cl.id} value={cl.id}>
                          {cl.id.startsWith(INCOMING) ? `${cl.name} (from your client file)` : cl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      );
    }
    default:
      return null;
  }
}

function HowToGetFiles() {
  return (
    <details>
      <summary>How to get your files from another program</summary>
      <ul style={{ overflowWrap: "anywhere" }}>
        <li>
          <strong>QuickBooks Online:</strong> clients from Sales, Customers, then Export to Excel. Balances from Reports, Customer Balance Summary, then Export to Excel.
        </li>
        <li>
          <strong>Your books from QuickBooks Online:</strong> from Reports, export each of these to Excel: Trial Balance (set the date to the day before your books start here), Account List, Vendor Contact
          List, Open Invoices and Unpaid Bills. Choose them all here together.
        </li>
        <li>
          <strong>QuickBooks Desktop:</strong> clients from the Customer Center, Excel, Export Customer List. Balances from Reports, Customers &amp; Receivables, Customer Balance Summary, then Excel.
        </li>
        <li>
          <strong>Google Calendar:</strong> on a computer, the gear (Settings), Import &amp; export, then Export. Choose the .zip file here; no need to unzip it.
        </li>
        <li>
          <strong>Square, Vagaro, MassageBook, Mindbody, Jane, ClinicSense and others:</strong> open the client (customer) list, appointment list or report you want and look for Export or
          Download. Choose CSV or Excel.
        </li>
        <li>
          <strong>Your bank or card:</strong> download your statement or transactions as CSV or Excel. Only money going out becomes expenses.
        </li>
      </ul>
      <p className="hint">Not sure? Choose the file anyway. If something isn&rsquo;t recognized, you can tell us what it is and which columns hold what.</p>
    </details>
  );
}
