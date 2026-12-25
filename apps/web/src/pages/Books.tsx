import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  ACCOUNT_TYPES,
  ENTITY_TYPES,
  ENTITY_TYPE_LABELS,
  TAX_FORM_LABELS,
  TAX_LINES,
  formatCents,
  hasOwnerList,
  ownerMoneyOutWord,
  ownerWord,
  parseDollars,
  parsePercentBps,
  reportPeriods,
  taxLineLabel,
  toCsv,
  type AccountType,
  type BalanceSheet,
  type EntityType,
  type TaxForm,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";
import { BankView } from "./BooksBank";
import { AssetsView, LoansView } from "./BooksAssets";
import { EstTaxView } from "./BooksEstTax";
import { BillAgingView, BillsView, Vendor1099View, VendorsView } from "./BooksBills";
import { LeftOutSalesView } from "./BooksLeftOut";
import { books, sourceLabel, type Basis, type BooksSettings, type BooksStatus, type OpeningNow, type JournalRow, type LedgerAccount, type LedgerRow, type Owner, type OwnerMoney, type TaxLineReport, type TrialRow } from "../lib/books";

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
  { id: "bills", title: "Bills to pay", sub: "Bills from the companies you buy from: add them, pay all or part, and see what's due." },
  { id: "bank", title: "Bank and cards", sub: "Bring in statements, sort what isn't in the books yet, and reconcile each month." },
  { id: "vendors", title: "Vendors", sub: "The companies and people you pay, with what a 1099 needs." },
  { id: "bills-aging", title: "Unpaid bills by age", sub: "What you owe each vendor, and how late it is, on any date." },
  { id: "vendor-1099", title: "1099 totals", sub: "What each 1099 vendor was paid in a year, and who needs a 1099-NEC." },
  { id: "assets", title: "Equipment and other assets", sub: "Things that last for years: depreciated every month, and sold or thrown out." },
  { id: "loans", title: "Loans", sub: "What you owe, the payment schedule, and each payment split into interest and principal." },
  { id: "estimated-tax", title: "Quarterly estimated taxes", sub: "What to pay each quarter, when it's due, and what's paid. An estimate, not tax advice." },
  { id: "balance-sheet", title: "Balance sheet", sub: "What the business owns, what it owes, and the owners' share, on any date." },
  { id: "owner-money", title: "Owner money", sub: "Money you put into the business, or took out for yourself." },
  { id: "tax-lines", title: "Profit and loss by tax line", sub: "Your income and expenses as they go on your tax return." },
  { id: "trial-balance", title: "Trial balance", sub: "Every account's balance on a date. Debits and credits always match." },
  { id: "ledger", title: "General ledger", sub: "One account's entries for a period, with the running balance." },
  { id: "journal", title: "Journal", sub: "Every entry in the books. Typed entries can be undone." },
  { id: "accounts", title: "Chart of accounts", sub: "Add, rename, renumber or hide accounts." },
  { id: "new-entry", title: "New journal entry", sub: "Move money between accounts by hand.", write: true },
  { id: "opening", title: "Opening balances", sub: "What each account held when your books started.", write: true },
  { id: "left-out", title: "Sales in your other books", sub: "Leave out sales you also have in QuickBooks, so they don't count twice.", write: true },
  { id: "settings", title: "Books settings", sub: "Business type, owners and shares, start date and closing the books." },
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
  const [data, setData] = useState<{ settings: BooksSettings; taxForm: TaxForm; accounts: LedgerAccount[]; status: BooksStatus } | null>(null);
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
        <Alert kind="info">Only the owner, managers, bookkeepers and accountants can see the books.</Alert>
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
  const props = { businessId: business.id, today: todayIn(business.timezone), accounts: data.accounts, settings: data.settings, taxForm: data.taxForm, canWrite, basis: business.accountingBasis as Basis, reload: load };
  const screens: Record<ViewId, ReactNode> = {
    bills: <BillsView businessId={business.id} today={props.today} canWrite={canWrite} />,
    vendors: <VendorsView businessId={business.id} today={props.today} canWrite={canWrite} isOwner={business.role === "owner"} />,
    "bills-aging": <BillAgingView businessId={business.id} today={props.today} canWrite={canWrite} />,
    "vendor-1099": <Vendor1099View businessId={business.id} today={props.today} canWrite={canWrite} />,
    assets: <AssetsView businessId={business.id} today={props.today} canWrite={canWrite} />,
    loans: <LoansView businessId={business.id} today={props.today} canWrite={canWrite} />,
    "estimated-tax": <EstTaxView businessId={business.id} today={props.today} canWrite={canWrite} />,
    bank: <BankView businessId={business.id} today={props.today} accounts={data.accounts} entityType={data.settings.entityType} canWrite={canWrite} />,
    "balance-sheet": <BalanceSheetView {...props} />,
    "owner-money": <OwnerMoneyView {...props} />,
    "tax-lines": <TaxLines {...props} />,
    "trial-balance": <TrialBalance {...props} />,
    ledger: <GeneralLedger {...props} />,
    journal: <Journal {...props} />,
    accounts: <ChartOfAccounts {...props} />,
    "new-entry": <NewEntry {...props} />,
    opening: <Opening {...props} />,
    "left-out": <LeftOutSalesView businessId={business.id} today={props.today} booksStart={data.settings.booksStart} />,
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
  taxForm: TaxForm;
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

function ChartOfAccounts({ businessId, accounts, canWrite, reload, taxForm }: ScreenProps) {
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType | "">("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editCode, setEditCode] = useState("");
  const [editName, setEditName] = useState("");
  const [editLine, setEditLine] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const onReturn = (t: AccountType) => ["income", "expense", "other_income", "other_expense"].includes(t);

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
      const line = onReturn(a.type) ? { taxLine: editLine || null } : {};
      await books.changeAccount(businessId, a.id, a.key ? { name: editName.trim(), ...line } : { code: editCode.trim(), name: editName.trim(), ...line });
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
                      {onReturn(a.type) && (
                        <div className="field">
                          <label htmlFor={`line-${a.id}`}>Line on {TAX_FORM_LABELS[taxForm]}</label>
                          <select id={`line-${a.id}`} value={editLine} onChange={(e) => setEditLine(e.target.value)}>
                            <option value="">The app's choice</option>
                            {TAX_LINES[taxForm].map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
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
                        <span className="hint">
                          {a.key ? "Used by the app" : "Added by you"}
                          {onReturn(a.type) && ` · ${taxLineLabel(taxForm, a.taxLine)}${a.taxLineChosen ? " (chosen)" : ""}`}
                        </span>
                      </span>
                      {canWrite && (
                        <span className="row">
                          <button
                            className="btn btn-secondary"
                            onClick={() => {
                              setEditing(a.id);
                              setEditCode(a.code);
                              setEditName(a.name);
                              setEditLine(a.taxLineChosen && a.taxLine ? a.taxLine : "");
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

/** Dollars that may be below zero (an overdrawn account). */
const parseSigned = (text: string): number | null => {
  const t = text.trim();
  const n = parseDollars(t.replace(/^[-−]/, ""));
  return n === null ? null : /^[-−]/.test(t) ? -n : n;
};

function Opening({ businessId, today, accounts, settings, reload }: ScreenProps) {
  const [date, setDate] = useState(settings.booksStart ?? today);
  const [lines, setLines] = useState<Array<{ accountId: string; amount: string }> | null>(null);
  const [now, setNow] = useState<OpeningNow | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const usable = accounts.filter((a) => a.key !== "opening_equity" && ["asset", "liability", "equity"].includes(a.type));
  const set = (i: number, patch: Partial<{ accountId: string; amount: string }>) => setLines((ls) => ls!.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let gone = false;
    books
      .openingNow(businessId, date)
      .then((r) => {
        if (gone) return;
        setNow(r);
        // First time here: what was saved, or the accounts the app already has money in, to be answered.
        setLines((ls) => {
          if (ls) return ls;
          if (r.saved) return r.saved.lines.map((l) => ({ accountId: l.accountId, amount: dollars(l.cents) }));
          const ask = r.before.filter((b) => b.ask).map((b) => ({ accountId: b.accountId, amount: "" }));
          return ask.length ? ask : [{ accountId: "", amount: "" }];
        });
      })
      .catch(() => {
        if (!gone) setMessage({ kind: "error", text: "Could not load your opening balances. Try again." });
      });
    return () => {
      gone = true;
    };
  }, [businessId, date]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const used = (lines ?? []).filter((l) => l.accountId || l.amount.trim());
    if (!date) return setMessage({ kind: "error", text: "Choose the date your books start." });
    if (!used.length || used.some((l) => !l.accountId)) return setMessage({ kind: "error", text: "Choose an account and enter an amount on each line." });
    const parsed = used.map((l) => ({ accountId: l.accountId, cents: parseSigned(l.amount) }));
    if (parsed.some((l) => l.cents === null)) return setMessage({ kind: "error", text: "Enter an amount on each line, like 2500 or 2500.75 (0 if there was nothing), or remove the line." });
    setBusy(true);
    try {
      await books.opening(businessId, { date, lines: parsed.map((l) => ({ accountId: l.accountId, cents: l.cents! })) });
      setMessage({ kind: "success", text: `Opening balances saved on ${shortDate(date)}. To change them, change the amounts here and save again.` });
      setNow(await books.openingNow(businessId, date).catch(() => now));
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  if (!lines) return message ? <Alert kind={message.kind}>{message.text}</Alert> : <p role="status">Loading…</p>;
  const had = (accountId: string) => now?.before.find((b) => b.accountId === accountId)?.cents;
  const missing = (now?.before ?? []).filter((b) => b.ask && !lines.some((l) => l.accountId === b.accountId));
  const name = (accountId: string) => accountLabel(accounts.find((a) => a.id === accountId)!);
  return (
    <form className="stack" onSubmit={save} noValidate aria-label="Opening balances">
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p className="hint" style={{ margin: 0 }}>
        Enter what each account held at the end of the day before your books start: the bank balance, what&rsquo;s owed on the business card, loans. What you enter replaces what the app had in that account before then. Leave out packages, gift certificates and invoices made in the app; it already keeps those.
      </p>
      <Field label="Books start on" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: "12rem" }} />
      {lines.map((l, i) => {
        const before = l.accountId ? had(l.accountId) : undefined;
        return (
          <fieldset key={i} className="card stack">
            <legend>Balance {i + 1}</legend>
            <AccountSelect id={`open-${i}-account`} label="Account" accounts={usable} value={l.accountId} onChange={(v) => set(i, { accountId: v })} />
            <Field
              label="Amount in dollars"
              hint={`What it held (or what you owe on it); 0 if nothing.${before !== undefined ? ` The app has ${formatCents(before)} from before this date; your amount replaces it.` : ""}`}
              inputMode="text"
              value={l.amount}
              onChange={(e) => set(i, { amount: e.target.value })}
              style={{ maxWidth: "10rem" }}
              autoComplete="off"
            />
            {lines.length > 1 && (
              <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => ls!.filter((_, j) => j !== i))}>
                Remove balance {i + 1}
              </button>
            )}
          </fieldset>
        );
      })}
      {missing.length > 0 && (
        <Alert kind="info">
          The app also has money from before this date in {missing.map((b) => `${name(b.accountId)} (${formatCents(b.cents)})`).join(", ")}. It stays in your books unless you add the account here with what it really held.
        </Alert>
      )}
      <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => [...ls!, { accountId: "", amount: "" }])}>
        Add another balance
      </button>
      <button className="btn" type="submit" disabled={busy} style={{ justifySelf: "start" }}>
        {busy ? "Saving…" : "Save opening balances"}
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
  const owners = hasOwnerList(settings.entityType) ? <OwnersSection businessId={businessId} entityType={settings.entityType} isOwner={isOwner} reload={reload} /> : null;
  if (!isOwner) {
    return (
      <>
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
      {owners}
      </>
    );
  }
  return (
    <>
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
    {owners}
    </>
  );
}

const pct = (text: string): number | null => (text.trim() === "100" ? 10000 : parsePercentBps(text));
const Cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** Partners or shareholders and their shares (owner changes them; everyone with the books sees them). */
function OwnersSection({ businessId, entityType, isOwner, reload }: { businessId: string; entityType: EntityType; isOwner: boolean; reload: () => void }) {
  const word = ownerWord(entityType);
  const [rows, setRows] = useState<Array<{ name: string; share: string }> | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    books
      .owners(businessId)
      .then((r) =>
        setRows(
          r.owners.length
            ? r.owners.map((o) => ({ name: o.name, share: String(o.shareBps / 100) }))
            : entityType === "partnership"
              ? [{ name: "", share: "50" }, { name: "", share: "50" }]
              : [{ name: "", share: "100" }],
        ),
      )
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the owners." }));
  }, [businessId, entityType]);
  if (!rows) return <p role="status">Loading…</p>;
  const shares = rows.map((r) => pct(r.share));
  const total = shares.reduce<number>((t, s) => t + (s ?? 0), 0);
  const set = (i: number, patch: Partial<{ name: string; share: string }>) => setRows((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (rows!.some((r) => !r.name.trim())) return setMessage({ kind: "error", text: `Enter each ${word}'s name.` });
    if (shares.some((s) => s === null)) return setMessage({ kind: "error", text: "Enter each share as a percent, like 50 or 33.33." });
    if (total !== 10000) return setMessage({ kind: "error", text: `The shares add up to ${total / 100}%. They must add up to 100%.` });
    try {
      await books.saveOwners(businessId, rows!.map((r, i) => ({ name: r.name.trim(), shareBps: shares[i]! })));
      setMessage({ kind: "success", text: `Saved ${rows!.length} ${word}s.` });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <form className="card stack" onSubmit={save} noValidate aria-labelledby="owners-title">
      <h2 id="owners-title" style={{ margin: 0 }}>
        {Cap(word)}s and shares
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        {entityType === "partnership"
          ? "Each partner gets their own capital and draws accounts. At the end of each year, the profit is split into the partners' capital by these shares."
          : "Who owns the company and how much. Distributions and money put in are recorded for each shareholder."}
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {rows.map((r, i) => (
        <fieldset key={i} className="stack">
          <legend>
            {Cap(word)} {i + 1}
          </legend>
          <div className="row">
            <Field label="Name" value={r.name} onChange={(e) => set(i, { name: e.target.value })} disabled={!isOwner} autoComplete="off" />
            <Field label="Share (%)" inputMode="decimal" value={r.share} onChange={(e) => set(i, { share: e.target.value })} disabled={!isOwner} style={{ maxWidth: "7rem" }} autoComplete="off" />
          </div>
          {isOwner && rows.length > (entityType === "partnership" ? 2 : 1) && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setRows((rs) => rs!.filter((_, j) => j !== i))}>
              Remove {word} {i + 1}
            </button>
          )}
        </fieldset>
      ))}
      <p aria-live="polite" style={{ margin: 0 }}>
        Total: {total / 100}%{total !== 10000 && <strong> (must be 100%)</strong>}
      </p>
      {isOwner && (
        <div className="row">
          <button type="button" className="btn btn-secondary" onClick={() => setRows((rs) => [...rs!, { name: "", share: "0" }])} disabled={rows.length >= 20}>
            Add a {word}
          </button>
          <button className="btn" type="submit">
            Save {word}s
          </button>
        </div>
      )}
    </form>
  );
}

function lastDayOfMonthBefore(date: string, monthsBack: number): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - monthsBack, 0)).toISOString().slice(0, 10);
}

function BalanceSheetView({ businessId, today, basis: startBasis }: ScreenProps) {
  const [date, setDate] = useState(today);
  const [compareKind, setCompareKind] = useState<"none" | "month" | "year" | "date">("none");
  const [compareDate, setCompareDate] = useState("");
  const [basis, setBasis] = useState<Basis>(startBasis);
  const [doc, setDoc] = useState<{ date: string; sheet: BalanceSheet; compare: { date: string; sheet: BalanceSheet } | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const valid = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
  const compare =
    compareKind === "month" && valid(date) ? lastDayOfMonthBefore(date, 0) : compareKind === "year" && valid(date) ? `${Number(date.slice(0, 4)) - 1}-12-31` : compareKind === "date" && valid(compareDate) ? compareDate : undefined;
  useEffect(() => {
    if (!valid(date)) return;
    setDoc(null);
    setError(null);
    books
      .balanceSheet(businessId, date, basis, compare)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the balance sheet."));
  }, [businessId, date, basis, compare]);

  const sections = (s: BalanceSheet) => [
    { title: "What the business owns (assets)", rows: s.assets, total: s.assetsCents, totalLabel: "Total assets" },
    { title: "What the business owes (liabilities)", rows: s.liabilities, total: s.liabilitiesCents, totalLabel: "Total liabilities" },
    { title: "Owners' equity", rows: s.equity, total: s.equityCents, totalLabel: "Total equity" },
  ];
  const label = (r: { code: string; name: string }) => (r.code ? accountLabel(r) : r.name);
  const amount = (list: Array<{ code: string; name: string; cents: number }> | undefined, r: { code: string; name: string }) => list?.find((x) => x.code === r.code && x.name === r.name)?.cents ?? 0;

  function csv() {
    if (!doc) return;
    const out: Array<Array<string | number | null>> = [];
    const cs = doc.compare ? sections(doc.compare.sheet) : null;
    sections(doc.sheet).forEach((sec, i) => {
      const names = [...sec.rows, ...(cs ? cs[i]!.rows.filter((r) => !sec.rows.some((x) => x.code === r.code && x.name === r.name)) : [])];
      out.push([sec.title, "", ""]);
      for (const r of names) out.push([label(r), dollars(amount(sec.rows, r)), cs ? dollars(amount(cs[i]!.rows, r)) : null]);
      out.push([sec.totalLabel, dollars(sec.total), cs ? dollars(cs[i]!.total) : null]);
    });
    out.push(["Total liabilities and equity", dollars(doc.sheet.liabilitiesCents + doc.sheet.equityCents), doc.compare ? dollars(doc.compare.sheet.liabilitiesCents + doc.compare.sheet.equityCents) : null]);
    downloadCsv(`balance-sheet-${doc.date}-${basis}.csv`, ["", doc.date, doc.compare?.date ?? ""], out);
  }

  return (
    <>
      <Field label="As of" type="date" value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: "12rem" }} />
      <div className="chip-row" role="group" aria-label="Compare with">
        {(
          [
            ["none", "No comparison"],
            ["month", "Last month end"],
            ["year", "Last year end"],
            ["date", "Another date"],
          ] as const
        ).map(([k, text]) => (
          <button key={k} type="button" className="chip" aria-pressed={compareKind === k} onClick={() => setCompareKind(k)}>
            {text}
          </button>
        ))}
      </div>
      {compareKind === "date" && <Field label="Compare with" type="date" value={compareDate} onChange={(e) => setCompareDate(e.target.value)} style={{ maxWidth: "12rem" }} />}
      <BasisChips basis={basis} setBasis={setBasis} />
      {error && <Alert kind="error">{error}</Alert>}
      {!doc && !error && <p role="status">Loading…</p>}
      {doc && (
        <>
          <div className="table-wrap" role="region" aria-label="Balance sheet table" tabIndex={0}>
            <table className="report-table">
              <caption className="visually-hidden">Balance sheet as of {shortDate(doc.date)}</caption>
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col" className="num">
                    {doc.date}
                  </th>
                  {doc.compare && (
                    <th scope="col" className="num">
                      {doc.compare.date}
                    </th>
                  )}
                </tr>
              </thead>
              {sections(doc.sheet).map((sec, i) => {
                const other = doc.compare ? sections(doc.compare.sheet)[i]! : null;
                const names = [...sec.rows, ...(other ? other.rows.filter((r) => !sec.rows.some((x) => x.code === r.code && x.name === r.name)) : [])];
                return (
                  <tbody key={sec.title}>
                    <tr className="is-heading">
                      <th scope="colgroup" colSpan={doc.compare ? 3 : 2}>
                        {sec.title}
                      </th>
                    </tr>
                    {names.length === 0 && (
                      <tr>
                        <td colSpan={doc.compare ? 3 : 2} className="muted">
                          None
                        </td>
                      </tr>
                    )}
                    {names.map((r) => (
                      <tr key={`${r.code}-${r.name}`}>
                        <th scope="row">{label(r)}</th>
                        <td className="num">{formatCents(amount(sec.rows, r))}</td>
                        {other && <td className="num">{formatCents(amount(other.rows, r))}</td>}
                      </tr>
                    ))}
                    <tr className="is-total">
                      <th scope="row">{sec.totalLabel}</th>
                      <td className="num">{formatCents(sec.total)}</td>
                      {other && <td className="num">{formatCents(other.total)}</td>}
                    </tr>
                  </tbody>
                );
              })}
              <tbody>
                <tr className="is-total">
                  <th scope="row">Total liabilities and equity</th>
                  <td className="num">{formatCents(doc.sheet.liabilitiesCents + doc.sheet.equityCents)}</td>
                  {doc.compare && <td className="num">{formatCents(doc.compare.sheet.liabilitiesCents + doc.compare.sheet.equityCents)}</td>}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Profit from earlier years is in Retained earnings{doc.sheet.equity.some((e) => e.name.startsWith("Capital:")) ? " (for partnerships, it's split into each partner's capital at each year end)" : ""}.
          </p>
          <div className="row no-print">
            <button className="btn btn-secondary" onClick={() => window.print()}>
              Print
            </button>
            <button className="btn btn-secondary" onClick={csv}>
              Download for Excel (CSV)
            </button>
          </div>
        </>
      )}
    </>
  );
}

function OwnerMoneyView({ businessId, today, accounts, settings, canWrite }: ScreenProps) {
  const entity = settings.entityType;
  const outWord = ownerMoneyOutWord(entity);
  const { periodId, setPeriodId, period } = usePeriod(today);
  const [owners, setOwners] = useState<Owner[]>([]);
  const [list, setList] = useState<{ rows: OwnerMoney[]; inCents: number; outCents: number } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [kind, setKind] = useState<"in" | "out">("in");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [owner, setOwner] = useState("0");
  const [accountId, setAccountId] = useState(accounts.find((a) => a.key === "checking")?.id ?? "");
  const [memo, setMemo] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const moneyAccounts = accounts.filter((a) => a.type === "asset" && !a.contra && !a.hidden);
  const ownerChoices = owners.length ? owners.map((o) => ({ idx: o.idx, name: o.name })) : entity === "partnership" ? [{ idx: 0, name: "Partner 1" }, { idx: 1, name: "Partner 2" }] : [];

  const load = useCallback(() => {
    books
      .ownerMoney(businessId, period.from, period.to)
      .then(setList)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load owner money." }));
  }, [businessId, period.from, period.to]);
  useEffect(load, [load]);
  useEffect(() => {
    if (hasOwnerList(entity)) books.owners(businessId).then((r) => setOwners(r.owners)).catch(() => {});
  }, [businessId, entity]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const cents = parseDollars(amount);
    if (!date || !cents) return setMessage({ kind: "error", text: "Enter the date and the amount in dollars, like 500 or 500.25." });
    if (!accountId) return setMessage({ kind: "error", text: "Choose the account the money went into or came out of." });
    try {
      await books.addOwnerMoney(businessId, { date, kind, amountCents: cents, owner: Number(owner), accountId, memo: memo.trim() });
      setMessage({ kind: "success", text: `Saved: ${formatCents(cents)} ${kind === "in" ? "put in" : `taken out (${outWord})`} on ${shortDate(date)}.` });
      setAmount("");
      setMemo("");
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  async function remove(r: OwnerMoney) {
    setConfirm(null);
    try {
      await books.removeOwnerMoney(businessId, r.id);
      setMessage({ kind: "success", text: `Removed the ${formatCents(r.amountCents)} on ${shortDate(r.date)}.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove it." });
    }
  }

  return (
    <>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {canWrite && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="owner-money-title">
          <h2 id="owner-money-title" style={{ margin: 0 }}>
            Record owner money
          </h2>
          <fieldset className="stack">
            <legend className="legend">What happened</legend>
            <div className="choice-list">
              <label className="choice">
                <input type="radio" name="owner-kind" checked={kind === "in"} onChange={() => setKind("in")} />
                <span>
                  <strong>Money put in</strong>
                  <span className="hint">Your own money into the business. Not income.</span>
                </span>
              </label>
              <label className="choice">
                <input type="radio" name="owner-kind" checked={kind === "out"} onChange={() => setKind("out")} />
                <span>
                  <strong>Money taken out</strong>
                  <span className="hint">For yourself (a {outWord}). Not an expense.</span>
                </span>
              </label>
            </div>
          </fieldset>
          {ownerChoices.length > 1 && (
            <div className="field">
              <label htmlFor="om-owner">{Cap(ownerWord(entity))}</label>
              <select id="om-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
                {ownerChoices.map((o) => (
                  <option key={o.idx} value={o.idx}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="row">
            <Field label="Amount in dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ maxWidth: "10rem" }} autoComplete="off" />
            <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <AccountSelect id="om-account" label={kind === "in" ? "Went into" : "Came out of"} accounts={moneyAccounts} value={accountId} onChange={setAccountId} />
          <Field label="Note (optional)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} autoComplete="off" />
          <button className="btn" type="submit" style={{ justifySelf: "start" }}>
            Save
          </button>
        </form>
      )}
      <section className="stack" aria-labelledby="om-list-title">
        <h2 id="om-list-title">
          {period.label}: {list ? `${formatCents(list.inCents)} put in, ${formatCents(list.outCents)} taken out` : "…"}
        </h2>
        <PeriodChips today={today} periodId={periodId} setPeriodId={setPeriodId} />
        {!list && <p role="status">Loading…</p>}
        {list && list.rows.length === 0 && <p className="muted">Nothing in this period.</p>}
        {list && list.rows.length > 0 && (
          <ul className="visit-list">
            {list.rows.map((r) => {
              const what = `${formatCents(r.amountCents)} ${r.kind === "in" ? "put in" : "taken out"} on ${shortDate(r.date)}`;
              return (
                <li key={r.id} className="card stack" style={{ gap: "0.5rem" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>
                        {formatCents(r.amountCents)} {r.kind === "in" ? "put in" : "taken out"}
                      </strong>
                      <br />
                      <span className="hint">
                        {shortDate(r.date)} · {r.account}
                        {r.ownerName ? ` · ${r.ownerName}` : ""}
                        {r.memo ? ` · ${r.memo}` : ""}
                      </span>
                    </span>
                    {canWrite && (
                      <button className="btn btn-secondary" aria-expanded={confirm === r.id} onClick={() => setConfirm(confirm === r.id ? null : r.id)}>
                        Remove<span className="visually-hidden"> {what}</span>
                      </button>
                    )}
                  </div>
                  {confirm === r.id && (
                    <div className="row">
                      <span>Remove this?</span>
                      <button className="btn btn-danger" onClick={() => remove(r)}>
                        Yes, remove
                      </button>
                      <button className="btn btn-secondary" onClick={() => setConfirm(null)}>
                        Keep it
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

function TaxLines({ businessId, today, basis: startBasis }: ScreenProps) {
  const { periodId, setPeriodId, period } = usePeriod(today);
  const [basis, setBasis] = useState<Basis>(startBasis);
  const [doc, setDoc] = useState<TaxLineReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDoc(null);
    books
      .taxLines(businessId, period.from, period.to, basis)
      .then(setDoc)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the report."));
  }, [businessId, period.from, period.to, basis]);
  const shown = doc ? doc.lines.filter((l) => l.cents !== 0) : [];
  return (
    <>
      <PeriodChips today={today} periodId={periodId} setPeriodId={setPeriodId} />
      <BasisChips basis={basis} setBasis={setBasis} />
      {error && <Alert kind="error">{error}</Alert>}
      {!doc && !error && <p role="status">Loading…</p>}
      {doc && (
        <>
          <p style={{ margin: 0 }}>
            <strong>{TAX_FORM_LABELS[doc.form]}</strong>, {period.label.toLowerCase()}. A guide for you and your accountant, not tax advice: check with your accountant before filing.
          </p>
          {shown.length === 0 ? (
            <p className="muted">No income or expenses in this period.</p>
          ) : (
            <div className="table-wrap" role="region" aria-label="Profit and loss by tax line table" tabIndex={0}>
              <table className="report-table">
                <caption className="visually-hidden">Profit and loss by tax line</caption>
                <thead>
                  <tr>
                    <th scope="col">Line</th>
                    <th scope="col" className="num">
                      Amount
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => (
                    <tr key={l.id}>
                      <th scope="row">
                        {l.label}
                        <br />
                        <span className="hint">{l.accounts.map((a) => accountLabel(a)).join(", ")}</span>
                      </th>
                      <td className="num">{formatCents(l.cents)}</td>
                    </tr>
                  ))}
                  <tr className="is-total">
                    <th scope="row">Income</th>
                    <td className="num">{formatCents(doc.incomeCents)}</td>
                  </tr>
                  <tr className="is-total">
                    <th scope="row">Deductions</th>
                    <td className="num">{formatCents(doc.deductionCents)}</td>
                  </tr>
                  <tr className="is-total">
                    <th scope="row">Profit</th>
                    <td className="num">{formatCents(doc.profitCents)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          {doc.notOnReturn.length > 0 && (
            <Alert kind="info">Not on a line yet: {doc.notOnReturn.map((a) => `${accountLabel(a)} (${formatCents(a.cents)})`).join(", ")}. Choose a line on the chart of accounts.</Alert>
          )}
          <button
            className="btn btn-secondary"
            style={{ justifySelf: "start" }}
            onClick={() =>
              downloadCsv(
                `tax-lines-${doc.form}-${doc.from}-to-${doc.to}.csv`,
                ["Line", "Accounts", "Amount"],
                [...shown.map((l) => [l.label, l.accounts.map((a) => accountLabel(a)).join("; "), dollars(l.cents)]), ["Income", "", dollars(doc.incomeCents)], ["Deductions", "", dollars(doc.deductionCents)], ["Profit", "", dollars(doc.profitCents)]],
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
