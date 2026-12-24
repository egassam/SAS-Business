import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { formatMinute } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { smsLink } from "../lib/sms-link";
import { addDays, longDate, timeIn, todayIn } from "../lib/dates";

interface Person {
  clientId: string; name: string; minutes: number[]; staff: string[]; phone: string | null; to: string | null; textOk: boolean; stopped: boolean; text: string;
  sentAt: string | null; changed: boolean; autoSent: boolean;
}
interface Day { date: string; clients: Person[]; others: number; practice: boolean }

/** Tap-to-send reminders (owner, 2026-12-24): a day's clients, each opening the phone's own texting app with the words ready. */
export function HandTexts() {
  const { business } = useCurrentBusiness();
  const [params, setParams] = useSearchParams();
  const [day, setDay] = useState<Day | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const today = todayIn(business?.timezone);
  const asked = params.get("date") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked >= today ? asked : addDays(today, 1);
  const businessId = business?.id;
  const base = `/api/businesses/${businessId}`;
  const wanted = useRef("");

  const load = useCallback(() => {
    if (!businessId) return;
    wanted.current = date;
    api<Day>(`/api/businesses/${businessId}/hand-texts?date=${date}`)
      .then((d) => {
        if (wanted.current !== d.date) return; // another day was chosen meanwhile
        setDay(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the list."));
  }, [businessId, date]);
  useEffect(load, [load]);

  if (!business) return null;
  const go = (d: string) => d && setParams({ date: d }, { replace: true });
  async function change(path: string, body: object) {
    setError(null);
    try {
      await api(`${base}${path}`, { method: "PUT", body });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save. Please try again.");
    }
    load();
  }
  async function copy(p: Person) {
    try {
      await navigator.clipboard.writeText(p.text);
      setCopied(p.clientId);
    } catch {
      setError("Could not copy. Open Read the text and copy it there.");
    }
  }
  const mark = (p: Person, sent: boolean) => void change("/hand-texts", { clientId: p.clientId, date, sent });
  const shown = day?.date === date ? day : null;
  const people = shown?.clients.filter((p) => p.to) ?? [];
  const noNumber = shown?.clients.filter((p) => !p.to) ?? [];
  const left = people.filter((p) => !p.stopped && !p.autoSent && (!p.sentAt || p.changed)).length;

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Tap a client, and your phone's texting app opens with the reminder ready to send.">Text reminders</PageTitle>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <button className="btn btn-secondary" type="button" disabled={date <= today} onClick={() => go(addDays(date, -1))}>
          <span aria-hidden="true">‹</span>
          <span className="visually-hidden">Day before</span>
        </button>
        <div className="field" style={{ flex: "1 1 9rem" }}>
          <label htmlFor="ht-date">Day</label>
          <input id="ht-date" type="date" min={today} value={date} onChange={(e) => go(e.target.value)} />
        </div>
        <button className="btn btn-secondary" type="button" onClick={() => go(addDays(date, 1))}>
          <span aria-hidden="true">›</span>
          <span className="visually-hidden">Next day</span>
        </button>
      </div>
      <h2 style={{ margin: "0.75rem 0 0" }}>
        {date === addDays(today, 1) ? "Tomorrow, " : date === today ? "Today, " : ""}
        {longDate(date)}
      </h2>
      {error && <Alert kind="error">{error}</Alert>}
      <p role="status" style={{ margin: "0 0 0.5rem" }}>
        {!shown ? (error ? "" : "Loading…") : people.length === 0 ? "Nobody to text this day." : left === 0 ? "All done for this day." : `${left} ${left === 1 ? "client" : "clients"} left to text.`}
      </p>
      {shown?.practice && <Alert kind="info">This is the practice business, so texts can't be sent.</Alert>}
      <ul className="visit-list">
        {people.map((p) => (
          <li key={p.clientId} className="card stack" style={{ gap: "0.5rem" }}>
            <div>
              <strong>
                <Link to={`/clients/${p.clientId}`}>{p.name}</Link>
              </strong>
              <span style={{ display: "block" }}>
                {p.minutes.map(formatMinute).join(", ")}
                {p.staff.length > 0 && <span className="hint"> with {p.staff.join(", ")}</span>}
              </span>
            </div>
            {p.stopped ? (
              <p style={{ margin: 0 }}>They replied STOP to your texts, so don't text them. Call instead: {p.phone}</p>
            ) : (
              <>
                {!p.textOk && <p style={{ margin: 0 }}>⚠️ Hasn't said yes to texts yet. Ask them first.</p>}
                {p.autoSent && <p style={{ margin: 0 }}>✓ Already texted by the app.</p>}
                {p.sentAt && (
                  <p style={{ margin: 0 }}>
                    {p.changed ? "Their time changed since you texted. Send a new one." : `✓ Texted at ${timeIn(p.sentAt, business.timezone)}.`}
                  </p>
                )}
                <details>
                  <summary>
                    Read the text<span className="visually-hidden"> to {p.name}</span>
                  </summary>
                  <p style={{ margin: "0.25rem 0 0", overflowWrap: "anywhere" }}>{p.text}</p>
                </details>
                <div className="row">
                  {!shown?.practice && (
                    <a className={`btn${p.autoSent || (p.sentAt && !p.changed) ? " btn-secondary" : ""}`} href={smsLink(p.to!, p.text)} onClick={() => mark(p, true)}>
                      {p.sentAt || p.autoSent ? "Text again" : "Text it"}
                      <span className="visually-hidden"> to {p.name}</span>
                    </a>
                  )}
                  <button className="btn btn-secondary" type="button" onClick={() => void copy(p)}>
                    Copy message<span className="visually-hidden"> to {p.name}</span>
                  </button>
                  {p.sentAt && (
                    <button className="btn btn-secondary" type="button" onClick={() => mark(p, false)}>
                      Not sent<span className="visually-hidden"> to {p.name}</span>
                    </button>
                  )}
                  {!p.textOk && (
                    <button className="btn btn-secondary" type="button" onClick={() => void change(`/clients/${p.clientId}/texts`, { ok: true })}>
                      They said yes<span className="visually-hidden">: {p.name} agrees to reminder texts</span>
                    </button>
                  )}
                </div>
                <p role="status" style={{ margin: 0 }}>
                  {copied === p.clientId ? "Copied. Paste it into your text." : ""}
                </p>
              </>
            )}
          </li>
        ))}
      </ul>
      {noNumber.length > 0 && (
        <section className="stack" aria-labelledby="ht-none" style={{ gap: "0.25rem" }}>
          <h2 id="ht-none" style={{ margin: 0 }}>
            No number to text
          </h2>
          <p className="hint" style={{ margin: 0 }}>Add a 10-digit phone number on their page.</p>
          <ul>
            {noNumber.map((p) => (
              <li key={p.clientId}>
                <Link to={`/clients/${p.clientId}`}>{p.name}</Link>, {p.minutes.map(formatMinute).join(", ")}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!shown?.others && (
        <p style={{ margin: 0 }}>
          {shown.others} more {shown.others === 1 ? "visit is" : "visits are"} with other providers' clients, whose details you can't see. Their provider or the front desk texts them.
        </p>
      )}
      <p className="hint" style={{ margin: 0 }}>
        Texts go from this phone's own number, and answers come back to it. On a computer, the button only works if it can send texts. Texts aren't private: don't add anything about health.
      </p>
    </div>
  );
}
