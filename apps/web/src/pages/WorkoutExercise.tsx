import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { LOAD_AREAS, LOAD_AREA_LABELS, MEASURES, MEASURE_LABELS, videoLinkProblem, type Measure } from "@sas/core";
import { Alert } from "../components/Alert";
import { ExerciseClip } from "../components/ExerciseClip";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { preparePhoto } from "../lib/designs";
import { fitness, type Exercise, type ExerciseBody } from "../lib/workouts";

const EMPTY: ExerciseBody = { name: "", equipment: "", measure: "weight_reps", areas: [], howTo: "", videoUrl: null, swaps: [] };
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Add or change one exercise. */
export function WorkoutExercise() {
  const { exerciseId = "new" } = useParams();
  const isNew = exerciseId === "new";
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [list, setList] = useState<Exercise[] | null>(null);
  const [videos, setVideos] = useState<{ used: number } | null>(null);
  const [body, setBody] = useState<ExerciseBody>(EMPTY);
  const [nameError, setNameError] = useState<string | undefined>();
  const [videoError, setVideoError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const id = business?.id;
  const current = list?.find((e) => e.id === exerciseId);

  async function load(fill: boolean, inBackground = false) {
    const h = await (inBackground ? fitness.homeInBackground(id!) : fitness.home(id!));
    setVideos(h.videos);
    setList(h.exercises);
    const e = h.exercises.find((x) => x.id === exerciseId);
    if (fill) setBody(e ? { name: e.name, equipment: e.equipment, measure: e.measure, areas: e.areas, howTo: e.howTo, videoUrl: e.videoUrl, swaps: e.swaps } : EMPTY);
  }
  useEffect(() => {
    if (id) load(true).catch((e) => setMessage({ kind: "error", text: errorText(e, "Could not load this exercise.") }));
    // `load` only reads what's listed here.
  }, [id, exerciseId]);

  if (!business) return null;
  const set = <K extends keyof ExerciseBody>(k: K, v: ExerciseBody[K]) => setBody((b) => ({ ...b, [k]: v }));
  const toggle = <T,>(all: T[], v: T, on: boolean) => (on ? [...all, v] : all.filter((x) => x !== v));

  async function run(work: () => Promise<string>, fallback: string) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ kind: "success", text: await work() });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error && !(err instanceof ApiError) && !(err instanceof TypeError) ? err.message : errorText(err, fallback) });
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    const video = body.videoUrl?.trim() || null;
    const noName = body.name.trim() ? undefined : "Enter the exercise's name.";
    const badVideo = video ? (videoLinkProblem(video) ?? undefined) : undefined;
    setNameError(noName);
    setVideoError(badVideo);
    if (noName || badVideo) return document.getElementById(noName ? "ex-name" : "ex-video")?.focus();
    void run(async () => {
      if (isNew) {
        const r = await fitness.add(business!.id, { ...body, videoUrl: video });
        navigate(`/workouts/exercises/${r.id}`, { replace: true });
        return "Added. You can add a photo below.";
      }
      await fitness.change(business!.id, exerciseId, { ...body, videoUrl: video });
      await load(true);
      return "Saved.";
    }, "That didn't save. Try again.");
  }

  const title = isNew ? "Add an exercise" : (current?.name ?? "Exercise");
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle>{title}</PageTitle>
      <p style={{ margin: 0 }}><Link to="/workouts">Back to workouts</Link></p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!list ? (
        !message && <p role="status">Loading…</p>
      ) : !isNew && !current ? (
        <Alert kind="error">This exercise isn't in the list any more.</Alert>
      ) : (
        <>
          <form className="stack" onSubmit={save} noValidate aria-label={title}>
            <Field id="ex-name" label="Name" maxLength={80} value={body.name} error={nameError} onChange={(e) => set("name", e.target.value)} />
            <Field label="Equipment (optional)" hint="Like Machine, Dumbbells or Mat." maxLength={80} value={body.equipment} onChange={(e) => set("equipment", e.target.value)} />
            <div className="field">
              <label htmlFor="ex-measure">What people write down for a set</label>
              <select id="ex-measure" value={body.measure} onChange={(e) => set("measure", e.target.value as Measure)}>
                {MEASURES.map((m) => (
                  <option key={m} value={m}>{MEASURE_LABELS[m]}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ex-how">How to do it</label>
              <span className="hint" id="ex-how-hint">One step on each line.</span>
              <textarea id="ex-how" rows={6} maxLength={2000} aria-describedby="ex-how-hint" value={body.howTo} onChange={(e) => set("howTo", e.target.value)} />
            </div>
            <Field id="ex-video" label="Video link (optional)" hint="Your own video on YouTube, or any other. It opens in a new tab." type="url" inputMode="url" maxLength={500} value={body.videoUrl ?? ""} error={videoError} onChange={(e) => set("videoUrl", e.target.value)} />
            <fieldset>
              <legend className="legend">Parts of the body it loads</legend>
              <span className="hint">When someone says a spot hurts, swaps that load it are left out.</span>
              <div className="choice-list compact-list">
                {LOAD_AREAS.map((a) => (
                  <label key={a} className="choice compact">
                    <input type="checkbox" checked={body.areas.includes(a)} onChange={(e) => set("areas", toggle(body.areas, a, e.target.checked))} />
                    <span>{LOAD_AREA_LABELS[a]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="legend">Swaps you approve ({body.swaps.length} of 10)</legend>
              <span className="hint">Offered when this one hurts. Check that each has its body parts filled in.</span>
              <div className="choice-list compact-list">
                {list.filter((x) => x.id !== exerciseId).map((x) => (
                  <label key={x.id} className="choice compact">
                    <input type="checkbox" checked={body.swaps.includes(x.id)} disabled={!body.swaps.includes(x.id) && body.swaps.length >= 10} onChange={(e) => set("swaps", toggle(body.swaps, x.id, e.target.checked))} />
                    <span>{x.name}{x.areas.length === 0 ? <span className="hint">No body parts chosen</span> : null}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <button className="btn btn-block" type="submit" disabled={busy}>{busy ? "Saving…" : isNew ? "Add exercise" : "Save"}</button>
          </form>
          {current && (
            <section className="card stack" aria-labelledby="photo-title">
              <h2 id="photo-title" style={{ margin: 0 }}>Photo</h2>
              {current.photoUrl && <img className="exercise-photo" src={current.photoUrl} alt={`How to use: ${current.name}`} />}
              <p className="hint" style={{ margin: 0 }}>Anyone who scans the code sees it, so leave members out of the picture.</p>
              <input
                ref={file}
                type="file"
                accept="image/*"
                className="visually-hidden"
                tabIndex={-1}
                aria-label="Choose a photo"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f)
                    void run(async () => {
                      await fitness.photo(business.id, current.id, (await preparePhoto(f)).image);
                      await load(false);
                      return "Photo saved.";
                    }, "The photo didn't save. Try again.");
                }}
              />
              <div className="row">
                <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => file.current?.click()}>{current.photoUrl ? "Change photo" : "Add a photo"}</button>
                {current.photoUrl && (
                  <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => void run(async () => { await fitness.photo(business.id, current.id, null); await load(false); return "Photo removed."; }, "That didn't work. Try again.")}>
                    Remove photo
                  </button>
                )}
              </div>
            </section>
          )}
          {current && videos && <ExerciseClip businessId={business.id} exercise={current} used={videos.used} reload={(quiet) => load(false, quiet)} />}
          {current && (
            <button
              className="btn btn-danger"
              style={{ justifySelf: "start" }}
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Remove ${current.name} from the list? Its QR code stops working. What people already logged stays.`)) return;
                void run(async () => { await fitness.remove(business.id, current.id); navigate("/workouts"); return "Removed."; }, "That didn't work. Try again.");
              }}
            >
              Remove from the list
            </button>
          )}
        </>
      )}
    </div>
  );
}
