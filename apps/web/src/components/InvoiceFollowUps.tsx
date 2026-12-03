import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { INVOICE_REPEATS, INVOICE_REPEAT_LABELS, type InvoiceRepeat, type InvoiceRepeatMode } from "@sas/core";
import { ApiError } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { invoices, type Invoice } from "../lib/invoices";
import { Field } from "./Field";

const listDays = (days: number[]) => {
  const words = days.map(String);
  const text = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? "");
  return `${text} ${days[days.length - 1] === 1 ? "day" : "days"}`;
};

/**
 * Follow-ups for one invoice: repeat it every week, 2 weeks or month; email a reminder
 * now; and stop or restart automatic overdue reminders. Reports back with onDone.
 */
export function InvoiceFollowUps({ inv, businessId, onDone }: { inv: Invoice; businessId: string; onDone: (kind: "success" | "error", text: string) => void }) {
  const [panel, setPanel] = useState<null | "repeat" | "remind">(null);
  const [busy, setBusy] = useState(false);
  const r = inv.repeat;
  const [every, setEvery] = useState<InvoiceRepeat>(r?.every ?? "month");
  const [start, setStart] = useState(r?.nextDate ?? "");
  const [mode, setMode] = useState<InvoiceRepeatMode>(r?.mode ?? "draft");
  const [repeatTo, setRepeatTo] = useState(r?.emailTo || inv.emailTo || inv.clientEmail);
  const [remindTo, setRemindTo] = useState(inv.emailTo || inv.clientEmail);

  const owed = inv.state === "sent" && inv.balanceCents > 0;
  const canRepeat = inv.state !== "void" && !inv.opening;
  const autoOn = inv.reminderDays.length > 0;
  const reminders = inv.emails.filter((e) => e.kind === "reminder");
  if (!canRepeat && !owed && !r) return null;

  async function run(work: () => Promise<unknown>, success: string, fallback: string) {
    setBusy(true);
    try {
      await work();
      setPanel(null);
      onDone("success", success);
    } catch (err) {
      onDone("error", err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  const openRepeat = () => {
    if (!start) {
      // A sensible first date: one period after this invoice's date, or today if that has passed.
      const d = new Date(`${inv.invoiceDate}T00:00:00Z`);
      if (every === "month") d.setUTCMonth(d.getUTCMonth() + 1);
      else d.setUTCDate(d.getUTCDate() + (every === "week" ? 7 : 14));
      const next = d.toISOString().slice(0, 10);
      setStart(next < inv.today ? inv.today : next);
    }
    setPanel(panel === "repeat" ? null : "repeat");
  };
  const saveRepeat = (e: FormEvent) => {
    e.preventDefault();
    if (!start) return onDone("error", "Choose the date of the next invoice.");
    if (mode === "email" && !/^\S+@\S+\.\S+$/.test(repeatTo.trim())) return onDone("error", "Enter the email address to send each invoice to, like billing@example.com.");
    void run(
      () => invoices.setRepeat(businessId, inv.id, { every, startDate: start, mode, emailTo: mode === "email" ? repeatTo.trim() : "" }),
      `Repeating ${INVOICE_REPEAT_LABELS[every].toLowerCase()}. The next one is made ${longDate(start)}${mode === "email" ? ` and emailed to ${repeatTo.trim()}` : " as a draft for you to check and send"}.`,
      "Could not save the repeat.",
    );
  };
  const stopRepeat = () => run(() => invoices.stopRepeat(businessId, inv.id), "This invoice no longer repeats. Invoices already made stay as they are.", "Could not stop the repeat.");
  const sendReminder = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(remindTo.trim())) return onDone("error", "Enter the email address to send the reminder to.");
    void run(() => invoices.remind(businessId, inv.id, remindTo.trim()), `A reminder was emailed to ${remindTo.trim()}, with the invoice attached.`, "The reminder was not sent.");
  };
  const toggleAuto = () =>
    run(
      () => invoices.setReminders(businessId, inv.id, !inv.remindersOff),
      inv.remindersOff ? "Automatic reminders are back on for this invoice." : "No more automatic reminders for this invoice.",
      "Could not change reminders.",
    );

  return (
    <section className="card stack no-print" aria-labelledby="followups-title">
      <h2 id="followups-title">Follow-ups</h2>

      {canRepeat && (
        <div className="stack" style={{ gap: "0.5rem" }}>
          <p style={{ margin: 0 }}>
            {r && r.active
              ? `Repeats ${INVOICE_REPEAT_LABELS[r.every].toLowerCase()}. Next: ${shortDate(r.nextDate)}, ${r.mode === "email" ? `emailed to ${r.emailTo}` : "made as a draft"}.`
              : r
                ? "The repeat stopped."
                : inv.madeBySchedule
                  ? "This invoice was made by a repeating invoice."
                  : "Bill the same thing on a schedule: a copy is made every week, 2 weeks or month."}
          </p>
          {r?.lastError && <p className="error-text" style={{ margin: 0 }}>{r.lastError}</p>}
          <div className="row">
            <button className="btn btn-secondary" aria-expanded={panel === "repeat"} onClick={openRepeat}>
              {r ? "Change repeat" : "Repeat this invoice"}
            </button>
            {r && (
              <button className="btn btn-secondary" onClick={stopRepeat} disabled={busy}>
                Stop repeating
              </button>
            )}
          </div>
        </div>
      )}

      {panel === "repeat" && (
        <form className="stack" onSubmit={saveRepeat} noValidate aria-label="Repeat this invoice">
          <div className="field">
            <label htmlFor="repeat-every">How often</label>
            <select id="repeat-every" value={every} onChange={(e) => setEvery(e.target.value as InvoiceRepeat)}>
              {INVOICE_REPEATS.map((v) => (
                <option key={v} value={v}>
                  {INVOICE_REPEAT_LABELS[v]}
                </option>
              ))}
            </select>
          </div>
          <Field label="Next invoice date" type="date" min={inv.today} value={start} onChange={(e) => setStart(e.target.value)} hint="Line dates move along by the same amount." />
          <fieldset className="stack" style={{ gap: "0.5rem" }}>
            <legend className="legend">Each new invoice</legend>
            <label className="choice">
              <input type="radio" name="repeat-mode" checked={mode === "draft"} onChange={() => setMode("draft")} />
              <span>
                <strong>Make a draft</strong>
                <span className="hint">You check it, then send it.</span>
              </span>
            </label>
            <label className="choice">
              <input type="radio" name="repeat-mode" checked={mode === "email"} onChange={() => setMode("email")} disabled={!inv.business.emailReady} />
              <span>
                <strong>Send it by email</strong>
                <span className="hint">{inv.business.emailReady ? "Numbered and emailed with the PDF, after 9 AM." : "Set up email first to use this."}</span>
              </span>
            </label>
          </fieldset>
          {mode === "email" && <Field label="Email each invoice to" type="email" autoComplete="off" value={repeatTo} onChange={(e) => setRepeatTo(e.target.value)} />}
          <div>
            <button className="btn" type="submit" disabled={busy}>
              Save repeat
            </button>
          </div>
        </form>
      )}

      {owed && (
        <div className="stack" style={{ gap: "0.5rem" }}>
          <p style={{ margin: 0 }}>
            {!autoOn
              ? "Automatic reminders are off. You can turn them on in Invoice settings."
              : !inv.sentByEmail
                ? "Automatic reminders are only for invoices emailed from the app."
                : inv.remindersOff
                  ? "Automatic reminders are stopped for this invoice."
                  : `Automatic reminders go out ${listDays(inv.reminderDays)} after the due date.`}
            {reminders.length > 0 && ` Reminders sent: ${reminders.filter((e) => e.status === "sent").length}.`}
          </p>
          <div className="row">
            {inv.business.emailReady ? (
              <button className="btn btn-secondary" aria-expanded={panel === "remind"} onClick={() => setPanel(panel === "remind" ? null : "remind")}>
                Send a reminder now
              </button>
            ) : (
              <span className="hint">
                To email reminders, set up <Link to="/email">Email and reminders</Link>.
              </span>
            )}
            {autoOn && inv.sentByEmail && (
              <button className="btn btn-secondary" onClick={toggleAuto} disabled={busy}>
                {inv.remindersOff ? "Restart automatic reminders" : "Stop automatic reminders"}
              </button>
            )}
          </div>
        </div>
      )}

      {panel === "remind" && (
        <form className="stack" onSubmit={sendReminder} noValidate aria-label="Send a reminder">
          <Field label="Email the reminder to" type="email" autoComplete="off" value={remindTo} onChange={(e) => setRemindTo(e.target.value)} hint="A short, friendly note that the invoice is open, with the invoice attached." />
          <div>
            <button className="btn" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send reminder"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
