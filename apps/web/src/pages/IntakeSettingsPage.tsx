import { useEffect, useState, type FormEvent } from "react";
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
  const [privacy, setPrivacy] = useState(false);
  const [days, setDays] = useState("7");
  const [inEmails, setInEmails] = useState(true);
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
        setPrivacy(s.privacyNotice);
        setDays(String(s.linkDays));
        setInEmails(s.linkInEmails);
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
    try {
      await intake.saveSettings(business.id, { consentText: text, privacyNotice: privacy, linkDays: Number(days), linkInEmails: inEmails });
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
              Links in emails use {loaded.linkAddress}. This is the address you last used No SAS Business from on your Wi-Fi; if your computer's address changes, open No SAS Business from the new one.
            </p>
          ) : (
            <Alert kind="info">
              Emails go out without the link until No SAS Business knows an address clients can open: open No SAS Business once from the address Phone mode shows (not localhost).
            </Alert>
          ))}
        <Field label="Links work for (days)" type="number" min={1} max={60} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} style={{ maxWidth: "8rem" }} />
        <button className="btn" type="submit" style={{ justifySelf: "start" }}>
          Save
        </button>
      </section>
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
    </form>
  );
}
