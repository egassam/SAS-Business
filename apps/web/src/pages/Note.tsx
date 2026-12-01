import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { BODY_REGIONS, PRESSURES, TECHNIQUES, type SoapContent } from "@sas/core";
import { Alert } from "../components/Alert";
import { BodyDiagram } from "../components/BodyDiagram";
import { IntakeReminder } from "../components/IntakeSection";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { notes, type Note as NoteData } from "../lib/notes";

const SECTIONS: Array<{ key: "subjective" | "objective" | "assessment" | "plan"; label: string; hint: string }> = [
  { key: "subjective", label: "Subjective", hint: "What the client tells you: concerns, pain, history, goals for today." },
  { key: "objective", label: "Objective", hint: "What you observe and find: posture, range of motion, tension, trigger points." },
  { key: "assessment", label: "Assessment", hint: "Your view of the findings and how the client responded." },
  { key: "plan", label: "Plan", hint: "Next steps: frequency, homework, stretches, referrals." },
];

/** A SOAP note: edit while it is a draft; read-only with addenda once signed. */
export function Note() {
  const { noteId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [note, setNote] = useState<NoteData | null>(null);
  const [content, setContent] = useState<SoapContent | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [confirmSign, setConfirmSign] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const yesButton = useRef<HTMLButtonElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  // On a phone the confirmation would open below the screen (or under the menu bar): bring it to the middle.
  useEffect(() => {
    if (!confirmSign) return;
    confirmBox.current?.scrollIntoView({ block: "center" });
    yesButton.current?.focus({ preventScroll: true });
  }, [confirmSign]);
  const [addendum, setAddendum] = useState("");
  const [busy, setBusy] = useState(false);

  // Depends on the business id only (not the business object), so a refresh of the
  // business never reloads the note over what is being typed.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId || !noteId) return;
    notes
      .get(businessId, noteId)
      .then((n) => {
        setNote(n);
        setContent(n.content);
        setDirty(false);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not open the note." }));
  }, [businessId, noteId]);
  useEffect(load, [load]);

  if (message?.kind === "error" && !note) return <Alert kind="error">{message.text}</Alert>;
  if (!business || !note || !content) return <p role="status">Loading…</p>;
  const signed = note.signedAt !== null;
  const editable = !signed && note.canWrite;
  const set = (patch: Partial<SoapContent>) => {
    setContent({ ...content, ...patch });
    setDirty(true);
  };
  const base = `/api/businesses/${business.id}/notes/${note.id}`;

  async function save(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    try {
      await api(base, { method: "PUT", body: { content } });
      setDirty(false);
      setMessage({ kind: "success", text: "Draft saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  async function sign() {
    setBusy(true);
    setSignError(null);
    try {
      if (dirty) await api(base, { method: "PUT", body: { content } });
      await api(`${base}/sign`, { body: {} });
      setConfirmSign(false);
      setMessage({ kind: "success", text: "Note signed. It can no longer be changed; add an addendum if something needs correcting." });
      load();
      // Show the result where the page starts.
      requestAnimationFrame(() => {
        topRef.current?.scrollIntoView({ block: "start" });
        topRef.current?.focus({ preventScroll: true });
      });
    } catch (err) {
      // Said in the confirmation, where the person is looking.
      setSignError(err instanceof ApiError ? err.message : "Could not sign. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function addAddendum(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`${base}/addenda`, { body: { text: addendum } });
      setAddendum("");
      setMessage({ kind: "success", text: "Addendum added." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not add." });
    }
  }

  async function deleteDraft() {
    await api(base, { method: "DELETE" });
    navigate(`/clients/${note!.clientId}`);
  }

  const when = note.visitDate ? longDate(note.visitDate) : new Date(note.createdAt).toLocaleDateString();
  const areaLabels = BODY_REGIONS.filter((r) => content.areas.includes(r.id)).map((r) => r.label);

  return (
    <div className="stack" style={{ maxWidth: "48rem" }} ref={topRef} tabIndex={-1}>
      <PageTitle sub={`${note.clientName} · ${when}`}>SOAP note</PageTitle>
      {business && <IntakeReminder businessId={business.id} clientId={note.clientId} />}
      <p className="no-print">
        <Link to={`/clients/${note.clientId}`}>All notes for {note.clientName}</Link>
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <p className="badge" style={{ justifySelf: "start" }}>
        {signed ? `Signed by ${note.signedBy} on ${new Date(note.signedAt!).toLocaleString()}` : "Draft: not signed yet"}
      </p>

      {editable ? (
        <form className="stack" onSubmit={save} noValidate>
          {SECTIONS.map((s) => (
            <TextArea key={s.key} label={s.label} hint={s.hint} value={content[s.key]} maxLength={10000} rows={4} onChange={(e) => set({ [s.key]: e.target.value })} />
          ))}

          <fieldset className="card stack">
            <legend className="legend">Areas treated</legend>
            <BodyDiagram selected={content.areas} onChange={(areas) => set({ areas })} />
          </fieldset>

          <fieldset className="card stack">
            <legend className="legend">Pressure</legend>
            <div className="method-grid">
              {PRESSURES.map((p) => (
                <label key={p} className="choice">
                  <input type="radio" name="pressure" checked={content.pressure === p} onChange={() => set({ pressure: p })} />
                  <span>{p}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="card stack">
            <legend className="legend">Techniques</legend>
            <div className="area-grid">
              {TECHNIQUES.map((t) => (
                <label key={t} className="choice compact">
                  <input
                    type="checkbox"
                    checked={content.techniques.includes(t)}
                    onChange={(e) => set({ techniques: e.target.checked ? [...content.techniques, t] : content.techniques.filter((x) => x !== t) })}
                  />
                  <span>{t}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="card row">
            <legend className="legend">Pain (0 = none, 10 = worst)</legend>
            {(["painBefore", "painAfter"] as const).map((k) => (
              <div className="field" key={k} style={{ flex: "1 1 10rem" }}>
                <label htmlFor={k}>{k === "painBefore" ? "Before the session" : "After the session"}</label>
                <select id={k} value={content[k] ?? ""} onChange={(e) => set({ [k]: e.target.value === "" ? null : Number(e.target.value) })}>
                  <option value="">Not recorded</option>
                  {Array.from({ length: 11 }, (_, i) => (
                    <option key={i} value={i}>
                      {i}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </fieldset>

          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              {dirty ? "Save draft" : "Saved"}
            </button>
            <button className="btn btn-secondary" type="button" aria-expanded={confirmSign} onClick={() => setConfirmSign(true)}>
              Sign and lock
            </button>
            <button className="btn btn-secondary" type="button" onClick={deleteDraft}>
              Delete draft
            </button>
          </div>
          {confirmSign && (
            <div className="alert alert-info stack sign-confirm" role="alert" ref={confirmBox}>
              <p style={{ margin: 0 }}>
                <strong>Sign this note?</strong> After signing it can never be edited or deleted. Corrections are added as dated addenda.
              </p>
              {signError && <p className="error-text" style={{ margin: 0 }}>{signError}</p>}
              <div className="row">
                <button className="btn" type="button" onClick={sign} disabled={busy} ref={yesButton}>
                  {busy ? "Signing…" : "Yes, sign it"}
                </button>
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={() => {
                    setConfirmSign(false);
                    setSignError(null);
                  }}
                >
                  Not yet
                </button>
              </div>
            </div>
          )}
        </form>
      ) : (
        <article className="card stack note-view" aria-label="Note">
          {SECTIONS.map((s) => (
            <section key={s.key} aria-labelledby={`h-${s.key}`}>
              <h2 id={`h-${s.key}`}>{s.label}</h2>
              <p className="note-text">{content[s.key] || "—"}</p>
            </section>
          ))}
          <section aria-labelledby="h-details">
            <h2 id="h-details">Session details</h2>
            <dl className="note-details">
              <dt>Areas treated</dt>
              <dd>{areaLabels.length ? areaLabels.join(", ") : "—"}</dd>
              <dt>Pressure</dt>
              <dd>{content.pressure || "—"}</dd>
              <dt>Techniques</dt>
              <dd>{content.techniques.length ? content.techniques.join(", ") : "—"}</dd>
              <dt>Pain before / after</dt>
              <dd>
                {content.painBefore ?? "—"} / {content.painAfter ?? "—"}
              </dd>
            </dl>
            {content.areas.length > 0 && <BodyDiagram selected={content.areas} onChange={() => {}} disabled />}
          </section>
          {note.addenda.length > 0 && (
            <section aria-labelledby="h-addenda">
              <h2 id="h-addenda">Addenda</h2>
              <ul className="visit-list">
                {note.addenda.map((a, i) => (
                  <li key={i} className="card">
                    <p className="hint" style={{ margin: 0 }}>
                      {a.author}, {new Date(a.createdAt).toLocaleString()}
                    </p>
                    <p className="note-text" style={{ margin: 0 }}>
                      {a.text}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </article>
      )}

      {signed && (
        <div className="row no-print">
          <button className="btn btn-secondary" onClick={() => window.print()}>
            Print or save as PDF
          </button>
        </div>
      )}
      {signed && note.canWrite && (
        <form className="card stack no-print" onSubmit={addAddendum} noValidate>
          <TextArea label="Add an addendum" hint="For corrections or later information. It is dated and signed with your name." value={addendum} rows={3} maxLength={5000} onChange={(e) => setAddendum(e.target.value)} />
          <button className="btn" type="submit" disabled={!addendum.trim()}>
            Add addendum
          </button>
        </form>
      )}
    </div>
  );
}
