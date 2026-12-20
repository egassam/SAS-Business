import { useId, useState } from "react";
import { ApiError } from "../lib/api";
import { notes } from "../lib/notes";
import { Field } from "./Field";

/**
 * Quick phrases (owner, 2026-12-20): the provider's own saved sentences, tapped into a part of a SOAP note.
 * Opened under each part; the list can be changed right there. Saved for this person in this business, encrypted.
 */
export function QuickPhrases({
  businessId,
  part,
  phrases,
  onPhrases,
  onInsert,
}: {
  businessId: string;
  /** "Subjective", for the button's name. */
  part: string;
  phrases: string[] | null;
  onPhrases: (p: string[]) => void;
  onInsert: (phrase: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const panelId = useId();

  async function save(next: string[], done: string) {
    setBusy(true);
    setMessage(null);
    try {
      onPhrases((await notes.savePhrases(businessId, next)).phrases);
      setMessage(done);
      return true;
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Couldn't save your phrases. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const list = phrases ?? [];
  async function add() {
    const p = draft.trim();
    if (!p) return setMessage("Type the phrase first.");
    if (await save([...list, p], "Phrase saved.")) setDraft("");
  }
  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      <div>
        <button type="button" className="btn btn-secondary" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          Quick phrases<span className="visually-hidden"> for {part}</span>
        </button>
      </div>
      {open && (
        <div id={panelId} className="card stack phrase-panel" role="group" aria-label={`Quick phrases for ${part}`}>
          {list.length ? (
            <ul className="phrase-list" aria-label="Tap to add">
              {list.map((p, i) => (
                <li key={p}>
                  {editing ? (
                    <div className="row" style={{ alignItems: "center" }}>
                      <span style={{ flex: "1 1 12rem" }}>{p}</span>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() => void save(list.filter((_, j) => j !== i), "Phrase removed.")}
                      >
                        Remove<span className="visually-hidden"> {p}</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary phrase"
                      onClick={() => {
                        onInsert(p);
                        setMessage(`Added to ${part}.`);
                      }}
                    >
                      {p}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              No phrases yet. Add the sentences you write most, and tap them in next time.
            </p>
          )}
          {(editing || !list.length) && (
            // Not a form: this sits inside the note's own form. Enter in the box saves the phrase.
            <div className="stack" style={{ gap: "0.5rem" }}>
              <Field
                label="New phrase"
                value={draft}
                maxLength={300}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void add();
                  }
                }}
              />
              <div>
                <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
                  Save phrase
                </button>
              </div>
            </div>
          )}
          {list.length > 0 && (
            <div>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(!editing)}>
                {editing ? "Done changing phrases" : "Change phrases"}
              </button>
            </div>
          )}
          <p role="status" className="hint" style={{ margin: 0 }}>
            {message}
          </p>
        </div>
      )}
    </div>
  );
}
