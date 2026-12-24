import { useEffect, useState, type FormEvent } from "react";
import { CUSTOM_QUESTION_KINDS, CUSTOM_QUESTION_LABELS, MAX_CUSTOM_QUESTIONS, customQuestionsProblem, cleanCustomQuestions, type CustomQuestion, type CustomQuestionKind } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { intake, type IntakeSettings } from "../lib/intake";

/** The owner's intake form settings: consent wording, privacy notice, how long links work. */
export function IntakeSettingsPage() {
  const { business } = useCurrentBusiness();
  const [loaded, setLoaded] = useState<IntakeSettings | null>(null);
  const [text, setText] = useState("");
  const [training, setTraining] = useState("");
  const [privacy, setPrivacy] = useState(false);
  const [insurance, setInsurance] = useState("");
  const [days, setDays] = useState("7");
  const [inEmails, setInEmails] = useState(true);
  const [questions, setQuestions] = useState<Array<CustomQuestion & { optionsText: string }>>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Loads once per business; a late answer from an earlier load is dropped, so typing is kept.
  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return;
    let current = true;
    intake
      .settings(businessId)
      .then((s) => {
        if (!current) return;
        setLoaded(s);
        setText(s.consentText);
        setInsurance(s.insuranceText ?? "");
        setTraining(s.trainingConsentText ?? "");
        setPrivacy(s.privacyNotice);
        setDays(String(s.linkDays));
        setInEmails(s.linkInEmails);
        setQuestions((s.questions ?? []).map((q) => ({ ...q, optionsText: q.options.join("\n") })));
      })
      .catch((e) => current && setError(e instanceof ApiError ? e.message : "Could not load the settings."));
    return () => {
      current = false;
    };
  }, [businessId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!business) return;
    setNotice(null);
    setError(null);
    const qs = cleanCustomQuestions(questions.map((q) => ({ id: q.id, kind: q.kind, label: q.label, options: q.optionsText.split("\n"), required: q.required })));
    const problem = customQuestionsProblem(qs);
    if (problem) return setError(problem);
    try {
      await intake.saveSettings(business.id, { consentText: text, privacyNotice: privacy, linkDays: Number(days), linkInEmails: inEmails, questions: qs, ...(loaded?.insuranceText != null ? { insuranceText: insurance } : {}), ...(loaded?.trainingConsentText != null ? { trainingConsentText: training } : {}) });
      setNotice("Saved. Forms signed from now on use this wording; forms already signed keep theirs.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }

  if (!loaded) return error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading…</p>;
  return (
    <form className="stack" onSubmit={save}>
      <PageTitle sub="The health history and consent clients fill in before their first visit.">Intake forms</PageTitle>
      <section className="card stack">
        <TextArea
          label="Consent wording"
          hint="Clients read this and agree before signing. Leave a blank line between paragraphs. Have it checked against your state's rules."
          rows={12}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setText(loaded.defaultConsentText)}>
          Use the built-in wording
        </button>
        <label className="choice">
          <input type="checkbox" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
          <span>
            <strong>Ask clients to confirm they received your Notice of Privacy Practices</strong>
            <span className="hint">For practices covered by HIPAA: give clients your notice, and keep their acknowledgment.</span>
          </span>
        </label>
        <label className="choice">
          <input type="checkbox" checked={inEmails} onChange={(e) => setInEmails(e.target.checked)} />
          <span>
            <strong>Put the forms link in booking confirmations and reminders</strong>
            <span className="hint">Only when the client still needs forms for that visit. Each email gets a new link that works once.</span>
          </span>
        </label>
        {inEmails &&
          (loaded.linkAddress ? (
            <p className="hint" style={{ margin: 0 }}>
              Links in emails use {loaded.linkAddress}.
            </p>
          ) : (
            <Alert kind="info">
              Emails go out without the link until No SAS Business has an address clients can open.
            </Alert>
          ))}
        <Field label="Links work for (days)" type="number" min={1} max={60} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} style={{ maxWidth: "8rem" }} />
      </section>
      {loaded.trainingConsentText !== null && (
        <section className="card stack" aria-labelledby="training-title">
          <h2 id="training-title" style={{ margin: 0 }}>Personal training</h2>
          <TextArea
            label="Personal training consent wording"
            hint="Clients who come for personal training read this and agree before signing. Someone who also comes for other services signs both. Leave a blank line between paragraphs. Have a lawyer check it."
            rows={12}
            value={training}
            onChange={(e) => setTraining(e.target.value)}
          />
          <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setTraining(loaded.defaultTrainingConsentText)}>
            Use the built-in training wording
          </button>
        </section>
      )}
      {loaded.insuranceText !== null && (
        <section className="card stack" aria-labelledby="insurance-title">
          <h2 id="insurance-title" style={{ margin: 0 }}>Insurance</h2>
          <TextArea
            label="Permission to bill insurance"
            hint="Clients agree to this on the Insurance part of the form, and claims then show their signature on file. Leave a blank line between paragraphs. Have a lawyer check it."
            rows={10}
            value={insurance}
            onChange={(e) => setInsurance(e.target.value)}
          />
          <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setInsurance(loaded.defaultInsuranceText)}>
            Use the built-in insurance wording
          </button>
        </section>
      )}
      <section className="card stack" aria-labelledby="questions-title">
        <h2 id="questions-title" style={{ margin: 0 }}>Your own questions</h2>
        <p className="hint" style={{ margin: 0 }}>
          Added at the end of the health history. Each signed form keeps the question as it was worded when the client answered it.
        </p>
        {questions.map((q, i) => {
          const n = i + 1;
          const update = (patch: Partial<CustomQuestion & { optionsText: string }>) => setQuestions(questions.map((x, j) => (j === i ? { ...x, ...patch } : x)));
          const swap = (to: number) => {
            const next = [...questions];
            [next[i], next[to]] = [next[to]!, next[i]!];
            setQuestions(next);
          };
          return (
            <fieldset key={q.id} className="card stack">
              <legend className="legend">Question {n}</legend>
              <Field label={`Question ${n} wording`} value={q.label} maxLength={300} onChange={(e) => update({ label: e.target.value })} />
              <div className="field">
                <label htmlFor={`kind-${q.id}`}>Kind of answer for question {n}</label>
                <select id={`kind-${q.id}`} value={q.kind} onChange={(e) => update({ kind: e.target.value as CustomQuestionKind })}>
                  {CUSTOM_QUESTION_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {CUSTOM_QUESTION_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              {(q.kind === "one" || q.kind === "many") && (
                <TextArea label={`Choices for question ${n}`} hint="One per line, 2 to 12." rows={4} value={q.optionsText} onChange={(e) => update({ optionsText: e.target.value })} />
              )}
              <label className="choice compact">
                <input type="checkbox" checked={q.required} onChange={(e) => update({ required: e.target.checked })} />
                <span>Clients must answer question {n}</span>
              </label>
              <div className="row">
                {i > 0 && (
                  <button type="button" className="btn btn-secondary" onClick={() => swap(i - 1)}>
                    Move question {n} up
                  </button>
                )}
                {i < questions.length - 1 && (
                  <button type="button" className="btn btn-secondary" onClick={() => swap(i + 1)}>
                    Move question {n} down
                  </button>
                )}
                <button type="button" className="btn btn-secondary" onClick={() => setQuestions(questions.filter((_, j) => j !== i))}>
                  Remove question {n}
                </button>
              </div>
            </fieldset>
          );
        })}
        {questions.length < MAX_CUSTOM_QUESTIONS && (
          <button
            type="button"
            className="btn btn-secondary"
            style={{ justifySelf: "start" }}
            onClick={() => setQuestions([...questions, { id: newId(), kind: "yes_no", label: "", options: [], optionsText: "", required: false }])}
          >
            Add a question
          </button>
        )}
      </section>
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>
        Save
      </button>
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
    </form>
  );
}

/** A short random id for a new question (lowercase letters and digits). */
function newId(): string {
  const a = new Uint8Array(8);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
}
