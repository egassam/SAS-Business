import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import { Alert } from "../components/Alert";
import type { BankAccount } from "../lib/bank";
import { bankLink, syncText, type BankConnection, type BankLinkView, type LinkedAccount } from "../lib/bank-link";
import { dayIn, shortDate } from "../lib/dates";

type Msg = { kind: "success" | "error" | "info"; text: string } | null;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : fallback);
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const STATUS: Record<BankConnection["status"], string> = { active: "Connected", needs_login: "Needs you to sign in again", error: "Couldn't be read" };

/**
 * The live bank connection (included for up to 5 accounts): the bank's lines come in by themselves each day and go through the
 * same matching and rules as an uploaded statement. Only for businesses where HIPAA doesn't apply.
 */
export function BankLinkSection({ businessId, bankAccounts, canWrite, onChange }: { businessId: string; bankAccounts: BankAccount[]; canWrite: boolean; onChange: () => void }) {
  const [v, setV] = useState<BankLinkView | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [month, setMonth] = useState("");
  const load = useCallback(() => {
    bankLink
      .view(businessId)
      .then(setV)
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load the bank connection.") }));
  }, [businessId]);
  useEffect(load, [load]);
  // Back from the bank's sign-in page.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("linked")) setMsg({ kind: "success", text: "Your bank is connected. Choose where each account's lines go, then save." });
    else if (q.get("relinked")) setMsg({ kind: "success", text: "Signed in again. New lines come in as before." });
  }, []);

  if (!v) return msg ? <Alert kind="error">{msg.text}</Alert> : null;
  const used = new Set(v.connections.flatMap((c) => c.accounts.map((a) => a.ledgerAccountId)).filter(Boolean));
  const href = `/bank-connect${month ? `?month=${month}` : ""}`;
  return (
    <section className="card stack" aria-labelledby="bank-link-title">
      <h2 id="bank-link-title" style={{ margin: 0 }}>
        Connect your bank
      </h2>
      {v.blocked === "hipaa" ? (
        <p className="hint" style={{ margin: 0 }}>
          The live bank connection is only for businesses where HIPAA doesn&rsquo;t apply, because bank lines can name clients. Upload statements above instead.
        </p>
      ) : v.blocked === "not_ready" && !v.connections.length ? (
        <p className="hint" style={{ margin: 0 }}>
          Coming soon: your bank&rsquo;s lines brought in by themselves each day. Upload statements above for now.
        </p>
      ) : (
        <>
          <p className="hint" style={{ margin: 0 }}>
            Your bank&rsquo;s lines come in by themselves each day and are matched and sorted like an uploaded statement. {v.priceText}
          </p>
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          {v.connections.map((c) => (
            <Connection key={c.id} businessId={businessId} c={c} bankAccounts={bankAccounts} used={used} canWrite={canWrite} onSaved={(text, kind = "success") => {
              setMsg({ kind, text });
              load();
              onChange();
            }} />
          ))}
          {canWrite && !v.blocked && (
            <>
              <div className="field">
                <label htmlFor="bank-link-month">Bring in lines from</label>
                <select id="bank-link-month" value={month} onChange={(e) => setMonth(e.target.value)} aria-describedby="bank-link-month-hint">
                  <option value="">
                    {shortDate(v.defaultStart)}
                    {v.booksStart ? " (when your books start)" : ""}
                  </option>
                  {v.months.map((m) => (
                    <option key={m} value={m}>
                      {monthName(m)}
                    </option>
                  ))}
                </select>
                <span id="bank-link-month-hint" className="hint">
                  Up to 2 years back. Lines already in from a statement aren&rsquo;t brought in twice.
                </span>
              </div>
              {/* A full page load: the bank's sign-in runs on its own page, the only one allowed to load it. */}
              <a className="btn" href={href} style={{ justifySelf: "start" }}>
                {v.connections.length ? "Connect another bank" : "Connect a bank"}
              </a>
              <p className="hint" style={{ margin: 0 }}>
                You sign in to your bank on {v.providerName ?? "our bank partner"}&rsquo;s secure window; No SAS Business never sees your bank password.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

/** The best guess for where an account's lines go: the matching starter account if it's free, else a new one. */
function guess(a: LinkedAccount, bankAccounts: BankAccount[], used: Set<string | null>): string {
  if (a.ledgerAccountId) return a.ledgerAccountId;
  const key = a.kind === "credit" ? "credit_card" : a.kind === "depository" ? "checking" : null;
  const hit = bankAccounts.find((b) => b.key === key && !used.has(b.id));
  return hit ? hit.id : "new";
}

function Connection({ businessId, c, bankAccounts, used, canWrite, onSaved }: { businessId: string; c: BankConnection; bankAccounts: BankAccount[]; used: Set<string | null>; canWrite: boolean; onSaved: (text: string, kind?: "success" | "error") => void }) {
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"" | "save" | "refresh" | "remove">("");
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState("");
  const unsaved = c.accounts.every((a) => !a.ledgerAccountId);
  const picked = (a: LinkedAccount) => targets[a.id] ?? (unsaved ? guess(a, bankAccounts, used) : (a.ledgerAccountId ?? "none"));
  const nameOf = (id: string | null) => bankAccounts.find((b) => b.id === id);

  async function save() {
    setBusy("save");
    setErr("");
    try {
      const r = await bankLink.accounts(businessId, c.id, c.accounts.map((a) => ({ id: a.id, target: picked(a) })));
      setTargets({});
      if (r.error) onSaved(`Saved, but the bank couldn't be read yet: ${r.error}`, "error");
      else onSaved(r.result ? `Saved. ${syncText(r.result)}` : "Saved. No lines are brought in from this bank.");
    } catch (e) {
      setErr(errText(e, "Could not save."));
    } finally {
      setBusy("");
    }
  }
  async function refresh() {
    setBusy("refresh");
    setErr("");
    try {
      const r = await bankLink.refresh(businessId, c.id);
      onSaved(`Read ${c.institution}. ${syncText(r.result)}`);
    } catch (e) {
      setErr(errText(e, "Could not read the bank."));
      onSaved(`${c.institution} couldn't be read.`, "error");
    } finally {
      setBusy("");
    }
  }
  async function remove() {
    setBusy("remove");
    setErr("");
    try {
      await bankLink.remove(businessId, c.id);
      onSaved(`${c.institution} is no longer connected. The lines already brought in stay in your books.`);
    } catch (e) {
      setErr(errText(e, "Could not remove the connection."));
      setBusy("");
    }
  }

  const headingId = `bank-conn-${c.id}`;
  return (
    <div className="stack" role="group" aria-labelledby={headingId} style={{ borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
      <h3 id={headingId} style={{ margin: 0 }}>
        {c.institution}
      </h3>
      <p className="hint" style={{ margin: 0 }}>
        {STATUS[c.status]} · Lines from {shortDate(c.startDate)}
        {c.lastSyncAt ? ` · Last read ${shortDate(dayIn(c.lastSyncAt))}` : " · Not read yet"}
      </p>
      {c.status !== "active" && c.lastError && <Alert kind="error">{c.lastError}</Alert>}
      {err && <Alert kind="error">{err}</Alert>}
      {c.status === "needs_login" && canWrite && (
        <a className="btn btn-secondary" href={c.provider === "plaid" ? `/bank-connect?reconnect=${c.id}` : "/bank-connect"} style={{ justifySelf: "start" }}>
          {c.provider === "plaid" ? "Sign in to your bank again" : "Connect the bank again"}
        </a>
      )}
      {c.accounts.map((a) => {
        const id = `bank-conn-acct-${a.id}`;
        const label = `${a.name}${a.mask ? ` ending ${a.mask}` : ""}`;
        if (!canWrite) {
          const to = nameOf(a.ledgerAccountId);
          return (
            <p key={a.id} style={{ margin: 0 }}>
              {label}: {to ? `${to.code} ${to.name}` : "not brought in"}
            </p>
          );
        }
        return (
          <div key={a.id} className="field">
            <label htmlFor={id}>{label}: lines go to</label>
            <select id={id} value={picked(a)} onChange={(e) => setTargets((t) => ({ ...t, [a.id]: e.target.value }))}>
              <option value="new">A new {a.kind === "credit" ? "card" : "bank"} account in the books</option>
              {bankAccounts
                .filter((b) => b.id === a.ledgerAccountId || !used.has(b.id))
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} {b.name}
                  </option>
                ))}
              <option value="none">Don&rsquo;t bring in this account</option>
            </select>
          </div>
        );
      })}
      {canWrite && (
        <div className="row">
          {(unsaved || Object.keys(targets).length > 0) && (
            <button type="button" className="btn" onClick={save} disabled={!!busy}>
              {busy === "save" ? "Saving and reading…" : "Save and bring in lines"}
            </button>
          )}
          {!unsaved && c.status !== "needs_login" && (
            <button type="button" className="btn btn-secondary" onClick={refresh} disabled={!!busy}>
              {busy === "refresh" ? "Reading…" : "Refresh now"}
            </button>
          )}
          {confirming ? (
            <>
              <button type="button" className="btn btn-danger" onClick={remove} disabled={!!busy}>
                {busy === "remove" ? "Removing…" : `Yes, remove ${c.institution}`}
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setConfirming(false)} disabled={!!busy}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={() => setConfirming(true)} disabled={!!busy}>
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  );
}
