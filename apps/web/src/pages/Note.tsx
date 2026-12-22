import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { BODY_REGIONS, PRESSURES, SOAP_TEMPLATES, TECHNIQUES, addMarks, hasMarks, startFromLastNote, stillCopied, type BodyMark, type BodyStroke, type SoapContent, type SoapTemplateField } from "@sas/core";
import { Field } from "../components/Field";
import { Alert } from "../components/Alert";
import { NoteBillingFields, serviceText, type BillingChoices } from "../components/NoteBillingFields";
import { BodyMap, BodyMapView } from "../components/BodyMap";
import { IntakeReminder } from "../components/IntakeSection";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { QuickPhrases } from "../components/QuickPhrases";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { notes, useNoteSaver, type Note as NoteData } from "../lib/notes";

const SECTIONS: Array<{ key: "subjective" | "objective" | "assessment" | "plan"; label: string }> = [
  { key: "subjective", label: "Subjective" },
  { key: "objective", label: "Objective" },
  { key: "assessment", label: "Assessment" },
  { key: "plan", label: "Plan" },
];

/** A specialty's own field while editing (chiropractic, physical therapy, acupuncture). */
function TemplateFieldInput({ f, value, copied, onChange }: { f: SoapTemplateField; value: string | string[] | undefined; copied: boolean; onChange: (v: string | string[]) => void }) {
  if (f.kind === "checks") {
    const picked = (value as string[] | undefined) ?? [];
    return (
      <fieldset className="card stack">
        <legend className="legend">{f.label}</legend>
        <div className="area-grid">
          {f.options!.map((o) => (
            <label key={o} className="choice compact">
              <input type="checkbox" checked={picked.includes(o)} onChange={(e) => onChange(e.target.checked ? f.options!.filter((x) => x === o || picked.includes(x)) : picked.filter((x) => x !== o))} />
              <span>{o}</span>
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  const hint = copied ? [COPIED_HINT, f.hint].filter(Boolean).join(" ") : f.hint;
  if (f.kind === "short") return <Field label={f.label} hint={hint} value={(value as string) ?? ""} maxLength={300} onChange={(e) => onChange(e.target.value)} />;
  return <TextArea label={f.label} hint={hint} value={(value as string) ?? ""} maxLength={10000} rows={3} onChange={(e) => onChange(e.target.value)} />;
}

/** Shown under a written part still word for word from the last visit (owner, 2026-12-20). */
const COPIED_HINT = "From last visit: change it for today.";
/** Shown while the client's words from their form are in Subjective (owner, 2026-12-22). */
const FORM_HINT = "Filled in from the client's form: check it with them.";

/** The draft claim made at signing, or why there is none (owner, 2026-12-22). */
type NoteClaim = { id: string; number: number } | "off" | "nothing_picked" | "no_insurance" | "to_check" | "billed";
const NO_CLAIM: Record<string, string> = {
  no_insurance: " No claim was made: this client has no insurance on file.",
  to_check: " No claim was made yet: the insurance on the client's form is waiting to be checked. Then start the claim from Insurance and claims.",
  billed: " No new claim was made: a claim has this day already.",
};

const fieldText = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(", ") : v?.trim()) || "—";

/** A SOAP note: edit while it is a draft; read-only with addenda once signed. */
export function Note() {
  const { noteId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [note, setNote] = useState<NoteData | null>(null);
  const [content, setContent] = useState<SoapContent | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  /** Your quick phrases (loaded once a draft is open). */
  const [phrases, setPhrases] = useState<string[] | null>(null);
  /** One part at a time (owner, 2026-12-20): the default on a phone; the whole note on a wider screen. */
  // The person's choice is remembered on this device (not health information).
  const [oneAtATime, setOneAtATimeState] = useState(() => {
    try {
      const kept = localStorage.getItem("sas.noteOneAtATime");
      if (kept) return kept === "1";
    } catch {
      // Not kept: the default below.
    }
    return window.matchMedia("(max-width: 40rem)").matches;
  });
  const setOneAtATime = (v: boolean) => {
    setOneAtATimeState(v);
    try {
      localStorage.setItem("sas.noteOneAtATime", v ? "1" : "0");
    } catch {
      // Only for this visit.
    }
  };
  const [step, setStep] = useState(0);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const [voiceTip, setVoiceTip] = useState(() => {
    try {
      return window.matchMedia("(pointer: coarse)").matches && localStorage.getItem("sas.voiceTipSeen") !== "1";
    } catch {
      return false;
    }
  });
  const [confirmSign, setConfirmSign] = useState(false);
  const [madeClaim, setMadeClaim] = useState<{ id: string; number: number } | null>(null);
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
  /** Last visit's map and the client's intake marks, to compare (owner, 2026-12-20). */
  const [compare, setCompare] = useState<{
    lastVisit: { date: string; areas: string[]; marks: BodyMark[]; strokes: BodyStroke[] } | null;
    intake: { date: string; marks: BodyMark[] } | null;
    /** The client's latest signed note of this specialty, to start from (owner, 2026-12-20). */
    startFrom: { date: string; content: SoapContent } | null;
    /** Where insurance is billed: what can be picked for the claim. */
    billing: BillingChoices | null;
  } | null>(null);
  /** What the note held before Start from last visit, for Undo. */
  const [beforeCopy, setBeforeCopy] = useState<SoapContent | null>(null);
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
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not open the note." }));
  }, [businessId, noteId]);
  useEffect(load, [load]);
  const editing = !!note && note.signedAt === null && note.canWrite;
  const saver = useNoteSaver(businessId && noteId ? `/api/businesses/${businessId}/notes/${noteId}` : null, content, editing);
  useEffect(() => {
    if (!businessId || !editing || phrases) return;
    notes
      .phrases(businessId)
      .then((r) => setPhrases(r.phrases))
      .catch(() => setPhrases([]));
  }, [businessId, editing, phrases]);
  // A new part: its heading gets the focus (not on first opening the note).
  useEffect(() => {
    if (!moved.current) return;
    stepHeading.current?.focus({ preventScroll: true });
    stepHeading.current?.scrollIntoView({ block: "start" });
  }, [step, oneAtATime]);
  useEffect(() => {
    if (!businessId || !noteId || !editing) return;
    api<NonNullable<typeof compare>>(`/api/businesses/${businessId}/notes/${noteId}/compare`)
      .then(setCompare)
      .catch(() => setCompare(null));
  }, [businessId, noteId, editing]);

  if (message?.kind === "error" && !note) return <Alert kind="error">{message.text}</Alert>;
  if (!business || !note || !content) return <p role="status">Loading…</p>;
  const signed = note.signedAt !== null;
  const editable = !signed && note.canWrite;
  const set = (patch: Partial<SoapContent>) => setContent({ ...content, ...patch });
  /** Changing a written part takes off its "From last visit" flag. */
  const setWritten = (key: string, patch: Partial<SoapContent>) => {
    const copied = (content.copied ?? []).filter((k) => k !== key);
    const next: SoapContent = { ...content, ...patch, copied };
    if (!copied.length) delete next.copied;
    setContent(next);
  };
  const isCopied = (key: string) => (content.copied ?? []).includes(key);
  const unchangedCopies = stillCopied(content);

  function startFromLast() {
    if (!compare?.startFrom || !content) return;
    setBeforeCopy(content);
    set(startFromLastNote(compare.startFrom.content, content));
    setMessage({ kind: "info", text: `Filled in from the note of ${longDate(compare.startFrom.date)}. Change what's different today; pain numbers are left for today.` });
  }

  function undoStart() {
    if (!beforeCopy) return;
    set(beforeCopy);
    setBeforeCopy(null);
    setMessage({ kind: "info", text: "Put back as it was before." });
  }
  const base = `/api/businesses/${business.id}/notes/${note.id}`;

  async function save(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    const ok = await saver.settle();
    setBusy(false);
    setMessage(ok ? { kind: "success", text: "Draft saved." } : { kind: "error", text: "Not saved yet: no connection. It keeps trying; keep this page open." });
  }

  async function sign() {
    setBusy(true);
    setSignError(null);
    try {
      // Everything typed is saved first; signing waits for it.
      if (!(await saver.settle())) throw new Error("Not saved yet: no connection. Try again when you have signal.");
      const { claim } = await api<{ claim: NoteClaim }>(`${base}/sign`, { body: {} });
      setMadeClaim(typeof claim === "object" ? claim : null);
      setConfirmSign(false);
      setMessage({ kind: "success", text: `Note signed. It can no longer be changed; add an addendum if something needs correcting.${typeof claim === "string" ? NO_CLAIM[claim] ?? "" : ""}` });
      load();
      // Show the result where the page starts.
      requestAnimationFrame(() => {
        topRef.current?.scrollIntoView({ block: "start" });
        topRef.current?.focus({ preventScroll: true });
      });
    } catch (err) {
      // Said in the confirmation, where the person is looking.
      setSignError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Could not sign. Try again.");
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
    saver.stop();
    await api(base, { method: "DELETE" });
    navigate(`/clients/${note!.clientId}`);
  }

  const fromForm = content.fromForm;
  const when = note.visitDate ? longDate(note.visitDate) : new Date(note.createdAt).toLocaleDateString();
  const areaLabels = BODY_REGIONS.filter((r) => content.areas.includes(r.id)).map((r) => r.label);
  // The note's specialty (owner, 2026-12-14); massage for every note before then.
  const template = SOAP_TEMPLATES[content.template ?? "massage"];
  const setExtra = (id: string, v: string | string[]) => setWritten(`extra.${id}`, { extra: { ...(content.extra ?? {}), [id]: v } });

  /** Adds a quick phrase to a written part, after what's there. */
  const insertPhrase = (key: (typeof SECTIONS)[number]["key"], phrase: string) => {
    const now = content[key];
    setWritten(key, { [key]: now && !/\s$/.test(now) ? `${now} ${phrase}` : `${now}${phrase}` });
  };
  const parts: Array<{ key: string; title: string; body: ReactNode }> = [
    ...SECTIONS.map((sec) => ({
      key: sec.key,
      title: sec.label,
      body: (
        <>
          <TextArea
            label={sec.label}
            hint={[sec.key === "subjective" && fromForm?.text && content.subjective.includes(fromForm.text) && FORM_HINT, isCopied(sec.key) && COPIED_HINT, template.hints[sec.key]].filter(Boolean).join(" ")}
            value={content[sec.key]}
            maxLength={10000}
            rows={oneAtATime ? 8 : 4}
            onChange={(e) => setWritten(sec.key, { [sec.key]: e.target.value })}
          />
          <QuickPhrases businessId={business.id} part={sec.label} phrases={phrases} onPhrases={setPhrases} onInsert={(p) => insertPhrase(sec.key, p)} />
        </>
      ),
    })),
    {
      key: "details",
      title: "Session details",
      body: (
        <>
          {template.fields.map((f) => (
            <TemplateFieldInput key={f.id} f={f} value={content.extra?.[f.id]} copied={isCopied(`extra.${f.id}`)} onChange={(v) => setExtra(f.id, v)} />
          ))}

          <fieldset className="card stack">
            <legend className="legend">Body map</legend>
            {(compare?.lastVisit || compare?.intake) && (
              <div className="map-compare">
                {compare.lastVisit && (
                  <section className="stack" style={{ gap: "0.5rem" }} aria-labelledby="h-last-map">
                    <h3 id="h-last-map" style={{ margin: 0 }}>
                      Last visit, {longDate(compare.lastVisit.date)}
                    </h3>
                    <BodyMapView areas={compare.lastVisit.areas} marks={compare.lastVisit.marks} strokes={compare.lastVisit.strokes} small />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => set({ areas: compare.lastVisit!.areas, marks: compare.lastVisit!.marks, strokes: compare.lastVisit!.strokes })}
                    >
                      Copy last visit's map
                    </button>
                  </section>
                )}
                {compare.intake && (
                  <section className="stack" style={{ gap: "0.5rem" }} aria-labelledby="h-intake-map">
                    <h3 id="h-intake-map" style={{ margin: 0 }}>
                      Client marked on their form, {longDate(compare.intake.date)}
                    </h3>
                    <BodyMapView marks={compare.intake.marks} small />
                    {hasMarks(content.marks ?? [], compare.intake.marks) ? (
                      <p className="hint" style={{ margin: 0 }}>
                        These are on today's map below. Check them with the client.
                      </p>
                    ) : (
                      <button type="button" className="btn btn-secondary" onClick={() => set({ marks: addMarks(content.marks ?? [], compare.intake!.marks) })}>
                        Add the client's marks
                      </button>
                    )}
                  </section>
                )}
              </div>
            )}
            <BodyMap areas={content.areas} marks={content.marks ?? []} strokes={content.strokes ?? []} onChange={(v) => set(v)} />
          </fieldset>

          {template.massageDetails && (
          <>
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
          </>
          )}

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

        </>
      ),
    },
    ...(compare?.billing || content.billing
      ? [{ key: "billing", title: "Insurance claim", body: <NoteBillingFields value={content.billing} choices={compare?.billing ?? { codes: [], insured: false }} onChange={(billing) => set({ billing })} /> }]
      : []),
  ];

  return (
    <div className="stack" style={{ maxWidth: "48rem" }} ref={topRef} tabIndex={-1}>
      <PageTitle sub={`${note.clientName} · ${when}`}>{template.id === "massage" ? "SOAP note" : `SOAP note: ${template.title}`}</PageTitle>
      {business && <IntakeReminder businessId={business.id} clientId={note.clientId} />}
      <p className="no-print">
        <Link to={`/clients/${note.clientId}`}>All notes for {note.clientName}</Link>
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {madeClaim && (
        <p className="no-print" style={{ margin: 0 }}>
          A draft claim was made from this note: <Link to={`/insurance/claims/${madeClaim.id}`}>check claim {madeClaim.number}</Link>. Nothing is sent until you do it.
        </p>
      )}
      <p className="badge" style={{ justifySelf: "start" }}>
        {signed ? `Signed by ${note.signedBy} on ${new Date(note.signedAt!).toLocaleString()}` : "Draft: not signed yet"}
      </p>

      {editable && compare?.startFrom && (
        <section className="card stack" aria-labelledby="h-start-from">
          <h2 id="h-start-from" style={{ margin: 0 }}>
            Last visit's note
          </h2>
          <p className="hint" style={{ margin: 0 }}>
            Signed note of {longDate(compare.startFrom.date)}. Copies the written parts, areas, techniques, pressure and body map; not the pain numbers.{fromForm && " What the client put on their new form stays."}
          </p>
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={startFromLast}>
              Start from last visit
            </button>
            {beforeCopy && (
              <button type="button" className="btn btn-secondary" onClick={undoStart}>
                Undo
              </button>
            )}
          </div>
        </section>
      )}

      {editable ? (
        <form className="stack" onSubmit={save} noValidate>
          {voiceTip && (
            <div className="alert alert-info stack" style={{ gap: "0.5rem" }}>
              <p style={{ margin: 0 }}>
                <strong>Tip:</strong> tap the microphone on your phone's keyboard to talk instead of type. Your phone, not this app, turns speech into words, and some phones send it to Apple or Google to do that: say no client names, and check the words before signing.
              </p>
              <div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setVoiceTip(false);
                    try {
                      localStorage.setItem("sas.voiceTipSeen", "1");
                    } catch {
                      // Shown again next time.
                    }
                  }}
                >
                  Got it
                </button>
              </div>
            </div>
          )}
          <div className="row" style={{ alignItems: "center" }}>
            <p className="hint" style={{ margin: 0, flex: "1 1 12rem" }}>
              {saver.state === "saving" ? "Saving…" : saver.state === "saved" ? "Saved" : saver.state === "offline" ? "" : "Saves as you type"}
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              aria-pressed={oneAtATime}
              onClick={() => {
                moved.current = true;
                setOneAtATime(!oneAtATime);
              }}
            >
              One part at a time
            </button>
          </div>
          {saver.state === "offline" && (
            <p role="alert" className="error-text" style={{ margin: 0 }}>
              Not saved: no connection. It keeps trying; keep this page open.
            </p>
          )}
          {saver.state === "locked" && (
            <p role="alert" className="error-text" style={{ margin: 0 }}>
              This note was signed or deleted on another device, so changes here aren't saved. Reload the page.
            </p>
          )}

          {parts.map((part, i) =>
            oneAtATime && i !== step ? null : (
              <div key={part.key} className="stack">
                {oneAtATime && (
                  <h2 ref={stepHeading} tabIndex={-1} style={{ margin: 0 }}>
                    <span className="hint" style={{ display: "block", fontSize: "0.9rem", fontWeight: 400 }}>
                      Part {i + 1} of {parts.length}
                    </span>
                    {part.title}
                  </h2>
                )}
                {part.body}
              </div>
            ),
          )}

          {oneAtATime && (
            <div className="row">
              {step > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    moved.current = true;
                    setStep(step - 1);
                  }}
                >
                  <span aria-hidden="true">Back</span>
                  <span className="visually-hidden">{`Back: ${parts[step - 1]!.title}`}</span>
                </button>
              )}
              {step < parts.length - 1 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    moved.current = true;
                    setStep(step + 1);
                  }}
                >
                  Next: {parts[step + 1]!.title}
                </button>
              )}
            </div>
          )}

          {(!oneAtATime || step === parts.length - 1) && (
          <div className="row">
            <button className="btn" type="submit" disabled={busy}>
              Save now
            </button>
            <button className="btn btn-secondary" type="button" aria-expanded={confirmSign} onClick={() => setConfirmSign(true)}>
              Sign and lock
            </button>
            <button className="btn btn-secondary" type="button" onClick={deleteDraft}>
              Delete draft
            </button>
          </div>
          )}
          {confirmSign && (
            <div className="alert alert-info stack sign-confirm" role="alert" ref={confirmBox}>
              <p style={{ margin: 0 }}>
                <strong>Sign this note?</strong> After signing it can never be edited or deleted. Corrections are added as dated addenda.
              </p>
              {unchangedCopies.length > 0 && (
                <p style={{ margin: 0 }}>
                  <strong>Still word for word from last visit:</strong> {unchangedCopies.join(", ")}. Check they're right for today before signing.
                </p>
              )}
              {signError && <p className="error-text" style={{ margin: 0 }}>{signError}</p>}
              <div className="row">
                <button className="btn" type="button" onClick={sign} disabled={busy} ref={yesButton}>
                  {busy ? "Signing…" : unchangedCopies.length ? "Sign anyway" : "Yes, sign it"}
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
              {template.fields.map((f) => (
                <div key={f.id} style={{ display: "contents" }}>
                  <dt>{f.label}</dt>
                  <dd>{fieldText(content.extra?.[f.id])}</dd>
                </div>
              ))}
              {template.massageDetails && (
                <>
                  <dt>Pressure</dt>
                  <dd>{content.pressure || "—"}</dd>
                  <dt>Techniques</dt>
                  <dd>{content.techniques.length ? content.techniques.join(", ") : "—"}</dd>
                </>
              )}
              <dt>Pain before / after</dt>
              <dd>
                {content.painBefore ?? "—"} / {content.painAfter ?? "—"}
              </dd>
            </dl>
            {(content.areas.length > 0 || content.marks?.length || content.strokes?.length) && <BodyMapView areas={content.areas} marks={content.marks ?? []} strokes={content.strokes ?? []} hideAreaList />}
          </section>
          {content.billing && (
            <section aria-labelledby="h-billing">
              <h2 id="h-billing">Insurance claim</h2>
              <dl className="note-details">
                <dt>Diagnosis codes</dt>
                <dd>{content.billing.diagnoses.join(", ") || "—"}</dd>
                <dt>Services</dt>
                <dd>{content.billing.services.map(serviceText).join("; ") || "—"}</dd>
              </dl>
            </section>
          )}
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
