import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { MODULE_KIND, SUBSCRIPTION_PRICES, US_STATES, formatCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { rememberBusiness } from "../lib/business";
import { MODULES, MODULE_ICONS, TEMPLATES, getTemplate, type ModuleId } from "../lib/meta";
import { useSession } from "../lib/session";

const STEPS = ["Your business", "Business type", "Tools"];

/** First-run wizard: name, business type, then which modules to start with. */
export function Setup() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [state, setState] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [modules, setModules] = useState<ModuleId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importNext, setImportNext] = useState(false);

  function next(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (step === 0 && !name.trim()) return setError("Enter your business name.");
    if (step === 1) {
      const t = getTemplate(templateId);
      if (!t) return setError("Choose the type that fits best. You can pick “Other business”.");
      setModules(t.defaultModules);
    }
    if (step < 2) return setStep(step + 1);
    void finish();
  }

  async function finish() {
    setBusy(true);
    try {
      const res = await api<{ id: string; healthcare: boolean }>("/api/businesses", { body: { name, templateId, modules, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, state: state || null } });
      rememberBusiness(res.id);
      // Navigate first: refreshing swaps this wizard out for the full app.
      navigate(res.healthcare ? `/account/two-step?setup=1${importNext ? "&next=import" : ""}` : importNext ? "/import" : "/");
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const template = getTemplate(templateId);

  return (
    <div className="narrow" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Three quick steps. You can change any of this later.">Set up your business</PageTitle>
      <p className="hint">
        Free for {SUBSCRIPTION_PRICES.trialDays} days. Then {formatCents(SUBSCRIPTION_PRICES.soloCents)} a month working alone, or {formatCents(SUBSCRIPTION_PRICES.teamCents)} a month for a team of up to{" "}
        {SUBSCRIPTION_PRICES.teamUsers}, with everything included. Cancel any time. <Link to="/fees">Every price and fee</Link>. <Link to="/terms">Subscription terms</Link>
      </p>
      <ol className="steps" aria-label="Setup progress">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? "step" : undefined}>
            {i + 1}. {s}
            {i < step && <span className="visually-hidden"> (done)</span>}
          </li>
        ))}
      </ol>
      <form className="card stack" onSubmit={next} noValidate>
        {error && <Alert kind="error">{error}</Alert>}

        {step === 0 && (
          <>
            <Field label="Business name" autoComplete="organization" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            <div className="field">
              <label htmlFor="setup-state">State</label>
              <span id="setup-state-hint" className="hint">
                Where your business is. Gift certificates follow its rules. You can choose it later under Branding.
              </span>
              <select id="setup-state" aria-describedby="setup-state-hint" value={state} onChange={(e) => setState(e.target.value)}>
                <option value="">Choose later</option>
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {step === 1 && (
          <fieldset>
            <legend className="legend">What kind of business is {name}?</legend>
            <div className="choice-list">
              {TEMPLATES.map((t) => (
                <label key={t.id} className="choice">
                  <input type="radio" name="template" value={t.id} checked={templateId === t.id} onChange={() => setTemplateId(t.id)} />
                  <span>
                    <strong>{t.name}</strong>
                    <span className="hint">{t.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {step === 2 && (
          <fieldset>
            <legend className="legend">Which tools do you want to start with?</legend>
            <p className="hint">
              We picked the usual ones for this type: {template?.name}. Turn any on or off. The parts for one kind of business, like memberships or intake forms, are sorted for you too: see More, Modules later.
            </p>
            <div className="choice-list">
              {Object.values(MODULES).filter((m) => MODULE_KIND[m.id] === "every" || template?.defaultModules.includes(m.id)).map((m) => (
                <label key={m.id} className="choice">
                  <input
                    type="checkbox"
                    checked={modules.includes(m.id)}
                    onChange={(e) => setModules(e.target.checked ? [...modules, m.id] : modules.filter((x) => x !== m.id))}
                  />
                  <span>
                    <strong>
                      <span aria-hidden="true">{MODULE_ICONS[m.id]} </span>
                      {m.name}
                    </strong>
                    <span className="hint">{m.summary}</span>
                  </span>
                </label>
              ))}
            </div>
            <label className="choice" style={{ marginTop: "1rem" }}>
              <input type="checkbox" checked={importNext} onChange={(e) => setImportNext(e.target.checked)} />
              <span>
                <strong>Bring my information over from another program next</strong>
                <span className="hint">Clients, appointments, services, gift certificates and more, from QuickBooks, Square, Vagaro, Mindbody, a spreadsheet or others. You can also do this later from More, Import.</span>
              </span>
            </label>
            {template?.healthcare && (
              <div style={{ marginTop: "1rem" }}>
                <Alert kind="info">
                  Because this business handles health information, the next step turns on two-step sign-in to protect it.
                </Alert>
              </div>
            )}
          </fieldset>
        )}

        <div className="row">
          {step > 0 && (
            <button type="button" className="btn btn-secondary" onClick={() => { setError(null); setStep(step - 1); }}>
              Back
            </button>
          )}
          <button type="submit" className="btn" disabled={busy}>
            {step < 2 ? "Continue" : busy ? "Saving…" : "Finish setup"}
          </button>
        </div>
      </form>
    </div>
  );
}
