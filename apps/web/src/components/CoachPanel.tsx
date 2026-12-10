import { useId, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";

export interface CoachMessage {
  from: "you" | "coach";
  text: string;
}

/**
 * The AI coach. Messages are filtered for identifiers on the server before any AI sees them. The conversation
 * lives on screen only (the Help window keeps it while you move between screens; it's never stored).
 */
export function CoachPanel({
  businessId,
  screen,
  messages,
  setMessages,
  headingLevel = 2,
}: {
  businessId: string;
  screen: string;
  messages: CoachMessage[];
  setMessages: (update: (m: CoachMessage[]) => CoachMessage[]) => void;
  headingLevel?: 1 | 2;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const history = messages.slice(-20);
    setMessages((m) => [...m, { from: "you", text }]);
    setDraft("");
    try {
      const res = await api<{ reply: string; redactions: number }>(`/api/businesses/${businessId}/ai/coach`, { body: { message: text, screen, history } });
      setMessages((m) => [...m, { from: "coach", text: res.reply }]);
      if (res.redactions > 0) {
        setNotice("Some personal details (like emails or phone numbers) were removed before the coach saw your message. Please leave personal and health details out.");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The coach could not answer. Try again.");
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  return (
    <section className="card stack" aria-labelledby="coach-title">
      <div>
        {headingLevel === 1 ? (
          <h1 id="coach-title" style={{ margin: 0 }}>
            <span aria-hidden="true">✨ </span>AI coach
          </h1>
        ) : (
          <h2 id="coach-title">
            <span aria-hidden="true">✨ </span>AI coach
          </h2>
        )}
        <p className="muted">Ask how to do something in the app, what an error means, or how to grow your business. Do not include client or health details.</p>
      </div>
      <div className="coach-log" role="log" tabIndex={0} aria-live="polite" aria-label="Conversation with the AI coach">
        {messages.map((m, i) => (
          <div key={i} className={`coach-msg ${m.from}`}>
            <span className="visually-hidden">{m.from === "you" ? "You said: " : "Coach said: "}</span>
            {m.text}
          </div>
        ))}
        {busy && <p className="muted">The coach is thinking…</p>}
      </div>
      {notice && <p className="hint" role="status">{notice}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <form onSubmit={send} className="stack">
        <div className="field">
          <label htmlFor={inputId}>Your question</label>
          <textarea
            id={inputId}
            ref={input}
            value={draft}
            maxLength={2000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder="For example: How do I sell a package? Or: Why can't clients see open times?"
          />
        </div>
        <div className="row">
          <button className="btn" type="submit" disabled={busy || !draft.trim()}>
            Ask the coach
          </button>
          {messages.length > 0 && (
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => setMessages(() => [])}>
              Start over
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
