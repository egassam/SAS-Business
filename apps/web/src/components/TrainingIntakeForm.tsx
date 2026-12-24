import { ACTIVITY_LEVELS, SCREENING, TRAINING_EXPERIENCE, TRAINING_GOALS, TRAINING_MARK_KINDS, screeningFlags, type TrainingIntake } from "@sas/core";
import { BodyMap } from "./BodyMap";
import { Field } from "./Field";
import { TextArea } from "./TextArea";

/** One question with its choices as radio buttons. */
export function Pick({ id, legend, name, options, value, onPick, error }: { id: string; legend: string; name: string; options: ReadonlyArray<{ id: string; label: string }>; value: string; onPick: (v: string) => void; error?: string }) {
  return (
    <fieldset id={id} tabIndex={-1} aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="legend">{legend}</legend>
      <div className="choice-list compact-list">
        {options.map((o) => (
          <label key={o.id} className="choice compact">
            <input type="radio" name={name} checked={value === o.id} onChange={() => onPick(o.id)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {error && <span id={`${id}-error`} className="error-text">{error}</span>}
    </fieldset>
  );
}

/**
 * The personal training form a client fills in (owner, 2026-12-23): goals and experience, a health screening, and injuries on a
 * body map. `aboutAsked`: the health history above already asked for the date of birth, emergency contact and medicines.
 */
export function TrainingIntakeForm({
  v, set, today, err, fid, aboutAsked, dobHint,
}: {
  v: TrainingIntake;
  set: (part: Partial<TrainingIntake>) => void;
  today: string;
  err: (key: string) => string | undefined;
  fid: (key: string) => string;
  aboutAsked: boolean;
  dobHint?: string;
}) {
  const id = (k: string) => fid(`training.${k}`);
  const e = (k: string) => err(`training.${k}`);
  return (
    <>
      <h2>Personal training</h2>
      {!aboutAsked && (
        <fieldset className="card stack">
          <legend className="legend">About you</legend>
          <Field id={id("dateOfBirth")} label="Date of birth" hint={dobHint} type="date" max={today} value={v.dateOfBirth} onChange={(x) => set({ dateOfBirth: x.target.value })} error={e("dateOfBirth")} autoComplete="bday" />
          <Field id={id("emergencyName")} label="Emergency contact's name" value={v.emergencyName} onChange={(x) => set({ emergencyName: x.target.value })} error={e("emergencyName")} />
          <Field id={id("emergencyPhone")} label="Emergency contact's phone" type="tel" value={v.emergencyPhone} onChange={(x) => set({ emergencyPhone: x.target.value })} error={e("emergencyPhone")} />
        </fieldset>
      )}

      <fieldset className="card stack">
        <legend className="legend">Your goals</legend>
        <fieldset id={id("goals")} tabIndex={-1} aria-describedby={e("goals") ? `${id("goals")}-error` : undefined}>
          <legend className="legend">What do you want from training?</legend>
          <p className="hint" style={{ margin: 0 }}>Check all that apply.</p>
          <div className="choice-list compact-list">
            {TRAINING_GOALS.map((g) => (
              <label key={g.id} className="choice compact">
                <input type="checkbox" checked={v.goals.includes(g.id)} onChange={(x) => set({ goals: x.target.checked ? [...v.goals, g.id] : v.goals.filter((y) => y !== g.id) })} />
                <span>{g.label}</span>
              </label>
            ))}
          </div>
          {e("goals") && <span id={`${id("goals")}-error`} className="error-text">{e("goals")}</span>}
        </fieldset>
        <TextArea id={id("goalDetails")} label={v.goals.includes("other") ? "Tell us more" : "Tell us more (optional)"} hint="For example the sport, the event or how much weight." rows={2} value={v.goalDetails} onChange={(x) => set({ goalDetails: x.target.value })} error={e("goalDetails")} />
        <Field id={id("targetDate")} label="A date you're working toward (optional)" type="date" min={today} value={v.targetDate} onChange={(x) => set({ targetDate: x.target.value })} error={e("targetDate")} />
        <Pick id={id("experience")} name="training-experience" legend="How much training have you done before?" options={TRAINING_EXPERIENCE} value={v.experience} onPick={(experience) => set({ experience })} error={e("experience")} />
        <TextArea id={id("pastTraining")} label="What have you done? (optional)" hint="For example weights, running, classes or a trainer." rows={2} value={v.pastTraining} onChange={(x) => set({ pastTraining: x.target.value })} error={e("pastTraining")} />
        <Pick id={id("activity")} name="training-activity" legend="How active are you now?" options={ACTIVITY_LEVELS} value={v.activity} onPick={(activity) => set({ activity })} error={e("activity")} />
      </fieldset>

      <fieldset className="card stack">
        <legend className="legend">Your health</legend>
        <p className="hint" style={{ margin: 0 }}>A yes doesn't stop you from training. It helps your trainer plan it safely.</p>
        {SCREENING.map((q) => (
          <Pick
            key={q.id} id={id(`screening.${q.id}`)} name={`screening-${q.id}`} legend={q.question} options={[{ id: "yes", label: "Yes" }, { id: "no", label: "No" }]}
            value={v.screening[q.id] === undefined ? "" : v.screening[q.id] ? "yes" : "no"} onPick={(x) => set({ screening: { ...v.screening, [q.id]: x === "yes" } })}
            error={e(`screening.${q.id}`) && "Answer yes or no."}
          />
        ))}
        {(screeningFlags(v).length > 0 || v.screeningDetails) && (
          <TextArea id={id("screeningDetails")} label="Tell us a little about each yes" rows={3} value={v.screeningDetails} onChange={(x) => set({ screeningDetails: x.target.value })} error={e("screeningDetails")} />
        )}
        {!aboutAsked && <TextArea id={id("medications")} label="Medicines you take (optional)" rows={2} value={v.medications} onChange={(x) => set({ medications: x.target.value })} error={e("medications")} />}
      </fieldset>

      <fieldset className="card stack">
        <legend className="legend">Injuries and surgeries</legend>
        <TextArea id={id("injuries")} label="Past injuries or surgeries (optional)" hint="What and about when." rows={2} value={v.injuries} onChange={(x) => set({ injuries: x.target.value })} error={e("injuries")} />
        <fieldset id={id("painMarks")} tabIndex={-1} className="stack" style={{ gap: "0.5rem" }}>
          <legend className="legend">Show us where (optional)</legend>
          <p className="hint" style={{ margin: 0 }}>
            Choose pain now, a past injury, a surgery or numbness, then tap the drawing. Or pick an area from the list.
          </p>
          <BodyMap marks={v.painMarks} onChange={(x) => set({ painMarks: x.marks })} forClient only={TRAINING_MARK_KINDS} listTitle="What you marked" />
          {e("painMarks") && <p className="error-text">{e("painMarks")}</p>}
        </fieldset>
        <TextArea id={id("other")} label="Anything else your trainer should know? (optional)" rows={2} value={v.other} onChange={(x) => set({ other: x.target.value })} error={e("other")} />
      </fieldset>
    </>
  );
}
