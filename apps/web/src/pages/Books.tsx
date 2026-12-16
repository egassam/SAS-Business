import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ACCOUNT_TYPES, ENTITY_TYPES, ENTITY_TYPE_LABELS, formatCents, parseDollars, reportPeriods, toCsv, type AccountType, type EntityType } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { books, sourceLabel, type Basis, type BooksSettings, type BooksStatus, type JournalRow, type LedgerAccount, type LedgerRow, type TrialRow } from "../lib/books";

const TYPE_LABELS: Record<AccountType, string> = {
  asset: "What the business owns",
  liability: "What the business owes",
  equity: "Owner's equity",
  income: "Income",
  expense: "Expenses",
  other_income: "Other income",
  other_expense: "Other expenses",
};
const TYPE_SHORT: Record<AccountType, string> = {
  asset: "Asset",
  liability: "Liability",
  equity: "Equity",
  income: "Income",
  expense: "Expense",
  other_income: "Other income",
  other_expense: "Other expense",
};

const VIEWS = [
  { id: "trial-balance", title: "Trial balance", sub: "Every account's balance on a date. Debits and credits always match." },
  { id: "ledger", title: "General ledger", sub: "One account's entries for a period, with the running balance." },
  { id: "journal", title: "Journal", sub: "Every entry in the books. Typed entries can be undone." },
  { id: "accounts", title: "Chart of accounts", sub: "Add, rename, renumber or hide accounts." },
  { id: "new-entry", title: "New journal entry", sub: "Move money between accounts by hand.", write: true },
  { id: "opening", title: "Opening balances", sub: "What each account held when your books started.", write: true },
  { id: "settings", title: "Books settings", sub: "Business type, start date and closing the books." },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

const accountLabel = (a: { code: string; name: string }) => `${a.code} ${a.name}`;

function downloadCsv(name: string, header: string[], rows: Array<Array<string | number | null>>) {
  const blob = new Blob([toCsv(header, rows)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
const dollars = (cents: number) => (cents / 100).toFixed(2);

/** The books (general ledger): a menu on the first screen, then one screen per part. */
export function Books() {
  const { business } = useCurrentBusiness();
  const { view } = useParams<{ view?: string }>();
  const [data, setData] = useState<{ settings: BooksSettings; accounts: LedgerAccount[]; status: BooksStatus } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const businessId = business?.id;
  const canRead = business?.permissions.includes("finance:read") ?? false;

  const load = useCallback(() => {
    if (!businessId || !canRead) return;
    books
      .accounts(businessId)
      .then(setData)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the books."));
  }, [businessId, canRead]);
  useEffect(load, [load]);

  if (!business) return <p role="status">Loading…</p>;
  const back = (to: string, label: string) => (
    <p>
      <Link to={to}>
        <span aria-hidden="true">‹ </span>
        {label}
      </Link>
    </p>
  );
  if (!canRead) {
    return (
      <div className="stack">
        {back("/accounting", "Accounting")}
        <PageTitle>Books</PageTitle>
        <Alert kind="info">Only the owner, managers and bookkeepers can see the books.</Alert>
      </div>
    );
  }
  const canWrite = business.permissions.includes("finance:write");
  const v = VIEWS.find((x) => x.id === view);
  if (view && !v) return <Alert kind="error">That page doesn't exist.</Alert>;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <p role="status">Loading…</p>;

  if (!v) {
    return (
      <div className="stack">
        {back("/accounting", "Accounting")}
        <PageTitle sub="Your books, kept for you: every sale, refund, expense, gift certificate, package and invoice is entered as it happens.">Books</PageTitle>
        <StatusNote status={data.status} />
        <ul className="report-grid">
          {VIEWS.filter((x) => !("write" in x) || canWrite).map((x) => (
            <li key={x.id}>
              <Link className="report-tile" to={`/accounting/books/${x.id}`}>
                <strong>{x.title}</strong>
                <span className="hint">{x.sub}</span>
              </Link>
            </li>
          ))}
        </ul>
        <CheckSection businessId={business.id} today={todayIn(business.timezone)} />
      </div>
    );
  }
  if ("write" in v && !canWrite) {
    return (
      <div className="stack">
        {back("/accounting/books", "Books")}
        <PageTitle>{v.title}</PageTitle>
        <Alert kind="info">Only the owner and bookkeepers can make entries.</Alert>
      </div>
    );
  }
  const props = { businessId: business.id, today: todayIn(business.timezone), accounts: data.accounts, settings: data.settings, canWrite, basis: business.accountingBasis as Basis, reload: load };
  const screens: Record<ViewId, ReactNode> = {
    "trial-balance": <TrialBalance {...props} />,
    ledger: <GeneralLedger {...props} />,
    journal: <Journal {...props} />,
    accounts: <ChartOfAccounts {...props} />,
    "new-entry": <NewEntry {...props} />,
    opening: <Opening {...props} />,
    settings: <Settings {...props} isOwner={business.role === "owner"} />,
  };
  return (
    <div className="stack">
      {back("/accounting/books", "Books")}
      <PageTitle sub={v.sub}>{v.title}</PageTitle>
      {screens[v.id]}
    </div>
  );
}

interface ScreenProps {
  businessId: string;
  today: string;
  accounts: LedgerAccount[];
  settings: BooksSettings;
  canWrite: boolean;
  basis: Basis;
  reload: () => void;
}

function StatusNote({ status }: { status: BooksStatus }) {
  if (!status.filledIn) return <Alert kind="info">Your past records are being entered into the books. This can take a few minutes; until then some totals may be short.</Alert>;
  if (status.checkOk === false)
    return <Alert kind="error">The books didn't match your reports on {shortDate(status.checkedOn!)}. We've been told and are looking into it; the reports are right in the meantime.</Alert>;
  if (status.checkOk) return <p className="hint">Checked against your reports on {shortDate(status.checkedOn!)}: they match.</p>;
  return null;
}

function BasisChips({ basis, setBasis }: { basis: Basis; setBasis: (b: Basis) => void }) {
  return (
    <div className="chip-row" role="group" aria-label="Basis">
      {(["cash", "accrual"] as const).map((b) => (
        <button key={b} type="button" className="chip" aria-pressed={basis === b} onClick={() => setBasis(b)}>
          {b === "cash" ? "Cash basis" : "Accrual basis"}
        </button>
      ))}
    </div>
  );
}

function PeriodChips({ today, periodId, setPeriodId }: { today: string; periodId: string; setPeriodId: (id: string) => void }) {
  return (
    <div className="chip-row" role="group" aria-label="Period">
      {reportPeriods(today).map((p) => (
        <button key={p.id} type="button" className="chip" aria-pressed={p.id === periodId} onClick={() => setPeriodId(p.id)}>
          {p.label}
        </button>
      ))}
    </div>
  );
}

function usePeriod(today: string) {
  const [periodId, setPeriodId] = useState("this-year");
  const periods = reportPeriods(today);
  const period = periods.find((p) => p.id === periodId) ?? periods[0]!;
  return { periodId, setPeriodId, period };
}

function CheckSection({ businessId, today }: { businessId: string; today: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof books.check>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await books.check(businessId, `${today.slice(0, 4)}-01-01`, today));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not check the books.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="check-title">
      <h2 id="check-title" style={{ margin: 0 }}>
        Check the books
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        Compares the books with Profit and loss for this year so far. This also runs every night.
      </p>
      <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={run} disabled={busy}>
        {busy ? "Checking…" : "Check now"}
      </button>
      {error && <Alert kind="error">{error}</Alert>}
      {result && (
        <>
          <Alert kind={result.ok ? "success" : "error"}>{result.ok ? "The books match your reports." : "The books don't match your reports. The reports are right; please tell us."}</Alert>
          <div className="table-wrap" role="region" aria-label="Check results table" tabIndex={0}>
            <table className="report-table">
              <caption className="visually-hidden">Books compared with reports</caption>
              <thead>
                <tr>
                  <th scope="col">What</th>
                  <th scope="col" className="num">
                    Books
                  </th>
                  <th scope="col" className="num">
                    Reports
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row">{r.label}</th>
                    <td className="num">{formatCents(r.books)}</td>
                    <td className="num">{formatCents(r.reports)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function TrialBalance({ businessId, today, basis: startBasis }: ScreenProps) {
  const [through, setThrough] = useState(today);
  const [basis, setBasis] = useState<Basis>(startBasis);
  const [doc, setDoc] = useState<{ rows: TrialRow[]; debitCents: number; creditCents: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(through)) return;
    setDoc(null);
    books
      .trialBalance(businessId, through, basis)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the trial balance."));
  }, [businessId, through, basis]);
  return (
    <>
      <Field label="As of" type="date" value={through} onChange={(e) => setThrough(e.target.value)} style={{ maxWidth: "12rem" }} />
      <BasisChips basis={basis} setBasis={setBasis} />
      {error && <Alert kind="error">{error}</Alert>}
      {!doc && !error && <p role="status">Loading…</p>}
      {doc && (
        <>
          {doc.rows.length === 0 ? (
            <p className="muted">Nothing in the books yet on this date.</p>
          ) : (
            <div className="table-wrap" role="region" aria-label="Trial balance table" tabIndex={0}>
              <table className="report-table">
                <caption className="visually-hidden">Trial balance as of {shortDate(through)}</caption>
                <thead>
                  <tr>
                    <th scope="col">Account</th>
                    <th scope="col" className="num">
                      Debit
                    </th>
                    <th scope="col" className="num">
                      Credit
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {doc.rows.map((r) => (
                    <tr key={r.id}>
                      <th scope="row">{accountLabel(r)}</th>
                      <td className="num">{r.debitCents ? formatCents(r.debitCents) : ""}</td>
                      <td className="num">{r.creditCents ? formatCents(r.creditCents) : ""}</td>
                    </tr>
                  ))}
                  <tr className="is-total">
                    <th scope="row">Total</th>
                    <td className="num">{formatCents(doc.debitCents)}</td>
                    <td className="num">{formatCents(doc.creditCents)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          <button
            className="btn btn-secondary"
            style={{ justifySelf: "start" }}
            onClick={() =>
              downloadCsv(
                `trial-balance-${through}-${basis}.csv`,
                ["Number", "Account", "Debit", "Credit"],
                [...doc.rows.map((r) => [r.code, r.name, r.debitCents ? dollars(r.debitCents) : "", r.creditCents ? dollars(r.creditCents) : ""]), ["", "Total", dollars(doc.debitCents), dollars(doc.creditCents)]],
              )
            }
          >
            Download for Excel (CSV)
          </button>
        </>
      )}
    </>
  );
}

function AccountSelect({ id, label, accounts, value, onChange, hint }: { id: string; label: string; accounts: LedgerAccount[]; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span id={`${id}-hint`} className="hint">
          {hint}
        </span>
      )}
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? `${id}-hint` : undefined}>
        <option value="">Choose…</option>
        {ACCOUNT_TYPES.map((t) => {
          const list = accounts.filter((a) => a.type === t && !a.hidden);
          return list.length ? (
            <optgroup key={t} label={TYPE_LABELS[t]}>
              {list.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
      </select>
    </div>
  );
}

function GeneralLedger({ businessId, today, accounts, basis: startBasis }: ScreenProps) {
  const { periodId, setPeriodId, period } = usePeriod(today);
  const [basis, setBasis] = useState<Basis>(startBasis);
  const [accountId, setAccountId] = useState(accounts.find((a) => a.key === "checking")?.id ?? "");
  const [doc, setDoc] = useState<{ account: { code: string; name: string }; openingCents: number; rows: LedgerRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!accountId) return;
    setDoc(null);
    books
      .ledger(businessId, accountId, period.from, period.to, basis)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the account."));
  }, [businessId, accountId, period.from, period.to, basis]);
  // Balances show as positive when normal for the account (money in the bank, money owed to others, income).
  const acct = accounts.find((a) => a.id === accountId);
  const sign = acct && (acct.type === "asset" || acct.type === "expense" || acct.type === "other_expense") !== acct.contra ? 1 : -1;
  return (
    <>
      <AccountSelect id="gl-account" label="Account" accounts={accounts} value={accountId} onChange={setAccountId} />
      <PeriodChips today={today} periodId={periodId} setPeriodId={setPeriodId} />
      <BasisChips basis={basis} setBasis={setBasis} />
      {error && <Alert kind="error">{error}</Alert>}
      {accountId && !doc && !error && <p role="status">Loading…</p>}
      {doc && (
        <>
          <p style={{ margin: 0 }}>
            Balance on {shortDate(period.from)} before this period: <strong>{formatCents(sign * doc.openingCents)}</strong>
          </p>
          {doc.rows.length === 0 ? (
            <p className="muted">No entries for this account in this period.</p>
          ) : (
            <div className="table-wrap" role="region" aria-label="General ledger table" tabIndex={0}>
              <table className="report-table">
                <caption className="visually-hidden">
                  {accountLabel(doc.account)}, {period.label}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">What</th>
                    <th scope="col" className="num">
                      Debit
                    </th>
                    <th scope="col" className="num">
                      Credit
                    </th>
                    <th scope="col" className="num">
                      Balance
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {doc.rows.map((r, i) => (
                    <tr key={`${r.entryId}-${i}`}>
                      <th scope="row">{r.date}</th>
                      <td>
                        {sourceLabel(r.source)}
                        {r.memo ? `: ${r.memo}` : ""}
                      </td>
                      <td className="num">{r.debitCents ? formatCents(r.debitCents) : ""}</td>
                      <td className="num">{r.creditCents ? formatCents(r.creditCents) : ""}</td>
                      <td className="num">{formatCents(sign * r.balanceCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button
            className="btn btn-secondary"
            style={{ justifySelf: "start" }}
            onClick={() =>
              downloadCsv(
                `general-ledger-${doc.account.code}-${period.from}-to-${period.to}.csv`,
                ["Date", "What", "Memo", "Debit", "Credit", "Balance"],
                [
                  [period.from, "Balance before the period", "", "", "", dollars(sign * doc.openingCents)],
                  ...doc.rows.map((r) => [r.date, sourceLabel(r.source), r.memo ?? "", r.debitCents ? dollars(r.debitCents) : "", r.creditCents ? dollars(r.creditCents) : "", dollars(sign * r.balanceCents)]),
                ],
              )
            }
          >
            Download for Excel (CSV)
          </button>
        </>
      )}
    </>
  );
}

function Journal({ businessId, today, canWrite, basis: startBasis }: ScreenProps) {
  const { periodId, setPeriodId, period } = usePeriod(today);
  const [basis, setBasis] = useState<Basis>(startBasis);
  const [doc, setDoc] = useState<{ rows: JournalRow[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = useCallback(() => {
    books
      .journal(businessId, period.from, period.to, basis)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the journal."));
  }, [businessId, period.from, period.to, basis]);
  useEffect(() => {
    setDoc(null);
    load();
  }, [load]);
  async function undo(e: JournalRow) {
    setConfirm(null);
    try {
      await books.reverse(businessId, e.id);
      setMessage({ kind: "success", text: `Undone: the entry on ${shortDate(e.date)}. An opposite entry was added on the same date.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not undo the entry." });
    }
  }
  return (
    <>
      <PeriodChips today={today} periodId={periodId} setPeriodId={setPeriodId} />
      <BasisChips basis={basis} setBasis={setBasis} />
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {!doc && !error && <p role="status">Loading…</p>}
      {doc && doc.rows.length === 0 && <p className="muted">No entries in this period.</p>}
      {doc && doc.rows.length > 0 && (
        <ul className="visit-list">
          {doc.rows.map((e) => {
            const total = e.lines.reduce((t, l) => t + l.debitCents, 0);
            const what = `${sourceLabel(e.source)} on ${shortDate(e.date)}, ${formatCents(total)}`;
            return (
              <li key={e.id} className="card stack" style={{ gap: "0.5rem" }}>
                <div>
                  <strong>{sourceLabel(e.source)}</strong> · {formatCents(total)}
                  {e.manual && <>{" "}<span className="badge">Typed</span></>}
                  {e.reversed && <>{" "}<span className="badge">Undone</span></>}
                  <br />
                  <span className="hint">
                    {shortDate(e.date)}
                    {e.basis !== "both" && ` · ${e.basis === "cash" ? "cash" : "accrual"} books only`}
                    {e.memo ? ` · ${e.memo}` : ""}
                  </span>
                </div>
                <ul className="journal-lines">
                  {e.lines.map((l, i) => (
                    <li key={i}>
                      <span className={l.creditCents ? "journal-credit" : undefined}>{accountLabel(l)}</span>
                      <span className="num">
                        {l.debitCents ? `Debit ${formatCents(l.debitCents)}` : `Credit ${formatCents(l.creditCents)}`}
                      </span>
                    </li>
                  ))}
                </ul>
                {canWrite && e.manual && !e.reversed && (
                  <>
                    <button className="btn btn-secondary" style={{ justifySelf: "start" }} aria-expanded={confirm === e.id} onClick={() => setConfirm(confirm === e.id ? null : e.id)}>
                      Undo<span className="visually-hidden"> {what}</span>
                    </button>
                    {confirm === e.id && (
                      <div className="row">
                        <span>Undo this entry?</span>
                        <button className="btn btn-danger" onClick={() => undo(e)}>
                          Yes, undo it
                        </button>
                        <button className="btn btn-secondary" onClick={() => setConfirm(null)}>
                          Keep it
                        </button>
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {doc?.more && <p className="hint">Showing the newest 500 entries. Choose a shorter period to see the rest.</p>}
    </>
  );
}

function ChartOfAccounts({ businessId, accounts, canWrite, reload }: ScreenProps) {
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType | "">("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editCode, setEditCode] = useState("");
  const [editName, setEditName] = useState("");
  const [showHidden, setShowHidden] = useState(false);

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!/^\d{1,10}$/.test(code.trim()) || !name.trim() || !type) return setMessage({ kind: "error", text: "Enter a number (digits only), a name and the kind of account." });
    try {
      await books.addAccount(businessId, { code: code.trim(), name: name.trim(), type });
      setMessage({ kind: "success", text: `Added ${code.trim()} ${name.trim()}.` });
      setCode("");
      setName("");
      setType("");
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add the account." });
    }
  }
  async function save(a: LedgerAccount, e: FormEvent) {
    e.preventDefault();
    if (!editName.trim() || (!a.key && !/^\d{1,10}$/.test(editCode.trim()))) return setMessage({ kind: "error", text: "Enter a number (digits only) and a name." });
    try {
      await books.changeAccount(businessId, a.id, a.key ? { name: editName.trim() } : { code: editCode.trim(), name: editName.trim() });
      setMessage({ kind: "success", text: `Saved ${a.key ? a.code : editCode.trim()} ${editName.trim()}.` });
      setEditing(null);
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  async function hide(a: LedgerAccount, hidden: boolean) {
    try {
      await books.changeAccount(businessId, a.id, { hidden });
      setMessage({ kind: "success", text: hidden ? `Hid ${accountLabel(a)}. It stays in the books; it just isn't offered for new entries.` : `${accountLabel(a)} is shown again.` });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {canWrite && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-account-title">
          <h2 id="add-account-title" style={{ margin: 0 }}>
            Add an account
          </h2>
          <div className="row">
            <Field label="Number" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} style={{ maxWidth: "8rem" }} autoComplete="off" />
            <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="acct-type">Kind of account</label>
            <select id="acct-type" value={type} onChange={(e) => setType(e.target.value as AccountType)}>
              <option value="">Choose…</option>
              {ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_SHORT[t]}: {TYPE_LABELS[t].toLowerCase()}
                </option>
              ))}
            </select>
          </div>
          <button className="btn" type="submit" style={{ justifySelf: "start" }}>
            Add account
          </button>
        </form>
      )}
      <label className="choice">
        <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
        <span>Show hidden accounts</span>
      </label>
      {ACCOUNT_TYPES.map((t) => {
        const list = accounts.filter((a) => a.type === t && (showHidden || !a.hidden));
        if (!list.length) return null;
        return (
          <section key={t} className="stack" aria-labelledby={`type-${t}`}>
            <h2 id={`type-${t}`}>{TYPE_LABELS[t]}</h2>
            <ul className="visit-list">
              {list.map((a) => (
                <li key={a.id} className="card stack" style={{ gap: "0.5rem" }}>
                  {editing === a.id ? (
                    <form className="stack" onSubmit={(e) => save(a, e)} noValidate aria-label={`Change ${accountLabel(a)}`}>
                      <div className="row">
                        {!a.key && <Field label="Number" inputMode="numeric" value={editCode} onChange={(e) => setEditCode(e.target.value)} style={{ maxWidth: "8rem" }} autoComplete="off" />}
                        <Field label="Name" value={editName} onChange={(e) => setEditName(e.target.value)} autoComplete="off" />
                      </div>
                      {a.key && <p className="hint" style={{ margin: 0 }}>The app enters amounts in this account, so its number stays {a.code}.</p>}
                      <div className="row">
                        <button className="btn" type="submit">
                          Save
                        </button>
                        <button className="btn btn-secondary" type="button" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <span>
                        <strong>{accountLabel(a)}</strong>
                        {a.hidden && <>{" "}<span className="badge">Hidden</span></>}
                        <br />
                        <span className="hint">{a.key ? "Used by the app" : "Added by you"}</span>
                      </span>
                      {canWrite && (
                        <span className="row">
                          <button
                            className="btn btn-secondary"
                            onClick={() => {
                              setEditing(a.id);
                              setEditCode(a.code);
                              setEditName(a.name);
                            }}
                          >
                            Change<span className="visually-hidden"> {accountLabel(a)}</span>
                          </button>
                          {!a.key && (
                            <button className="btn btn-secondary" onClick={() => hide(a, !a.hidden)}>
                              {a.hidden ? "Show" : "Hide"}
                              <span className="visually-hidden"> {accountLabel(a)}</span>
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

interface EntryLine {
  accountId: string;
  debit: string;
  credit: string;
}
const blankLine = (): EntryLine => ({ accountId: "", debit: "", credit: "" });
const cents = (text: string) => (text.trim() ? parseDollars(text) : 0);

function NewEntry({ businessId, today, accounts }: ScreenProps) {
  const [date, setDate] = useState(today);
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<EntryLine[]>([blankLine(), blankLine()]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const set = (i: number, patch: Partial<EntryLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const debits = lines.reduce((t, l) => t + (cents(l.debit) ?? 0), 0);
  const credits = lines.reduce((t, l) => t + (cents(l.credit) ?? 0), 0);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const used = lines.filter((l) => l.accountId || l.debit.trim() || l.credit.trim());
    const parsed = used.map((l) => ({ accountId: l.accountId, debitCents: cents(l.debit), creditCents: cents(l.credit) }));
    if (!date) return setMessage({ kind: "error", text: "Choose the date." });
    if (parsed.length < 2) return setMessage({ kind: "error", text: "An entry needs at least two lines." });
    if (parsed.some((l) => !l.accountId)) return setMessage({ kind: "error", text: "Choose an account on every line." });
    if (parsed.some((l) => l.debitCents === null || l.creditCents === null)) return setMessage({ kind: "error", text: "Enter amounts in dollars, like 125 or 125.50." });
    if (parsed.some((l) => (l.debitCents! > 0) === (l.creditCents! > 0))) return setMessage({ kind: "error", text: "Each line needs either a debit or a credit, not both." });
    if (debits !== credits) return setMessage({ kind: "error", text: `Debits (${formatCents(debits)}) must equal credits (${formatCents(credits)}).` });
    try {
      await books.addEntry(businessId, { date, memo: memo.trim(), lines: parsed.map((l) => ({ accountId: l.accountId, debitCents: l.debitCents!, creditCents: l.creditCents! })) });
      setMessage({ kind: "success", text: `Saved: ${formatCents(debits)} on ${shortDate(date)}.` });
      setMemo("");
      setLines([blankLine(), blankLine()]);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save the entry." });
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label="New journal entry">
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p className="hint" style={{ margin: 0 }}>
        For example, owner put money in: debit Checking, credit Owner's investment. Paying the business card: debit Business credit card, credit Checking.
      </p>
      <div className="row">
        <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Field label="Memo (optional)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} autoComplete="off" />
      </div>
      {lines.map((l, i) => (
        <fieldset key={i} className="card stack">
          <legend>Line {i + 1}</legend>
          <AccountSelect id={`line-${i}-account`} label="Account" accounts={accounts} value={l.accountId} onChange={(v) => set(i, { accountId: v })} />
          <div className="row">
            <Field label="Debit" inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value })} style={{ maxWidth: "9rem" }} autoComplete="off" />
            <Field label="Credit" inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value })} style={{ maxWidth: "9rem" }} autoComplete="off" />
          </div>
          {lines.length > 2 && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
              Remove line {i + 1}
            </button>
          )}
        </fieldset>
      ))}
      <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => [...ls, blankLine()])} disabled={lines.length >= 100}>
        Add a line
      </button>
      <p aria-live="polite" style={{ margin: 0 }}>
        Debits {formatCents(debits)} · Credits {formatCents(credits)}
        {debits !== credits && <strong> · Off by {formatCents(Math.abs(debits - credits))}</strong>}
      </p>
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>
        Save entry
      </button>
    </form>
  );
}

function Opening({ businessId, today, accounts, settings }: ScreenProps) {
  const [date, setDate] = useState(settings.booksStart ?? today);
  const [lines, setLines] = useState<Array<{ accountId: string; amount: string }>>([{ accountId: "", amount: "" }]);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const usable = accounts.filter((a) => a.key !== "opening_equity" && ["asset", "liability", "equity"].includes(a.type));
  const set = (i: number, patch: Partial<{ accountId: string; amount: string }>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const used = lines.filter((l) => l.accountId || l.amount.trim());
    if (!date) return setMessage({ kind: "error", text: "Choose the date your books start." });
    if (!used.length || used.some((l) => !l.accountId)) return setMessage({ kind: "error", text: "Choose an account and enter an amount on each line." });
    const parsed = used.map((l) => ({ accountId: l.accountId, cents: parseDollars(l.amount) }));
    if (parsed.some((l) => l.cents === null || l.cents === 0)) return setMessage({ kind: "error", text: "Enter amounts in dollars, like 2500 or 2500.75." });
    try {
      await books.opening(businessId, { date, lines: parsed.map((l) => ({ accountId: l.accountId, cents: l.cents! })) });
      setMessage({ kind: "success", text: `Opening balances saved on ${shortDate(date)}. The difference is in 3950 Opening balance equity; move it into your own equity with a journal entry.` });
      setLines([{ accountId: "", amount: "" }]);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label="Opening balances">
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p className="hint" style={{ margin: 0 }}>
        Enter what each account held: the bank balance, what's owed on the business card, equipment, loans. Use the balance from your statements on the day before your books start.
      </p>
      <Field label="Books start on" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: "12rem" }} />
      {lines.map((l, i) => (
        <fieldset key={i} className="card stack">
          <legend>Balance {i + 1}</legend>
          <AccountSelect id={`open-${i}-account`} label="Account" accounts={usable} value={l.accountId} onChange={(v) => set(i, { accountId: v })} />
          <Field label="Amount in dollars" hint="What it held (or what you owe on it)." inputMode="decimal" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} style={{ maxWidth: "10rem" }} autoComplete="off" />
          {lines.length > 1 && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
              Remove balance {i + 1}
            </button>
          )}
        </fieldset>
      ))}
      <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => [...ls, { accountId: "", amount: "" }])}>
        Add another balance
      </button>
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>
        Save opening balances
      </button>
    </form>
  );
}

function Settings({ businessId, settings, reload, isOwner }: ScreenProps & { isOwner: boolean }) {
  const [entityType, setEntityType] = useState<EntityType>(settings.entityType);
  const [booksStart, setBooksStart] = useState(settings.booksStart ?? "");
  const [closedThrough, setClosedThrough] = useState(settings.closedThrough ?? "");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await books.saveSettings(businessId, { entityType, booksStart: booksStart || null, closedThrough: closedThrough || null });
      setMessage({ kind: "success", text: closedThrough ? `Saved. Nothing dated on or before ${shortDate(closedThrough)} can be added or changed.` : "Saved." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  if (!isOwner) {
    return (
      <dl className="stack">
        <div>
          <dt>Business type</dt>
          <dd>{ENTITY_TYPE_LABELS[settings.entityType]}</dd>
        </div>
        <div>
          <dt>Books start</dt>
          <dd>{settings.booksStart ? shortDate(settings.booksStart) : "Not set"}</dd>
        </div>
        <div>
          <dt>Books closed through</dt>
          <dd>{settings.closedThrough ? shortDate(settings.closedThrough) : "Not closed"}</dd>
        </div>
        <p className="hint">Only the owner can change these.</p>
      </dl>
    );
  }
  return (
    <form className="card stack" onSubmit={save} noValidate aria-label="Books settings">
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="field">
        <label htmlFor="entity-type">Business type</label>
        <span id="entity-type-hint" className="hint">
          Sets up the owner's equity accounts. It can't change once the books have entries.
        </span>
        <select id="entity-type" aria-describedby="entity-type-hint" value={entityType} onChange={(e) => setEntityType(e.target.value as EntityType)}>
          {ENTITY_TYPES.map((t) => (
            <option key={t} value={t}>
              {ENTITY_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </div>
      <Field label="Books start (optional)" type="date" value={booksStart} onChange={(e) => setBooksStart(e.target.value)} style={{ maxWidth: "12rem" }} />
      <Field
        label="Close the books through (optional)"
        hint="After you file taxes for a period, close it: nothing dated on or before this day can be added, changed or undone. Clear it to reopen."
        type="date"
        value={closedThrough}
        onChange={(e) => setClosedThrough(e.target.value)}
        style={{ maxWidth: "12rem" }}
      />
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>
        Save settings
      </button>
    </form>
  );
}
