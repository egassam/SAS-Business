import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CONDITIONS,
  EMPTY_HEALTH_HISTORY,
  EMPTY_BEAUTY_INTAKE, beautyIntakeProblems, type BeautyIntake,
  EMPTY_INSURANCE_INTAKE,
  EMPTY_TRAINING_INTAKE,
  trainingIntakeProblems,
  type TrainingIntake,
  insuranceIntakeProblems,
  type InsuranceIntake,
  INTAKE_LABELS,
  PRESSURE_CHOICES,
  PRESSURE_LABELS,
  consentProblems,
  customAnswerProblems,
  healthHistoryProblems,
  type CustomAnswer,
  signatureProblems,
  type HealthHistory,
  type Signature, ReachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BodyMap } from "../components/BodyMap";
import { BrandTheme } from "../components/BrandTheme";
import { InsuranceIntakeForm, type CardPhoto } from "../components/InsuranceIntakeForm";
import { CustomQuestions } from "../components/CustomQuestions";
import { BeautyIntakeForm } from "../components/BeautyIntakeForm";
import { TrainingIntakeForm } from "../components/TrainingIntakeForm";
import { SignaturePad } from "../components/SignaturePad";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { PortalReturn } from "../components/PortalReturn";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { intake, type IntakePageInfo } from "../lib/intake";

/** Only when the birthday email is on and this client would get it (owner, 2026-12-22). */
const BIRTHDAY_NOTE = "We may email you on your birthday. You can unsubscribe anytime.";

/** Field ids for error links ("healthHistory.dateOfBirth" -> "f-healthHistory-dateOfBirth"). */
const fid = (key: string) => `f-${key.replace(/\./g, "-")}`;
const prefix = (p: string, o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${p}.${k}`, v]));

/**
 * The page a client fills in: health history and/or consent, signed by typing
 * their name. No sign-in: the private link's token (after "#") is the key. Works
 * at the front desk on the business's device, too.
 */
export function IntakePage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<IntakePageInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hh, setHh] = useState<HealthHistory>(EMPTY_HEALTH_HISTORY);
  const [tr, setTr] = useState<TrainingIntake>(EMPTY_TRAINING_INTAKE);
  const [beauty, setBeauty] = useState<BeautyIntake>(EMPTY_BEAUTY_INTAKE);
  const [agreedBeauty, setAgreedBeauty] = useState(false);
  const [ins, setIns] = useState<InsuranceIntake>(EMPTY_INSURANCE_INTAKE);
  const [cards, setCards] = useState<CardPhoto[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [agreedTraining, setAgreedTraining] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [sharePractice, setSharePractice] = useState(false);
  const [sig, setSig] = useState<Signature>({ name: "", signer: "client", relationship: "", method: "typed" });
  const [answers, setAnswers] = useState<Record<string, CustomAnswer>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [sendError, setSendError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ inPerson: boolean } | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = "Your forms";
    if (!token) {
      setLoadError("This link is not complete. Please open the whole link from your email, or ask the business for a new one.");
      return;
    }
    intake
      .open(token)
      .then((r) => {
        setInfo(r);
        document.title = `Forms for ${r.business}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This link is not available."));
  }, [token]);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  const set = <K extends keyof HealthHistory>(k: K, v: HealthHistory[K]) => setHh((h) => ({ ...h, [k]: v }));
  const err = (key: string) => problems[key];

  // The date of birth is asked once: the health history's is used for the insurance part.
  const both = !!info?.kinds.includes("health_history");
  const forBeauty = !!info?.kinds.includes("beauty");
  const forTraining = !!info?.kinds.includes("training");
  const dobAsked = both || forTraining;
  const insured: InsuranceIntake = dobAsked ? { ...ins, person: { ...ins.person, dob: both ? hh.dateOfBirth : tr.dateOfBirth } } : ins;
  // So are the emergency contact and medicines, for someone who fills in both forms.
  const trained: TrainingIntake = both ? { ...tr, dateOfBirth: hh.dateOfBirth, emergencyName: hh.emergencyName, emergencyPhone: hh.emergencyPhone, medications: hh.medications } : tr;

  const consents = [
    { kind: "consent" as const, key: "consent" as const, title: "Consent to treatment", text: info?.consentText ?? "", agreed, set: setAgreed },
    { kind: "training_consent" as const, key: "trainingConsent" as const, title: "Personal training consent", text: info?.trainingConsentText ?? "", agreed: agreedTraining, set: setAgreedTraining },
    { kind: "beauty" as const, key: "beautyConsent" as const, title: "Beauty services consent", text: info?.beautyConsentText ?? "", agreed: agreedBeauty, set: setAgreedBeauty },
  ].filter((c) => info?.kinds.includes(c.kind));

  function check(): Record<string, string> {
    if (!info) return {};
    return {
      ...(info.kinds.includes("health_history") ? prefix("healthHistory", healthHistoryProblems(hh, info.today)) : {}),
      ...(info.kinds.includes("health_history") ? prefix("healthHistory.custom", customAnswerProblems(info.questions ?? [], answers)) : {}),
      ...(forTraining ? Object.fromEntries(Object.entries(prefix("training", trainingIntakeProblems(trained, info.today))).filter(([k]) => !both || !["training.dateOfBirth", "training.emergencyName", "training.emergencyPhone", "training.medications"].includes(k))) : {}),
      ...(forBeauty ? prefix("beauty", beautyIntakeProblems(beauty, info.today)) : {}),
      ...(info.kinds.includes("insurance") ? Object.fromEntries(Object.entries(prefix("insurance", insuranceIntakeProblems(insured, info.today))).filter(([k]) => !dobAsked || k !== "insurance.person.dob")) : {}),
      ...Object.assign({}, ...consents.map((c) => (Object.keys(consentProblems({ text: c.text, agreed: c.agreed, privacyNoticeReceived: privacy })).length ? { [`${c.key}.agreed`]: consents.length > 1 ? `Check the box to agree to the ${c.title.toLowerCase()}.` : "Check the box to agree before signing." } : {}))),
      ...(consents.length && info.privacyNotice && !privacy ? { "consent.privacyNoticeReceived": "Check the box to confirm you received the Notice of Privacy Practices." } : {}),
      ...prefix("signature", signatureProblems(sig)),
    };
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!info) return;
    setSendError(null);
    const found = check();
    setProblems(found);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setBusy(true);
    try {
      const r = await intake.submit({
        token,
        ...(info.kinds.includes("health_history") ? { healthHistory: hh } : {}),
        ...(forTraining ? { training: trained } : {}),
        ...(forBeauty ? { beauty } : {}),
        ...(info.kinds.includes("insurance") ? { insurance: { using: insured.using, person: insured.person, policies: insured.policies, accident: insured.accident, permissionAgreed: insured.permission.agreed, cards } } : {}),
        ...Object.fromEntries(consents.map((c) => [c.key, { agreed: c.agreed, privacyNoticeReceived: privacy, ...(info.askSharing ? { shareWithPractice: sharePractice } : {}) }])),
        signature: sig.method === "drawn" ? sig : { name: sig.name, signer: sig.signer, relationship: sig.relationship },
        ...(info.kinds.includes("health_history") && info.questions?.length ? { customAnswers: answers } : {}),
      });
      setDone({ inPerson: r.inPerson });
      // The link is used up; take it out of the address bar and history.
      history.replaceState(null, "", window.location.pathname);
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code === "form_problems") {
        setProblems((e2.data.problems as Record<string, string>) ?? {});
        requestAnimationFrame(() => summaryRef.current?.focus());
      } else setSendError(e2 instanceof ApiError ? e2.message : "Your forms could not be sent. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError)
    return (
      <main className="booking stack" id="main">
        <h1>Your forms</h1>
        <Alert kind="error">{loadError}</Alert>
        <PortalReturn />
        <PoweredBy />
      </main>
    );
  if (!info)
    return (
      <main className="booking" id="main">
        <p role="status">Loading your forms…</p>
      </main>
    );

  const problemList = Object.entries(problems);
  const names = info.kinds.map((k) => INTAKE_LABELS[k]);
  const forms = names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names.join(" and ");

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoDataUrl && <img src={info.logoDataUrl} alt="" className="business-logo" />}
        <div>
          <p className="muted" style={{ margin: 0 }}>{info.business}</p>
          <h1 style={{ margin: 0 }}>Your forms</h1>
        </div>
      </header>

      {done ? (
        <section className="card stack" aria-labelledby="done-title">
          <h2 id="done-title" ref={doneRef} tabIndex={-1}>
            Thank you, your forms are sent
          </h2>
          <p>{done.inPerson ? "Please hand the device back to the front desk." : `${info.business} has your forms. You can close this page.`}</p>
        </section>
      ) : (
        <form className="stack" onSubmit={send} noValidate>
          <p>
            Please fill in your {forms.toLowerCase()}. It takes about 5 minutes. Your answers are private and go only to {info.business}.
          </p>

          {problemList.length > 0 && (
            <div className="alert alert-error error-summary" role="alert" tabIndex={-1} ref={summaryRef} aria-labelledby="problems-title">
              <h2 id="problems-title">Please check {problemList.length === 1 ? "this answer" : `these ${problemList.length} answers`}</h2>
              <ul>
                {problemList.map(([k, v]) => (
                  <li key={k}>
                    <a href={`#${fid(k)}`}>{v}</a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {info.kinds.includes("health_history") && (
            <>
              <h2>Health history</h2>
              <fieldset className="card stack">
                <legend className="legend">About you</legend>
                <Field id={fid("healthHistory.dateOfBirth")} label="Date of birth" hint={info.birthdayEmail ? BIRTHDAY_NOTE : undefined} type="date" max={info.today} value={hh.dateOfBirth} onChange={(e) => set("dateOfBirth", e.target.value)} error={err("healthHistory.dateOfBirth")} autoComplete="bday" />
                <Field id={fid("healthHistory.emergencyName")} label="Emergency contact's name" value={hh.emergencyName} onChange={(e) => set("emergencyName", e.target.value)} error={err("healthHistory.emergencyName")} />
                <Field id={fid("healthHistory.emergencyPhone")} label="Emergency contact's phone" type="tel" value={hh.emergencyPhone} onChange={(e) => set("emergencyPhone", e.target.value)} error={err("healthHistory.emergencyPhone")} />
              </fieldset>

              <fieldset className="card stack">
                <legend className="legend">Your visit</legend>
                <TextArea id={fid("healthHistory.reason")} label="What brings you in? (optional)" hint="For example relaxation, back pain or a sports injury." rows={2} value={hh.reason} onChange={(e) => set("reason", e.target.value)} error={err("healthHistory.reason")} />
                <TextArea id={fid("healthHistory.painAreas")} label="Areas of pain or tension (optional)" rows={2} value={hh.painAreas} onChange={(e) => set("painAreas", e.target.value)} error={err("healthHistory.painAreas")} />
                <fieldset id={fid("healthHistory.painMarks")} tabIndex={-1} className="stack" style={{ gap: "0.5rem" }}>
                  <legend className="legend">Show us where (optional)</legend>
                  <p className="hint" style={{ margin: 0 }}>
                    Choose pain, tension or numbness, then tap the drawing. Or pick an area from the list.
                  </p>
                  <BodyMap marks={hh.painMarks ?? []} onChange={(v) => set("painMarks", v.marks)} forClient />
                  {err("healthHistory.painMarks") && <p className="error-text">{err("healthHistory.painMarks")}</p>}
                </fieldset>
                <fieldset id={fid("healthHistory.pressure")} tabIndex={-1}>
                  <legend className="legend">Pressure you prefer</legend>
                  <div className="choice-list compact-list">
                    {PRESSURE_CHOICES.map((p) => (
                      <label key={p} className="choice compact">
                        <input type="radio" name="pressure" checked={hh.pressure === p} onChange={() => set("pressure", p)} />
                        <span>{PRESSURE_LABELS[p]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset id={fid("healthHistory.hadMassageBefore")} tabIndex={-1} aria-describedby={err("healthHistory.hadMassageBefore") ? "before-error" : undefined}>
                  <legend className="legend">Have you had a professional massage before?</legend>
                  <div className="choice-list compact-list">
                    {([["yes", true], ["no", false]] as const).map(([label, v]) => (
                      <label key={label} className="choice compact">
                        <input type="radio" name="before" checked={hh.hadMassageBefore === v} onChange={() => set("hadMassageBefore", v)} />
                        <span>{label === "yes" ? "Yes" : "No"}</span>
                      </label>
                    ))}
                  </div>
                  {err("healthHistory.hadMassageBefore") && (
                    <span id="before-error" className="error-text">
                      {err("healthHistory.hadMassageBefore")}
                    </span>
                  )}
                </fieldset>
              </fieldset>

              <fieldset className="card stack" id={fid("healthHistory.conditions")} tabIndex={-1}>
                <legend className="legend">Do you have, or have you had, any of these?</legend>
                <p className="hint" style={{ margin: 0 }}>Check all that apply. Leave them all blank if none do.</p>
                <div className="choice-list">
                  {CONDITIONS.map((c) => (
                    <label key={c.id} className="choice compact">
                      <input
                        type="checkbox"
                        checked={hh.conditions.includes(c.id)}
                        onChange={(e) => set("conditions", e.target.checked ? [...hh.conditions, c.id] : hh.conditions.filter((x) => x !== c.id))}
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
                <TextArea
                  id={fid("healthHistory.conditionDetails")}
                  label={hh.conditions.includes("other") ? "Please describe" : "Anything to add about these? (optional)"}
                  rows={2}
                  value={hh.conditionDetails}
                  onChange={(e) => set("conditionDetails", e.target.value)}
                  error={err("healthHistory.conditionDetails")}
                />
              </fieldset>

              <fieldset className="card stack">
                <legend className="legend">Medicines and care</legend>
                <TextArea id={fid("healthHistory.medications")} label="Medicines you take (optional)" rows={2} value={hh.medications} onChange={(e) => set("medications", e.target.value)} error={err("healthHistory.medications")} />
                <TextArea id={fid("healthHistory.allergies")} label="Allergies (optional)" hint="Including to oils, lotions, nuts or latex." rows={2} value={hh.allergies} onChange={(e) => set("allergies", e.target.value)} error={err("healthHistory.allergies")} />
                <TextArea id={fid("healthHistory.physicianCare")} label="Are you under a doctor's care for anything? (optional)" rows={2} value={hh.physicianCare} onChange={(e) => set("physicianCare", e.target.value)} error={err("healthHistory.physicianCare")} />
                <TextArea id={fid("healthHistory.other")} label="Anything else we should know? (optional)" rows={2} value={hh.other} onChange={(e) => set("other", e.target.value)} error={err("healthHistory.other")} />
              </fieldset>

              {(info.questions ?? []).length > 0 && (
                <fieldset className="card stack">
                  <legend className="legend">A few more questions from {info.business}</legend>
                  <CustomQuestions
                    questions={info.questions}
                    answers={answers}
                    onChange={(id, a) => setAnswers((x) => ({ ...x, [id]: a }))}
                    errors={Object.fromEntries(Object.entries(problems).filter(([k]) => k.startsWith("healthHistory.custom.")).map(([k, v]) => [k.slice("healthHistory.custom.".length), v]))}
                    fid={(id) => fid(`healthHistory.custom.${id}`)}
                  />
                </fieldset>
              )}
            </>
          )}

          {forTraining && <TrainingIntakeForm v={tr} set={(part) => setTr((x) => ({ ...x, ...part }))} today={info.today} err={err} fid={fid} aboutAsked={both} dobHint={info.birthdayEmail ? BIRTHDAY_NOTE : undefined} />}

          {forBeauty && <BeautyIntakeForm v={beauty} set={(part) => setBeauty((x) => ({ ...x, ...part }))} today={info.today} err={err} fid={fid} />}

          {info.kinds.includes("insurance") && (
            <InsuranceIntakeForm
              v={ins}
              set={setIns}
              cards={cards}
              setCards={setCards}
              err={err}
              fid={fid}
              business={info.business}
              permissionText={info.insuranceText ?? ""}
              dobAsked={dobAsked}
              dobHint={info.birthdayEmail ? BIRTHDAY_NOTE : undefined}
              onFile={info.insuranceOnFile}
              onFill={async (dob) => {
                const r = await intake.prefill(token, dob);
                setIns((x) => ({ ...x, person: r.person, policies: r.policies.length ? r.policies : x.policies }));
                if (both && !hh.dateOfBirth) set("dateOfBirth", dob);
                if (!both && forTraining) setTr((x) => ({ ...x, dateOfBirth: x.dateOfBirth || dob }));
              }}
            />
          )}

          {consents.map((c) => (
            <Fragment key={c.kind}>
              <h2>{c.title}</h2>
              <section className="card stack" aria-label={`${c.title} wording`}>
                <div className="consent-text">
                  {c.text.split(/\n{2,}/).map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </div>
                <div id={fid(`${c.key}.agreed`)} tabIndex={-1}>
                  <label className="choice">
                    <input type="checkbox" checked={c.agreed} onChange={(e) => c.set(e.target.checked)} aria-describedby={err(`${c.key}.agreed`) ? `${c.key}-agree-error` : undefined} />
                    <span>I have read and agree to the {consents.length > 1 ? c.title.toLowerCase() : "above"}.</span>
                  </label>
                  {err(`${c.key}.agreed`) && (
                    <span id={`${c.key}-agree-error`} className="error-text">
                      {err(`${c.key}.agreed`)}
                    </span>
                  )}
                </div>
              </section>
            </Fragment>
          ))}
          {/* Asked once, whichever consents are signed. */}
          {consents.length > 0 && (info.askSharing || info.privacyNotice) && (
            <section className="card stack" aria-label="Your privacy">
              {info.askSharing && (
                <label className="choice">
                  <input type="checkbox" checked={sharePractice} onChange={(e) => setSharePractice(e.target.checked)} />
                  <span>
                    <strong>Optional:</strong> I'm OK with all the providers at {info.business} seeing my information (forms, notes and visits), so they can work
                    together on my care.
                    <span className="hint">Leave this unchecked to keep it with my own provider only. I can change my mind at any time.</span>
                  </span>
                </label>
              )}
              {info.privacyNotice && (
                <div id={fid("consent.privacyNoticeReceived")} tabIndex={-1}>
                  <label className="choice">
                    <input type="checkbox" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} aria-describedby={err("consent.privacyNoticeReceived") ? "privacy-error" : undefined} />
                    <span>I received {info.business}'s Notice of Privacy Practices.</span>
                  </label>
                  {err("consent.privacyNoticeReceived") && (
                    <span id="privacy-error" className="error-text">
                      {err("consent.privacyNoticeReceived")}
                    </span>
                  )}
                </div>
              )}
            </section>
          )}

          <fieldset className="card stack">
            <legend className="legend">Sign</legend>
            <fieldset>
              <legend className="legend">Who is signing?</legend>
              <div className="choice-list compact-list">
                <label className="choice compact">
                  <input type="radio" name="signer" checked={sig.signer === "client"} onChange={() => setSig({ ...sig, signer: "client" })} />
                  <span>I am the client</span>
                </label>
                <label className="choice compact">
                  <input type="radio" name="signer" checked={sig.signer === "guardian"} onChange={() => setSig({ ...sig, signer: "guardian" })} />
                  <span>A parent or guardian, for the client</span>
                </label>
              </div>
            </fieldset>
            <fieldset>
              <legend className="legend">How do you want to sign?</legend>
              <div className="choice-list compact-list">
                <label className="choice compact">
                  <input type="radio" name="sign-method" checked={sig.method !== "drawn"} onChange={() => setSig({ ...sig, method: "typed" })} />
                  <span>Type my name</span>
                </label>
                <label className="choice compact">
                  <input type="radio" name="sign-method" checked={sig.method === "drawn"} onChange={() => setSig({ ...sig, method: "drawn" })} />
                  <span>Draw my signature</span>
                </label>
              </div>
            </fieldset>
            {sig.method === "drawn" && (
              <div className="stack" style={{ gap: "0.5rem" }}>
                <p id="draw-hint" className="hint" style={{ margin: 0 }}>
                  Draw with your finger, a stylus or the mouse in the box below.
                </p>
                <SignaturePad id={fid("signature.drawing")} value={sig.drawing ?? ""} onChange={(d) => setSig((x) => ({ ...x, drawing: d }))} error={err("signature.drawing")} describedBy="draw-hint" />
              </div>
            )}
            <Field
              id={fid("signature.name")}
              label="Your full name"
              hint={sig.method === "drawn" ? "Under your signature, so we know who signed." : "Typing your name here is your signature."}
              value={sig.name}
              onChange={(e) => setSig({ ...sig, name: e.target.value })}
              error={err("signature.name")}
              autoComplete="name"
            />
            {sig.signer === "guardian" && (
              <Field id={fid("signature.relationship")} label="Your relationship to the client" hint="For example parent or legal guardian." value={sig.relationship} onChange={(e) => setSig({ ...sig, relationship: e.target.value })} error={err("signature.relationship")} />
            )}
            <p style={{ margin: 0 }}>Date: {longDate(info.today)}</p>
            {sendError && <Alert kind="error">{sendError}</Alert>}
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Sign and send"}
            </button>
          </fieldset>
          {info.phone && <p className="hint">Questions? {ReachBy(info.phoneVia, info.phone)} ({info.business}).</p>}
        </form>
      )}
      <PortalReturn />
      <PoweredBy />
    </main>
  );
}
