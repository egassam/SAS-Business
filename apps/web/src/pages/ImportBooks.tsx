import { useEffect, useState } from "react";
import { ACCOUNT_TYPES, formatCents, matchQbAccount, qbAccountType, type AccountType, type QbAccount } from "@sas/core";
import { Alert } from "../components/Alert";
import { ApiError } from "../lib/api";
import type { LedgerAccount } from "../lib/books";
import { shortDate } from "../lib/dates";
import { qbImport, type QbImport } from "../lib/qb-import";

/**
 * Bringing a business over from QuickBooks Online (Replace QuickBooks part 6, owner's answers 2026-12-16): the
 * QuickBooks accounts lined up with the app's (matched by type and name, the rest added as new accounts) for the
 * person to check before anything is saved, and the list of earlier imports, each of which can be undone.
 */

export const TYPE_NAMES: Record<AccountType, string> = {
  asset: "what the business owns",
  liability: "what the business owes",
  equity: "owner's equity",
  income: "income",
  expense: "expenses",
  other_income: "other income",
  other_expense: "other expenses",
};

/** "new:<type>" for a new account of that type, else one of the business's accounts. */
export const NEW_PREFIX = "new:";

export interface AccountChoice {
  qb: QbAccount;
  type: AccountType;
  /** An account id, or "new:<type>". */
  goesTo: string;
}

/** Each QuickBooks account with where it goes: the person's choice, else the match. */
export function accountChoices(list: QbAccount[], typesFromList: Map<string, { qbType: string; number: string }>, ours: LedgerAccount[], chosen: Record<string, string>): AccountChoice[] {
  const visible = ours.filter((a) => !a.hidden).map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, key: a.key }));
  return list.map((raw) => {
    const extra = typesFromList.get(raw.name.trim().toLowerCase());
    const qb = { ...raw, qbType: raw.qbType || extra?.qbType || "", number: raw.number || extra?.number || "" };
    const type = qbAccountType(qb);
    const match = matchQbAccount(qb, visible);
    return { qb, type, goesTo: chosen[qb.name] ?? (match ?? `${NEW_PREFIX}${type}`) };
  });
}

/** The app account (or new account) each choice sends to the server. */
export function choicePayload(c: AccountChoice, withBalances: boolean) {
  const isNew = c.goesTo.startsWith(NEW_PREFIX);
  return {
    name: c.qb.name,
    number: c.qb.number,
    accountId: isNew ? null : c.goesTo,
    ...(isNew ? { type: c.goesTo.slice(NEW_PREFIX.length) as AccountType } : {}),
    cents: withBalances ? c.qb.cents ?? 0 : 0,
  };
}

const n = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
const money = (cents: number) => formatCents(Math.abs(cents));
const side = (c: AccountChoice) => (c.qb.cents === null ? "" : c.qb.cents >= 0 ? `${money(c.qb.cents)} debit` : `${money(c.qb.cents)} credit`);

export function AccountMatch({ p, choices, ours, withBalances, onChange }: { p: string; choices: AccountChoice[]; ours: LedgerAccount[]; withBalances: boolean; onChange: (name: string, goesTo: string) => void }) {
  const visible = ours.filter((a) => !a.hidden);
  const isNew = choices.filter((c) => c.goesTo.startsWith(NEW_PREFIX)).length;
  const typeOf = (c: AccountChoice): AccountType => (c.goesTo.startsWith(NEW_PREFIX) ? (c.goesTo.slice(NEW_PREFIX.length) as AccountType) : visible.find((a) => a.id === c.goesTo)?.type ?? c.type);
  const keyOf = (c: AccountChoice) => visible.find((a) => a.id === c.goesTo)?.key ?? null;
  const sum = (f: (c: AccountChoice) => boolean) => choices.filter(f).reduce((t, c) => t + (c.qb.cents ?? 0), 0);
  const profit = -sum((c) => ["income", "expense", "other_income", "other_expense"].includes(typeOf(c)));
  const receivable = sum((c) => keyOf(c) === "receivable");
  const payable = -sum((c) => keyOf(c) === "payable");
  return (
    <fieldset className="stack" style={{ minWidth: 0 }}>
      <legend className="legend">Where each QuickBooks account goes</legend>
      <p className="hint" style={{ margin: 0 }} id={`${p}-match-hint`}>
        {choices.length - isNew} matched to your accounts, {isNew} added as new accounts. Change any that don&rsquo;t look right.
      </p>
      {withBalances && (
        <ul className="hint" style={{ margin: 0 }}>
          {profit !== 0 && (
            <li>
              Income and expenses before the start date ({profit > 0 ? `${money(profit)} profit` : `${money(profit)} loss`}) go into Retained earnings, so this year here starts fresh.
            </li>
          )}
          {receivable !== 0 && <li>Money clients owe ({money(receivable)}) comes from the Open Invoices report, one invoice at a time, so it can be collected. Bring that file in too.</li>}
          {payable !== 0 && <li>Bills to pay ({money(payable)}) come from the Unpaid Bills report, so each can be paid. Bring that file in too.</li>}
        </ul>
      )}
      <ul className="visit-list" aria-label="QuickBooks accounts">
        {choices.map((c, i) => (
          <li key={c.qb.name} className="card stack">
            <span>
              <strong>{c.qb.number ? `${c.qb.number} ` : ""}{c.qb.name}</strong>
              {withBalances && c.qb.cents !== null && <span className="hint"> · {side(c)}</span>}
            </span>
            <div className="field">
              <label htmlFor={`${p}-acct-${i}`}>Where &ldquo;{c.qb.name}&rdquo; goes</label>
              <select id={`${p}-acct-${i}`} value={c.goesTo} onChange={(e) => onChange(c.qb.name, e.target.value)}>
                <optgroup label="A new account">
                  {ACCOUNT_TYPES.map((t) => (
                    <option key={t} value={`${NEW_PREFIX}${t}`}>
                      New account: {TYPE_NAMES[t]}
                    </option>
                  ))}
                </optgroup>
                {ACCOUNT_TYPES.map((t) => (
                  <optgroup key={t} label={`Your accounts: ${TYPE_NAMES[t]}`}>
                    {visible
                      .filter((a) => a.type === t)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} {a.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/** Earlier QuickBooks imports, newest first, each with Undo. */
export function QbImports({ businessId, canWrite, refresh }: { businessId: string; canWrite: boolean; refresh: number }) {
  const [list, setList] = useState<QbImport[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => qbImport.list(businessId).then((r) => setList(r.imports)).catch(() => setList([]));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, refresh]);
  if (!list.length) return null;
  const what = (q: QbImport) =>
    [
      q.opening ? "opening balances" : "",
      q.accounts ? `${q.accounts} new ${q.accounts === 1 ? "account" : "accounts"}` : "",
      q.vendors ? `${q.vendors} ${q.vendors === 1 ? "vendor" : "vendors"}` : "",
      q.bills ? `${q.bills} unpaid ${q.bills === 1 ? "bill" : "bills"}` : "",
      q.invoices ? `${q.invoices} unpaid ${q.invoices === 1 ? "invoice" : "invoices"}` : "",
    ]
      .filter(Boolean)
      .join(", ") || "nothing left in the books";
  async function undo(q: QbImport) {
    setBusy(true);
    setNote(null);
    try {
      const r = await qbImport.undo(businessId, q.id);
      setNote({
        kind: "success",
        text: `Undone: ${[r.opening ? "the opening balances" : "", r.invoices ? `${n(r.invoices, "invoice")} voided` : "", r.bills ? `${n(r.bills, "bill")} removed` : "", r.vendors ? `${n(r.vendors, "vendor")} put away` : "", r.accounts ? `${n(r.accounts, "account")} hidden` : ""].filter(Boolean).join(", ") || "nothing was left to take out"}.`,
      });
      setAsking(null);
      await load();
    } catch (err) {
      setNote({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="qb-imports-title">
      <h2 id="qb-imports-title" style={{ margin: 0 }}>
        Brought in from QuickBooks
      </h2>
      {note && <Alert kind={note.kind}>{note.text}</Alert>}
      <ul className="visit-list">
        {list.map((q) => (
          <li key={q.id} className="stack">
            <span>
              <strong>{shortDate(q.createdAt.slice(0, 10))}</strong>, books start {shortDate(q.asOf)}: {q.undone ? <span className="badge">Undone</span> : what(q)}
            </span>
            {!q.undone && canWrite && q.payments > 0 && <span className="hint">Payments have been recorded on its invoices or bills; remove them first to undo this import.</span>}
            {!q.undone && canWrite && q.payments === 0 && (asking === q.id ? (
              <div className="stack">
                <p style={{ margin: 0 }} id={`undo-${q.id}`}>
                  Undo everything from this import? Its opening balances come out of the books, its invoices are voided, its bills removed, and vendors and accounts it added are put away if nothing else uses them.
                </p>
                <div className="row">
                  <button className="btn" type="button" onClick={() => void undo(q)} disabled={busy} aria-describedby={`undo-${q.id}`}>
                    Yes, undo it
                  </button>
                  <button className="btn btn-secondary" type="button" onClick={() => setAsking(null)} disabled={busy}>
                    Keep it
                  </button>
                </div>
              </div>
            ) : (
              <button className="btn btn-secondary" type="button" style={{ alignSelf: "flex-start" }} onClick={() => setAsking(q.id)}>
                Undo this import<span className="visually-hidden"> from {shortDate(q.createdAt.slice(0, 10))}</span>
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
