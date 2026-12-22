import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { dayIn, shortDate } from "../lib/dates";
import { problems, screenName, type AdminReport } from "../lib/problems";
import { useSession } from "../lib/session";

/** For the No SAS Business admin: what people reported, answering it, and a notice for every business. */
export function ProblemReports() {
  const { me } = useSession();
  const [list, setList] = useState<AdminReport[] | null>(null);
  const [notice, setNotice] = useState("");
  const [on, setOn] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const load = useCallback(() => {
    problems
      .all()
      .then((r) => {
        setList(r.reports);
        setOn(!!r.notice);
        setNotice((x) => x || (r.notice?.message ?? ""));
      })
      .catch((e) => setMsg({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the reports." }));
  }, []);
  useEffect(() => {
    if (me?.platformAdmin) load();
  }, [load, me?.platformAdmin]);
  if (me && !me.platformAdmin) {
    return (
      <div className="stack">
        <PageTitle>Problem reports</PageTitle>
        <Alert kind="info">This page is for the owner of No SAS Business.</Alert>
      </div>
    );
  }

  async function saveNotice(message: string | null) {
    try {
      await problems.notice(message);
      setOn(!!message);
      if (!message) setNotice("");
      setMsg({ kind: "success", text: message ? "Every business sees the notice within a couple of minutes." : "The notice is taken down." });
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }
  const open = list?.filter((r) => r.state === "open") ?? [];
  const done = list?.filter((r) => r.state === "done") ?? [];
  const saved = (text: string) => {
    setMsg({ kind: "success", text });
    load();
  };
  return (
    <div className="stack">
      <PageTitle sub="What people using the app say went wrong.">Problem reports</PageTitle>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {!list && !msg && <p role="status">Loading…</p>}
      {list && (
        <>
          <section className="stack" aria-labelledby="reports-open">
            <h2 id="reports-open">To answer ({open.length})</h2>
            {open.length === 0 && <p className="muted">Nothing is waiting.</p>}
            <ul className="setup-list">
              {open.map((r) => (
                <Report key={r.id} r={r} onSaved={saved} />
              ))}
            </ul>
          </section>
          {done.length > 0 && (
            <section className="stack" aria-labelledby="reports-done">
              <h2 id="reports-done">Done</h2>
              <ul className="setup-list">
                {done.map((r) => (
                  <Report key={r.id} r={r} onSaved={saved} />
                ))}
              </ul>
            </section>
          )}
          <form
            className="card stack"
            aria-labelledby="notice-title"
            onSubmit={(e) => {
              e.preventDefault();
              if (notice.trim()) void saveNotice(notice.trim());
            }}
          >
            <h2 id="notice-title" style={{ margin: 0 }}>
              Notice for every business
            </h2>
            <TextArea label="What to say" hint="Shown at the top of every screen in every business until you take it down. Card payments and email problems show by themselves." rows={3} maxLength={300} value={notice} onChange={(e) => setNotice(e.target.value)} />
            <div className="row">
              <button className="btn" type="submit" disabled={!notice.trim()}>
                {on ? "Change the notice" : "Show the notice"}
              </button>
              {on && (
                <button className="btn btn-secondary" type="button" onClick={() => saveNotice(null)}>
                  Take it down
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </div>
  );
}

function Report({ r, onSaved }: { r: AdminReport; onSaved: (text: string) => void }) {
  const [answer, setAnswer] = useState(r.answer);
  const [error, setError] = useState<string | undefined>();
  async function save(done: boolean) {
    setError(undefined);
    try {
      await problems.answer(r.id, { answer: answer.trim(), done });
      onSaved(done ? "Marked as done." : "Saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(r.state === "done");
  };
  const about = `${r.business}, ${screenName(r.screen)}`;
  return (
    <li>
      <form className="card stack" onSubmit={submit} aria-label={`Report from ${about}`}>
        <p className="hint" style={{ margin: 0 }}>
          {shortDate(dayIn(r.createdAt))} · {r.business}
          {r.role ? ` (${r.role.replace("_", " ")})` : ""} · {screenName(r.screen)} <code>{r.screen}</code>
        </p>
        <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.message}</p>
        <TextArea label="Your answer (optional)" hint="They see it in the app, and get an email saying it's there." rows={2} maxLength={2000} value={answer} error={error} onChange={(e) => setAnswer(e.target.value)} />
        <div className="row">
          <button className="btn btn-secondary" type="submit" disabled={answer.trim() === r.answer}>
            Send answer
          </button>
          <button className="btn" type="button" onClick={() => save(r.state !== "done")}>
            {r.state === "done" ? "Open it again" : "Mark as done"}
          </button>
        </div>
      </form>
    </li>
  );
}
