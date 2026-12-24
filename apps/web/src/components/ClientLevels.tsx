import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ApiError } from "../lib/api";
import { longDate, todayIn } from "../lib/dates";
import { levels, type Level, type LevelReached } from "../lib/levels";
import { useCurrentBusiness } from "../lib/business";
import { Alert } from "./Alert";
import { Field } from "./Field";

/** On a student's page: their level or belt, when they reached it, and setting the next one (owner, 2026-12-24). */
export function ClientLevels({ businessId, clientId, clientName, canSet }: { businessId: string; clientId: string; clientName: string; canSet: boolean }) {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<Level[] | null>(null);
  const [history, setHistory] = useState<LevelReached[]>([]);
  const [open, setOpen] = useState(false);
  const [levelId, setLevelId] = useState("");
  const today = todayIn(business?.timezone ?? "UTC");
  const [date, setDate] = useState(today);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const first = clientName.split(" ")[0]!;
  useEffect(() => {
    Promise.all([levels.list(businessId), levels.history(businessId, clientId)])
      .then(([l, h]) => {
        setList(l);
        setHistory(h);
      })
      .catch((e) => {
        setList([]);
        setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "The level didn't load." });
      });
  }, [businessId, clientId]);
  if (!list) return null;
  const now = history[0];

  function start() {
    // The next one up is the likely choice.
    const at = now ? list!.findIndex((l) => l.id === now.levelId) : -1;
    setLevelId((list![at + 1] ?? list![at] ?? list![0])!.id);
    setDate(today);
    setMessage(null);
    setOpen(true);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setHistory(await levels.set(businessId, clientId, levelId, date));
      setOpen(false);
      setMessage({ kind: "success", text: `Saved. ${first} sees it in the client portal.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }
  async function remove(l: LevelReached) {
    if (!window.confirm(`Take ${l.name} (${longDate(l.reachedOn)}) off ${first}'s record?`)) return;
    try {
      setHistory(await levels.unset(businessId, clientId, l.id));
      setMessage({ kind: "success", text: `${l.name} was taken off.` });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="client-level-title">
      <h2 id="client-level-title" style={{ margin: 0 }}>Level</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p style={{ margin: 0 }}>
        {now ? (
          <>
            <strong>{now.name}</strong> since {longDate(now.reachedOn)}
          </>
        ) : (
          "No level yet."
        )}
      </p>
      {!list.length && (
        <p className="hint" style={{ margin: 0 }}>
          {business?.permissions.includes("business:manage") ? <><Link to="/levels">Make your list of levels or belts</Link> first.</> : "The owner makes the list of levels first, in More, Levels or belts."}
        </p>
      )}
      {canSet && list.length > 0 && !open && (
        <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={start}>
          {now ? "Set a new level" : "Set level"}
        </button>
      )}
      {open && (
        <form className="stack" onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor="level-choice">Level</label>
            <select id="level-choice" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
              {list.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </div>
          <Field label="Date reached" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
          <div className="row">
            <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Save level"}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
      {history.length > 0 && (
        <details>
          <summary>All levels reached ({history.length})</summary>
          <ul className="visit-list" style={{ marginTop: "0.5rem" }}>
            {history.map((l) => (
              <li key={l.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {l.name}, {longDate(l.reachedOn)}
                </span>
                {canSet && (
                  <button type="button" className="btn btn-secondary" onClick={() => remove(l)}>
                    Take off<span className="visually-hidden">{` ${l.name}`}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
