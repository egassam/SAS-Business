import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CLAIM_STATUS_LABELS, EMPTY_POLICY, RELATIONSHIPS, claimFromVisits, formatCents, type ClaimPerson, type PolicyDetails, type Relationship } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { Check, PersonFields, Select } from "../components/InsuranceFields";
import { InsuranceCheck } from "../components/InsuranceCheck";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { errText, insurance, useLoad, type ClientInsuranceData, type InsuranceHome, type Policy, type Visit } from "../lib/insurance";

/** One client's insurance: who pays, their details as the insurer has them, and a new claim from their visits. */
export function ClientInsurance() {
  const { clientId } = useParams();
  const { business } = useCurrentBusiness();
  const { data, error, reload } = useLoad(
    business && clientId ? async () => ({ home: await insurance.home(business.id), client: await insurance.client(business.id, clientId) }) : null,
    `${business?.id}:${clientId}`,
  );
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !clientId || !data) return <p role="status">Loading…</p>;
  const { home, client } = data;
  const saved = (t: string) => {
    setMsg(t);
    reload();
  };
  return (
    <div className="stack">
      <PageTitle>{`Insurance for ${client.name}`}</PageTitle>
      <Link to={`/clients/${clientId}`}>Back to {client.name}</Link>
      {msg && <Alert kind="success">{msg}</Alert>}
      <InsuranceCheck businessId={business.id} clientId={clientId} onUsed={reload} />
      <Policies businessId={business.id} clientId={clientId} policies={client.policies} home={home} onSaved={saved} />
      <Billing key={JSON.stringify(client.patient)} businessId={business.id} clientId={clientId} client={client} onSaved={saved} />
      {client.policies.length > 0 && <NewClaim businessId={business.id} home={home} client={client} />}
      {client.claims.length > 0 && (
        <section className="stack" aria-labelledby="ci-claims">
          <h2 id="ci-claims" style={{ margin: 0 }}>Claims</h2>
          <ul className="visit-list">
            {client.claims.map((c) => (
              <li key={c.id}>
                <Link className="card more-link" to={`/insurance/claims/${c.id}`}>
                  <strong>Claim {c.number}, {formatCents(c.totalCents)}</strong>
                  <span className="hint">{CLAIM_STATUS_LABELS[c.status]}{c.sentOn && `, sent ${shortDate(c.sentOn)}`}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Policies({ businessId, clientId, policies, home, onSaved }: { businessId: string; clientId: string; policies: Policy[]; home: InsuranceHome; onSaved: (t: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = (t: string) => {
    setEditing(null);
    onSaved(t);
  };
  async function end(p: Policy) {
    try {
      await insurance.endPolicy(businessId, p.id);
      setAsking(null);
      done(`${p.payer} ended for this client. Claims already made are kept.`);
    } catch (e) {
      setError(errText(e, "Could not end it."));
    }
  }
  return (
    <section className="card stack" aria-labelledby="ci-policies">
      <h2 id="ci-policies" style={{ margin: 0 }}>Coverage</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {policies.length === 0 && <p className="muted" style={{ margin: 0 }}>No insurance yet.</p>}
      {policies.map((p) => (
        <div key={p.id} className="stack" style={{ gap: "0.25rem" }}>
          <strong>{p.payer}</strong>
          <span className="hint">
            {p.rank === 1 ? "Pays first" : "Pays second"}
            {p.details.memberId && ` · Member ID ${p.details.memberId}`}
            {p.details.claimNumber && ` · Claim number ${p.details.claimNumber}`}
          </span>
          {editing === p.id ? (
            <PolicyForm businessId={businessId} clientId={clientId} policy={p} home={home} rank={p.rank} onDone={done} onCancel={() => setEditing(null)} />
          ) : asking === p.id ? (
            <div className="row" role="group" aria-label={`End ${p.payer}?`}>
              <span>End this coverage?</span>
              <button className="btn btn-secondary" type="button" autoFocus onClick={() => end(p)}>Yes, end it</button>
              <button className="btn btn-secondary" type="button" onClick={() => setAsking(null)}>Keep it</button>
            </div>
          ) : (
            <div className="row">
              <button className="btn btn-secondary" type="button" onClick={() => setEditing(p.id)}>Change<span className="visually-hidden"> {p.payer}</span></button>
              <button className="btn btn-secondary" type="button" onClick={() => setAsking(p.id)}>End<span className="visually-hidden"> {p.payer}</span></button>
            </div>
          )}
        </div>
      ))}
      {home.payers.length === 0 ? (
        <p style={{ margin: 0 }}>First <Link to="/insurance">add the insurance company</Link>.</p>
      ) : editing === "new" ? (
        <PolicyForm businessId={businessId} clientId={clientId} home={home} rank={policies.some((p) => p.rank === 1) ? 2 : 1} onDone={done} onCancel={() => setEditing(null)} />
      ) : (
        policies.length < 2 && <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setEditing("new")}>{policies.length ? "Add their second insurance" : "Add their insurance"}</button>
      )}
    </section>
  );
}

function PolicyForm({ businessId, clientId, policy, home, rank: firstRank, onDone, onCancel }: { businessId: string; clientId: string; policy?: Policy; home: InsuranceHome; rank: 1 | 2; onDone: (t: string) => void; onCancel: () => void }) {
  const [payerId, setPayerId] = useState(policy?.payerId ?? (home.payers.length === 1 ? home.payers[0]!.id : ""));
  const [rank, setRank] = useState<1 | 2>(firstRank);
  const [d, setD] = useState<PolicyDetails>(policy?.details ?? EMPTY_POLICY);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<PolicyDetails>) => setD({ ...d, ...p });
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!payerId) return setError("Choose the insurance company.");
    try {
      await insurance.savePolicy(businessId, clientId, policy?.id ?? null, { payerId, rank, details: d });
      onDone("Insurance saved.");
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label={policy ? `Change ${policy.payer}` : "Add insurance"}>
      {error && <Alert kind="error">{error}</Alert>}
      <Select label="Insurance company" value={payerId} onChange={setPayerId}>
        <option value="">Choose</option>
        {home.payers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      <Select label="Which pays first" value={String(rank)} onChange={(v) => setRank(v === "2" ? 2 : 1)}>
        <option value="1">This one pays first</option>
        <option value="2">This one pays second</option>
      </Select>
      <Field label="Member ID" hint="Just as on the card." autoComplete="off" maxLength={40} value={d.memberId} onChange={(e) => set({ memberId: e.target.value })} />
      <Field label="Group number (optional)" autoComplete="off" maxLength={40} value={d.group} onChange={(e) => set({ group: e.target.value })} />
      <Field label="Plan name (optional)" autoComplete="off" maxLength={60} value={d.planName} onChange={(e) => set({ planName: e.target.value })} />
      <Field label="Claim number (auto or workers' comp)" autoComplete="off" maxLength={40} value={d.claimNumber} onChange={(e) => set({ claimNumber: e.target.value })} />
      <Select label="The insured person is the client's" hint="Self when the insurance is in the client's own name." value={d.relationship} onChange={(v) => set({ relationship: v as Relationship })}>
        {RELATIONSHIPS.map((r) => <option key={r.id} value={r.id}>{{ self: "Self", spouse: "Spouse", child: "Parent (the client is the child)", other: "Someone else" }[r.id]}</option>)}
      </Select>
      {d.relationship !== "self" && (
        <fieldset className="stack">
          <legend>The insured person</legend>
          <PersonFields p={d.insured} set={(p) => set({ insured: { ...d.insured, ...p } })} />
        </fieldset>
      )}
      <div className="row">
        <button className="btn" type="submit">Save insurance</button>
        <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function Billing({ businessId, clientId, client, onSaved }: { businessId: string; clientId: string; client: ClientInsuranceData; onSaved: (t: string) => void }) {
  const [p, setP] = useState<ClaimPerson>(client.patient);
  const [open, setOpen] = useState(!client.patientSaved);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await insurance.saveBilling(businessId, clientId, p);
      setOpen(false);
      onSaved("Client details for claims saved.");
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <section className="card stack" aria-labelledby="ci-billing">
      <h2 id="ci-billing" style={{ margin: 0 }}>Client details for claims</h2>
      {open ? (
        <form className="stack" onSubmit={save} noValidate aria-labelledby="ci-billing">
          <p className="hint" style={{ margin: 0 }}>These have to match what the insurance company has, letter for letter.</p>
          {error && <Alert kind="error">{error}</Alert>}
          <PersonFields p={p} set={(v) => setP({ ...p, ...v })} />
          <button className="btn" type="submit" style={{ justifySelf: "start" }}>Save details</button>
        </form>
      ) : (
        <>
          <p style={{ margin: 0 }}>{[`${p.firstName} ${p.lastName}`.trim(), p.dob && shortDate(p.dob), p.address, p.city].filter(Boolean).join(", ")}</p>
          <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setOpen(true)}>Change details</button>
        </>
      )}
    </section>
  );
}

function NewClaim({ businessId, home, client }: { businessId: string; home: InsuranceHome; client: ClientInsuranceData }) {
  const navigate = useNavigate();
  const [policyId, setPolicyId] = useState(client.policies[0]!.id);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // What was picked in the visit's note, else what's tied to the service.
  const toBill = (v: Visit) => ({
    date: v.date,
    providerId: client.providers.some((p) => p.id === v.providerId) ? v.providerId : "",
    diagnoses: v.note?.diagnoses ?? [],
    services: v.note?.services.length ? v.note.services : home.codes.filter((c) => v.serviceId && c.serviceId === v.serviceId),
  });
  async function start() {
    setBusy(true);
    try {
      const visits = client.visits.filter((v) => picked.includes(v.key)).reverse();
      const { id } = await insurance.newClaim(businessId, policyId, claimFromVisits(client.start, visits.map(toBill)));
      navigate(`/insurance/claims/${id}`);
    } catch (e) {
      setError(errText(e, "Could not start the claim."));
      setBusy(false);
    }
  }
  return (
    <section className="card stack" aria-labelledby="ci-new">
      <h2 id="ci-new" style={{ margin: 0 }}>New claim</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {client.policies.length > 1 && (
        <Select label="Bill" value={policyId} onChange={setPolicyId}>
          {client.policies.map((p) => <option key={p.id} value={p.id}>{p.payer} ({p.rank === 1 ? "pays first" : "pays second"})</option>)}
        </Select>
      )}
      {client.visits.length > 0 ? (
        <fieldset className="stack" style={{ maxHeight: "20rem", overflowY: "auto" }}>
          <legend>Visits to bill</legend>
          {client.visits.map((v) => (
            <Check key={v.key} label={`${shortDate(v.date)}, ${v.service}${v.billed ? " (a claim has this day already)" : ""}`} checked={picked.includes(v.key)} onChange={(on) => setPicked(on ? [...picked, v.key] : picked.filter((k) => k !== v.key))} />
          ))}
        </fieldset>
      ) : (
        <p className="muted" style={{ margin: 0 }}>No visits in the last year. You can type the services on the claim.</p>
      )}
      <p className="hint" style={{ margin: 0 }}>{client.hasLast ? "It starts with the diagnoses from the visits' notes, or else from this client's last claim. Check that they still fit." : "It starts with the diagnoses and services picked in the visits' signed notes."}</p>
      <button className="btn" type="button" disabled={busy} style={{ justifySelf: "start" }} onClick={start}>Start the claim</button>
    </section>
  );
}
