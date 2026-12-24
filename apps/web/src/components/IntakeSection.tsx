import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { INTAKE_KINDS, INTAKE_LABELS, type IntakeKind } from "@sas/core";
import { ApiError } from "../lib/api";
import { dayIn, longDate, shortDate } from "../lib/dates";
import { useCurrentBusiness } from "../lib/business";
import { intake, intakeLink, type IntakeSummary } from "../lib/intake";
import { Alert } from "./Alert";

/** The forms this business uses. */
const offered = (s: IntakeSummary) => INTAKE_KINDS.filter((k) => (k === "insurance" ? s.insuranceOn : k === "training" || k === "training_consent" ? s.trainingOn : k === "beauty" ? s.beautyOn : s.healthForms));
/** Asked for the health history and consent: not where Intake forms is off, nor someone who comes only for training, beauty or lessons. */
const asksHealth = (s: IntakeSummary) => s.healthForms && s.healthAsked;
/** "Needed", "Out of date" or when it was signed. */
function Status({ date, due, ask }: { date: string | null; due: boolean; ask: string }) {
  if (!date) return <span className="badge badge-warn">Needed</span>;
  return due ? <><span className="badge badge-warn">Out of date</span> signed {longDate(date)}, {ask}</> : <>signed {longDate(date)}</>;
}

/** Intake forms on a client's page: status, things to check before treatment, and ways to fill them in. */
export function IntakeSection({ businessId, clientId, hasEmail, canTake }: { businessId: string; clientId: string; hasEmail: boolean; canTake: boolean }) {
  const { business } = useCurrentBusiness();
  const [summary, setSummary] = useState<IntakeSummary | null>(null);
  const [kinds, setKinds] = useState<IntakeKind[]>([]);
  /** Once someone ticks or unticks a form, loading again leaves their picks alone. */
  const picked = useRef(false);
  const [link, setLink] = useState<{ id: string; url: string; expiresAt: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    intake
      .summary(businessId, clientId)
      .then((s) => {
        setSummary(s);
        if (!picked.current) setKinds(s.needed.length ? s.needed : offered(s).filter((k) => (k === "training" || k === "training_consent" ? s.training : k === "beauty" ? s.beauty : asksHealth(s))));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load intake forms."));
  }, [businessId, clientId]);
  useEffect(() => {
    picked.current = false;
    load();
  }, [load]);

  async function run(mode: "link" | "in_person" | "email") {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const r = await intake.request(businessId, clientId, {
        kinds,
        mode: mode === "in_person" ? "in_person" : "link",
        ...(mode === "email" ? { emailTo: { base: window.location.origin } } : {}),
      });
      if (mode === "in_person") {
        // The client's form page, on this device. The token stays after "#".
        window.location.assign(intakeLink(r.token));
        return;
      }
      setLink({ id: r.id, url: intakeLink(r.token), expiresAt: r.expiresAt });
      setNotice(mode === "email" ? "Link emailed to the client." : "Link ready. Copy it and send it to the client.");
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setNotice("Link copied.");
    } catch {
      setNotice("Select the link and copy it.");
    }
  }

  async function stop(id: string) {
    await intake.cancel(businessId, id).catch(() => {});
    if (link?.id === id) setLink(null);
    setNotice("Link stopped. It no longer works.");
    load();
  }

  if (!summary) return error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading intake forms…</p>;
  const hh = summary.healthHistory;
  // Nothing to do with forms here: no training services, Intake forms off, and nothing signed or sent.
  if (!offered(summary).length && !summary.forms.length && !summary.openLinks.length) return null;

  return (
    <section className="stack" aria-labelledby="intake-title" id="intake">
      <h2 id="intake-title">Intake forms</h2>
      <ul className="intake-status">
        {summary.training && (
          <li>
            <strong>{INTAKE_LABELS.training}: </strong>
            <Status date={summary.training.date} due={summary.training.due} ask="ask for an update" />
          </li>
        )}
        {summary.trainingConsent && (
          <li>
            <strong>{INTAKE_LABELS.training_consent}: </strong>
            <Status date={summary.trainingConsent.date} due={false} ask="" />
          </li>
        )}
        {summary.beauty && (
          <li>
            <strong>{INTAKE_LABELS.beauty}: </strong>
            <Status date={summary.beauty.date} due={summary.beauty.due} ask="ask for an update" />
          </li>
        )}
        {/* Someone who comes only for personal training isn't asked for these; signed ones still show. */}
        {(hh || asksHealth(summary)) && (
          <li>
            <strong>Health history: </strong>
            <Status date={hh?.date ?? null} due={!!hh?.due && asksHealth(summary)} ask="ask for an update" />
          </li>
        )}
        {(summary.consent || asksHealth(summary)) && (
          <li>
            <strong>Consent: </strong>
            <Status date={summary.consent?.date ?? null} due={false} ask="" />
          </li>
        )}
        {summary.insurance && (summary.insurance.date || asksHealth(summary)) && (
          <li>
            <strong>Insurance: </strong>
            <Status date={summary.insurance.date} due={summary.insurance.due && asksHealth(summary)} ask="ask if anything changed" />
          </li>
        )}
      </ul>
      {summary.cautions.length > 0 && (
        <div className="alert alert-caution">
          <strong>Check before {summary.trainingOnly ? "training" : "treatment"}:</strong>
          <ul>
            {summary.cautions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <span className="row" style={{ gap: "1rem" }}>
            {hh && <Link to={`/intake-forms/${hh.id}`}>Read the health history</Link>}
            {summary.beauty?.id && <Link to={`/intake-forms/${summary.beauty.id}`}>Read the beauty form</Link>}
            {summary.training?.id && <Link to={`/intake-forms/${summary.training.id}`}>Read the personal training form</Link>}
          </span>
        </div>
      )}

      {canTake && (
        <div className="card stack">
          <fieldset>
            <legend className="legend">Forms to fill in</legend>
            <div className="choice-list compact-list">
              {offered(summary).map((k) => (
                <label key={k} className="choice compact">
                  <input type="checkbox" checked={kinds.includes(k)} onChange={(e) => { picked.current = true; setKinds(e.target.checked ? INTAKE_KINDS.filter((x) => x === k || kinds.includes(x)) : kinds.filter((x) => x !== k)); }} />
                  <span>{INTAKE_LABELS[k]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="row">
            <button className="btn" disabled={busy || !kinds.length} onClick={() => run("in_person")}>
              Fill in now on this device
            </button>
            <button className="btn btn-secondary" disabled={busy || !kinds.length} onClick={() => run("link")}>
              Get a link
            </button>
            {hasEmail && (
              <button className="btn btn-secondary" disabled={busy || !kinds.length} onClick={() => run("email")}>
                Email the link
              </button>
            )}
          </div>
          <p className="hint" style={{ margin: 0 }}>
            "Fill in now" opens the forms on this device for the client; hand it back after they sign.
          </p>
          {link && (
            <div className="stack">
              <label htmlFor="intake-link">Link for the client (works once, until {shortDate(dayIn(link.expiresAt, business?.timezone))})</label>
              <input id="intake-link" readOnly value={link.url} onFocus={(e) => e.target.select()} />
              <button className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={copy}>
                Copy link
              </button>
            </div>
          )}
        </div>
      )}
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}

      {summary.openLinks.length > 0 && (
        <div className="stack">
          <h3>Links not used yet</h3>
          <ul className="visit-list">
            {summary.openLinks.map((l) => (
              <li key={l.id} className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  {new Intl.ListFormat("en-US").format(l.kinds.map((k) => INTAKE_LABELS[k]))}, works until {shortDate(dayIn(l.expiresAt, business?.timezone))}
                </span>
                {canTake && (
                  <button className="btn btn-secondary" onClick={() => stop(l.id)}>
                    Stop this link
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {summary.forms.length > 0 && (
        <div className="stack">
          <h3>Signed forms</h3>
          <ul className="visit-list">
            {summary.forms.map((f) => (
              <li key={f.id}>
                {summary.limited ? (
                  <div className="card more-link">
                    <strong>
                      {INTAKE_LABELS[f.kind]} · {longDate(f.date)}
                    </strong>
                    <span className="hint">Signed. The answers are only for the client's providers.</span>
                  </div>
                ) : (
                  <Link className="card more-link" to={`/intake-forms/${f.id}`}>
                    <strong>
                      {INTAKE_LABELS[f.kind]} · {longDate(f.date)}
                    </strong>
                    <span className="hint">
                      Signed by {f.signedBy}, {f.mode === "in_person" ? "at the front desk" : "by link"}
                    </span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** A short reminder for the therapist or trainer (on a SOAP note or visit form): conditions to check, or forms still needed. */
export function IntakeReminder({ businessId, clientId }: { businessId: string; clientId: string }) {
  const [summary, setSummary] = useState<IntakeSummary | null>(null);
  useEffect(() => {
    intake.summary(businessId, clientId).then(setSummary).catch(() => setSummary(null));
  }, [businessId, clientId]);
  if (!summary || (!summary.cautions.length && !summary.needed.length)) return null;
  return (
    <div className="alert alert-caution no-print">
      {summary.cautions.length > 0 && (
        <>
          <strong>Check before {summary.trainingOnly ? "training" : "treatment"}:</strong> {summary.cautions.join(", ")}.{" "}
        </>
      )}
      {summary.needed.length > 0 && <>Intake forms needed: {new Intl.ListFormat("en-US").format(summary.needed.map((k) => INTAKE_LABELS[k].toLowerCase()))}. </>}
      <Link to={`/clients/${clientId}#intake`}>Intake forms</Link>
    </div>
  );
}
