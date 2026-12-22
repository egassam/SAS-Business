import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { dayIn, shortDate } from "../lib/dates";
import { problems, screenName, type MyReport } from "../lib/problems";

/** Report a problem (review idea 20): what went wrong and on which screen, straight to the No SAS Business admin. */
export function ReportProblem() {
  const { business } = useCurrentBusiness();
  const from = (useLocation().state as { from?: string } | null)?.from ?? null;
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [mine, setMine] = useState<MyReport[]>([]);
  const [busy, setBusy] = useState(false);
  const id = business?.id;
  const load = useCallback(() => {
    if (id) problems.mine(id).then((r) => setMine(r.reports)).catch(() => {});
  }, [id]);
  useEffect(load, [load]);
  if (!business) return <p role="status">Loading…</p>;

  async function send(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (text.trim().length < 5) return setError("Say what went wrong.");
    setError(undefined);
    setBusy(true);
    try {
      await problems.send(business!.id, from ?? "/", text.trim());
      setText("");
      setMsg({ kind: "success", text: "Sent. Thank you. The answer will be on this page, and we'll email you when it's here." });
      load();
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiError ? err.message : "It wasn't sent. Try again." });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <PageTitle sub="It goes straight to the people who make No SAS Business.">Report a problem</PageTitle>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <form className="card stack" onSubmit={send} noValidate>
        {from && (
          <p style={{ margin: 0 }}>
            Screen: <strong>{screenName(from)}</strong>
          </p>
        )}
        <TextArea
          label="What went wrong?"
          hint={`What you tapped, and what happened instead.${from ? "" : " Say which screen you were on."} Leave out client names and anything about their health.`}
          rows={5}
          maxLength={2000}
          value={text}
          error={error}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn" type="submit" disabled={busy} style={{ justifySelf: "start" }}>
          {busy ? "Sending…" : "Send"}
        </button>
      </form>
      {mine.length > 0 && (
        <section className="stack" aria-labelledby="my-reports">
          <h2 id="my-reports">What you&rsquo;ve reported</h2>
          <ul className="setup-list">
            {mine.map((r) => (
              <li key={r.id} className="card stack" style={{ gap: "0.5rem" }}>
                <p className="hint" style={{ margin: 0 }}>
                  {shortDate(dayIn(r.createdAt, business.timezone))} · {screenName(r.screen)} · {r.state === "done" ? "Done" : r.answer ? "Answered" : "Sent"}
                </p>
                <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.message}</p>
                {r.answer && (
                  <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                    <strong>Answer:</strong> {r.answer}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
