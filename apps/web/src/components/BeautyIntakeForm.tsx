import { BEAUTY_ALLERGIES, BEAUTY_CONDITIONS, BEAUTY_MEDICINES, type BeautyIntake, type BeautyItem } from "@sas/core";
import { Field } from "./Field";
import { TextArea } from "./TextArea";
import { Pick } from "./TrainingIntakeForm";

const YES_NO = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
const said = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");

/** The form for lashes, brows, waxing and tanning (owner, 2026-12-24): allergies, skin, medicines that affect skin, and patch tests. */
export function BeautyIntakeForm({ v, set, today, err, fid }: { v: BeautyIntake; set: (part: Partial<BeautyIntake>) => void; today: string; err: (key: string) => string | undefined; fid: (key: string) => string }) {
  const id = (k: string) => fid(`beauty.${k}`);
  const e = (k: string) => err(`beauty.${k}`);
  const list = (key: "allergies" | "conditions" | "medicines", details: "allergyDetails" | "conditionDetails" | "medicineDetails", legend: string, items: readonly BeautyItem[]) => (
    <fieldset className="card stack" id={id(key)} tabIndex={-1}>
      <legend className="legend">{legend}</legend>
      <p className="hint" style={{ margin: 0 }}>Check all that apply. Leave them all blank if none do.</p>
      <div className="choice-list">
        {items.map((x) => (
          <label key={x.id} className="choice compact">
            <input type="checkbox" checked={v[key].includes(x.id)} onChange={(ev) => set({ [key]: ev.target.checked ? [...v[key], x.id] : v[key].filter((y) => y !== x.id) })} />
            <span>{x.label}</span>
          </label>
        ))}
      </div>
      <TextArea id={id(details)} label={v[key].includes("other") ? "Please describe" : "Anything to add about these? (optional)"} rows={2} value={v[details]} onChange={(ev) => set({ [details]: ev.target.value })} error={e(details)} />
    </fieldset>
  );
  return (
    <>
      <h2>Beauty form</h2>
      {list("allergies", "allergyDetails", "Are you allergic to any of these?", BEAUTY_ALLERGIES)}
      {list("conditions", "conditionDetails", "Do any of these apply to you?", BEAUTY_CONDITIONS)}
      {list("medicines", "medicineDetails", "Do you use any of these?", BEAUTY_MEDICINES)}
      <fieldset className="card stack">
        <legend className="legend">Reactions and patch tests</legend>
        <Pick id={id("reactedBefore")} name="beauty-reacted" legend="Have you ever had a bad reaction to a beauty service?" options={YES_NO} value={said(v.reactedBefore)} onPick={(x) => set({ reactedBefore: x === "yes" })} error={e("reactedBefore")} />
        {v.reactedBefore && <TextArea id={id("reactionDetails")} label="What happened?" rows={2} value={v.reactionDetails} onChange={(ev) => set({ reactionDetails: ev.target.value })} error={e("reactionDetails")} />}
        <Pick id={id("patchTest")} name="beauty-patch" legend="Have you had a patch test, here or somewhere else?" options={YES_NO} value={said(v.patchTest)} onPick={(x) => set({ patchTest: x === "yes" })} error={e("patchTest")} />
        <p className="hint" style={{ margin: 0 }}>A patch test is a small dab of glue or tint on your skin, a day or two before, to see if you react.</p>
        {v.patchTest && (
          <>
            <Field id={id("patchTestDate")} label="Date of your last patch test" hint="Your best guess is fine." type="date" max={today} value={v.patchTestDate} onChange={(ev) => set({ patchTestDate: ev.target.value })} error={e("patchTestDate")} />
            <Pick id={id("patchTestReacted")} name="beauty-patch-reacted" legend="Did your skin react to it?" options={YES_NO} value={said(v.patchTestReacted)} onPick={(x) => set({ patchTestReacted: x === "yes" })} error={e("patchTestReacted")} />
          </>
        )}
        <TextArea id={id("other")} label="Anything else we should know? (optional)" rows={2} value={v.other} onChange={(ev) => set({ other: ev.target.value })} error={e("other")} />
      </fieldset>
    </>
  );
}
