import { useEffect, useState } from "react";
import { Link } from "react-router";
import { OWNER_TODOS } from "@sas/core";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

interface Todos {
  todos: Array<{ id: string; done: boolean }>;
}

/** For the No SAS Business admin: steps outside the app that only they can take. */
export function OwnerTodos() {
  const { me } = useSession();
  const [list, setList] = useState<Todos["todos"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const admin = !!me?.platformAdmin;
  useEffect(() => {
    if (admin) api<Todos>("/api/platform/todos").then((r) => setList(r.todos)).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the list."));
  }, [admin]);

  async function mark(id: string, done: boolean) {
    setError(null);
    try {
      setList((await api<Todos>(`/api/platform/todos/${id}`, { method: "PUT", body: { done } })).todos);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save. Try again.");
    }
  }

  const waiting = list?.filter((t) => !t.done) ?? [];
  const finished = list?.filter((t) => t.done) ?? [];
  const item = (t: { id: string; done: boolean }) => {
    const d = OWNER_TODOS.find((x) => x.id === t.id);
    if (!d) return null;
    return (
      <li key={t.id} className="card stack">
        <h3 style={{ margin: 0, fontSize: "1.05rem" }}>{d.title}</h3>
        <p style={{ margin: 0, overflowWrap: "anywhere" }}>{d.steps}</p>
        <div className="row">
          {d.links.map((l) =>
            l.url.startsWith("/") ? (
              <Link key={l.url} className="btn btn-secondary" to={l.url} aria-label={`${l.label}: ${d.title}`}>
                {l.label}
              </Link>
            ) : (
              <a key={l.url} className="btn btn-secondary" href={l.url} target="_blank" rel="noreferrer">
                {l.label}
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            ),
          )}
          {!d.auto && (
            <button type="button" className="btn" aria-label={`${t.done ? "Not done yet" : "Mark as done"}: ${d.title}`} onClick={() => mark(t.id, !t.done)}>
              {t.done ? "Not done yet" : "Mark as done"}
            </button>
          )}
        </div>
        {d.auto && (
          <p className="hint" style={{ margin: 0 }}>
            {t.done ? "The app checked: this is done." : "Ticks itself off when it's done."}
          </p>
        )}
      </li>
    );
  };
  return (
    <div className="stack">
      <PageTitle sub="Steps outside the app that only you can take.">Your to-do</PageTitle>
      {!admin && <Alert kind="info">This page is for the owner of No SAS Business.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {admin && !list && !error && <p role="status">Loading…</p>}
      {list && (
        <>
          <p role="status">{waiting.length === 0 ? "Nothing is waiting on you." : `${waiting.length} waiting on you, ${finished.length} done.`}</p>
          {waiting.length > 0 && (
            <section aria-labelledby="todo-waiting" className="stack">
              <h2 id="todo-waiting">Waiting on you</h2>
              <ul className="setup-list">{waiting.map(item)}</ul>
            </section>
          )}
          {finished.length > 0 && (
            <section aria-labelledby="todo-done" className="stack">
              <h2 id="todo-done">Done</h2>
              <ul className="setup-list">{finished.map(item)}</ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
