import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { MAX_LEVELS, levelNameProblem, levelStartersFor } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { levels, type Level } from "../lib/levels";

type Message = { kind: "success" | "error"; text: string } | null;

/** The studio's own levels or belts, lowest first (owner, 2026-12-24). Each student's is set on their page. */
export function Levels() {
  const { business } = useCurrentBusiness();
  const [list, setList] = useState<Level[] | null>(null);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    if (!business) return;
    try {
      setList(await levels.list(business.id));
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load levels." });
    }
  }, [business]);
  useEffect(() => void load(), [load]);
  if (!business) return <p role="status">Loading…</p>;
  const canManage = business.permissions.includes("business:manage");

  async function act(work: () => Promise<unknown>, text: string): Promise<boolean> {
    setBusy(true);
    try {
      await work();
      await load();
      setMessage({ kind: "success", text });
      return true;
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    const problem = levelNameProblem(name);
    setNameError(problem ?? undefined);
    if (problem) return nameRef.current?.focus();
    if (await act(() => levels.add(business!.id, name.trim()), `${name.trim()} added.`)) setName("");
    nameRef.current?.focus();
  }
  function move(i: number, by: -1 | 1) {
    const ids = list!.map((l) => l.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    void act(() => levels.order(business!.id, ids), `${list![i]!.name} moved ${by < 0 ? "up" : "down"}.`);
  }

  return (
    <div className="stack">
      <PageTitle>Levels or belts</PageTitle>
      <p style={{ margin: 0 }}>
        Name your own levels, lowest first. Set each student's level on their page, with the date. It shows there and in their client portal.
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!list && !message && <p role="status">Loading…</p>}
      {list && canManage && !list.length && (
        <section className="card stack" aria-labelledby="starter-title">
          <h2 id="starter-title">Start from a ready list</h2>
          {levelStartersFor(business.kindId).map((s) => (
            <div key={s.id} className="stack" style={{ gap: "0.35rem" }}>
              <p className="hint" style={{ margin: 0 }}>{s.levels.join(", ")}</p>
              <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} disabled={busy} onClick={() => void act(() => levels.start(business.id, s.id), "Your list is ready. Change it any way you like.")}>
                Use {s.name}
              </button>
            </div>
          ))}
        </section>
      )}
      {list && list.length > 0 && (
        <section className="stack" aria-labelledby="levels-list-title">
          <h2 id="levels-list-title">Your levels</h2>
          <ol className="visit-list">
            {list.map((l, i) => (
              <LevelItem key={l.id} level={l} canManage={canManage} busy={busy} first={i === 0} last={i === list.length - 1} onMove={(by) => move(i, by)} onRename={(n) => act(() => levels.rename(business.id, l.id, n), `Renamed to ${n}.`)}
                onRemove={() => {
                  if (window.confirm(`Take ${l.name} off your list? Students who reached it keep it on their record.`)) void act(() => levels.remove(business.id, l.id), `${l.name} was taken off your list.`);
                }}
              />
            ))}
          </ol>
        </section>
      )}
      {list && canManage && list.length < MAX_LEVELS && (
        <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-level-title">
          <h2 id="add-level-title">Add a level</h2>
          <Field ref={nameRef} label="Level name" value={name} maxLength={40} autoComplete="off" hint="Like Yellow belt, Grade 2 or Pointe." error={nameError} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-block" type="submit" disabled={busy}>Add level</button>
        </form>
      )}
    </div>
  );
}

function LevelItem({ level, canManage, busy, first, last, onMove, onRename, onRemove }: { level: Level; canManage: boolean; busy: boolean; first: boolean; last: boolean; onMove: (by: -1 | 1) => void; onRename: (name: string) => Promise<boolean>; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(level.name);
  const [error, setError] = useState<string | undefined>();
  const of = <span className="visually-hidden"> {level.name}</span>;
  return (
    <li className="card stack" style={{ gap: "0.5rem" }}>
      <strong>{level.name}</strong>
      {canManage && !editing && (
        <div className="row">
          <button type="button" className="btn btn-secondary" disabled={busy || first} onClick={() => onMove(-1)}>Up{of}</button>
          <button type="button" className="btn btn-secondary" disabled={busy || last} onClick={() => onMove(1)}>Down{of}</button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(true)}>Rename{of}</button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onRemove}>Remove{of}</button>
        </div>
      )}
      {editing && (
        <form
          className="stack"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            const problem = levelNameProblem(name);
            setError(problem ?? undefined);
            if (!problem && (await onRename(name.trim()))) setEditing(false);
          }}
        >
          <Field label={`New name for ${level.name}`} value={name} maxLength={40} autoComplete="off" autoFocus error={error} onChange={(e) => setName(e.target.value)} />
          <div className="row">
            <button type="submit" className="btn" disabled={busy}>Save name</button>
            <button type="button" className="btn btn-secondary" onClick={() => { setEditing(false); setName(level.name); setError(undefined); }}>Cancel</button>
          </div>
        </form>
      )}
    </li>
  );
}
