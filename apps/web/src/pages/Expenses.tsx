import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_METHODS,
  EXPENSE_METHOD_LABELS,
  expenseCategoryLabel,
  formatCents,
  parseDollars,
  reportPeriods,
  type ExpenseCategory,
  type ExpenseFrequency,
  type ExpenseMethod,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { accounting, fileToBase64, type Expense, type ExpenseRepeat } from "../lib/accounting";
import { api, ApiError } from "../lib/api";
import { bills, type Vendor } from "../lib/bills";
import { useCurrentBusiness } from "../lib/business";
import { shortDate, todayIn } from "../lib/dates";

/** Money out: add, correct and remove expenses. */
export function Expenses() {
  const { business } = useCurrentBusiness();
  const today = todayIn(business?.timezone);
  const periods = reportPeriods(today);
  const [periodId, setPeriodId] = useState("this-month");
  const period = periods.find((p) => p.id === periodId)!;
  const [list, setList] = useState<{ expenses: Expense[]; totalCents: number } | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<ExpenseCategory | "">("");
  const [method, setMethod] = useState<ExpenseMethod>("card");
  const [vendor, setVendor] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [vendorList, setVendorList] = useState<Vendor[]>([]);
  const [note, setNote] = useState("");
  const [repeat, setRepeat] = useState<ExpenseFrequency | "none">("none");
  const [repeats, setRepeats] = useState<ExpenseRepeat[]>([]);
  const [changingRepeat, setChangingRepeat] = useState<{ id: string; amount: string } | null>(null);
  const [confirmStop, setConfirmStop] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const formTitle = useRef<HTMLHeadingElement>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    accounting
      .expenses(businessId, period.from, period.to)
      .then(setList)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load expenses." }));
    accounting
      .repeats(businessId)
      .then((r) => setRepeats(r.repeats))
      .catch(() => setRepeats([]));
  }, [businessId, period.from, period.to]);
  useEffect(load, [load]);
  const canPickVendor = business?.permissions.includes("finance:write") ?? false;
  useEffect(() => {
    if (!businessId || !canPickVendor) return;
    bills
      .vendors(businessId)
      .then((r) => setVendorList(r.vendors))
      .catch(() => setVendorList([]));
  }, [businessId, canPickVendor]);

  if (!business) return <p role="status">Loading…</p>;
  const canWrite = business.permissions.includes("finance:write");

  function reset() {
    setEditing(null);
    setDate(today);
    setAmount("");
    setCategory("");
    setVendor("");
    setVendorId("");
    setNote("");
    setRepeat("none");
  }

  function startEdit(e: Expense) {
    setMessage(null);
    setEditing(e.id);
    setDate(e.date);
    setAmount((e.amountCents / 100).toFixed(2));
    setCategory(e.category);
    setMethod(e.method);
    setVendor(e.vendor);
    setVendorId(e.vendorId ?? "");
    setNote(e.note);
    setTimeout(() => formTitle.current?.focus(), 0);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const cents = parseDollars(amount);
    if (!date || cents === null || cents === 0 || !category) return setMessage({ kind: "error", text: "Enter the date, the amount and a category." });
    const body = { date, amountCents: cents, category, method, vendor, note, vendorId: vendorId || null };
    try {
      if (!editing && repeat !== "none") {
        const r = await accounting.addRepeat(business!.id, { frequency: repeat, startDate: date, category, amountCents: cents, method, vendor, note });
        setMessage({
          kind: "success",
          text: `Added: ${formatCents(cents)} for ${expenseCategoryLabel(category)}, ${r.summary.toLowerCase()}. ${r.added === 0 ? "The first one is added on its date." : `${r.added} added so far.`}`,
        });
        reset();
        load();
        return;
      }
      if (editing) await api(`/api/businesses/${business!.id}/expenses/${editing}`, { method: "PUT", body });
      else await api(`/api/businesses/${business!.id}/expenses`, { body });
      setMessage({ kind: "success", text: `${editing ? "Saved" : "Added"}: ${formatCents(cents)} for ${expenseCategoryLabel(category)}.` });
      reset();
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function addReceipt(e: Expense, file: File | undefined) {
    if (!file) return;
    setMessage(null);
    if (file.size > 8 * 1024 * 1024) return setMessage({ kind: "error", text: "The file is too big. Use a photo or PDF under 8 MB." });
    setUploading(e.id);
    try {
      await accounting.addReceipt(business!.id, e.id, await fileToBase64(file));
      setMessage({ kind: "success", text: `Receipt added to ${formatCents(e.amountCents)} for ${expenseCategoryLabel(e.category)}.` });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "The receipt could not be added." });
    } finally {
      setUploading(null);
    }
  }

  async function removeReceipt(e: Expense, receiptId: string) {
    await accounting.removeReceipt(business!.id, e.id, receiptId).catch(() => {});
    setMessage({ kind: "success", text: "Receipt removed." });
    load();
  }

  async function saveRepeatAmount(r: ExpenseRepeat) {
    if (!changingRepeat) return;
    const cents = parseDollars(changingRepeat.amount);
    if (!cents) return setMessage({ kind: "error", text: "Enter the new amount." });
    try {
      await accounting.changeRepeat(business!.id, r.id, { category: r.category, amountCents: cents, method: r.method, vendor: r.vendor, note: r.note });
      setMessage({ kind: "success", text: `From now on: ${formatCents(cents)}. Expenses already added keep their amount.` });
      setChangingRepeat(null);
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function stopRepeat(r: ExpenseRepeat) {
    await accounting.stopRepeat(business!.id, r.id).catch(() => {});
    setConfirmStop(null);
    setMessage({ kind: "success", text: `Stopped: ${formatCents(r.amountCents)} for ${expenseCategoryLabel(r.category)}. Nothing more will be added.` });
    load();
  }

  async function remove(e: Expense) {
    try {
      await api(`/api/businesses/${business!.id}/expenses/${e.id}`, { method: "DELETE" });
      setMessage({ kind: "success", text: `Removed ${formatCents(e.amountCents)} for ${expenseCategoryLabel(e.category)}.` });
      setConfirmDelete(null);
      if (editing === e.id) reset();
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not remove." });
    }
  }

  return (
    <div className="stack">
      <p>
        <Link to="/accounting">
          <span aria-hidden="true">‹ </span>Accounting
        </Link>
      </p>
      <PageTitle sub="Money you spent on the business. Add a photo of each receipt to keep it with the expense.">Expenses</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}

      {canWrite && (
        <form className="card stack" onSubmit={save} noValidate aria-labelledby="expense-form-title">
          <h2 id="expense-form-title" ref={formTitle} tabIndex={-1}>
            {editing ? "Change expense" : "Add an expense"}
          </h2>
          <div className="row">
            <Field label="Amount in dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="exp-category">Category</label>
            <select id="exp-category" value={category} onChange={(e) => setCategory(e.target.value as ExpenseCategory)}>
              <option value="">Choose…</option>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="exp-method">Paid with</label>
            <select id="exp-method" value={method} onChange={(e) => setMethod(e.target.value as ExpenseMethod)}>
              {EXPENSE_METHODS.map((m) => (
                <option key={m} value={m}>
                  {EXPENSE_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
          {vendorList.some((v) => !v.archived || v.id === vendorId) && repeat === "none" && (
            <div className="field">
              <label htmlFor="exp-vendor-id">Vendor from your list (optional)</label>
              <span id="exp-vendor-id-hint" className="hint">
                Counts toward the vendor's 1099 total, unless paid by card.
              </span>
              <select
                id="exp-vendor-id"
                aria-describedby="exp-vendor-id-hint"
                value={vendorId}
                onChange={(e) => {
                  setVendorId(e.target.value);
                  const v = vendorList.find((x) => x.id === e.target.value);
                  if (v && !vendor.trim()) setVendor(v.name);
                }}
              >
                <option value="">None</option>
                {vendorList
                  .filter((v) => !v.archived || v.id === vendorId)
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
              </select>
            </div>
          )}
          <Field label="Paid to (optional)" hint="For example the store or landlord." value={vendor} onChange={(e) => setVendor(e.target.value)} autoComplete="off" />
          <Field label="Note (optional)" hint="What it was for. No client names or health details." value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
          {!editing && (
            <div className="field">
              <label htmlFor="exp-repeat">Repeats</label>
              <span id="exp-repeat-hint" className="hint">
                For rent and subscriptions: added for you on each date, starting from the date above.
              </span>
              <select id="exp-repeat" aria-describedby="exp-repeat-hint" value={repeat} onChange={(e) => setRepeat(e.target.value as ExpenseFrequency | "none")}>
                <option value="none">Does not repeat</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
                <option value="yearly">Every year</option>
              </select>
            </div>
          )}
          <div className="row">
            <button className="btn" type="submit">
              {editing ? "Save changes" : "Add expense"}
            </button>
            {editing && (
              <button className="btn btn-secondary" type="button" onClick={reset}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      {repeats.length > 0 && (
        <section className="stack" aria-labelledby="repeats-title">
          <h2 id="repeats-title">Repeating expenses</h2>
          <ul className="visit-list">
            {repeats.map((r) => {
              const what = `${formatCents(r.amountCents)} for ${expenseCategoryLabel(r.category)}`;
              return (
                <li key={r.id} className="card stack" style={{ gap: "0.5rem" }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{formatCents(r.amountCents)}</strong> · {expenseCategoryLabel(r.category)}
                      {r.vendor && ` · ${r.vendor}`}
                      <br />
                      <span className="hint">
                        {r.summary}
                        {r.stopped ? " · Stopped" : r.nextDate ? ` · Next: ${shortDate(r.nextDate)}` : ""}
                      </span>
                    </span>
                    {canWrite && !r.stopped && (
                      <span className="row">
                        <button className="btn btn-secondary" aria-expanded={changingRepeat?.id === r.id} onClick={() => setChangingRepeat(changingRepeat?.id === r.id ? null : { id: r.id, amount: (r.amountCents / 100).toFixed(2) })}>
                          Change amount<span className="visually-hidden"> of {what}</span>
                        </button>
                        <button className="btn btn-secondary" aria-expanded={confirmStop === r.id} onClick={() => setConfirmStop(confirmStop === r.id ? null : r.id)}>
                          Stop<span className="visually-hidden"> {what}</span>
                        </button>
                      </span>
                    )}
                  </div>
                  {changingRepeat?.id === r.id && (
                    <div className="row" style={{ alignItems: "end" }}>
                      <Field label="New amount in dollars" hint="From now on; expenses already added keep their amount." inputMode="decimal" value={changingRepeat.amount} onChange={(e) => setChangingRepeat({ id: r.id, amount: e.target.value })} />
                      <button className="btn" onClick={() => saveRepeatAmount(r)}>
                        Save new amount
                      </button>
                    </div>
                  )}
                  {confirmStop === r.id && (
                    <div className="row">
                      <span>Stop adding this? Expenses already added stay.</span>
                      <button className="btn btn-danger" onClick={() => stopRepeat(r)}>
                        Yes, stop
                      </button>
                      <button className="btn btn-secondary" onClick={() => setConfirmStop(null)}>
                        Keep it
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="stack" aria-labelledby="expense-list-title">
        <h2 id="expense-list-title">
          {period.label}: {list ? formatCents(list.totalCents) : "…"}
        </h2>
        <div className="chip-row" role="group" aria-label="Period">
          {periods.map((p) => (
            <button key={p.id} className="chip" aria-pressed={p.id === periodId} onClick={() => setPeriodId(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        {!list && <p role="status">Loading…</p>}
        {list && list.expenses.length === 0 && <p className="muted">No expenses in this period.</p>}
        {list && list.expenses.length > 0 && (
          <ul className="visit-list">
            {list.expenses.map((e) => (
              <li key={e.id} className="card stack" style={{ gap: "0.5rem" }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <span>
                    <strong>{formatCents(e.amountCents)}</strong> · {expenseCategoryLabel(e.category)}
                    {e.repeating && <span className="badge"> Repeating</span>}
                    {e.leftOut && <span className="hint"> · In your other books, not in the total</span>}
                    <br />
                    <span className="hint">
                      {shortDate(e.date)} · {EXPENSE_METHOD_LABELS[e.method]}
                      {e.vendor && ` · ${e.vendor}`}
                      {e.note && ` · ${e.note}`}
                    </span>
                  </span>
                  {canWrite && (
                    <span className="row">
                      {!e.leftOut && (
                        <button className="btn btn-secondary" onClick={() => startEdit(e)}>
                          Change<span className="visually-hidden"> {formatCents(e.amountCents)} for {expenseCategoryLabel(e.category)} on {shortDate(e.date)}</span>
                        </button>
                      )}
                      <button className="btn btn-secondary" onClick={() => setConfirmDelete(confirmDelete === e.id ? null : e.id)} aria-expanded={confirmDelete === e.id}>
                        Remove<span className="visually-hidden"> {formatCents(e.amountCents)} for {expenseCategoryLabel(e.category)} on {shortDate(e.date)}</span>
                      </button>
                    </span>
                  )}
                </div>
                {(e.receipts.length > 0 || canWrite) && (
                  <div className="receipts">
                    {e.receipts.map((r, i) => {
                      const url = accounting.receiptUrl(business.id, e.id, r.id);
                      const label = `Receipt ${i + 1} for ${formatCents(e.amountCents)} on ${shortDate(e.date)}`;
                      const viewable = ["image/jpeg", "image/png", "image/webp"].includes(r.mime);
                      return (
                        <span key={r.id} className="receipt">
                          <a href={url} target="_blank" rel="noopener" className={viewable ? "receipt-thumb" : "btn btn-secondary"}>
                            {viewable ? <img src={url} alt={label} loading="lazy" /> : <>{r.mime === "application/pdf" ? "Receipt (PDF)" : "Receipt (photo)"}<span className="visually-hidden"> {label}</span></>}
                          </a>
                          {canWrite && (
                            <button className="link-button" onClick={() => removeReceipt(e, r.id)}>
                              Remove<span className="visually-hidden"> {label}</span>
                            </button>
                          )}
                        </span>
                      );
                    })}
                    {canWrite && e.receipts.length < 10 && (
                      <label className="btn btn-secondary file-button">
                        {uploading === e.id ? "Adding…" : "Add receipt"}
                        <span className="visually-hidden"> photo or PDF for {formatCents(e.amountCents)} on {shortDate(e.date)}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/heic,application/pdf"
                          disabled={uploading !== null}
                          onChange={(ev) => {
                            void addReceipt(e, ev.target.files?.[0]);
                            ev.target.value = "";
                          }}
                        />
                      </label>
                    )}
                  </div>
                )}
                {confirmDelete === e.id && (
                  <div className="row">
                    <span>Remove this expense?</span>
                    <button className="btn btn-danger" onClick={() => remove(e)}>
                      Yes, remove
                    </button>
                    <button className="btn btn-secondary" onClick={() => setConfirmDelete(null)}>
                      Keep it
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <Link className="btn btn-secondary" style={{ justifySelf: "start" }} to="/accounting/reports/expenses">
          Expenses by category report
        </Link>
      </section>
    </div>
  );
}
