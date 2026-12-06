import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ReauthFields, reauthReady } from "../components/ReauthFields";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { EMERGENCY_HOURS, EMERGENCY_REASONS, emergency, mayUseEmergency, type EmergencyReason, type FoundClient } from "../lib/emergency";
import { useSession } from "../lib/session";

/**
 * Emergency access (break-glass): a provider opens the record of a client who isn't theirs,
 * for a few hours, when care can't wait. Reached from More, or from a "Busy" visit on the
 * schedule (?visit=<appointment id>). Owners and admins are emailed and review each use.
 */
export function EmergencyAccess() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const visit = params.get("visit");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<FoundClient[] | null>(null);
  const [alreadyYours, setAlreadyYours] = useState(false);
  const [client, setClient] = useState<FoundClient | null>(null);
  const [reason, setReason] = useState<EmergencyReason | null>(null);
  const [note, setNote] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formHeading = useRef<HTMLHeadingElement>(null);
  const needsCode = !!me?.user.mfaEnabled;

  // From a Busy visit: that visit's client.
  useEffect(() => {
    if (!business || !visit) return;
    emergency
      .find(business.id, { appointmentId: visit })
      .then((r) => {
        setAlreadyYours(r.alreadyYours);
        setFound(r.clients);
        if (r.clients.length === 1) setClient(r.clients[0]!);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't find that visit's client."));
  }, [business, visit]);

  useEffect(() => {
    if (client) formHeading.current?.focus();
  }, [client]);

  if (!business) return <p role="status">Loading…</p>;
  if (!mayUseEmergency(business.role, business.permissions)) {
    return (
      <div className="stack">
        <PageTitle>Emergency access</PageTitle>
        <Alert kind="info">Emergency access is for providers. Ask the client's provider or the owner for help.</Alert>
      </div>
    );
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setClient(null);
    if (query.trim().length < 3) {
      setError("Type at least 3 letters of the client's name.");
      return;
    }
    try {
      const r = await emergency.find(business!.id, { query: query.trim() });
      setFound(r.clients);
      setAlreadyYours(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't search. Please try again.");
    }
  }

  async function open(e: FormEvent) {
    e.preventDefault();
    if (!client || !reason) return;
    setBusy(true);
    setError(null);
    try {
      await emergency.start(business!.id, { clientId: client.id, reason, note: note.trim(), confirm: true, password, ...(needsCode ? { code } : {}) });
      navigate(`/clients/${client.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't open the record. Please try again.");
      setBusy(false);
    }
  }

  const ready = !!reason && (reason !== "other" || note.trim().length > 0) && understood && reauthReady(needsCode, password, code);

  return (
    <div className="stack">
      <PageTitle sub={`Open a client who isn't yours for up to ${EMERGENCY_HOURS} hours, when their care can't wait.`}>Emergency access</PageTitle>
      <Alert kind="info">
        Use this only when a client needs care and their own provider can't help: for example, you're covering for them today. The owner is told, everything you open is recorded, and
        each use is reviewed.
      </Alert>

      {!visit && (
        <section className="card stack" aria-labelledby="ea-find-title">
          <h2 id="ea-find-title">Find the client</h2>
          <form className="stack" onSubmit={search} noValidate>
            <Field label="Client's name" hint="At least 3 letters. Your own clients are on the Clients screen." value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
            <div>
              <button className="btn btn-secondary" type="submit">
                Search
              </button>
            </div>
          </form>
        </section>
      )}

      {alreadyYours && (
        <Alert kind="info">
          This visit's client is already yours. Open them from <Link to="/clients">Clients</Link>.
        </Alert>
      )}

      {found && !alreadyYours && (
        <section className="card stack" aria-labelledby="ea-results-title">
          <h2 id="ea-results-title">{visit ? "This visit's client" : "Clients found"}</h2>
          <p role="status" className="muted" style={{ margin: 0 }}>
            {found.length === 0 ? "No other provider's client has that name." : `${found.length} found.`}
          </p>
          {found.length > 0 && (
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Choose the client</legend>
              {found.map((c) => (
                <label key={c.id} className="choice">
                  <input type="radio" name="ea-client" checked={client?.id === c.id} onChange={() => setClient(c)} />
                  <span>
                    <strong>{c.name}</strong>
                    {c.providers.length > 0 && <span className="hint">Provider: {c.providers.join(", ")}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </section>
      )}

      {client && (
        <section className="card stack" aria-labelledby="ea-open-title">
          <h2 id="ea-open-title" ref={formHeading} tabIndex={-1}>
            Open {client.name}'s record
          </h2>
          <form className="stack" onSubmit={open} noValidate>
            <fieldset className="stack" style={{ gap: "0.5rem" }}>
              <legend className="legend">Why do you need it?</legend>
              {EMERGENCY_REASONS.map((r) => (
                <label key={r.id} className="choice">
                  <input type="radio" name="ea-reason" checked={reason === r.id} onChange={() => setReason(r.id)} />
                  <span>{r.label}</span>
                </label>
              ))}
            </fieldset>
            <TextArea
              label={reason === "other" ? "What's happening" : "What's happening (optional)"}
              hint="A few words for the owner's review, like who you're covering for. Leave out health details."
              value={note}
              maxLength={500}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
            />
            <label className="choice">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              <span>I need this client's record for their care. I understand the owner is told and everything I open is recorded.</span>
            </label>
            <ReauthFields needsCode={needsCode} password={password} setPassword={setPassword} code={code} setCode={setCode} />
            {error && <Alert kind="error">{error}</Alert>}
            <button className="btn btn-danger btn-block" type="submit" disabled={busy || !ready}>
              {busy ? "Opening…" : `Open record for ${EMERGENCY_HOURS} hours`}
            </button>
          </form>
        </section>
      )}
      {error && !client && <Alert kind="error">{error}</Alert>}
    </div>
  );
}
