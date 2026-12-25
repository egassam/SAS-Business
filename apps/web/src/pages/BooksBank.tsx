import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { EXPENSE_CATEGORIES, flipStatement, formatCents, isOfx, ownerWord, parseDollars, readOfx, readStatement, readStatementRows, type EntityType, type SortAction, type Statement } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { bank, takeBankFile, type BankAccount, type BankLine, type BankRuleRow, type Candidate, type ReconcileView, type Reconciliation, type ReconciliationReport } from "../lib/bank";
import { assets, type Loan } from "../lib/assets";
import { bills, type Bill } from "../lib/bills";
import { books, sourceLabel, type LedgerAccount, type Owner } from "../lib/books";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { readSpreadsheet } from "./Import";
import { BankLinkSection } from "./BooksBankLink";

type Msg = { kind: "success" | "error" | "info"; text: string } | null;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const label = (a: { code: string; name: string }) => `${a.code} ${a.name}`;
const categoryLabel = (id: string | null) => EXPENSE_CATEGORIES.find((c) => c.id === id)?.label ?? "Expense";
/** Money in and out, in the words that fit the account (a card has charges and payments). */
const inOut = (liability: boolean, cents: number) => (cents > 0 ? (liability ? "Payment or credit" : "Money in") : liability ? "Charge" : "Money out");

interface Props {
  businessId: string;
  today: string;
  accounts: LedgerAccount[];
  entityType: EntityType;
  canWrite: boolean;
}

/** Bank and card accounts: bring in statements, sort what's not in the books yet, reconcile each month. */
export function BankView({ businessId, today, accounts, entityType, canWrite }: Props) {
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof bank.overview>> | null>(null);
  const [accountId, setAccountId] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [handed] = useState(() => takeBankFile());
  const [stamp, setStamp] = useState(0);

  const loadOverview = useCallback(() => {
    bank
      .overview(businessId)
      .then((o) => {
        setOverview(o);
        setAccountId((cur) => cur || o.accounts[0]?.id || "");
      })
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load bank accounts.") }));
  }, [businessId]);
  useEffect(loadOverview, [loadOverview]);
  const changed = () => {
    loadOverview();
    setStamp((s) => s + 1);
  };

  if (!overview) return msg ? <Alert kind="error">{msg.text}</Alert> : <p role="status">Loading…</p>;
  const account = overview.accounts.find((a) => a.id === accountId);
  return (
    <>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="field">
        <label htmlFor="bank-account">Account</label>
        <select id="bank-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          {overview.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {label(a)}
              {a.openCount ? ` (${a.openCount} to sort)` : ""}
            </option>
          ))}
        </select>
        <span className="hint">Add a bank account or card on the Chart of accounts (as something the business owns, or owes for a card or loan).</span>
      </div>
      {account && (
        <>
          <p className="hint" style={{ margin: 0 }}>
            In your books: {formatCents(account.type === "liability" ? -account.booksCents : account.booksCents)}
            {account.type === "liability" ? " owed" : ""}
            {account.reconciledThrough ? ` · Reconciled through ${shortDate(account.reconciledThrough)}` : " · Not reconciled yet"}
          </p>
          {canWrite && <UploadSection key={`up-${account.id}`} businessId={businessId} account={account} handed={handed} onDone={changed} />}
          <LinesSection key={`lines-${account.id}`} stamp={stamp} businessId={businessId} account={account} accounts={accounts} bankAccounts={overview.accounts} entityType={entityType} canWrite={canWrite} onChange={changed} />
          <ReconcileSection key={`rec-${account.id}`} stamp={stamp} businessId={businessId} account={account} today={today} canWrite={canWrite} onChange={changed} />
        </>
      )}
      <BankLinkSection businessId={businessId} bankAccounts={overview.accounts} canWrite={canWrite} onChange={changed} />
      <PayoutsSection businessId={businessId} payouts={overview.payouts} bankAccounts={overview.accounts.filter((a) => a.type === "asset")} canWrite={canWrite} onChange={changed} />
      <RulesSection stamp={stamp} businessId={businessId} accounts={accounts} canWrite={canWrite} />
    </>
  );
}

// ---- Bringing in a statement ------------------------------------------------------------------

function UploadSection({ businessId, account, handed, onDone }: { businessId: string; account: BankAccount; handed: { name: string; statement: Statement } | null; onDone: () => void }) {
  const [file, setFile] = useState<{ name: string; statement: Statement } | null>(handed);
  const [flip, setFlip] = useState(false);
  const [msg, setMsg] = useState<Msg>(handed ? { kind: "info", text: `${handed.name} is a bank or card statement, so it comes in here. Check the account, then bring it in.` } : null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const liability = account.type === "liability";

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setMsg(null);
    try {
      const text = /\.(ofx|qfx|qbo|csv|txt)$/i.test(f.name) ? await f.text() : null;
      const statement = text !== null ? (isOfx(text) ? readOfx(text) : readStatement(text)) : readStatementRows(await readSpreadsheet(f));
      if (!statement || !statement.lines.length) return setMsg({ kind: "error", text: `${f.name}: no statement lines were found. Download the statement from your bank as CSV, OFX or QFX.` });
      setFile({ name: f.name, statement });
      setFlip(false);
    } catch (err) {
      setMsg({ kind: "error", text: `${f.name}: ${err instanceof Error ? err.message : "it could not be read."}` });
    }
  }

  const st = file ? (flip ? flipStatement(file.statement) : file.statement) : null;
  const sum = (sign: 1 | -1) => (st ? st.lines.filter((l) => Math.sign(l.amountCents) === sign).reduce((t, l) => t + Math.abs(l.amountCents), 0) : 0);
  const dates = st ? st.lines.map((l) => l.date).sort() : [];

  async function bringIn() {
    if (!st) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await bank.importLines(businessId, account.id, st.lines);
      const parts = [
        `Brought in ${r.added} ${r.added === 1 ? "line" : "lines"}`,
        r.duplicates ? `${r.duplicates} already here` : "",
        r.before ? `${r.before} skipped (before your books start, in closed books, or already reconciled)` : "",
      ].filter(Boolean);
      setMsg({ kind: "success", text: `${parts.join(", ")}. ${r.matched} matched to your books, ${r.sorted} sorted by your rules${r.transfers ? `, ${r.transfers} ${r.transfers === 1 ? "transfer" : "transfers"} between your own accounts recognized` : ""}.` });
      setFile(null);
      onDone();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not bring in the statement.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="bank-upload-title">
      <h2 id="bank-upload-title" style={{ margin: 0 }}>
        Bring in a statement
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        From your bank&rsquo;s website, download the statement or activity as CSV, OFX, QFX or Excel. Lines already here are skipped.
      </p>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="field">
        <label htmlFor="bank-file">Statement file</label>
        <input ref={input} id="bank-file" type="file" accept=".csv,.txt,.ofx,.qfx,.qbo,.xlsx,.xls" onChange={choose} />
      </div>
      {st && file && (
        <div className="stack" aria-live="polite">
          <p style={{ margin: 0 }}>
            <strong>{file.name}</strong>: {st.lines.length} {st.lines.length === 1 ? "line" : "lines"}
            {dates.length ? `, ${shortDate(dates[0]!)} to ${shortDate(dates[dates.length - 1]!)}` : ""}. {inOut(liability, 1)}: {formatCents(sum(1))}. {inOut(liability, -1)}: {formatCents(sum(-1))}.
            {st.ending ? ` Ending balance ${formatCents(liability ? -st.ending.cents : st.ending.cents)} on ${shortDate(st.ending.date)}.` : ""}
          </p>
          <ul className="visit-list">
            {st.lines.slice(0, 3).map((l, i) => (
              <li key={i} className="hint">
                {shortDate(l.date)} · {l.description || "(no description)"} · {inOut(liability, l.amountCents)} {formatCents(Math.abs(l.amountCents))}
              </li>
            ))}
          </ul>
          <label className="choice">
            <input type="checkbox" checked={flip} onChange={(e) => setFlip(e.target.checked)} />
            <span>Money in and out are backwards (some card files show charges as plus)</span>
          </label>
          <button className="btn" onClick={bringIn} disabled={busy} style={{ justifySelf: "start" }}>
            {busy ? "Bringing in…" : `Bring in ${st.lines.length} ${st.lines.length === 1 ? "line" : "lines"} to ${account.name}`}
          </button>
        </div>
      )}
    </section>
  );
}

// ---- Lines to sort ----------------------------------------------------------------------------

function LinesSection({ stamp, businessId, account, accounts, bankAccounts, entityType, canWrite, onChange }: { stamp: number; businessId: string; account: BankAccount; accounts: LedgerAccount[]; bankAccounts: BankAccount[]; entityType: EntityType; canWrite: boolean; onChange: () => void }) {
  const [show, setShow] = useState<"open" | "all">("open");
  const [lines, setLines] = useState<BankLine[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [owners, setOwners] = useState<Owner[]>([]);
  const liability = account.type === "liability";

  // Only the newest answer counts: a slow one from before a tap on All lines can't replace it.
  const asked = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    bank
      .lines(businessId, account.id, show)
      .then((r) => mine === asked.current && setLines(r.lines))
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load the lines.") }));
  }, [businessId, account.id, show, stamp]);
  useEffect(load, [load]);
  useEffect(() => {
    books.owners(businessId).then((r) => setOwners(r.owners)).catch(() => {});
  }, [businessId]);

  async function undo(l: BankLine) {
    setMsg(null);
    try {
      await bank.undo(businessId, l.id);
      setMsg({ kind: "success", text: `${l.description}: back to sort.` });
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not undo.") });
    }
  }

  /** The other side of a line that looks like a transfer: one tap puts both in the books as one. */
  async function transfer(l: BankLine) {
    setMsg(null);
    try {
      await bank.sort(businessId, l.id, { kind: "transfer", accountId: l.suggestedTransfer!.accountId }, null);
      setMsg({ kind: "success", text: `${l.description}: saved as a transfer. The line in ${l.suggestedTransfer!.account} is matched to it.` });
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not save.") });
    }
  }

  const what = (l: BankLine) => {
    if (l.status === "matched") return `Matched: ${l.matched ? `${sourceLabel(l.matched.source)}, ${shortDate(l.matched.date)}` : "in the books"}`;
    if (l.status === "ignored") return "Ignored";
    if (l.sortKind === "expense") return `Expense: ${categoryLabel(l.category)}`;
    if (l.sortKind === "bill") return "Bill payment";
    if (l.sortKind === "loan") return "Loan payment";
    if (l.sortKind === "income") return "Income";
    if (l.sortKind === "card_deposit") return "Card machine deposit";
    if (l.sortKind === "transfer") return l.otherAccount ? `Transfer ${l.amountCents > 0 ? "from" : "to"} ${l.otherAccount}` : "Transfer";
    if (l.sortKind === "owner") return "Owner money";
    return "To sort";
  };

  return (
    <section className="stack" aria-labelledby="bank-lines-title">
      <h2 id="bank-lines-title" tabIndex={-1} style={{ margin: 0 }}>
        {show === "open" ? `Lines to sort${lines ? ` (${lines.length})` : ""}` : "All lines"}
      </h2>
      <div className="chip-row" role="group" aria-label="Which lines">
        <button className="chip" aria-pressed={show === "open"} onClick={() => setShow("open")}>
          To sort
        </button>
        <button className="chip" aria-pressed={show === "all"} onClick={() => setShow("all")}>
          All lines
        </button>
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {!lines && <p role="status">Loading…</p>}
      {lines && lines.length === 0 && <p className="muted">{show === "open" ? (account.lineCount ? "All sorted. Nice work." : "No lines yet. Bring in a statement above.") : "No lines yet."}</p>}
      {lines && lines.length > 0 && (
        <ul className="visit-list">
          {lines.map((l) => {
            const amount = `${inOut(liability, l.amountCents)} ${formatCents(Math.abs(l.amountCents))}`;
            return (
              <li key={l.id} className="card stack" style={{ gap: "0.5rem" }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    <strong>{l.description}</strong>
                    <br />
                    <span className="hint">
                      {shortDate(l.date)} · {amount}
                      {l.status !== "open" ? ` · ${what(l)}` : ""}
                      {l.byRule ? " (by your rule)" : ""}
                      {l.reconciled ? " · Reconciled" : ""}
                    </span>
                    {l.status !== "open" && why(l) && (
                      <span className="hint" style={{ display: "block" }}>
                        Why: {why(l)}
                      </span>
                    )}
                  </span>
                  {canWrite && l.status === "open" && (
                    <button className="btn btn-secondary" aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                      Sort<span className="visually-hidden"> {l.description}, {amount}</span>
                    </button>
                  )}
                  {canWrite && l.status !== "open" && !l.reconciled && (
                    <button className="btn btn-secondary" onClick={() => undo(l)}>
                      Undo<span className="visually-hidden"> {l.description}, {amount}</span>
                    </button>
                  )}
                </div>
                {canWrite && l.status === "open" && l.suggestedTransfer && open !== l.id && (
                  <div className="row">
                    <span className="hint" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                      Looks like a transfer {l.amountCents > 0 ? "from" : "to"} {l.suggestedTransfer.account}: the same amount {l.amountCents > 0 ? "left" : "came in"} there on {shortDate(l.suggestedTransfer.date)}.
                    </span>
                    <button className="btn btn-secondary" onClick={() => transfer(l)}>
                      Yes, it&rsquo;s a transfer<span className="visually-hidden"> {l.description}, {amount}</span>
                    </button>
                  </div>
                )}
                {open === l.id && (
                  <SortForm
                    businessId={businessId}
                    line={l}
                    account={account}
                    accounts={accounts}
                    bankAccounts={bankAccounts}
                    owners={owners}
                    entityType={entityType}
                    onDone={(text) => {
                      setOpen(null);
                      setMsg({ kind: "success", text });
                      onChange();
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Why the app (or a person) matched or sorted a line, in plain words. */
function why(l: BankLine): string | null {
  if (l.how === "hand") return "someone on your team chose this.";
  if (l.how === "rule") return l.ruleWords ? `your rule for “${l.ruleWords}”.` : "a rule you've since removed.";
  if (l.how === "transfer") {
    return `the same amount ${l.amountCents > 0 ? "left" : "went into"} ${l.otherAccount ?? "your other account"} within a few days, so it's counted once.`;
  }
  if (l.how === "match" && l.matched) {
    const gap = Math.round(Math.abs(Date.parse(`${l.date}T00:00:00Z`) - Date.parse(`${l.matched.date}T00:00:00Z`)) / 86400000);
    return `same amount, ${gap === 0 ? "same day" : `${gap} ${gap === 1 ? "day" : "days"} apart`}.`;
  }
  return null;
}

type Choice = "expense" | "bill" | "loan" | "deposit" | "income" | "transfer" | "card" | "owner" | "ignore" | "match";

function SortForm({ businessId, line, account, accounts, bankAccounts, owners, entityType, onDone }: { businessId: string; line: BankLine; account: BankAccount; accounts: LedgerAccount[]; bankAccounts: BankAccount[]; owners: Owner[]; entityType: EntityType; onDone: (text: string) => void }) {
  const moneyIn = line.amountCents > 0;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [category, setCategory] = useState("");
  const [other, setOther] = useState("");
  const [owner, setOwner] = useState("0");
  const [fee, setFee] = useState("");
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [unpaid, setUnpaid] = useState<Bill[] | null>(null);
  const [billId, setBillId] = useState("");
  const [loans, setLoans] = useState<Loan[] | null>(null);
  const [loanId, setLoanId] = useState("");
  const [entryId, setEntryId] = useState("");
  const [always, setAlways] = useState(false);
  const [ruleText, setRuleText] = useState(line.ruleText);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = line.id.slice(0, 8);
  const incomeAccounts = accounts.filter((a) => (a.type === "income" || a.type === "other_income") && !a.contra && !a.hidden);
  const transferTo = bankAccounts.filter((a) => a.id !== account.id && a.type === "asset");
  const cards = bankAccounts.filter((a) => a.id !== account.id && a.type === "liability");
  const ownerChoices = owners.length > 1 ? owners : entityType === "partnership" ? [{ idx: 0, name: "Partner 1", shareBps: 0 }, { idx: 1, name: "Partner 2", shareBps: 0 }] : [];

  const choices: Array<{ id: Choice; title: string; hint: string }> = [
    ...(moneyIn ? [] : [{ id: "expense" as const, title: "Expense", hint: "Something the business bought or paid for." }]),
    ...(moneyIn ? [] : [{ id: "bill" as const, title: "Pays a bill", hint: "A bill you entered under Bills to pay." }]),
    ...(moneyIn ? [] : [{ id: "loan" as const, title: "Loan payment", hint: "Split into interest and principal for you." }]),
    ...(moneyIn && account.type === "asset" && account.key !== "cash" ? [{ id: "deposit" as const, title: "Card machine deposit", hint: "Card sales you already rang up, paid to your bank by a card machine that isn’t Stripe." }] : []),
    ...(moneyIn ? [{ id: "income" as const, title: "Income", hint: "Money earned that isn't already in the app, like interest. Not sales you rang up." }] : []),
    { id: "transfer", title: "Transfer between accounts", hint: "Money moved to or from your other bank account." },
    ...(cards.length || account.type === "liability" ? [{ id: "card" as const, title: account.type === "liability" ? "Card payment from the bank" : "Card payment", hint: "Paying off a business credit card." }] : []),
    { id: "owner", title: "Owner money", hint: moneyIn ? `Your own money put into the business.` : `Money you took for yourself. Not an expense.` },
    { id: "match", title: "Already in the books", hint: "A sale, expense or entry the app already has." },
    { id: "ignore", title: "Ignore", hint: "Not business money, or a duplicate. Nothing goes in the books." },
  ];

  useEffect(() => {
    if (choice !== "bill" || unpaid) return;
    bills
      .list(businessId, "unpaid")
      .then((r) => {
        setUnpaid(r.bills);
        setBillId(r.bills.find((b) => b.balanceCents === -line.amountCents)?.id ?? "");
      })
      .catch(() => setUnpaid([]));
  }, [choice, unpaid, businessId, line.amountCents]);

  useEffect(() => {
    if (choice !== "loan" || loans) return;
    assets
      .loans(businessId)
      .then((r) => {
        const open = r.loans.filter((x) => x.balanceCents > 0);
        setLoans(open);
        setLoanId((open.find((x) => x.paymentCents === -line.amountCents) ?? (open.length === 1 ? open[0] : undefined))?.id ?? "");
      })
      .catch(() => setLoans([]));
  }, [choice, loans, businessId, line.amountCents]);

  useEffect(() => {
    if (choice !== "match" || candidates) return;
    bank
      .candidates(businessId, line.id)
      .then((r) => {
        setCandidates(r.candidates);
        setEntryId(r.candidates.find((c) => c.sameAmount)?.entryId ?? "");
      })
      .catch(() => setCandidates([]));
  }, [choice, candidates, businessId, line.id]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!choice) return setError("Choose what this line is.");
    let action: SortAction;
    let done: string;
    if (choice === "match") {
      if (!entryId) return setError("Choose the entry it matches.");
      setBusy(true);
      try {
        await bank.match(businessId, line.id, entryId);
        onDone(`${line.description}: matched.`);
      } catch (err) {
        setError(errText(err, "Could not match it."));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (choice === "bill") {
      const bill = unpaid?.find((b) => b.id === billId);
      if (!bill) return setError("Choose the bill it pays.");
      if (-line.amountCents > bill.balanceCents) return setError(`That's more than the ${formatCents(bill.balanceCents)} left on that bill.`);
      setBusy(true);
      try {
        await bank.sort(businessId, line.id, { kind: "bill", billId }, null);
        onDone(`${line.description}: saved as a payment on the bill from ${bill.vendor}.`);
      } catch (err) {
        setError(errText(err, "Could not save."));
        setBusy(false);
      }
      return;
    }
    if (choice === "loan") {
      const loan = loans?.find((x) => x.id === loanId);
      if (!loan) return setError("Choose the loan it pays.");
      setBusy(true);
      try {
        await bank.sort(businessId, line.id, { kind: "loan", loanId }, null);
        onDone(`${line.description}: saved as a payment on ${loan.name}.`);
      } catch (err) {
        setError(errText(err, "Could not save."));
        setBusy(false);
      }
      return;
    }
    if (choice === "expense") {
      if (!category) return setError("Choose a category.");
      action = { kind: "expense", category };
      done = `an expense (${categoryLabel(category)})`;
    } else if (choice === "deposit") {
      const feeCents = fee.trim() ? parseDollars(fee) : 0;
      if (feeCents === null) return setError("Enter the fees in dollars, like 2.75, or leave it empty.");
      if (feeCents && always) return setError("Fees are different each time, so a rule can't take them out. Untick “Always do this”, or leave the fees empty.");
      action = { kind: "card_deposit", feeCents };
      done = `a card machine deposit${feeCents ? ` with ${formatCents(feeCents)} in fees` : ""}`;
    } else if (choice === "income") {
      if (!other) return setError("Choose the income account.");
      action = { kind: "income", accountId: other };
      done = "income";
    } else if (choice === "transfer" || choice === "card") {
      if (!other) return setError(choice === "card" ? "Choose the account." : "Choose the other account.");
      action = { kind: "transfer", accountId: other };
      done = choice === "card" ? "a card payment" : "a transfer";
    } else if (choice === "owner") {
      action = { kind: "owner", owner: Number(owner) };
      done = "owner money";
    } else {
      action = { kind: "ignore" };
      done = "ignored";
    }
    if (always && ruleText.trim().length < 2) return setError("Enter the words to look for in the description.");
    setBusy(true);
    try {
      const r = await bank.sort(businessId, line.id, action, always ? { text: ruleText.trim(), direction: moneyIn ? "in" : "out" } : null);
      onDone(`${line.description}: ${done === "ignored" ? "ignored" : `saved as ${done}`}.${r.ruleId ? ` Rule saved${r.alsoSorted ? `; it sorted ${r.alsoSorted} more ${r.alsoSorted === 1 ? "line" : "lines"}` : ""}.` : ""}`);
    } catch (err) {
      setError(errText(err, "Could not save."));
      setBusy(false);
    }
  }

  const otherList = choice === "income" ? incomeAccounts : choice === "transfer" ? transferTo : account.type === "liability" ? bankAccounts.filter((a) => a.type === "asset") : cards;
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={`Sort ${line.description}`}>
      <fieldset className="stack">
        <legend className="legend">What is it?</legend>
        <div className="choice-list">
          {choices.map((c) => (
            <label key={c.id} className="choice">
              <input
                type="radio"
                name={`sort-${id}`}
                checked={choice === c.id}
                onChange={() => {
                  setChoice(c.id);
                  setOther("");
                }}
              />
              <span>
                <strong>{c.title}</strong>
                <span className="hint">{c.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {choice === "expense" && (
        <div className="field">
          <label htmlFor={`cat-${id}`}>Category</label>
          <select id={`cat-${id}`} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Choose…</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {choice === "deposit" && (
        <Field
          id={`fee-${id}`}
          label="Card fees taken out (optional)"
          hint="If the machine’s company kept its fee before paying you, enter it: it goes in as an expense. Leave it empty if they bill fees separately."
          inputMode="decimal"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
          style={{ maxWidth: "10rem" }}
          autoComplete="off"
        />
      )}
      {(choice === "income" || choice === "transfer" || choice === "card") && (
        <div className="field">
          <label htmlFor={`other-${id}`}>{choice === "income" ? "Income account" : choice === "card" ? (account.type === "liability" ? "Paid from" : "Card") : moneyIn ? "Came from" : "Went to"}</label>
          <select id={`other-${id}`} value={other} onChange={(e) => setOther(e.target.value)}>
            <option value="">Choose…</option>
            {otherList.map((a) => (
              <option key={a.id} value={a.id}>
                {label(a)}
              </option>
            ))}
          </select>
        </div>
      )}
      {choice === "owner" && ownerChoices.length > 1 && (
        <div className="field">
          <label htmlFor={`owner-${id}`}>{ownerWord(entityType).replace(/^./, (c) => c.toUpperCase())}</label>
          <select id={`owner-${id}`} value={owner} onChange={(e) => setOwner(e.target.value)}>
            {ownerChoices.map((o) => (
              <option key={o.idx} value={o.idx}>
                {o.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {choice === "bill" && (
        <fieldset className="stack">
          <legend className="legend">Which bill?</legend>
          {!unpaid && <p role="status">Loading…</p>}
          {unpaid && unpaid.length === 0 && (
            <p className="muted">
              No unpaid bills. Add it under <Link to="/accounting/books/bills">Bills to pay</Link> first, or choose another option.
            </p>
          )}
          {unpaid && unpaid.length > 0 && (
            <div className="choice-list">
              {unpaid.map((b) => (
                <label key={b.id} className="choice">
                  <input type="radio" name={`bill-${id}`} checked={billId === b.id} onChange={() => setBillId(b.id)} disabled={b.balanceCents < -line.amountCents} />
                  <span>
                    <strong>
                      {b.vendor}, {formatCents(b.balanceCents)} left
                    </strong>
                    <span className="hint">
                      Due {shortDate(b.dueDate)}
                      {b.balanceCents < -line.amountCents ? " · less than this line" : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {choice === "loan" && (
        <>
          {!loans && <p role="status">Loading…</p>}
          {loans && loans.length === 0 && (
            <p className="muted">
              No loans yet. Add it under <Link to="/accounting/books/loans">Loans</Link> first, or choose another option.
            </p>
          )}
          {loans && loans.length > 0 && (
            <div className="field">
              <label htmlFor={`loan-${id}`}>Loan</label>
              <select id={`loan-${id}`} value={loanId} onChange={(e) => setLoanId(e.target.value)}>
                <option value="">Choose…</option>
                {loans.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({formatCents(x.balanceCents)} owed)
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}
      {choice === "match" && (
        <fieldset className="stack">
          <legend className="legend">In the books near {shortDate(line.date)}</legend>
          {!candidates && <p role="status">Loading…</p>}
          {candidates && candidates.length === 0 && <p className="muted">Nothing in the books on this account near that date. Choose another option.</p>}
          {candidates && candidates.length > 0 && (
            <div className="choice-list">
              {candidates.map((c) => (
                <label key={c.entryId} className="choice">
                  <input type="radio" name={`match-${id}`} checked={entryId === c.entryId} onChange={() => setEntryId(c.entryId)} disabled={!c.sameAmount} />
                  <span>
                    <strong>
                      {sourceLabel(c.source)}, {formatCents(Math.abs(c.cents))}
                    </strong>
                    <span className="hint">
                      {shortDate(c.date)}
                      {c.sameAmount ? "" : " · different amount"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
      )}
      {choice && choice !== "match" && choice !== "bill" && choice !== "loan" && (
        <>
          <label className="choice">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
            <span>Always do this for lines like this</span>
          </label>
          {always && <Field id={`rule-${id}`} label="Lines whose description has these words" hint="Rules sort new lines as they come in." value={ruleText} onChange={(e) => setRuleText(e.target.value)} maxLength={100} autoComplete="off" />}
        </>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button className="btn" type="submit" disabled={busy} style={{ justifySelf: "start" }}>
        Save
      </button>
    </form>
  );
}

// ---- Reconciling ------------------------------------------------------------------------------

const REC_STEPS = ["The statement", "Sort every line", "Compare", "Finish"];

/** Reconciling, one step at a time (review idea 18): the statement's numbers, sort what's left, compare, finish. */
function ReconcileSection({ stamp, businessId, account, today, canWrite, onChange }: { stamp: number; businessId: string; account: BankAccount; today: string; canWrite: boolean; onChange: () => void }) {
  const liability = account.type === "liability";
  const [date, setDate] = useState(today);
  const [ending, setEnding] = useState("");
  const [view, setView] = useState<ReconcileView | null>(null);
  const [past, setPast] = useState<Reconciliation[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where they are: no numbers yet, lines to sort, a difference, or ready.
  const step = !view ? 0 : view.openCount > 0 ? 1 : view.differenceCents !== 0 ? 2 : 3;

  const loadPast = useCallback(() => {
    bank.reconciliations(businessId, account.id).then((r) => setPast(r.reconciliations)).catch(() => {});
  }, [businessId, account.id, stamp]);
  useEffect(loadPast, [loadPast]);

  // Sorting or undoing a line above moves the steps along by itself.
  useEffect(() => {
    if (view) bank.reconcileView(businessId, account.id, view.date, view.endingCents).then(setView).catch(() => {});
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  const endingCents = () => {
    const t = ending.trim();
    const neg = t.startsWith("-");
    const c = parseDollars(neg ? t.slice(1) : t);
    if (c === null) return null;
    const signed = neg ? -c : c;
    return liability ? -signed : signed;
  };

  // Moves to the step's heading once it's on the screen (a frame's wait could come before it).
  const moveTo = useRef(false);
  useEffect(() => {
    if (!moveTo.current || !view) return;
    moveTo.current = false;
    heading.current?.focus();
  }, [view]);

  async function look(c: number) {
    try {
      const next = await bank.reconcileView(businessId, account.id, date, c);
      moveTo.current = true;
      setView(next);
    } catch (err) {
      setError(errText(err, "Could not check."));
    }
  }
  function check(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    const c = endingCents();
    if (!date || c === null) return setError("Enter the statement date and its ending balance in dollars, like 1520.25.");
    void look(c);
  }
  /** The ending balance was typed wrong: the right one, checked again. */
  function fixEnding(c: number) {
    setEnding(((liability ? -c : c) / 100).toFixed(2));
    void look(c);
  }
  async function save() {
    if (!view) return;
    try {
      await bank.reconcile(businessId, account.id, view.date, view.endingCents);
      setMsg({ kind: "success", text: `Reconciled through ${shortDate(view.date)}. Those lines are locked until you undo it.` });
      setView(null);
      setEnding("");
      loadPast();
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not reconcile.") });
    }
  }
  async function undo(r: Reconciliation) {
    try {
      await bank.undoReconcile(businessId, r.id);
      setMsg({ kind: "success", text: `The reconciliation through ${shortDate(r.date)} is undone.` });
      loadPast();
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not undo it.") });
    }
  }
  const show = (c: number) => formatCents(liability ? -c : c);
  const hint = (h: ReconcileView["hints"][number], i: number) => {
    if (h.kind === "sign" || h.kind === "swapped") {
      return (
        <li key={i}>
          {h.kind === "sign" ? "The ending balance may have the wrong sign (a minus)." : "Two digits of the ending balance may be swapped."} Your books say {show(h.endingCents)}.{" "}
          <button type="button" className="btn btn-secondary" onClick={() => fixEnding(h.endingCents)}>
            Use {show(h.endingCents)}
          </button>
        </li>
      );
    }
    if (h.kind === "opening") {
      return (
        <li key={i}>
          This is the first time this account is reconciled. If it had {show(h.cents)} in it before your first line here, add that under{" "}
          <Link to="/accounting/books/opening">Opening balances</Link>.
        </li>
      );
    }
    return (
      <li key={i}>
        <strong>{h.description}</strong>, {shortDate(h.date)}, {formatCents(Math.abs(h.cents))}:{" "}
        {h.kind === "ignored"
          ? "you ignored this line, and it's exactly the difference. If it's on the statement, find it under All lines, undo it and sort it."
          : h.twice
            ? "this line is here twice, and one is exactly the difference. If it's on the statement once, undo one under All lines and choose Ignore."
            : "without this line the difference would be zero. Check that it's on this statement."}
      </li>
    );
  };

  return (
    <section className="card stack" aria-labelledby="bank-rec-title">
      <h2 id="bank-rec-title" style={{ margin: 0 }}>
        Reconcile
      </h2>
      <p className="hint" style={{ margin: 0 }}>
        Once a month, check that your books agree with the bank&rsquo;s statement. It takes four short steps.
      </p>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {canWrite && (
        <>
          <ol className="steps" aria-label="Reconcile steps" style={{ margin: 0 }}>
            {REC_STEPS.map((s, i) => (
              <li key={s} aria-current={i === step ? "step" : undefined}>
                {i + 1}. {s}
                {i < step && <span className="visually-hidden"> (done)</span>}
              </li>
            ))}
          </ol>
          <form className="stack" onSubmit={check} noValidate>
            <p style={{ margin: 0 }}>Have your statement in front of you. Copy its closing date and the {liability ? "balance owed" : "ending balance"}, just as printed.</p>
            <div className="row">
              <Field label="Statement date" type="date" value={date} onChange={(e) => (setDate(e.target.value), setView(null))} />
              <Field
                label={liability ? "Balance owed on the statement" : "Ending balance on the statement"}
                inputMode="decimal"
                value={ending}
                onChange={(e) => (setEnding(e.target.value), setView(null))}
                autoComplete="off"
                style={{ maxWidth: "12rem" }}
                error={error ?? undefined}
              />
            </div>
            <button className={view ? "btn btn-secondary" : "btn"} type="submit" style={{ justifySelf: "start" }}>
              {view ? "Check again" : "Check"}
            </button>
          </form>
        </>
      )}
      {view && (
        <div className="stack" aria-live="polite">
          <h3 ref={heading} tabIndex={-1} style={{ margin: 0 }}>
            Step {step + 1}: {REC_STEPS[step]}
          </h3>
          {step === 1 && (
            <>
              <p style={{ margin: 0 }}>
                {view.openCount} {view.openCount === 1 ? "line" : "lines"} up to {shortDate(view.date)} still {view.openCount === 1 ? "needs" : "need"} sorting. Say what each one is, and this moves on by itself.
              </p>
              <a className="btn btn-secondary" href="#bank-lines-title" style={{ justifySelf: "start" }}>
                Go to the lines to sort
              </a>
            </>
          )}
          {step >= 2 && (
            <dl className="summary-cards">
              <div className="summary-card">
                <dt>Statement ending balance</dt>
                <dd>{show(view.endingCents)}</dd>
              </div>
              <div className="summary-card">
                <dt>Cleared in your books</dt>
                <dd>{show(view.clearedCents)}</dd>
              </div>
              <div className="summary-card">
                <dt>Difference</dt>
                <dd>
                  <strong>{show(view.differenceCents)}</strong>
                </dd>
              </div>
            </dl>
          )}
          {step === 2 && (
            <>
              <p style={{ margin: 0 }}>These should be the same. {view.hints.length ? "It could be:" : ""}</p>
              {view.hints.length > 0 && <ul className="stack" style={{ margin: 0 }}>{view.hints.map(hint)}</ul>}
              <p style={{ margin: 0 }}>
                {view.hints.length ? "Otherwise check" : "Check"} the ending balance you typed, and that every line on the statement is here. If some are missing, bring in the statement&rsquo;s file above; lines already here are skipped.
              </p>
            </>
          )}
          {step === 3 && <p style={{ margin: 0 }}>Your books agree with the statement. Reconcile to lock these lines, so nothing in them changes by mistake.</p>}
          {step >= 2 && view.uncleared.length > 0 && (
            <p className="hint" style={{ margin: 0 }}>
              {view.uncleared.length} {view.uncleared.length === 1 ? "entry" : "entries"} in your books {view.uncleared.length === 1 ? "isn't" : "aren't"} on a statement yet (for example, a check not cashed). That&rsquo;s fine: they&rsquo;ll show up on a later one.
            </p>
          )}
          {step === 3 && (
            <button className="btn" onClick={save} style={{ justifySelf: "start" }}>
              Reconcile through {shortDate(view.date)}
            </button>
          )}
        </div>
      )}
      {past.length > 0 && (
        <div className="stack">
          <h3 style={{ margin: 0, overflowWrap: "anywhere", hyphens: "auto" }}>Past reconciliations</h3>
          <ul className="visit-list">
            {past.map((r) => (
              <li key={r.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {shortDate(r.date)} · {show(r.endingCents)}
                  {r.undone ? " · Undone" : ""}
                </span>
                <span className="row">
                  <Link className="btn btn-secondary" to={`/accounting/books/bank/report/${r.id}`}>
                    Report<span className="visually-hidden"> for {shortDate(r.date)}</span>
                  </Link>
                  {canWrite && r.canUndo && (
                    <button className="btn btn-secondary" onClick={() => undo(r)}>
                      Undo<span className="visually-hidden"> the reconciliation for {shortDate(r.date)}</span>
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ---- Stripe payouts and rules -----------------------------------------------------------------

function PayoutsSection({ businessId, payouts, bankAccounts, canWrite, onChange }: { businessId: string; payouts: { connected: boolean; readAt: string | null; error: string | null; accountId: string | null }; bankAccounts: BankAccount[]; canWrite: boolean; onChange: () => void }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  async function read() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await bank.readPayouts(businessId);
      setMsg({ kind: "success", text: `Read ${r.payouts} ${r.payouts === 1 ? "payout" : "payouts"} from Stripe; ${r.posted} in your books.` });
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not read Stripe.") });
    } finally {
      setBusy(false);
    }
  }
  async function setAccount(id: string) {
    try {
      await bank.payoutAccount(businessId, id);
      setMsg({ kind: "success", text: "Saved. Payouts go to that account from the next read." });
      onChange();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not save.") });
    }
  }
  return (
    <section className="card stack" aria-labelledby="bank-payouts-title">
      <h2 id="bank-payouts-title" style={{ margin: 0 }}>
        Stripe payouts
      </h2>
      {!payouts.connected ? (
        <p className="hint" style={{ margin: 0 }}>
          Connect Stripe in Settings, and each payout to your bank goes in the books by itself (with Stripe&rsquo;s fees as an expense), matched to the bank line.
        </p>
      ) : (
        <>
          <p className="hint" style={{ margin: 0 }}>
            Read from your Stripe account every few hours. Each payout goes in the books on the day it reaches the bank, with Stripe&rsquo;s fees as an expense.
            {payouts.readAt ? ` Last read ${shortDate(payouts.readAt.slice(0, 10))}.` : " Not read yet."}
          </p>
          {payouts.error && <Alert kind="error">{payouts.error}</Alert>}
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          {canWrite && (
            <>
              <div className="field">
                <label htmlFor="payout-account">Stripe pays into</label>
                <select id="payout-account" value={payouts.accountId ?? ""} onChange={(e) => setAccount(e.target.value)}>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {label(a)}
                    </option>
                  ))}
                </select>
              </div>
              <button className="btn btn-secondary" onClick={read} disabled={busy} style={{ justifySelf: "start" }}>
                {busy ? "Reading…" : "Read payouts now"}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}

function RulesSection({ stamp, businessId, accounts, canWrite }: { stamp: number; businessId: string; accounts: LedgerAccount[]; canWrite: boolean }) {
  const [rules, setRules] = useState<BankRuleRow[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const load = useCallback(() => {
    bank.rules(businessId).then((r) => setRules(r.rules)).catch(() => setRules([]));
  }, [businessId, stamp]);
  useEffect(load, [load]);
  if (!rules || (rules.length === 0 && !msg)) return null;
  const does = (a: SortAction) => {
    if (a.kind === "expense") return `Expense: ${categoryLabel(a.category)}`;
    if (a.kind === "income" || a.kind === "transfer") {
      const acct = accounts.find((x) => x.id === a.accountId);
      return `${a.kind === "income" ? "Income" : "Transfer"}${acct ? `: ${acct.name}` : ""}`;
    }
    if (a.kind === "owner") return "Owner money";
    if (a.kind === "card_deposit") return "Card machine deposit";
    return "Ignore";
  };
  async function remove(r: BankRuleRow) {
    try {
      await bank.removeRule(businessId, r.id);
      setMsg({ kind: "success", text: `Removed the rule for "${r.text}". Lines it already sorted stay as they are.` });
      load();
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not remove it.") });
    }
  }
  return (
    <section className="stack" aria-labelledby="bank-rules-title">
      <h2 id="bank-rules-title" style={{ margin: 0 }}>
        Your rules
      </h2>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <ul className="visit-list">
        {rules.map((r) => (
          <li key={r.id} className="card row" style={{ justifyContent: "space-between" }}>
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              <strong>&ldquo;{r.text}&rdquo;</strong>
              <br />
              <span className="hint">
                {r.direction === "in" ? "Money in" : r.direction === "out" ? "Money out" : "Any"} · {does(r.action)}
              </span>
            </span>
            {canWrite && (
              <button className="btn btn-secondary" onClick={() => remove(r)}>
                Remove<span className="visually-hidden"> the rule for {r.text}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- The printable report ---------------------------------------------------------------------

/** One reconciliation, for printing or keeping: totals, the lines it cleared, and what wasn't on a statement yet. */
export function BankReport() {
  const { business } = useCurrentBusiness();
  const { rid } = useParams<{ rid: string }>();
  const [r, setR] = useState<ReconciliationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!business || !rid) return;
    bank
      .report(business.id, rid)
      .then(setR)
      .catch((e) => setError(errText(e, "Could not load the report.")));
  }, [business, rid]);
  if (!business) return <p role="status">Loading…</p>;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!r) return <p role="status">Loading…</p>;
  const liability = r.account.type === "liability";
  const show = (c: number) => formatCents(liability ? -c : c);
  const how = (h: string | null) => (h === "matched" ? "Matched" : h === "expense" ? "Expense" : h === "income" ? "Income" : h === "transfer" ? "Transfer" : h === "card_deposit" ? "Card machine deposit" : h === "owner" ? "Owner money" : h === "ignore" ? "Ignored" : "");
  return (
    <div className="stack statement">
      <p className="no-print">
        <Link to="/accounting/books/bank">
          <span aria-hidden="true">‹ </span>Bank and cards
        </Link>
      </p>
      <PageTitle sub={`${business.name} · ${label(r.account)}${r.undone ? " · Undone" : ""}`}>{`Reconciliation through ${shortDate(r.date)}`}</PageTitle>
      <button className="btn btn-secondary no-print" onClick={() => window.print()} style={{ justifySelf: "start" }}>
        Print
      </button>
      <dl className="summary-cards">
        <div className="summary-card">
          <dt>{liability ? "Balance owed on the statement" : "Statement ending balance"}</dt>
          <dd>{show(r.endingCents)}</dd>
        </div>
        <div className="summary-card">
          <dt>Cleared in the books</dt>
          <dd>{show(r.clearedCents)}</dd>
        </div>
        <div className="summary-card">
          <dt>Balance in the books on {shortDate(r.date)}</dt>
          <dd>{show(r.booksCents)}</dd>
        </div>
      </dl>
      <div className="table-wrap" role="region" aria-label="Cleared lines" tabIndex={0}>
        <table className="report-table">
          <caption>Cleared ({r.lines.length})</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Description</th>
              <th scope="col">How</th>
              <th scope="col" className="num">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l, i) => (
              <tr key={i}>
                <td>{shortDate(l.date)}</td>
                <th scope="row">{l.description}</th>
                <td>{how(l.how)}</td>
                <td className="num">{formatCents(l.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.uncleared.length > 0 && (
        <div className="table-wrap" role="region" aria-label="Not on a statement yet" tabIndex={0}>
          <table className="report-table">
            <caption>In the books, not on a statement yet ({r.uncleared.length})</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">What</th>
                <th scope="col" className="num">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {r.uncleared.map((u) => (
                <tr key={u.entryId}>
                  <td>{shortDate(u.date)}</td>
                  <th scope="row">{sourceLabel(u.source)}</th>
                  <td className="num">{formatCents(u.cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
