import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ASSET_CATEGORIES,
  DEPRECIATION_METHODS,
  MACRS_CLASSES,
  MACRS_CLASS_LABELS,
  formatCents,
  loanPayment,
  parseDollars,
  parsePercentBps,
  type AssetCategory,
  type DepreciationMethod,
  type MacrsClass,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { ApiError } from "../lib/api";
import { assets, type Asset, type AssetInput, type Loan, type LoanInput } from "../lib/assets";
import { bank, type BankAccount } from "../lib/bank";
import { shortDate } from "../lib/dates";

type Msg = { kind: "success" | "error" | "info"; text: string } | null;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const dollars = (cents: number) => (cents / 100).toFixed(2);
const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
const methodLabel = (m: DepreciationMethod) => DEPRECIATION_METHODS.find((x) => x.id === m)!.label;
const categoryLabel = (c: AssetCategory) => ASSET_CATEGORIES.find((x) => x.id === c)!.label;

interface Props {
  businessId: string;
  today: string;
  canWrite: boolean;
}

/** Bank accounts, cash, cards and Loans: what an asset can be paid from, what a loan payment comes from. */
function useMoneyAccounts(businessId: string, canWrite: boolean) {
  const [list, setList] = useState<BankAccount[]>([]);
  useEffect(() => {
    if (canWrite) bank.overview(businessId).then((o) => setList(o.accounts)).catch(() => setList([]));
  }, [businessId, canWrite]);
  return list;
}

function AccountSelect({ id, label, value, onChange, accounts, none, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; accounts: BankAccount[]; none?: string; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span id={`${id}-hint`} className="hint">
          {hint}
        </span>
      )}
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={hint ? `${id}-hint` : undefined}>
        <option value="">{none ?? "Choose…"}</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.name}
          </option>
        ))}
      </select>
    </div>
  );
}

// ---- Assets ------------------------------------------------------------------------------------

/** Equipment and other things the business owns for years: depreciated every month, sold or thrown out. */
export function AssetsView({ businessId, today, canWrite }: Props) {
  const [data, setData] = useState<Awaited<ReturnType<typeof assets.list>> | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [formKey, setFormKey] = useState(0);
  const accounts = useMoneyAccounts(businessId, canWrite);

  const load = useCallback(() => {
    assets
      .list(businessId)
      .then(setData)
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load your assets.") }));
  }, [businessId]);
  useEffect(load, [load]);
  const done = (text: string) => {
    setMsg({ kind: "success", text });
    setEditing(null);
    setFormKey((k) => k + 1);
    load();
  };

  return (
    <>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {data && (
        <dl className="summary-cards">
          <div className="summary-card">
            <dt>Cost</dt>
            <dd>{formatCents(data.costCents)}</dd>
          </div>
          <div className="summary-card">
            <dt>Depreciated so far</dt>
            <dd>{formatCents(data.accumulatedCents)}</dd>
          </div>
          <div className="summary-card">
            <dt>Worth in the books</dt>
            <dd>{formatCents(data.bookCents)}</dd>
          </div>
          <div className="summary-card">
            <dt>Depreciation this year</dt>
            <dd>{formatCents(data.thisYearCents)}</dd>
          </div>
        </dl>
      )}
      {canWrite && <AssetForm key={editing ? `edit-${editing.id}` : `new-${formKey}`} businessId={businessId} today={today} accounts={accounts} asset={editing} onCancel={() => setEditing(null)} onDone={done} />}
      <section className="stack" aria-labelledby="assets-title">
        <h2 id="assets-title" style={{ margin: 0 }}>
          Your assets
        </h2>
        {!data && <p role="status">Loading…</p>}
        {data && data.assets.length === 0 && <p className="muted">No assets yet. Add equipment, furniture, computers, vehicles or buildings that last more than a year.</p>}
        {data && data.assets.length > 0 && (
          <ul className="visit-list">
            {data.assets.map((a) => (
              <AssetCard key={a.id} businessId={businessId} today={today} asset={a} accounts={accounts} canWrite={canWrite} onEdit={() => setEditing(a)} onDone={done} onError={(text) => setMsg({ kind: "error", text })} />
            ))}
          </ul>
        )}
      </section>
      <p className="hint">Depreciation is posted at the end of each month. MACRS, Section 179 and bonus depreciation follow IRS rules in a simple way (half-year convention); check with your accountant before you file.</p>
    </>
  );
}

function AssetForm({ businessId, today, accounts, asset, onCancel, onDone }: { businessId: string; today: string; accounts: BankAccount[]; asset: Asset | null; onCancel: () => void; onDone: (text: string) => void }) {
  const [name, setName] = useState(asset?.name ?? "");
  const [category, setCategory] = useState<AssetCategory>(asset?.category ?? "equipment");
  const [date, setDate] = useState(asset?.inServiceDate ?? today);
  const [cost, setCost] = useState(asset ? dollars(asset.costCents) : "");
  const [method, setMethod] = useState<DepreciationMethod>(asset?.method ?? "straight_line");
  const [lifeYears, setLifeYears] = useState(asset ? String(asset.lifeMonths / 12) : "7");
  const [salvage, setSalvage] = useState(asset ? dollars(asset.salvageCents) : "0");
  const [macrsClass, setMacrsClass] = useState<MacrsClass>(asset?.macrsClass ?? "7");
  const [bonus, setBonus] = useState(asset ? String(asset.bonusBps / 100) : "100");
  const [paid, setPaid] = useState(asset ? (asset.paidAccountId ?? "opening") : "");
  const [note, setNote] = useState(asset?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function pickCategory(c: AssetCategory) {
    setCategory(c);
    if (asset) return;
    const d = ASSET_CATEGORIES.find((x) => x.id === c)!;
    setLifeYears(String(d.lifeYears));
    setMacrsClass(d.macrs);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const costCents = parseDollars(cost);
    if (!name.trim()) return setError("Enter what it is.");
    if (!costCents || costCents <= 0) return setError("Enter what it cost.");
    const years = Number(lifeYears);
    const salvageCents = parseDollars(salvage || "0");
    if (method === "straight_line" && (!(years > 0) || years > 50)) return setError("Enter its useful life in years (up to 50).");
    if (method === "straight_line" && (salvageCents === null || salvageCents < 0 || salvageCents >= costCents)) return setError("What it will be worth at the end must be less than the cost.");
    const bonusBps = Math.round(Number(bonus) * 100);
    if (method === "bonus" && !(bonusBps >= 0 && bonusBps <= 10000)) return setError("Enter the bonus as a percent from 0 to 100.");
    if (!paid) return setError("Choose how it was paid for.");
    const body: AssetInput = {
      name: name.trim(),
      note,
      category,
      inServiceDate: date,
      costCents,
      salvageCents: method === "straight_line" ? (salvageCents ?? 0) : 0,
      method,
      lifeMonths: Math.max(1, Math.round(years * 12)) || 60,
      macrsClass,
      bonusBps: method === "bonus" ? bonusBps : 10000,
      paidAccountId: paid === "opening" ? null : paid,
    };
    setBusy(true);
    try {
      if (asset) await assets.save(businessId, asset.id, body);
      else await assets.add(businessId, body);
      onDone(`${asset ? "Saved" : "Added"} ${name.trim()}: ${formatCents(costCents)}, ${methodLabel(method)}.`);
    } catch (err) {
      setError(errText(err, "Could not save the asset."));
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="asset-form-title">
      <h2 id="asset-form-title" style={{ margin: 0 }}>
        {asset ? `Change ${asset.name}` : "Add an asset"}
      </h2>
      <form className="stack" onSubmit={save} noValidate>
        <Field id="asset-name" label="What it is" hint="For example: massage table, laptop, van." value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" />
        <div className="field">
          <label htmlFor="asset-category">Kind</label>
          <select id="asset-category" value={category} onChange={(e) => pickCategory(e.target.value as AssetCategory)}>
            {ASSET_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <Field id="asset-date" label="Put to use on" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <Field id="asset-cost" label="Cost" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} autoComplete="off" />
        </div>
        <fieldset className="stack">
          <legend className="legend">Depreciation method</legend>
          <div className="choice-list">
            {DEPRECIATION_METHODS.map((m) => (
              <label key={m.id} className="choice">
                <input type="radio" name="asset-method" checked={method === m.id} onChange={() => setMethod(m.id)} />
                <span>
                  <strong>{m.label}</strong>
                  <span className="hint">{m.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {method === "straight_line" && (
          <div className="row">
            <Field id="asset-life" label="Useful life (years)" inputMode="decimal" value={lifeYears} onChange={(e) => setLifeYears(e.target.value)} autoComplete="off" />
            <Field id="asset-salvage" label="Worth at the end" inputMode="decimal" value={salvage} onChange={(e) => setSalvage(e.target.value)} autoComplete="off" />
          </div>
        )}
        {(method === "macrs" || method === "bonus") && (
          <div className="field">
            <label htmlFor="asset-class">MACRS class</label>
            <select id="asset-class" value={macrsClass} onChange={(e) => setMacrsClass(e.target.value as MacrsClass)}>
              {MACRS_CLASSES.map((c) => (
                <option key={c} value={c}>
                  {MACRS_CLASS_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
        )}
        {method === "bonus" && <Field id="asset-bonus" label="Bonus depreciation (percent)" inputMode="decimal" value={bonus} onChange={(e) => setBonus(e.target.value)} autoComplete="off" />}
        <div className="field">
          <label htmlFor="asset-paid">Paid for from</label>
          <span id="asset-paid-hint" className="hint">
            Bought with a loan? Add the loan first (money went to "it paid for an asset"), then choose Loans here.
          </span>
          <select id="asset-paid" value={paid} onChange={(e) => setPaid(e.target.value)} aria-describedby="asset-paid-hint">
            <option value="">Choose…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
            <option value="opening">Already in my opening balances</option>
          </select>
        </div>
        <Field id="asset-note" label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoComplete="off" />
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button className="btn" disabled={busy}>
            {busy ? "Saving…" : asset ? "Save asset" : "Add asset"}
          </button>
          {asset && (
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function AssetCard({ businessId, today, asset: a, accounts, canWrite, onEdit, onDone, onError }: { businessId: string; today: string; asset: Asset; accounts: BankAccount[]; canWrite: boolean; onEdit: () => void; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [selling, setSelling] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [showYears, setShowYears] = useState(false);
  async function act(run: () => Promise<unknown>, text: string, fail: string) {
    try {
      await run();
      onDone(text);
    } catch (err) {
      onError(errText(err, fail));
    }
  }
  return (
    <li className="card stack">
      <div>
        <strong>
          {a.name} · {formatCents(a.costCents)}
        </strong>
        <span className="hint" style={{ display: "block" }}>
          {categoryLabel(a.category)} · Put to use {shortDate(a.inServiceDate)} · {methodLabel(a.method)}
          {a.method === "straight_line" ? `, ${+(a.lifeMonths / 12).toFixed(2)} years` : a.method === "macrs" || a.method === "bonus" ? `, ${a.macrsClass}-year` : ""}
        </span>
        <span className="hint" style={{ display: "block" }}>
          {a.paidAccountId ? `Paid from ${a.paidAccount}` : "In the opening balances"}
        </span>
        {a.disposed ? (
          <span style={{ display: "block" }}>
            Sold or thrown out {shortDate(a.disposed.date)} for {formatCents(a.disposed.proceedsCents)}: {a.disposed.gainCents >= 0 ? "a gain" : "a loss"} of {formatCents(Math.abs(a.disposed.gainCents))}
          </span>
        ) : (
          <span style={{ display: "block" }}>
            Depreciated {formatCents(a.accumulatedCents)} · Worth {formatCents(a.bookCents)} in the books
          </span>
        )}
      </div>
      <button type="button" className="link-button" style={{ justifySelf: "start" }} aria-expanded={showYears} onClick={() => setShowYears((s) => !s)}>
        {showYears ? "Hide" : "Show"} depreciation by year<span className="visually-hidden"> for {a.name}</span>
      </button>
      {showYears && (
        <ul style={{ margin: 0, paddingLeft: "1.25rem" }} aria-label={`Depreciation by year for ${a.name}`}>
          {a.byYear.map((y) => (
            <li key={y.year}>
              {y.year}: {formatCents(y.cents)}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <div className="row">
          {!a.disposed && (
            <button type="button" className="btn btn-secondary" aria-expanded={selling} onClick={() => setSelling((s) => !s)}>
              Sell or throw out<span className="visually-hidden"> {a.name}</span>
            </button>
          )}
          {a.disposed && (
            <button type="button" className="btn btn-secondary" onClick={() => act(() => assets.undispose(businessId, a.id), `${a.name} is back in use.`, "Could not undo the sale.")}>
              Undo the sale<span className="visually-hidden"> of {a.name}</span>
            </button>
          )}
          {!a.disposed && (
            <button type="button" className="btn btn-secondary" onClick={onEdit}>
              Change<span className="visually-hidden"> {a.name}</span>
            </button>
          )}
          <button type="button" className="btn btn-secondary" aria-expanded={confirm} onClick={() => setConfirm((c) => !c)}>
            Remove<span className="visually-hidden"> {a.name}</span>
          </button>
        </div>
      )}
      {confirm && (
        <div className="row">
          <span>Remove it and everything it put in the books?</span>
          <button type="button" className="btn btn-danger" onClick={() => act(() => assets.remove(businessId, a.id), `Removed ${a.name}.`, "Could not remove it.")}>
            Yes, remove
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
            Keep it
          </button>
        </div>
      )}
      {selling && <DisposeForm businessId={businessId} today={today} asset={a} accounts={accounts.filter((x) => x.type === "asset")} onDone={onDone} />}
    </li>
  );
}

function DisposeForm({ businessId, today, asset, accounts, onDone }: { businessId: string; today: string; asset: Asset; accounts: BankAccount[]; onDone: (t: string) => void }) {
  const [date, setDate] = useState(today);
  const [price, setPrice] = useState("0");
  const [accountId, setAccountId] = useState(accounts.find((a) => a.key === "checking")?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const id = asset.id.slice(0, 8);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollars(price || "0");
    if (cents === null || cents < 0) return setError("Enter what you got for it, or 0.");
    if (cents > 0 && !accountId) return setError("Choose the account the money went into.");
    try {
      const r = await assets.dispose(businessId, asset.id, { date, proceedsCents: cents, accountId: cents > 0 ? accountId : null });
      onDone(`${asset.name}: ${r.gainCents >= 0 ? "a gain" : "a loss"} of ${formatCents(Math.abs(r.gainCents))} is in the books.`);
    } catch (err) {
      setError(errText(err, "Could not save it."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={`Sell or throw out ${asset.name}`}>
      <div className="row">
        <Field id={`sell-date-${id}`} label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Field id={`sell-price-${id}`} label="What you got for it" hint="0 if thrown out." inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} autoComplete="off" />
      </div>
      {(parseDollars(price || "0") ?? 0) > 0 && <AccountSelect id={`sell-acct-${id}`} label="Money went into" value={accountId} onChange={setAccountId} accounts={accounts} />}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button className="btn" style={{ justifySelf: "start" }}>
        Save
      </button>
    </form>
  );
}

// ---- Loans -------------------------------------------------------------------------------------

/** Loans: the payment schedule, and each payment split into interest and principal. */
export function LoansView({ businessId, today, canWrite }: Props) {
  const [data, setData] = useState<Awaited<ReturnType<typeof assets.loans>> | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<Loan | null>(null);
  const [formKey, setFormKey] = useState(0);
  const accounts = useMoneyAccounts(businessId, canWrite);
  const load = useCallback(() => {
    assets
      .loans(businessId)
      .then(setData)
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load your loans.") }));
  }, [businessId]);
  useEffect(load, [load]);
  const done = (text: string) => {
    setMsg({ kind: "success", text });
    setEditing(null);
    setFormKey((k) => k + 1);
    load();
  };
  return (
    <>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {data && (
        <dl className="summary-cards">
          <div className="summary-card">
            <dt>Still owed</dt>
            <dd>{formatCents(data.balanceCents)}</dd>
          </div>
          <div className="summary-card">
            <dt>Interest this year</dt>
            <dd>{formatCents(data.interestThisYearCents)}</dd>
          </div>
        </dl>
      )}
      {canWrite && <LoanForm key={editing ? `edit-${editing.id}` : `new-${formKey}`} businessId={businessId} today={today} accounts={accounts.filter((a) => a.type === "asset")} loan={editing} onCancel={() => setEditing(null)} onDone={done} />}
      <section className="stack" aria-labelledby="loans-title">
        <h2 id="loans-title" style={{ margin: 0 }}>
          Your loans
        </h2>
        {!data && <p role="status">Loading…</p>}
        {data && data.loans.length === 0 && <p className="muted">No loans yet.</p>}
        {data && data.loans.length > 0 && (
          <ul className="visit-list">
            {data.loans.map((l) => (
              <LoanCard key={l.id} businessId={businessId} today={today} loan={l} accounts={accounts.filter((a) => a.key !== "loans")} canWrite={canWrite} onEdit={() => setEditing(l)} onDone={done} onError={(text) => setMsg({ kind: "error", text })} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function LoanForm({ businessId, today, accounts, loan, onCancel, onDone }: { businessId: string; today: string; accounts: BankAccount[]; loan: Loan | null; onCancel: () => void; onDone: (t: string) => void }) {
  const [name, setName] = useState(loan?.name ?? "");
  const [start, setStart] = useState(loan?.startDate ?? today);
  const [amount, setAmount] = useState(loan ? dollars(loan.principalCents) : "");
  const [rate, setRate] = useState(loan ? String(loan.rateBps / 100) : "");
  const [term, setTerm] = useState(loan ? String(loan.termMonths) : "60");
  const [first, setFirst] = useState(loan?.firstPaymentDate ?? "");
  const [payment, setPayment] = useState("");
  const [received, setReceived] = useState(loan ? (loan.receivedAccountId ?? "none") : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const principalCents = parseDollars(amount);
  const rateBps = rate.trim() === "" ? null : parsePercentBps(rate);
  const months = Number(term);
  const worked = principalCents && rateBps !== null && months > 0 ? loanPayment({ principalCents, rateBps, termMonths: months }) : null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError("Enter the lender or what the loan is for.");
    if (!principalCents || principalCents <= 0) return setError("Enter the amount borrowed.");
    if (rateBps === null) return setError("Enter the yearly interest rate, like 7.25.");
    if (!(Number.isInteger(months) && months >= 1 && months <= 600)) return setError("Enter the number of monthly payments.");
    if (!first) return setError("Choose the first payment date.");
    const pay = payment.trim() ? parseDollars(payment) : null;
    if (payment.trim() && (!pay || pay <= 0)) return setError("Enter the monthly payment, or leave it empty to work it out.");
    if (!received) return setError("Choose where the money went.");
    const body: LoanInput = { name: name.trim(), startDate: start, principalCents, rateBps, termMonths: months, firstPaymentDate: first, paymentCents: pay, receivedAccountId: received === "none" ? null : received };
    setBusy(true);
    try {
      if (loan) await assets.saveLoan(businessId, loan.id, body);
      else await assets.addLoan(businessId, body);
      onDone(`${loan ? "Saved" : "Added"} ${name.trim()}: ${formatCents(principalCents)} at ${pct(rateBps)}.`);
    } catch (err) {
      setError(errText(err, "Could not save the loan."));
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="loan-form-title">
      <h2 id="loan-form-title" style={{ margin: 0 }}>
        {loan ? `Change ${loan.name}` : "Add a loan"}
      </h2>
      <form className="stack" onSubmit={save} noValidate>
        <Field id="loan-name" label="Lender or what it's for" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" />
        <div className="row">
          <Field id="loan-amount" label="Amount borrowed" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
          <Field id="loan-rate" label="Yearly interest rate (%)" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} autoComplete="off" />
        </div>
        <div className="row">
          <Field id="loan-start" label="Loan date" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          <Field id="loan-term" label="Number of monthly payments" inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value)} autoComplete="off" />
        </div>
        <Field id="loan-first" label="First payment due" type="date" value={first} onChange={(e) => setFirst(e.target.value)} />
        <Field
          id="loan-payment"
          label="Monthly payment (optional)"
          hint={worked ? `Leave empty to use ${formatCents(worked)}, worked out from the amount, rate and months.` : "Leave empty to work it out from the amount, rate and months."}
          inputMode="decimal"
          value={payment}
          onChange={(e) => setPayment(e.target.value)}
          autoComplete="off"
        />
        <div className="field">
          <label htmlFor="loan-received">The money went</label>
          <select id="loan-received" value={received} onChange={(e) => setReceived(e.target.value)}>
            <option value="">Choose…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                Into {a.code} {a.name}
              </option>
            ))}
            <option value="none">It paid for an asset directly, or it's in my opening balances</option>
          </select>
        </div>
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button className="btn" disabled={busy}>
            {busy ? "Saving…" : loan ? "Save loan" : "Add loan"}
          </button>
          {loan && (
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function LoanCard({ businessId, today, loan: l, accounts, canWrite, onEdit, onDone, onError }: { businessId: string; today: string; loan: Loan; accounts: BankAccount[]; canWrite: boolean; onEdit: () => void; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [paying, setPaying] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [confirm, setConfirm] = useState(false);
  async function act(run: () => Promise<unknown>, text: string, fail: string) {
    try {
      await run();
      onDone(text);
    } catch (err) {
      onError(errText(err, fail));
    }
  }
  return (
    <li className="card stack" style={{ minWidth: 0 }}>
      <div>
        <strong>
          {l.name} · {formatCents(l.balanceCents)} owed
        </strong>
        <span className="hint" style={{ display: "block" }}>
          {formatCents(l.principalCents)} at {pct(l.rateBps)} over {l.termMonths} months · {formatCents(l.paymentCents)} a month
        </span>
        <span className="hint" style={{ display: "block" }}>
          {l.next ? `Next payment ${formatCents(l.next.cents)} due ${shortDate(l.next.date)}` : l.balanceCents <= 0 ? "Paid off" : ""}
          {l.interestThisYearCents ? ` · Interest this year ${formatCents(l.interestThisYearCents)}` : ""}
        </span>
      </div>
      {l.payments.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: "1.25rem" }} aria-label={`Payments on ${l.name}`}>
          {l.payments.map((p) => (
            <li key={p.id}>
              {shortDate(p.date)}: {formatCents(p.cents)} ({formatCents(p.interestCents)} interest, {formatCents(p.principalCents)} principal{p.extra ? ", extra" : ""}) from {p.account}
              {p.onBankLine ? " (from a bank line)" : ""}
              {canWrite && !p.onBankLine && (
                <>
                  {" "}
                  <button type="button" className="link-button" onClick={() => act(() => assets.removePayment(businessId, l.id, p.id), `Removed the ${formatCents(p.cents)} payment on ${l.name}.`, "Could not remove the payment.")}>
                    Remove<span className="visually-hidden"> the {formatCents(p.cents)} payment on {shortDate(p.date)}</span>
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="link-button" style={{ justifySelf: "start" }} aria-expanded={showSchedule} onClick={() => setShowSchedule((s) => !s)}>
        {showSchedule ? "Hide" : "Show"} payment schedule<span className="visually-hidden"> for {l.name}</span>
      </button>
      {showSchedule && (
        <div className="table-wrap" style={{ maxWidth: "100%" }} role="region" aria-label={`Payment schedule for ${l.name}`} tabIndex={0}>
          <table>
            <caption className="visually-hidden">Payment schedule for {l.name}</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Due</th>
                <th scope="col">Interest</th>
                <th scope="col">Principal</th>
                <th scope="col">Left</th>
              </tr>
            </thead>
            <tbody>
              {l.schedule.map((r) => (
                <tr key={r.n}>
                  <td>{r.n}</td>
                  <td>{shortDate(r.date)}</td>
                  <td>{formatCents(r.interestCents)}</td>
                  <td>{formatCents(r.principalCents)}</td>
                  <td>{formatCents(r.balanceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canWrite && (
        <div className="row">
          {l.balanceCents > 0 && (
            <button type="button" className="btn" aria-expanded={paying} onClick={() => setPaying((p) => !p)}>
              Record a payment<span className="visually-hidden"> on {l.name}</span>
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onEdit}>
            Change<span className="visually-hidden"> {l.name}</span>
          </button>
          {l.payments.length === 0 && (
            <button type="button" className="btn btn-secondary" aria-expanded={confirm} onClick={() => setConfirm((c) => !c)}>
              Remove<span className="visually-hidden"> {l.name}</span>
            </button>
          )}
        </div>
      )}
      {confirm && (
        <div className="row">
          <span>Remove this loan?</span>
          <button type="button" className="btn btn-danger" onClick={() => act(() => assets.removeLoan(businessId, l.id), `Removed ${l.name}.`, "Could not remove the loan.")}>
            Yes, remove
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
            Keep it
          </button>
        </div>
      )}
      {paying && <LoanPayForm businessId={businessId} today={today} loan={l} accounts={accounts} onDone={onDone} />}
    </li>
  );
}

function LoanPayForm({ businessId, today, loan, accounts, onDone }: { businessId: string; today: string; loan: Loan; accounts: BankAccount[]; onDone: (t: string) => void }) {
  const [date, setDate] = useState(loan.next?.date && loan.next.date <= today ? loan.next.date : today);
  const [amount, setAmount] = useState(dollars(loan.next?.cents ?? loan.paymentCents));
  const [accountId, setAccountId] = useState(accounts.find((a) => a.key === "checking")?.id ?? "");
  const [extra, setExtra] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = loan.id.slice(0, 8);
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollars(amount);
    if (!cents || cents <= 0) return setError("Enter the amount paid.");
    if (!accountId) return setError("Choose the account it was paid from.");
    setBusy(true);
    try {
      const r = await assets.pay(businessId, loan.id, { date, amountCents: cents, accountId, extra });
      onDone(`Paid ${formatCents(cents)} on ${loan.name}: ${formatCents(r.interestCents)} interest, ${formatCents(r.principalCents)} principal.`);
    } catch (err) {
      setError(errText(err, "Could not save the payment."));
      setBusy(false);
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={`Record a payment on ${loan.name}`}>
      <div className="row">
        <Field id={`lpay-date-${id}`} label="Paid on" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Field id={`lpay-amt-${id}`} label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
      </div>
      <AccountSelect id={`lpay-from-${id}`} label="Paid from" value={accountId} onChange={setAccountId} accounts={accounts} hint="When it shows on a bank statement, it matches this payment by itself." />
      <label className="choice compact" style={{ justifySelf: "start", maxWidth: "100%" }}>
        <input type="checkbox" checked={extra} onChange={(e) => setExtra(e.target.checked)} />
        <span>Extra payment: all of it goes to principal</span>
      </label>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button className="btn" style={{ justifySelf: "start" }} disabled={busy}>
        {busy ? "Saving…" : "Save payment"}
      </button>
    </form>
  );
}
