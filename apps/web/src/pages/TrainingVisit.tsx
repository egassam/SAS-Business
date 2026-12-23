import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  BODY_MEASURES, BODY_MEASURE_LABELS, ENERGY_LABELS, FORM_LABELS, bodyText, bodyUnit, exerciseText, setsNotDone, visitFinishProblem,
  type TrainingVisit as Content,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { BodyMap, BodyMapView } from "../components/BodyMap";
import { IntakeReminder } from "../components/IntakeSection";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { NumberBox, VisitExercises } from "../components/VisitExercises";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { useNoteSaver } from "../lib/notes";
import { training, type TrainingVisitForm } from "../lib/training";

const say = (e: unknown, other: string) => (e instanceof ApiError ? e.message : other);

/** One tap: a row of choices. */
function Taps<T extends number | boolean>({ legend, hint, name, options, value, onPick }: { legend: string; hint?: string; name: string; options: Array<{ value: T; label: string }>; value: T | null; onPick: (v: T) => void }) {
  return (
    <fieldset>
      <legend className="legend">{legend}</legend>
      {hint && <p className="hint" style={{ margin: "0 0 0.35rem" }}>{hint}</p>}
      <div className="chip-row">
        {options.map((o) => (
          <label key={String(o.value)} className="chip choice-chip">
            <input type="radio" name={name} checked={value === o.value} onChange={() => onPick(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The trainer's form after a personal training visit (owner, 2026-12-23): exercises, how the client did, the plan for next time,
 * measurements and notes. Saved as it's typed; finishing locks it, puts the exercises in Workouts and shows the client their next steps.
 */
export function TrainingVisit() {
  const { visitId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [form, setForm] = useState<TrainingVisitForm | null>(null);
  const [content, setContent] = useState<Content | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addition, setAddition] = useState("");
  const topRef = useRef<HTMLDivElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const yesButton = useRef<HTMLButtonElement>(null);

  // On the business id only: a refresh of the business never reloads the form over what's being typed.
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId || !visitId) return;
    training
      .get(businessId, visitId)
      .then((v) => {
        setForm(v);
        setContent(v.content);
      })
      .catch((e) => setMessage({ kind: "error", text: say(e, "Could not open the form.") }));
  }, [businessId, visitId]);
  useEffect(load, [load]);
  const editing = !!form && !form.finishedAt && form.canWrite;
  const saver = useNoteSaver(businessId && visitId ? training.url(businessId, visitId) : null, content, editing);
  useEffect(() => {
    if (!confirm) return;
    confirmBox.current?.scrollIntoView({ block: "center" });
    yesButton.current?.focus({ preventScroll: true });
  }, [confirm]);

  if (message?.kind === "error" && !form) return <Alert kind="error">{message.text}</Alert>;
  if (!business || !form || !content) return <p role="status">Loading…</p>;
  const set = (part: Partial<Content>) => setContent({ ...content, ...part });
  const first = form.clientName.split(/\s+/)[0]!;
  const { last, draft } = form;
  const undone = setsNotDone(content);
  const logged = (draft?.logged ?? []).map((e) => ({ ...e, sets: e.sets.filter((s) => !content.exercises.some((x) => x.sets.some((y) => y.id === s.id))) })).filter((e) => e.sets.length);

  /** Sets logged in Workouts since the form was started take the place of ones not done yet. */
  function addLogged() {
    const next = content!.exercises.map((e) => ({ ...e }));
    for (const l of logged) {
      const mine = next.find((e) => e.exerciseId === l.exerciseId);
      if (!mine) next.push(l);
      else {
        let spare = l.sets.length;
        const done = mine.sets.filter((s) => s.done);
        const rest = mine.sets.filter((s) => !s.done && (spare <= 0 || spare-- <= 0));
        mine.sets = [...done, ...l.sets, ...rest];
      }
    }
    set({ exercises: next });
  }

  async function finish() {
    setBusy(true);
    setFinishError(null);
    try {
      if (!(await saver.settle())) throw new Error("Not saved yet: no connection. Try again when you have signal.");
      await training.finish(business!.id, form!.id);
      saver.stop();
      setConfirm(false);
      setMessage({ kind: "success", text: `Form finished. ${first} can see the exercises, the plan for next time and homework.` });
      load();
      requestAnimationFrame(() => {
        topRef.current?.scrollIntoView({ block: "start" });
        topRef.current?.focus({ preventScroll: true });
      });
    } catch (err) {
      setFinishError(err instanceof Error ? err.message : "Couldn't finish. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function removeDraft() {
    setBusy(true);
    try {
      await training.remove(business!.id, form!.id);
      saver.stop();
      navigate(`/clients/${form!.clientId}`);
    } catch (err) {
      setMessage({ kind: "error", text: say(err, "Couldn't delete it. Try again.") });
      setBusy(false);
    }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      await training.add(business!.id, form!.id, addition);
      setAddition("");
      setMessage({ kind: "success", text: "Added." });
      load();
    } catch (err) {
      setMessage({ kind: "error", text: say(err, "Couldn't add it. Try again.") });
    }
  }

  const hasBody = BODY_MEASURES.some((m) => content.body[m] !== undefined);
  const goals = draft?.goals;
  return (
    <div className="stack" style={{ maxWidth: "48rem" }} ref={topRef} tabIndex={-1}>
      <PageTitle sub={`${form.clientName} · ${longDate(form.visitDate)} · ${form.finishedAt ? `finished by ${form.finishedBy}` : `draft by ${form.author}`}`}>Training visit</PageTitle>
      <div className="row no-print">
        <Link className="btn btn-secondary" to={`/clients/${form.clientId}`}>Client page</Link>
        {form.finishedAt && <button className="btn btn-secondary" type="button" onClick={() => window.print()}>Print or save as PDF</button>}
      </div>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!form.finishedAt && <IntakeReminder businessId={business.id} clientId={form.clientId} />}
      {(last || goals) && (
        <section className="card stack no-print" aria-labelledby="before-title" style={{ gap: "0.5rem" }}>
          <h2 id="before-title" style={{ margin: 0 }}>Before you start</h2>
          {last && (
            <>
              <p style={{ margin: 0 }}><strong>Plan from {longDate(last.date)}:</strong> <span className="note-text">{last.next || "None written."}</span></p>
              {last.homework && <p style={{ margin: 0 }}><strong>Homework:</strong> <span className="note-text">{last.homework}</span></p>}
              {last.pain && <p style={{ margin: 0 }}><strong>Pain last time:</strong> {last.pain}</p>}
              {last.body && <p style={{ margin: 0 }}><strong>Measured last time:</strong> {last.body}</p>}
            </>
          )}
          {goals && (
            <p style={{ margin: 0 }}>
              <strong>Goals:</strong> {goals.goals.join(", ")}{goals.details ? `. ${goals.details}` : ""}{goals.targetDate ? ` (by ${longDate(goals.targetDate)})` : ""}
            </p>
          )}
          {last && <Link to={`/training-visits/${last.id}`}>Open the last visit's form</Link>}
        </section>
      )}

      {editing && draft ? (
        <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void saver.settle(); }} aria-label="Visit form">
          <p role="status" className="hint" style={{ margin: 0 }}>
            {saver.state === "saving" ? "Saving…" : saver.state === "saved" ? "Saved" : "Saves as you go"}
          </p>
          {saver.state === "offline" && <p role="alert" className="error-text" style={{ margin: 0 }}>Not saved. It keeps trying; keep this page open.</p>}
          {saver.state === "locked" && <p role="alert" className="error-text" style={{ margin: 0 }}>This form was finished or deleted on another device, so changes here aren't saved. Reload the page.</p>}

          <section className="card stack" aria-labelledby="ex-title">
            <h2 id="ex-title" style={{ margin: 0 }}>Exercises done</h2>
            <p className="hint" style={{ margin: 0 }}>The numbers start with last time's. Change what's different and mark each set done. {first} sees these.</p>
            {logged.length > 0 && (
              <div className="alert alert-info stack" style={{ gap: "0.5rem" }}>
                <span>{first} has more sets in Workouts from this day: {logged.map((e) => e.name).join(", ")}.</span>
                <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={addLogged}>Add them here</button>
              </div>
            )}
            <VisitExercises exercises={content.exercises} onChange={(exercises) => set({ exercises })} draft={draft} />
          </section>

          <section className="card stack" aria-labelledby="did-title">
            <h2 id="did-title" style={{ margin: 0 }}>How {first} did</h2>
            <p className="hint" style={{ margin: 0 }}>Only your team sees this part.</p>
            <Taps legend="Energy" name="energy" options={ENERGY_LABELS.map((label, i) => ({ value: i + 1, label }))} value={content.energy} onPick={(energy) => set({ energy })} />
            <Taps legend="Effort" hint="1 is very easy, 10 is as hard as they can." name="effort" options={Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} value={content.effort} onPick={(effort) => set({ effort })} />
            <Taps legend="Form" name="form" options={FORM_LABELS.map((label, i) => ({ value: i + 1, label }))} value={content.form} onPick={(f) => set({ form: f })} />
            <Taps legend="Any pain?" name="pain" options={[{ value: false, label: "No pain" }, { value: true, label: "Yes, pain" }]} value={content.pain} onPick={(pain) => set({ pain })} />
            {content.pain && (
              <fieldset className="stack">
                <legend className="legend">Where it hurt</legend>
                <p className="hint" style={{ margin: 0 }}>Tap the drawing, or pick an area from the list.</p>
                <BodyMap marks={content.painMarks} onChange={(v) => set({ painMarks: v.marks })} forClient only={["pain"]} listTitle="Marked" />
                <TextArea label="About the pain (optional)" rows={2} maxLength={5000} value={content.painNote} onChange={(e) => set({ painNote: e.target.value })} />
              </fieldset>
            )}
          </section>

          <section className="card stack" aria-labelledby="next-title">
            <h2 id="next-title" style={{ margin: 0 }}>Next time</h2>
            <p className="hint" style={{ margin: 0 }}>{first} sees this part. It's at the top of the next visit's form.</p>
            <TextArea label="Plan for next time" hint="What to change, add or go easier on." rows={3} maxLength={5000} value={content.next} onChange={(e) => set({ next: e.target.value })} />
            <TextArea label="Homework (optional)" rows={2} maxLength={5000} value={content.homework} onChange={(e) => set({ homework: e.target.value })} />
          </section>

          <section className="card stack" aria-labelledby="body-title">
            <h2 id="body-title" style={{ margin: 0 }}>Weight and measurements</h2>
            {draft.measures === "minor" ? (
              <p style={{ margin: 0 }}>Off, because {first} is under 18.</p>
            ) : measuring || hasBody ? (
              <>
                <p className="hint" style={{ margin: 0 }}>Optional. They go in {first}'s progress in Workouts.</p>
                <div className="set-fields">
                  {BODY_MEASURES.map((m) => (
                    <NumberBox
                      key={m} label={`${BODY_MEASURE_LABELS[m]} (${bodyUnit(m)})`} value={content.body[m]}
                      onChange={(n) => {
                        const body = { ...content.body, [m]: n };
                        if (n === undefined) delete body[m];
                        set({ body });
                      }}
                    />
                  ))}
                </div>
                {draft.measures === "ask" && (
                  <label className="choice">
                    <input type="checkbox" checked={content.adult} onChange={(e) => set({ adult: e.target.checked })} />
                    <span>
                      {first} is 18 or older
                      <span className="hint">Measurements are only for adults, and there's no date of birth on file.</span>
                    </span>
                  </label>
                )}
              </>
            ) : (
              <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setMeasuring(true)}>Add weight or measurements</button>
            )}
          </section>

          <section className="card stack" aria-labelledby="notes-title">
            <h2 id="notes-title" style={{ margin: 0 }}>Notes</h2>
            <TextArea label="Notes about this visit (optional)" hint="Only your team sees these." rows={4} maxLength={5000} value={content.notes} onChange={(e) => set({ notes: e.target.value })} />
          </section>

          <div className="row">
            <button
              className="btn" type="button" aria-expanded={confirm}
              onClick={() => {
                setFinishError(visitFinishProblem(content));
                setConfirm(true);
              }}
            >
              Finish and lock
            </button>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={removeDraft}>Delete draft</button>
          </div>
          {confirm && (
            <div className="alert alert-info stack sign-confirm" role="alert" ref={confirmBox}>
              <p style={{ margin: 0 }}><strong>Finish this form?</strong> After that it can't be changed or deleted, only added to.</p>
              {undone > 0 && <p style={{ margin: 0 }}><strong>{undone === 1 ? "1 set isn't" : `${undone} sets aren't`} marked done</strong> and will be left out.</p>}
              {finishError && <p className="error-text" style={{ margin: 0 }}>{finishError}</p>}
              <div className="row">
                <button className="btn" type="button" onClick={finish} disabled={busy} ref={yesButton}>{busy ? "Finishing…" : "Yes, finish it"}</button>
                <button className="btn btn-secondary" type="button" onClick={() => { setConfirm(false); setFinishError(null); }}>Not yet</button>
              </div>
            </div>
          )}
        </form>
      ) : (
        <Finished c={content} />
      )}

      {form.additions.length > 0 && (
        <section className="stack" aria-labelledby="h-additions">
          <h2 id="h-additions">Added later</h2>
          <ul className="visit-list">
            {form.additions.map((a, i) => (
              <li key={i} className="card">
                <p className="hint" style={{ margin: 0 }}>{a.author}, {new Date(a.createdAt).toLocaleString()}</p>
                <p className="note-text" style={{ margin: 0 }}>{a.text}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {form.finishedAt && form.canWrite && (
        <form className="card stack no-print" onSubmit={add} noValidate>
          <TextArea label="Add to this form" hint="For corrections or something you forgot. It's dated, with your name. Only your team sees it." value={addition} rows={3} maxLength={5000} onChange={(e) => setAddition(e.target.value)} />
          <button className="btn" type="submit" disabled={!addition.trim()}>Add</button>
        </form>
      )}
    </div>
  );
}

/** A finished form (or a draft someone may only read). */
function Finished({ c }: { c: Content }) {
  const rows: Array<[string, ReactNode]> = [
    ["Energy", c.energy && ENERGY_LABELS[c.energy - 1]],
    ["Effort", c.effort && `${c.effort} of 10`],
    ["Form", c.form && FORM_LABELS[c.form - 1]],
    ["Pain", c.pain === null ? null : c.pain ? c.painNote || "Yes" : "None"],
    ["Measured", bodyText(c.body)],
  ];
  const text = (title: string, v: string) => (
    <section>
      <h2>{title}</h2>
      <p className="note-text">{v || "—"}</p>
    </section>
  );
  return (
    <article className="card stack note-view" aria-label="Visit form">
      <section>
        <h2>Exercises done</h2>
        {c.exercises.length ? (
          <ul>
            {c.exercises.map((e, i) => <li key={i}><strong>{e.name}</strong>: {exerciseText(e) || "—"}</li>)}
          </ul>
        ) : (
          <p>—</p>
        )}
      </section>
      <section>
        <h2>How they did</h2>
        <dl className="note-details">
          {rows.map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>{v || "—"}</dd>
            </div>
          ))}
        </dl>
        {c.painMarks.length > 0 && <BodyMapView marks={c.painMarks} small />}
      </section>
      {text("Plan for next time", c.next)}
      {text("Homework", c.homework)}
      {text("Notes", c.notes)}
    </article>
  );
}
