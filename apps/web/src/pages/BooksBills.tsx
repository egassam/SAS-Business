import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { AGING_BUCKETS, AGING_BUCKET_LABELS, EXPENSE_CATEGORIES, addDaysTo, expenseCategoryLabel, formatCents, parseDollars } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { fileToBase64 } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { bank, type BankAccount } from "../lib/bank";
import { bills, type AgingReport, type Bill, type BillInput, type Form1099Report, type Vendor } from "../lib/bills";
import { shortDate } from "../lib/dates";

type Msg = { kind: "success" | "error" | "info"; text: string } | null;
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const STATE_LABELS: Record<Bill["state"], string> = { paid: "Paid", overdue: "Past due", due_soon: "Due soon", open: "Not due yet" };
const FREQ_LABELS: Record<string, string> = { weekly: "Every week", monthly: "Every month", yearly: "Every year" };
const dollars = (cents: number) => (cents / 100).toFixed(2);

interface Props {
  businessId: string;
  today: string;
  canWrite: boolean;
}

// ---- Bills -------------------------------------------------------------------------------------

/** Bills to pay: add them, pay all or part from any account, keep the paper bill with each. */
export function BillsView({ businessId, today, canWrite }: Props) {
  const [show, setShow] = useState<"unpaid" | "all">("unpaid");
  const [data, setData] = useState<Awaited<ReturnType<typeof bills.list>> | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [payFrom, setPayFrom] = useState<BankAccount[]>([]);
  const [repeats, setRepeats] = useState<Awaited<ReturnType<typeof bills.repeats>>["repeats"]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<Bill | null>(null);
  const [formKey, setFormKey] = useState(0);

  const load = useCallback(() => {
    bills
      .list(businessId, show)
      .then(setData)
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load bills.") }));
    bills.repeats(businessId).then((r) => setRepeats(r.repeats)).catch(() => setRepeats([]));
  }, [businessId, show]);
  useEffect(load, [load]);
  useEffect(() => {
    bills.vendors(businessId).then((r) => setVendors(r.vendors)).catch(() => setVendors([]));
    if (canWrite) bank.overview(businessId).then((o) => setPayFrom(o.accounts)).catch(() => setPayFrom([]));
  }, [businessId, canWrite]);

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
            <dt>Left to pay</dt>
            <dd>{formatCents(data.unpaidCents)}</dd>
          </div>
          <div className={`summary-card${data.overdueCents > 0 ? " is-bad" : ""}`}>
            <dt>Past due</dt>
            <dd>{formatCents(data.overdueCents)}</dd>
          </div>
          <div className="summary-card">
            <dt>Due in the next 3 days</dt>
            <dd>{formatCents(data.dueSoonCents)}</dd>
          </div>
        </dl>
      )}
      {canWrite && (
        <BillForm
          key={editing ? `edit-${editing.id}` : `new-${formKey}`}
          businessId={businessId}
          today={today}
          vendors={vendors}
          bill={editing}
          onCancel={() => setEditing(null)}
          onDone={done}
        />
      )}
      <section className="stack" aria-labelledby="bills-list-title">
        <h2 id="bills-list-title" style={{ margin: 0 }}>
          {show === "unpaid" ? "Bills to pay" : "All bills"}
        </h2>
        <div className="chip-row" role="group" aria-label="Show">
          <button type="button" className="chip" aria-pressed={show === "unpaid"} onClick={() => setShow("unpaid")}>
            Unpaid
          </button>
          <button type="button" className="chip" aria-pressed={show === "all"} onClick={() => setShow("all")}>
            All
          </button>
        </div>
        {!data && <p role="status">Loading…</p>}
        {data && data.bills.length === 0 && <p className="muted">{show === "unpaid" ? "No bills to pay." : "No bills yet."}</p>}
        {data && data.bills.length > 0 && (
          <ul className="visit-list">
            {data.bills.map((b) => (
              <BillCard key={b.id} businessId={businessId} today={today} bill={b} payFrom={payFrom} canWrite={canWrite} onEdit={() => setEditing(b)} onDone={done} onError={(text) => setMsg({ kind: "error", text })} />
            ))}
          </ul>
        )}
      </section>
      {repeats.length > 0 && <RepeatsSection businessId={businessId} repeats={repeats} canWrite={canWrite} onDone={done} />}
      <p className="row">
        <Link to="/accounting/books/vendors">Vendors</Link>
        <Link to="/accounting/books/bills-aging">Unpaid bills by age</Link>
        <Link to="/accounting/books/vendor-1099">1099 totals</Link>
      </p>
    </>
  );
}

function BillForm({ businessId, today, vendors, bill, onCancel, onDone }: { businessId: string; today: string; vendors: Vendor[]; bill: Bill | null; onCancel: () => void; onDone: (text: string) => void }) {
  const [vendorId, setVendorId] = useState(bill?.vendorId ?? "");
  const [date, setDate] = useState(bill?.date ?? today);
  const [dueDate, setDueDate] = useState(bill?.dueDate ?? addDaysTo(today, 30));
  const [number, setNumber] = useState(bill?.number ?? "");
  const [memo, setMemo] = useState(bill?.memo ?? "");
  const [lines, setLines] = useState<Array<{ category: string; amount: string }>>(bill ? bill.lines.map((l) => ({ category: l.category, amount: dollars(l.cents) })) : [{ category: "", amount: "" }]);
  const [repeat, setRepeat] = useState<"" | "weekly" | "monthly" | "yearly">("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choices = vendors.filter((v) => !v.archived || v.id === bill?.vendorId);
  const set = (i: number, patch: Partial<{ category: string; amount: string }>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!vendorId) return setError("Choose a vendor.");
    const parsed: BillInput["lines"] = [];
    for (const [i, l] of lines.entries()) {
      const cents = parseDollars(l.amount);
      if (!l.category) return setError(`Choose a category for line ${i + 1}.`);
      if (cents === null || cents <= 0) return setError(`Enter the amount for line ${i + 1}.`);
      parsed.push({ category: l.category, cents });
    }
    if (dueDate < date) return setError("The due date can't be before the bill date.");
    const body: BillInput = { vendorId, date, dueDate, number, memo, lines: parsed };
    const total = parsed.reduce((t, l) => t + l.cents, 0);
    const vendor = vendors.find((v) => v.id === vendorId)?.name ?? "the vendor";
    setBusy(true);
    try {
      if (bill) await bills.save(businessId, bill.id, body);
      else await bills.add(businessId, { ...body, repeat: repeat || null });
      onDone(`${bill ? "Saved" : "Added"}: ${formatCents(total)} bill from ${vendor}, due ${shortDate(dueDate)}.`);
    } catch (err) {
      setError(errText(err, "Could not save the bill."));
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="bill-form-title">
      <h2 id="bill-form-title" style={{ margin: 0 }}>
        {bill ? `Change the bill from ${bill.vendor}` : "Add a bill"}
      </h2>
      {choices.length === 0 ? (
        <p>
          Add the companies you buy from first, on <Link to="/accounting/books/vendors">Vendors</Link>.
        </p>
      ) : (
        <form className="stack" onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor="bill-vendor">Vendor</label>
            <select id="bill-vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">Choose…</option>
              {choices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <Field id="bill-date" label="Bill date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            <Field id="bill-due" label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required />
          </div>
          <Field id="bill-number" label="Bill or invoice number (optional)" value={number} onChange={(e) => setNumber(e.target.value)} maxLength={60} autoComplete="off" />
          <fieldset className="stack">
            <legend className="legend">What it's for</legend>
            {lines.map((l, i) => (
              <div key={i} className="row bill-line">
                <div className="field">
                  <label htmlFor={`bill-cat-${i}`}>Category{lines.length > 1 ? `, line ${i + 1}` : ""}</label>
                  <select id={`bill-cat-${i}`} value={l.category} onChange={(e) => set(i, { category: e.target.value })}>
                    <option value="">Choose…</option>
                    {EXPENSE_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <Field id={`bill-amt-${i}`} label={`Amount${lines.length > 1 ? `, line ${i + 1}` : ""}`} inputMode="decimal" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} autoComplete="off" />
                {lines.length > 1 && (
                  <button type="button" className="btn btn-secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                    Remove<span className="visually-hidden"> line {i + 1}</span>
                  </button>
                )}
              </div>
            ))}
            {lines.length < 20 && (
              <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setLines((ls) => [...ls, { category: "", amount: "" }])}>
                Add a line
              </button>
            )}
          </fieldset>
          <Field id="bill-memo" label="Note (optional)" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} autoComplete="off" />
          {!bill && (
            <div className="field">
              <label htmlFor="bill-repeat">Repeats</label>
              <select id="bill-repeat" value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
                <option value="">Doesn't repeat</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
                <option value="yearly">Every year</option>
              </select>
              <span className="hint">A repeating bill is added again on the same day each time, with the same amount and days to pay.</span>
            </div>
          )}
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button className="btn" disabled={busy}>
              {busy ? "Saving…" : bill ? "Save bill" : "Add bill"}
            </button>
            {bill && (
              <button type="button" className="btn btn-secondary" onClick={onCancel}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function BillCard({ businessId, today, bill: b, payFrom, canWrite, onEdit, onDone, onError }: { businessId: string; today: string; bill: Bill; payFrom: BankAccount[]; canWrite: boolean; onEdit: () => void; onDone: (text: string) => void; onError: (text: string) => void }) {
  const [paying, setPaying] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [uploading, setUploading] = useState(false);
  const name = `${formatCents(b.totalCents)} bill from ${b.vendor}`;

  async function remove() {
    try {
      await bills.remove(businessId, b.id);
      onDone(`Removed the ${name}.`);
    } catch (err) {
      onError(errText(err, "Could not remove the bill."));
    }
  }
  async function removePayment(pid: string, cents: number) {
    try {
      await bills.removePayment(businessId, b.id, pid);
      onDone(`Removed the ${formatCents(cents)} payment on the ${name}.`);
    } catch (err) {
      onError(errText(err, "Could not remove the payment."));
    }
  }
  async function addFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) return onError("The file is too big. Use a photo or PDF under 8 MB.");
    setUploading(true);
    try {
      await bills.addFile(businessId, b.id, await fileToBase64(file));
      onDone(`Added the file to the ${name}.`);
    } catch (err) {
      onError(errText(err, "The file could not be added."));
    } finally {
      setUploading(false);
    }
  }
  async function removeFile(fid: string) {
    try {
      await bills.removeFile(businessId, b.id, fid);
      onDone(`Removed a file from the ${name}.`);
    } catch (err) {
      onError(errText(err, "Could not remove the file."));
    }
  }

  return (
    <li className="card stack">
      <div>
        <strong>
          {b.vendor} · {formatCents(b.totalCents)}
        </strong>
        <span className="hint" style={{ display: "block" }}>
          {b.number ? `#${b.number} · ` : ""}Dated {shortDate(b.date)} · Due {shortDate(b.dueDate)}
          {b.repeating ? " · Repeats" : ""}
        </span>
        <span className={b.state === "overdue" ? "error-text" : "hint"} style={{ display: "block" }}>
          {STATE_LABELS[b.state]}
          {b.balanceCents > 0 && b.paidCents > 0 ? ` · ${formatCents(b.balanceCents)} left to pay` : ""}
        </span>
        <span className="hint" style={{ display: "block" }}>
          {b.lines.map((l) => `${expenseCategoryLabel(l.category as never)} ${formatCents(l.cents)}`).join(" · ")}
        </span>
        {b.memo && (
          <span className="hint" style={{ display: "block" }}>
            {b.memo}
          </span>
        )}
      </div>
      {b.payments.length > 0 && (
        <ul className="stack" style={{ margin: 0, paddingLeft: "1.25rem" }} aria-label={`Payments on the ${name}`}>
          {b.payments.map((p) => (
            <li key={p.id}>
              Paid {formatCents(p.cents)} on {shortDate(p.date)} from {p.account}
              {p.onBankLine ? " (from a bank line)" : ""}
              {canWrite && !p.onBankLine && (
                <>
                  {" "}
                  <button type="button" className="link-button" onClick={() => removePayment(p.id, p.cents)}>
                    Remove<span className="visually-hidden"> the {formatCents(p.cents)} payment on {shortDate(p.date)}</span>
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {(b.files.length > 0 || canWrite) && (
        <div className="receipts">
          {b.files.map((f, i) => {
            const url = bills.fileUrl(businessId, b.id, f.id);
            const label = `File ${i + 1} for the ${name}`;
            const viewable = ["image/jpeg", "image/png", "image/webp"].includes(f.mime);
            return (
              <span key={f.id} className="receipt">
                <a href={url} target="_blank" rel="noopener" className={viewable ? "receipt-thumb" : "btn btn-secondary"}>
                  {viewable ? <img src={url} alt={label} loading="lazy" /> : <>{f.mime === "application/pdf" ? "Bill (PDF)" : "Bill (photo)"}<span className="visually-hidden"> {label}</span></>}
                </a>
                {canWrite && (
                  <button type="button" className="link-button" onClick={() => removeFile(f.id)}>
                    Remove<span className="visually-hidden"> {label}</span>
                  </button>
                )}
              </span>
            );
          })}
          {canWrite && b.files.length < 10 && (
            <label className="btn btn-secondary file-button">
              {uploading ? "Adding…" : "Add photo or PDF"}
              <span className="visually-hidden"> of the {name}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
                disabled={uploading}
                onChange={(ev) => {
                  void addFile(ev.target.files?.[0]);
                  ev.target.value = "";
                }}
              />
            </label>
          )}
        </div>
      )}
      {canWrite && (
        <div className="row">
          {b.balanceCents > 0 && (
            <button type="button" className="btn" onClick={() => setPaying((p) => !p)} aria-expanded={paying}>
              Pay<span className="visually-hidden"> the {name}</span>
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onEdit}>
            Change<span className="visually-hidden"> the {name}</span>
          </button>
          {b.payments.length === 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm((c) => !c)} aria-expanded={confirm}>
              Remove<span className="visually-hidden"> the {name}</span>
            </button>
          )}
        </div>
      )}
      {confirm && (
        <div className="row">
          <span>Remove this bill?</span>
          <button type="button" className="btn btn-danger" onClick={remove}>
            Yes, remove
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
            Keep it
          </button>
        </div>
      )}
      {paying && <PayForm businessId={businessId} today={today} bill={b} payFrom={payFrom} onDone={onDone} />}
    </li>
  );
}

function PayForm({ businessId, today, bill, payFrom, onDone }: { businessId: string; today: string; bill: Bill; payFrom: BankAccount[]; onDone: (text: string) => void }) {
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState(dollars(bill.balanceCents));
  const [accountId, setAccountId] = useState(payFrom.find((a) => a.key === "checking")?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = bill.id.slice(0, 8);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollars(amount);
    if (cents === null || cents <= 0) return setError("Enter the amount paid.");
    if (cents > bill.balanceCents) return setError(`That's more than the ${formatCents(bill.balanceCents)} left to pay.`);
    if (!accountId) return setError("Choose the account it was paid from.");
    setBusy(true);
    try {
      await bills.pay(businessId, bill.id, { date, amountCents: cents, accountId });
      onDone(`Paid ${formatCents(cents)} on the bill from ${bill.vendor}.${cents < bill.balanceCents ? ` ${formatCents(bill.balanceCents - cents)} left to pay.` : ""}`);
    } catch (err) {
      setError(errText(err, "Could not save the payment."));
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label={`Pay the bill from ${bill.vendor}`}>
      <div className="row">
        <Field id={`pay-date-${id}`} label="Paid on" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Field id={`pay-amt-${id}`} label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" hint="Pay all or part." />
      </div>
      <div className="field">
        <label htmlFor={`pay-from-${id}`}>Paid from</label>
        <select id={`pay-from-${id}`} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">Choose…</option>
          {payFrom.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} {a.name}
            </option>
          ))}
        </select>
        <span className="hint">When the payment shows on a bank statement, it matches this payment by itself.</span>
      </div>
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

function RepeatsSection({ businessId, repeats, canWrite, onDone }: { businessId: string; repeats: Awaited<ReturnType<typeof bills.repeats>>["repeats"]; canWrite: boolean; onDone: (text: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  async function stop(r: (typeof repeats)[number]) {
    try {
      await bills.stopRepeat(businessId, r.id);
      onDone(`Stopped the repeating bill from ${r.vendor}. Bills already added stay.`);
    } catch (err) {
      setError(errText(err, "Could not stop it."));
    }
  }
  return (
    <section className="stack" aria-labelledby="bill-repeats-title">
      <h2 id="bill-repeats-title" style={{ margin: 0 }}>
        Repeating bills
      </h2>
      {error && <Alert kind="error">{error}</Alert>}
      <ul className="visit-list">
        {repeats.map((r) => (
          <li key={r.id} className="card row" style={{ justifyContent: "space-between" }}>
            <span>
              <strong>
                {r.vendor} · {formatCents(r.totalCents)}
              </strong>
              <span className="hint" style={{ display: "block" }}>
                {FREQ_LABELS[r.frequency]} from {shortDate(r.startDate)}, due {r.dueDays} {r.dueDays === 1 ? "day" : "days"} later
              </span>
            </span>
            {canWrite && (
              <button type="button" className="btn btn-secondary" onClick={() => stop(r)}>
                Stop<span className="visually-hidden"> the repeating bill from {r.vendor}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- Vendors -----------------------------------------------------------------------------------

/** The companies and people the business pays, with what a 1099 needs. */
export function VendorsView({ businessId, canWrite, isOwner }: Props & { isOwner: boolean }) {
  const [vendors, setVendors] = useState<Vendor[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [msg, setMsg] = useState<Msg>(null);
  const [tins, setTins] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    bills
      .vendors(businessId)
      .then((r) => setVendors(r.vendors))
      .catch((e) => setMsg({ kind: "error", text: errText(e, "Could not load vendors.") }));
  }, [businessId]);
  useEffect(load, [load]);
  const done = (text: string) => {
    setMsg({ kind: "success", text });
    setEditing(null);
    setFormKey((k) => k + 1);
    load();
  };
  async function archive(v: Vendor) {
    try {
      await bills.archiveVendor(businessId, v.id, !v.archived);
      done(v.archived ? `${v.name} is back on your list.` : `${v.name} is archived. Past bills keep it.`);
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not change it.") });
    }
  }
  async function reveal(v: Vendor) {
    try {
      const r = await bills.vendorTin(businessId, v.id);
      setTins((t) => ({ ...t, [v.id]: r.tin ? `${r.tin} (as an SSN) or ${r.ein} (as an EIN)` : "None saved" }));
    } catch (err) {
      setMsg({ kind: "error", text: errText(err, "Could not show the tax ID.") });
    }
  }

  const list = vendors?.filter((v) => showArchived || !v.archived) ?? [];
  return (
    <>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {canWrite && <VendorForm key={editing ? `edit-${editing.id}` : `new-${formKey}`} businessId={businessId} vendor={editing} onCancel={() => setEditing(null)} onDone={done} />}
      <section className="stack" aria-labelledby="vendors-title">
        <h2 id="vendors-title" style={{ margin: 0 }}>
          Your vendors
        </h2>
        {vendors && vendors.some((v) => v.archived) && (
          <label className="choice compact" style={{ justifySelf: "start", maxWidth: "100%" }}>
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            <span>Show archived vendors</span>
          </label>
        )}
        {!vendors && <p role="status">Loading…</p>}
        {vendors && list.length === 0 && <p className="muted">No vendors yet.</p>}
        {list.length > 0 && (
          <ul className="visit-list">
            {list.map((v) => (
              <li key={v.id} className="card stack">
                <div>
                  <strong>
                    {v.name}
                    {v.archived ? " (archived)" : ""}
                  </strong>
                  {[v.email, v.phone, v.address].filter(Boolean).map((x) => (
                    <span key={x} className="hint" style={{ display: "block", overflowWrap: "anywhere" }}>
                      {x}
                    </span>
                  ))}
                  <span className="hint" style={{ display: "block" }}>
                    {v.is1099 ? `Gets a 1099 · ${v.tinLast4 ? `Tax ID ending ${v.tinLast4}` : "No tax ID yet"}` : "No 1099"}
                  </span>
                  {tins[v.id] && <span style={{ display: "block" }}>Tax ID: {tins[v.id]}</span>}
                </div>
                <div className="row">
                  {canWrite && (
                    <button type="button" className="btn btn-secondary" onClick={() => setEditing(v)}>
                      Change<span className="visually-hidden"> {v.name}</span>
                    </button>
                  )}
                  {canWrite && (
                    <button type="button" className="btn btn-secondary" onClick={() => archive(v)}>
                      {v.archived ? "Bring back" : "Archive"}
                      <span className="visually-hidden"> {v.name}</span>
                    </button>
                  )}
                  {isOwner && v.tinLast4 && !tins[v.id] && (
                    <button type="button" className="btn btn-secondary" onClick={() => reveal(v)}>
                      Show tax ID<span className="visually-hidden"> for {v.name}</span>
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function VendorForm({ businessId, vendor, onCancel, onDone }: { businessId: string; vendor: Vendor | null; onCancel: () => void; onDone: (text: string) => void }) {
  const [name, setName] = useState(vendor?.name ?? "");
  const [email, setEmail] = useState(vendor?.email ?? "");
  const [phone, setPhone] = useState(vendor?.phone ?? "");
  const [address, setAddress] = useState(vendor?.address ?? "");
  const [is1099, setIs1099] = useState(vendor?.is1099 ?? false);
  const [tin, setTin] = useState("");
  const [error, setError] = useState<{ field: "name" | "tin" | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) return setError({ field: "name", text: "Enter the vendor's name." });
    const digits = tin.replace(/\D/g, "");
    if (tin.trim() && digits.length !== 9) return setError({ field: "tin", text: "Enter the tax ID as 9 digits, like 12-3456789 or 123-45-6789." });
    setBusy(true);
    try {
      const body = { name: name.trim(), email, phone, address, is1099, ...(tin.trim() ? { tin: digits } : {}) };
      if (vendor) await bills.saveVendor(businessId, vendor.id, body);
      else await bills.addVendor(businessId, body);
      onDone(`${vendor ? "Saved" : "Added"} ${name.trim()}.`);
    } catch (err) {
      setError({ field: null, text: errText(err, "Could not save the vendor.") });
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="vendor-form-title">
      <h2 id="vendor-form-title" style={{ margin: 0 }}>
        {vendor ? `Change ${vendor.name}` : "Add a vendor"}
      </h2>
      <form className="stack" onSubmit={save} noValidate>
        <Field id="vendor-name" label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="organization" error={error?.field === "name" ? error.text : undefined} required />
        <Field id="vendor-email" label="Email (optional)" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="off" />
        <Field id="vendor-phone" label="Phone (optional)" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="off" />
        <Field id="vendor-address" label="Address (optional)" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={300} autoComplete="off" hint="Needed on a 1099." />
        <label className="choice compact" style={{ justifySelf: "start", maxWidth: "100%" }}>
          <input type="checkbox" checked={is1099} onChange={(e) => setIs1099(e.target.checked)} />
          <span>Gets a 1099 (a person or company you pay for work, not a corporation)</span>
        </label>
        {is1099 && (
          <Field
            id="vendor-tin"
            label={vendor?.tinLast4 ? `New tax ID (now ending ${vendor.tinLast4}; leave empty to keep it)` : "Tax ID: SSN or EIN (optional)"}
            hint="Kept encrypted. Only the owner can see it whole."
            inputMode="numeric"
            value={tin}
            onChange={(e) => setTin(e.target.value)}
            maxLength={11}
            autoComplete="off"
            error={error?.field === "tin" ? error.text : undefined}
          />
        )}
        {error && !error.field && (
          <p className="error-text" role="alert">
            {error.text}
          </p>
        )}
        {error?.field && (
          <p className="visually-hidden" role="alert">
            {error.text}
          </p>
        )}
        <div className="row">
          <button className="btn" disabled={busy}>
            {busy ? "Saving…" : vendor ? "Save vendor" : "Add vendor"}
          </button>
          {vendor && (
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

// ---- Reports -----------------------------------------------------------------------------------

/** Unpaid bills by how late they are, per vendor, on any date. */
export function BillAgingView({ businessId, today }: Props) {
  const [asOf, setAsOf] = useState(today);
  const [data, setData] = useState<AgingReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return;
    bills
      .aging(businessId, asOf)
      .then(setData)
      .catch((e) => setError(errText(e, "Could not load the report.")));
  }, [businessId, asOf]);
  return (
    <>
      <Field id="aging-as-of" label="As of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && (
        <>
          <dl className="summary-cards">
            <div className="summary-card">
              <dt>Total to pay</dt>
              <dd>{formatCents(data.totalCents)}</dd>
            </div>
            {AGING_BUCKETS.map((b) => (
              <div key={b} className={`summary-card${b !== "current" && data.totals[b] > 0 ? " is-bad" : ""}`}>
                <dt>{AGING_BUCKET_LABELS[b]}</dt>
                <dd>{formatCents(data.totals[b])}</dd>
              </div>
            ))}
          </dl>
          <section className="stack" aria-labelledby="bill-aging-vendors">
            <h2 id="bill-aging-vendors">By vendor</h2>
            {data.rows.length === 0 ? (
              <p className="muted">No unpaid bills on {shortDate(data.asOf)}.</p>
            ) : (
              <ul className="visit-list">
                {data.rows.map((r) => (
                  <li key={r.vendorId ?? r.vendor} className="card">
                    <strong>
                      {r.vendor} · {formatCents(r.totalCents)}
                    </strong>
                    <span className="hint" style={{ display: "block" }}>
                      {AGING_BUCKETS.filter((b) => r.buckets[b] > 0)
                        .map((b) => `${AGING_BUCKET_LABELS[b]}: ${formatCents(r.buckets[b])}`)
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}

/** What each 1099 vendor was paid in a year, and who needs a 1099-NEC. */
export function Vendor1099View({ businessId, today }: Props) {
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(Number(today.slice(5, 7)) <= 2 ? thisYear - 1 : thisYear);
  const [data, setData] = useState<Form1099Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    bills
      .report1099(businessId, year)
      .then(setData)
      .catch((e) => setError(errText(e, "Could not load the report.")));
  }, [businessId, year]);
  return (
    <>
      <div className="field">
        <label htmlFor="v1099-year">Year</label>
        <select id="v1099-year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[thisYear, thisYear - 1, thisYear - 2].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && (
        <>
          <p className="hint" style={{ margin: 0 }}>
            A 1099-NEC is due for each vendor paid {formatCents(data.thresholdCents)} or more in {data.year}. Payments by credit or debit card don't count: the card company reports those.
          </p>
          {data.vendors.length === 0 ? (
            <p className="muted">
              No vendors are marked to get a 1099. Mark them on <Link to="/accounting/books/vendors">Vendors</Link>.
            </p>
          ) : (
            <ul className="visit-list">
              {data.vendors.map((v) => (
                <li key={v.id} className="card">
                  <strong>
                    {v.name} · {formatCents(v.totalCents)}
                  </strong>
                  <span className={v.needs1099 ? "" : "hint"} style={{ display: "block" }}>
                    {v.needs1099 ? "Needs a 1099-NEC" : "Under the amount: no 1099 needed"}
                  </span>
                  {v.needs1099 && v.missingTin && (
                    <span className="error-text" style={{ display: "block" }}>
                      No tax ID saved. Ask the vendor for a W-9.
                    </span>
                  )}
                  {v.byCardCents > 0 && (
                    <span className="hint" style={{ display: "block" }}>
                      Also paid {formatCents(v.byCardCents)} by card (not counted)
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
