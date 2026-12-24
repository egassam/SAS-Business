import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { BEAUTY_ALLERGIES, BEAUTY_CONDITIONS, BEAUTY_MEDICINES, beautyFlags, type BeautyIntake, CONDITIONS, INTAKE_LABELS, PRESSURE_LABELS, customAnswerText, ACTIVITY_LEVELS, SCREENING, TRAINING_EXPERIENCE, goalLabels, type TrainingIntake, type Consent, type HealthHistory, type InsuranceIntake } from "@sas/core";
import { InsuranceAnswers } from "../components/InsuranceCheck";
import { Alert } from "../components/Alert";
import { BodyMapView } from "../components/BodyMap";
import { PageTitle } from "../components/PageTitle";
import { SignatureImage } from "../components/SignaturePad";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { intake, type IntakeFormDetail, type InsuranceCard } from "../lib/intake";

const shown = (v: string) => v.trim() || "None given";

/** One signed intake form, read-only and printable. */
export function IntakeFormView() {
  const { formId } = useParams();
  const { business } = useCurrentBusiness();
  const [form, setForm] = useState<IntakeFormDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (business && formId) intake.form(business.id, formId).then(setForm).catch((e) => setError(e instanceof ApiError ? e.message : "Could not load this form."));
  }, [business, formId]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!form) return <p role="status">Loading…</p>;
  const signedWhen = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(new Date(form.signedAt));

  return (
    <div className="stack intake-view">
      <PageTitle sub={`${form.clientName} · signed ${longDate(form.date)}`}>{INTAKE_LABELS[form.kind]}</PageTitle>
      <div className="row no-print">
        <Link className="btn btn-secondary" to={`/clients/${form.clientId}`}>
          Client page
        </Link>
        <button className="btn btn-secondary" onClick={() => window.print()}>
          Print
        </button>
      </div>
      {form.kind === "health_history" ? (
        <HealthHistoryView h={form.content as HealthHistory} />
      ) : form.kind === "training" ? (
        <TrainingView t={form.content as TrainingIntake} />
      ) : form.kind === "beauty" ? (
        <BeautyView f={form.content as BeautyIntake} />
      ) : form.kind === "consent" || form.kind === "training_consent" ? (
        <ConsentView c={form.content as Consent} />
      ) : (
        <InsuranceView v={form.content as InsuranceIntake} businessId={business!.id} cards={form.cards} />
      )}
      <section className="card stack" aria-labelledby="sig-title">
        <h2 id="sig-title">Signature</h2>
        {form.signature.method === "drawn" && form.signature.drawing && <SignatureImage drawing={form.signature.drawing} name={form.signature.name} />}
        <dl className="answers">
          <dt>Signed by</dt>
          <dd>
            {form.signature.name}
            {form.signature.signer === "guardian" ? ` (${form.signature.relationship || "parent or guardian"}, for ${form.clientName})` : ""}
          </dd>
          <dt>Signed</dt>
          <dd>
            {signedWhen}, {form.mode === "in_person" ? "at the front desk" : "by private link"}
          </dd>
          <dt>How</dt>
          <dd>{form.signature.method === "drawn" ? "Drawn signature, with the name typed" : "Typed name"}</dd>
        </dl>
        <p className="hint" style={{ margin: 0 }}>
          Signed forms cannot be changed. Ask the client for a new form if something changes.
        </p>
      </section>
    </div>
  );
}

function BeautyView({ f }: { f: BeautyIntake }) {
  const flags = beautyFlags(f);
  const list = (items: typeof BEAUTY_ALLERGIES, ids: string[], details: string) => {
    const names = items.filter((x) => ids.includes(x.id)).map((x) => x.label.replace(" (please describe below)", ""));
    return [names.length ? names.join("; ") : "None checked", details].filter(Boolean).join(". ");
  };
  return (
    <>
      <section className="card stack" aria-labelledby="flags-title">
        <h2 id="flags-title">Check before the service</h2>
        {flags.length === 0 ? (
          <p style={{ margin: 0 }}>Nothing to check.</p>
        ) : (
          <ul className="condition-list">
            {flags.map((x) => (
              <li key={x} className="is-caution">{x}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="card stack" aria-labelledby="answers-title">
        <h2 id="answers-title">Answers</h2>
        <dl className="answers">
          <dt>Allergies</dt>
          <dd>{list(BEAUTY_ALLERGIES, f.allergies, f.allergyDetails)}</dd>
          <dt>Skin and health</dt>
          <dd>{list(BEAUTY_CONDITIONS, f.conditions, f.conditionDetails)}</dd>
          <dt>Medicines and products that affect skin</dt>
          <dd>{list(BEAUTY_MEDICINES, f.medicines, f.medicineDetails)}</dd>
          <dt>Bad reaction to a beauty service before</dt>
          <dd>{f.reactedBefore ? `Yes. ${f.reactionDetails}` : "No"}</dd>
          <dt>Patch test</dt>
          <dd>{f.patchTest ? `${longDate(f.patchTestDate)}, ${f.patchTestReacted ? "they reacted" : "no reaction"}` : "None"}</dd>
          <dt>Anything else</dt>
          <dd>{shown(f.other)}</dd>
        </dl>
      </section>
      {f.consent && <ConsentView c={f.consent} />}
    </>
  );
}

function HealthHistoryView({ h }: { h: HealthHistory }) {
  const checked = CONDITIONS.filter((c) => h.conditions.includes(c.id));
  return (
    <>
      <section className="card stack" aria-labelledby="cond-title">
        <h2 id="cond-title">Conditions</h2>
        {checked.length === 0 ? (
          <p style={{ margin: 0 }}>None checked.</p>
        ) : (
          <ul className="condition-list">
            {checked.map((c) => (
              <li key={c.id} className={c.caution ? "is-caution" : undefined}>
                {c.label}
                {c.caution && <strong> (check before treatment)</strong>}
              </li>
            ))}
          </ul>
        )}
        {h.conditionDetails && (
          <p style={{ margin: 0 }}>
            <strong>Details: </strong>
            {h.conditionDetails}
          </p>
        )}
      </section>
      <section className="card stack" aria-labelledby="answers-title">
        <h2 id="answers-title">Answers</h2>
        <dl className="answers">
          <dt>Date of birth</dt>
          <dd>{h.dateOfBirth ? longDate(h.dateOfBirth) : "None given"}</dd>
          <dt>Emergency contact</dt>
          <dd>
            {h.emergencyName}, {h.emergencyPhone}
          </dd>
          <dt>What brings them in</dt>
          <dd>{shown(h.reason)}</dd>
          <dt>Areas of pain or tension</dt>
          <dd>
            {shown(h.painAreas)}
            {h.painMarks?.length ? <BodyMapView marks={h.painMarks} small /> : null}
          </dd>
          <dt>Pressure</dt>
          <dd>{PRESSURE_LABELS[h.pressure]}</dd>
          <dt>Professional massage before</dt>
          <dd>{h.hadMassageBefore ? "Yes" : "No"}</dd>
          <dt>Medicines</dt>
          <dd>{shown(h.medications)}</dd>
          <dt>Allergies</dt>
          <dd>{shown(h.allergies)}</dd>
          <dt>Under a doctor's care</dt>
          <dd>{shown(h.physicianCare)}</dd>
          <dt>Anything else</dt>
          <dd>{shown(h.other)}</dd>
        </dl>
      </section>
      {h.custom && h.custom.length > 0 && (
        <section className="card stack" aria-labelledby="custom-title">
          <h2 id="custom-title">Extra questions</h2>
          <dl className="answers">
            {h.custom.map((c, i) => (
              <div key={i} style={{ display: "contents" }}>
                <dt>{c.question}</dt>
                <dd>{customAnswerText(c)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

/** The personal training form (owner, 2026-12-23): the health screening first, like the conditions on the health history. */
function TrainingView({ t }: { t: TrainingIntake }) {
  const yes = SCREENING.filter((q) => t.screening[q.id]);
  return (
    <>
      <section className="card stack" aria-labelledby="screen-title">
        <h2 id="screen-title">Health screening</h2>
        {yes.length === 0 ? (
          <p style={{ margin: 0 }}>Answered no to every question.</p>
        ) : (
          <ul className="condition-list">
            {yes.map((q) => (
              <li key={q.id} className="is-caution">
                {q.flag}
                <strong> (check before training)</strong>
              </li>
            ))}
          </ul>
        )}
        {t.screeningDetails && (
          <p style={{ margin: 0 }}>
            <strong>Details: </strong>
            {t.screeningDetails}
          </p>
        )}
      </section>
      <section className="card stack" aria-labelledby="answers-title">
        <h2 id="answers-title">Answers</h2>
        <dl className="answers">
          <dt>Goals</dt>
          <dd>
            {goalLabels(t).join(", ")}
            {t.goalDetails ? `. ${t.goalDetails}` : ""}
          </dd>
          <dt>Target date</dt>
          <dd>{t.targetDate ? longDate(t.targetDate) : "None given"}</dd>
          <dt>Training before</dt>
          <dd>
            {TRAINING_EXPERIENCE.find((x) => x.id === t.experience)?.label}
            {t.pastTraining ? `. ${t.pastTraining}` : ""}
          </dd>
          <dt>Active now</dt>
          <dd>{ACTIVITY_LEVELS.find((x) => x.id === t.activity)?.label}</dd>
          <dt>Injuries and surgeries</dt>
          <dd>
            {shown(t.injuries)}
            {t.painMarks.length ? <BodyMapView marks={t.painMarks} small /> : null}
          </dd>
          <dt>Medicines</dt>
          <dd>{shown(t.medications)}</dd>
          <dt>Date of birth</dt>
          <dd>{longDate(t.dateOfBirth)}</dd>
          <dt>Emergency contact</dt>
          <dd>
            {t.emergencyName}, {t.emergencyPhone}
          </dd>
          <dt>Anything else</dt>
          <dd>{shown(t.other)}</dd>
        </dl>
      </section>
    </>
  );
}

function InsuranceView({ v, businessId, cards }: { v: InsuranceIntake; businessId: string; cards: InsuranceCard[] }) {
  return (
    <>
      <section className="card stack" aria-labelledby="ins-title">
        <h2 id="ins-title">Answers</h2>
        <InsuranceAnswers v={v} />
        {cards.length > 0 && (
          <ul className="card-photos">
            {cards.map((c) => (
              <li key={c.id}>
                <img src={intake.cardUrl(businessId, c.id)} alt={`${c.side === "front" ? "Front" : "Back"} of the ${c.policy === 0 ? "" : "second "}insurance card`} className="card-photo" />
              </li>
            ))}
          </ul>
        )}
      </section>
      {v.using && (
        <section className="card stack" aria-labelledby="ins-permission">
          <h2 id="ins-permission">Permission agreed to</h2>
          <div className="consent-text">
            {v.permission.text.split(/\n{2,}/).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function ConsentView({ c }: { c: Consent }) {
  return (
    <section className="card stack" aria-labelledby="consent-title">
      <h2 id="consent-title">Wording agreed to</h2>
      <div className="consent-text">
        {c.text.split(/\n{2,}/).map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>
      <ul>
        <li>{c.agreed ? "Agreed to the above." : "Did not agree."}</li>
        {c.privacyNoticeReceived && <li>Confirmed receiving the Notice of Privacy Practices.</li>}
      </ul>
    </section>
  );
}
