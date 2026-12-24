import { useState } from "react";
import { Link } from "react-router";
import { smsLink } from "../lib/sms-link";
import { shortDate } from "../lib/dates";
import { ApiError } from "../lib/api";
import type { Slipping } from "../lib/workouts";
import { Alert } from "./Alert";

/** Who may be slipping away, why, and a message ready to send by email, or to text or call instead. */
export function SlippingAway({ people, dayOf, send }: { people: Slipping[]; dayOf: (at: string) => string; send: (p: Slipping, text: string) => Promise<void> }) {
  return (
    <section className="stack" aria-labelledby="slipping-title">
      <h2 id="slipping-title" style={{ margin: 0 }}>Who's slipping away</h2>
      <p className="hint" style={{ margin: 0 }}>People who stopped coming, cancelled a lot, or stopped logging workouts or checking in.</p>
      {people.length === 0 ? <p className="muted" style={{ margin: 0 }}>No one right now.</p> : <ul className="visit-list">{people.map((p) => <Person key={p.clientId} p={p} dayOf={dayOf} send={send} />)}</ul>}
    </section>
  );
}

function Person({ p, dayOf, send }: { p: Slipping; dayOf: (at: string) => string; send: (p: Slipping, text: string) => Promise<void> }) {
  const [text, setText] = useState(p.message);
  const [busy, setBusy] = useState(false);
  /** Said here, next to the button: the top of the page can be far away. */
  const [result, setResult] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  async function email() {
    setBusy(true);
    setResult(null);
    try {
      await send(p, text);
      setResult({ kind: "success", text: `Emailed ${p.name}.` });
    } catch (e) {
      setResult({ kind: "error", text: e instanceof ApiError ? e.message : "The email didn't go out. Try again." });
    } finally {
      setBusy(false);
    }
  }
  const phone = p.phone?.replace(/[^\d+]/g, "");
  const box = `message-${p.clientId}`;
  return (
    <li className="lines">
      <strong><Link to={`/workouts/people/${p.clientId}`}>{p.name}</Link></strong>
      <span>{p.reasons.join(". ")}.</span>
      {p.lastSent && <span className="muted">Emailed {shortDate(dayOf(p.lastSent))}</span>}
      <details>
        <summary>Send a message<span className="visually-hidden"> to {p.name}</span></summary>
        <div className="stack" style={{ marginTop: "0.5rem", gap: "0.6rem" }}>
          <div className="field">
            <label htmlFor={box}>Message<span className="visually-hidden"> to {p.name}</span></label>
            <textarea id={box} rows={8} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} aria-describedby={`${box}-hint`} />
            <span className="hint" id={`${box}-hint`}>Emails and texts aren't private: leave out anything about health.</span>
          </div>
          {result && <Alert kind={result.kind}>{result.text}</Alert>}
          {p.cantEmail && <span>{p.cantEmail}</span>}
          <div className="row">
            {!p.cantEmail && <button className="btn" type="button" disabled={busy || !text.trim()} onClick={() => void email()}>Email it<span className="visually-hidden"> to {p.name}</span></button>}
            {phone && <a className="btn btn-secondary" href={smsLink(phone, text)}>Text it<span className="visually-hidden"> to {p.name}</span></a>}
            {phone && <a className="btn btn-secondary" href={`tel:${phone}`}>Call<span className="visually-hidden"> {p.name}</span></a>}
          </div>
        </div>
      </details>
    </li>
  );
}
