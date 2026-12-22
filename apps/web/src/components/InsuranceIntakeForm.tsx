import { useState } from "react";
import { ACCIDENT_LABELS, EMPTY_INTAKE_POLICY, RELATIONSHIPS, type AccidentKind, type ClaimPerson, type InsuranceIntake, type IntakePolicy, type Relationship } from "@sas/core";
import { preparePhoto } from "../lib/designs";
import { ApiError } from "../lib/api";
import { Field } from "./Field";

export interface CardPhoto {
  policy: 0 | 1;
  side: "front" | "back";
  image: string;
}
export const RELATIONSHIP_WORDS: Record<Relationship, string> = { self: "Me", spouse: "My spouse", child: "My parent", other: "Someone else" };

type Err = (key: string) => string | undefined;
type Fid = (key: string) => string;

/** One person's details as the insurance has them. `at` is where they sit in the answers, for errors. */
function Person({ p, at, set, err, fid, own, hideDob, dobHint }: { p: ClaimPerson; at: string; set: (v: Partial<ClaimPerson>) => void; err: Err; fid: Fid; own?: boolean; hideDob?: boolean; dobHint?: string }) {
  const f = (k: keyof ClaimPerson) => ({ id: fid(`${at}.${k}`), error: err(`${at}.${k}`), value: p[k], autoComplete: "off" });
  const auto = (v: string) => (own ? v : "off");
  return (
    <>
      <Field {...f("firstName")} label="First name" autoComplete={auto("given-name")} maxLength={40} onChange={(e) => set({ firstName: e.target.value })} />
      <Field {...f("middle")} label="Middle initial (optional)" maxLength={20} onChange={(e) => set({ middle: e.target.value })} />
      <Field {...f("lastName")} label="Last name" autoComplete={auto("family-name")} maxLength={40} onChange={(e) => set({ lastName: e.target.value })} />
      {!hideDob && <Field {...f("dob")} label={own ? "Your date of birth" : "Their date of birth"} hint={dobHint} type="date" onChange={(e) => set({ dob: e.target.value })} />}
      <fieldset id={fid(`${at}.sex`)} tabIndex={-1} aria-describedby={err(`${at}.sex`) ? `${fid(`${at}.sex`)}-error` : undefined}>
        <legend className="legend">Sex on the insurance</legend>
        <p className="hint" style={{ margin: 0 }}>Insurance claims only have F and M. Choose what the insurance company has.</p>
        <div className="choice-list compact-list">
          {(["F", "M"] as const).map((x) => (
            <label key={x} className="choice compact">
              <input type="radio" name={fid(`${at}.sex`)} checked={p.sex === x} onChange={() => set({ sex: x })} />
              <span>{x}</span>
            </label>
          ))}
        </div>
        {err(`${at}.sex`) && <span id={`${fid(`${at}.sex`)}-error`} className="error-text">{err(`${at}.sex`)}</span>}
      </fieldset>
      <Field {...f("address")} label="Street address" autoComplete={auto("street-address")} maxLength={80} onChange={(e) => set({ address: e.target.value })} />
      <Field {...f("city")} label="City" autoComplete={auto("address-level2")} maxLength={40} onChange={(e) => set({ city: e.target.value })} />
      <Field {...f("state")} label="State (2 letters)" autoComplete={auto("address-level1")} maxLength={2} onChange={(e) => set({ state: e.target.value.toUpperCase() })} />
      <Field {...f("zip")} label="ZIP code" autoComplete={auto("postal-code")} inputMode="numeric" maxLength={10} onChange={(e) => set({ zip: e.target.value })} />
      <Field {...f("phone")} label="Phone (optional)" type="tel" autoComplete={auto("tel")} maxLength={30} onChange={(e) => set({ phone: e.target.value })} />
    </>
  );
}

/** A photo of one side of the card: taken with the phone's camera or chosen. */
function CardInput({ label, photo, onPhoto }: { label: string; photo?: string; onPhoto: (image: string | null) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="field">
      <label>
        {label}
        <input
          type="file"
          accept="image/*"
          disabled={busy}
          aria-invalid={error ? true : undefined}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setBusy(true);
            setError(null);
            try {
              onPhoto((await preparePhoto(file)).image);
            } catch (x) {
              onPhoto(null);
              setError(x instanceof Error ? x.message : "That photo couldn't be opened. Try another.");
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {error && <span className="error-text" role="alert">{error}</span>}
      {photo && <img src={photo} alt={`${label}, as it will be sent`} className="card-photo" />}
    </div>
  );
}

/** The insurance part of the client's form (owner, 2026-12-22). */
export function InsuranceIntakeForm({ v, set, cards, setCards, err, fid, business, permissionText, dobAsked, dobHint, onFile, onFill }: {
  v: InsuranceIntake;
  set: (v: InsuranceIntake) => void;
  cards: CardPhoto[];
  setCards: (c: CardPhoto[]) => void;
  err: Err;
  fid: Fid;
  business: string;
  permissionText: string;
  /** The health history above asks the date of birth already. */
  dobAsked: boolean;
  /** Said under their own date of birth. */
  dobHint?: string;
  /** Details are on file, to fill in once the date of birth matches. */
  onFile: boolean;
  onFill: (dob: string) => Promise<void>;
}) {
  const [filled, setFilled] = useState<"" | "busy" | "done">("");
  const [fillError, setFillError] = useState<string | null>(null);
  const [fillDob, setFillDob] = useState("");
  const setPolicy = (i: number, p: Partial<IntakePolicy>) => set({ ...v, policies: v.policies.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setCard = (policy: 0 | 1, side: "front" | "back", image: string | null) => setCards([...cards.filter((c) => c.policy !== policy || c.side !== side), ...(image ? [{ policy, side, image }] : [])]);
  const accident = v.accident.kind === "auto" || v.accident.kind === "work";

  async function fill() {
    setFillError(null);
    if (!fillDob) return setFillError("Enter your date of birth first.");
    setFilled("busy");
    try {
      await onFill(fillDob);
      setFilled("done");
    } catch (e) {
      setFilled("");
      setFillError(e instanceof ApiError ? e.message : "That didn't work. You can fill in the form yourself.");
    }
  }

  return (
    <>
      <h2>Insurance</h2>
      <fieldset className="card stack" id={fid("insurance.using")} tabIndex={-1} aria-describedby={err("insurance.using") ? "using-error" : undefined}>
        <legend className="legend">Do you want {business} to bill your insurance?</legend>
        <div className="choice-list compact-list">
          {([["Yes", true], ["No, I pay myself", false]] as const).map(([label, x]) => (
            <label key={label} className="choice compact">
              <input type="radio" name="using-insurance" checked={v.using === x} onChange={() => set({ ...v, using: x })} />
              <span>{label}</span>
            </label>
          ))}
        </div>
        {err("insurance.using") && <span id="using-error" className="error-text">{err("insurance.using")}</span>}
      </fieldset>

      {v.using && (
        <>
          {onFile && filled !== "done" && (
            <section className="card stack" aria-labelledby="fill-title">
              <h3 id="fill-title" style={{ margin: 0 }}>We have some of this already</h3>
              <p className="hint" style={{ margin: 0 }}>To keep it private, enter your date of birth first. Then check it, and change only what's different.</p>
              <Field id="fill-dob" label="Date of birth, to fill it in" type="date" autoComplete="bday" value={fillDob} onChange={(e) => setFillDob(e.target.value)} error={fillError ?? undefined} />
              <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} disabled={filled === "busy"} onClick={fill}>{filled === "busy" ? "Filling in…" : "Fill in what you have"}</button>
            </section>
          )}
          <p role="status" className={filled === "done" ? "alert alert-success" : "visually-hidden"} style={filled === "done" ? { margin: 0 } : undefined}>
            {filled === "done" ? "Filled in below. Check it, and change anything that's different." : ""}
          </p>
          <fieldset className="card stack">
            <legend className="legend">About you, as your insurance has it</legend>
            <Person own at="insurance.person" p={v.person} set={(p) => set({ ...v, person: { ...v.person, ...p } })} err={err} fid={fid} hideDob={dobAsked} dobHint={dobHint} />
          </fieldset>
          <fieldset className="card stack">
            <legend className="legend">Because of an accident?</legend>
            <fieldset id={fid("insurance.accident.kind")} tabIndex={-1} aria-describedby={err("insurance.accident.kind") ? "accident-error" : undefined}>
              <legend className="legend">Is this visit because of an accident?</legend>
              <div className="choice-list compact-list">
                {(Object.entries(ACCIDENT_LABELS) as Array<[Exclude<AccidentKind, "">, string]>).map(([k, label]) => (
                  <label key={k} className="choice compact">
                    <input type="radio" name="accident" checked={v.accident.kind === k} onChange={() => set({ ...v, accident: { ...v.accident, kind: k } })} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {err("insurance.accident.kind") && <span id="accident-error" className="error-text">{err("insurance.accident.kind")}</span>}
            </fieldset>
            {v.accident.kind && v.accident.kind !== "none" && (
              <Field id={fid("insurance.accident.date")} label="Date of the accident" type="date" value={v.accident.date} onChange={(e) => set({ ...v, accident: { ...v.accident, date: e.target.value } })} error={err("insurance.accident.date")} />
            )}
            {v.accident.kind === "auto" && (
              <Field id={fid("insurance.accident.state")} label="State where it happened (2 letters)" maxLength={2} autoComplete="off" value={v.accident.state} onChange={(e) => set({ ...v, accident: { ...v.accident, state: e.target.value.toUpperCase() } })} error={err("insurance.accident.state")} />
            )}
          </fieldset>
          {v.policies.map((p, i) => {
            const at = `insurance.policies.${i}`;
            const n = i as 0 | 1;
            return (
              <fieldset key={i} className="card stack">
                <legend className="legend">{i === 0 ? "Your insurance" : "Your second insurance"}</legend>
                <Field id={fid(`${at}.company`)} label="Insurance company" autoComplete="off" maxLength={80} value={p.company} onChange={(e) => setPolicy(i, { company: e.target.value })} error={err(`${at}.company`)} />
                <Field id={fid(`${at}.memberId`)} label="Member ID" hint="Just as on the card, letters too." autoComplete="off" autoCapitalize="characters" maxLength={40} value={p.memberId} onChange={(e) => setPolicy(i, { memberId: e.target.value })} error={err(`${at}.memberId`)} />
                <Field id={fid(`${at}.group`)} label="Group number (optional)" autoComplete="off" maxLength={40} value={p.group} onChange={(e) => setPolicy(i, { group: e.target.value })} />
                <Field id={fid(`${at}.planName`)} label="Plan name (optional)" autoComplete="off" maxLength={60} value={p.planName} onChange={(e) => setPolicy(i, { planName: e.target.value })} />
                {(accident || p.claimNumber) && <Field id={fid(`${at}.claimNumber`)} label="Claim number (if they gave you one)" autoComplete="off" maxLength={40} value={p.claimNumber} onChange={(e) => setPolicy(i, { claimNumber: e.target.value })} />}
                <fieldset>
                  <legend className="legend">Whose name is it in?</legend>
                  <div className="choice-list compact-list">
                    {RELATIONSHIPS.map((r) => (
                      <label key={r.id} className="choice compact">
                        <input type="radio" name={`relationship-${i}`} checked={p.relationship === r.id} onChange={() => setPolicy(i, { relationship: r.id })} />
                        <span>{RELATIONSHIP_WORDS[r.id]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {p.relationship !== "self" && (
                  <fieldset className="stack">
                    <legend className="legend">The person whose insurance it is</legend>
                    <Person at={`${at}.insured`} p={p.insured} set={(x) => setPolicy(i, { insured: { ...p.insured, ...x } })} err={err} fid={fid} />
                  </fieldset>
                )}
                <CardInput label="Photo of the front of the card (optional)" photo={cards.find((c) => c.policy === n && c.side === "front")?.image} onPhoto={(x) => setCard(n, "front", x)} />
                <CardInput label="Photo of the back of the card (optional)" photo={cards.find((c) => c.policy === n && c.side === "back")?.image} onPhoto={(x) => setCard(n, "back", x)} />
                {i === 1 && (
                  <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => { set({ ...v, policies: v.policies.slice(0, 1) }); setCards(cards.filter((c) => c.policy === 0)); }}>
                    Take off the second insurance
                  </button>
                )}
              </fieldset>
            );
          })}
          {v.policies.length === 1 && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => set({ ...v, policies: [...v.policies, EMPTY_INTAKE_POLICY] })}>
              I have a second insurance
            </button>
          )}
          <section className="card stack" aria-label="Permission to bill">
            <div className="consent-text">
              {permissionText.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
            </div>
            <div id={fid("insurance.permission.agreed")} tabIndex={-1}>
              <label className="choice">
                <input type="checkbox" checked={v.permission.agreed} onChange={(e) => set({ ...v, permission: { ...v.permission, agreed: e.target.checked } })} aria-describedby={err("insurance.permission.agreed") ? "permission-error" : undefined} />
                <span>I agree. Bill my insurance.</span>
              </label>
              {err("insurance.permission.agreed") && <span id="permission-error" className="error-text">{err("insurance.permission.agreed")}</span>}
            </div>
          </section>
        </>
      )}
    </>
  );
}
