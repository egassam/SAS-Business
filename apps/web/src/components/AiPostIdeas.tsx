import { POST_IDEA_PROMPT_MAX, type DesignWords, type PostWriterKind } from "@sas/core";
import { useId, useState } from "react";
import { api, ApiError } from "../lib/api";
import { Field } from "./Field";

type Idea = { kind: "caption"; caption: string } | { kind: "design"; words: DesignWords };

interface Props {
  businessId: string;
  kind: PostWriterKind;
  /** The business's date, YYYY-MM-DD. */
  today: string;
  /** For the design studio: what's being made, like "Flyer". */
  designLabel?: string;
  /** Puts the idea in the form; returns a function that puts back what was there before. */
  onUse: (idea: Idea) => () => void;
}

/**
 * Write it with AI (owner, 2026-12-18: "Let's get AI help in the post"): a few words give 3 ideas
 * to pick from; Use puts one in the form, and Undo puts back what was there.
 */
export function AiPostIdeas({ businessId, kind, today, designLabel, onUse }: Props) {
  const id = useId();
  const [prompt, setPrompt] = useState("");
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [used, setUsed] = useState<{ n: number; undo: () => void } | null>(null);
  const where = kind === "caption" ? "the caption" : "the picture's words";

  async function write() {
    if (!prompt.trim()) return setProblem("Type a few words about the post first.");
    setBusy(true);
    setProblem(null);
    try {
      const res = await api<{ captions: string[]; words: DesignWords[] }>(`/api/businesses/${businessId}/ai/post-ideas`, {
        body: { kind, prompt, today, ...(designLabel ? { designLabel } : {}) },
      });
      setIdeas(kind === "caption" ? res.captions.map((caption) => ({ kind, caption })) : res.words.map((words) => ({ kind: "design" as const, words })));
      setUsed(null);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : "Could not write ideas just now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="gift-helper stack" aria-labelledby={`${id}-title`} style={{ gap: "0.5rem" }}>
      <h3 id={`${id}-title`} style={{ margin: 0 }}>
        Write it with AI
      </h3>
      <Field
        label="What's the post about?"
        value={prompt}
        maxLength={POST_IDEA_PROMPT_MAX}
        placeholder="Holiday special, 20% off massages"
        hint="A few words: the offer, the season or the news. Leave out client names and health details."
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void write();
          }
        }}
      />
      <div className="row">
        <button type="button" className="btn btn-secondary" onClick={() => void write()} disabled={busy}>
          {busy ? "Writing…" : ideas ? "Write 3 new ideas" : "Write 3 ideas"}
        </button>
      </div>
      {problem && (
        <p className="error-text" role="alert">
          {problem}
        </p>
      )}
      <div aria-live="polite" className="stack" style={{ gap: "0.5rem" }}>
        {ideas && (
          <>
            <p className="hint" style={{ margin: 0 }}>
              {ideas.length} {ideas.length === 1 ? "idea" : "ideas"}. Use one to put it in {where}; you can still change anything.
            </p>
            <ol className="post-ideas">
              {ideas.map((idea, i) => (
                <li key={i} className="gift-idea">
                  <strong>Idea {i + 1}</strong>
                  {idea.kind === "caption" ? (
                    <span style={{ whiteSpace: "pre-wrap" }}>{idea.caption}</span>
                  ) : (
                    <>
                      <span>“{idea.words.headline}”</span>
                      {idea.words.badge && <span className="badge" style={{ justifySelf: "start" }}>{idea.words.badge}</span>}
                      {idea.words.body && <span className="hint">{idea.words.body}</span>}
                      {idea.words.cta && <span>Button: {idea.words.cta}</span>}
                    </>
                  )}
                  <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setUsed({ n: i + 1, undo: onUse(idea) })}>
                    Use idea {i + 1}
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
        {used && (
          <div className="row" style={{ alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
            <p role="status" className="hint" style={{ margin: 0 }}>
              Idea {used.n} is in {where}.
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                used.undo();
                setUsed(null);
              }}
            >
              Undo
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
