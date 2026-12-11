import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { formatCents, periodCents, planTerms } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, todayIn } from "../lib/dates";
import { memberships, type MembershipPlan } from "../lib/memberships";
import { scheduling, type Client } from "../lib/scheduling";

/**
 * Signing a member up at the desk: who pays, the plan, anyone else it covers, when it starts, then the member
 * reads the plan's terms and the agreement and waiver, and types their name to sign.
 */
export function MembershipSignUp() {
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [waiver, setWaiver] = useState("");
  const today = todayIn(business?.timezone);
  const [planId, setPlanId] = useState("");
  const [clientId, setClientId] = useState("");
  const [others, setOthers] = useState<string[]>([]);
  const [adding, setAdding] = useState("");
  const [startDate, setStartDate] = useState(today);
  const [agreed, setAgreed] = useState(false);
  const [signedName, setSignedName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!business) return;
    memberships.plans(business.id).then((r) => setPlans(r.plans.filter((p) => p.active))).catch(() => setPlans([]));
    scheduling.clients(business.id).then((r) => setClients(r.clients)).catch(() => setClients([]));
    memberships.settings(business.id).then((r) => setWaiver(r.waiver.body)).catch(() => setWaiver(""));
  }, [business]);

  if (!business) return null;
  const plan = plans.find((p) => p.id === planId) ?? null;
  const maxPeople = plan ? (plan.family === "none" ? 1 : plan.maxPeople) : 1;
  const people = 1 + others.length;
  const name = (id: string) => clients.find((c) => c.id === id)?.name ?? "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!clientId) return setError("Choose who pays for the membership.");
    if (!plan) return setError("Choose a plan.");
    if (people > maxPeople) return setError(`This plan covers up to ${maxPeople} ${maxPeople === 1 ? "person" : "people"}.`);
    if (!agreed) return setError("The member needs to agree to the terms and the agreement.");
    if (signedName.trim().length < 2) return setError("The member types their full name to sign.");
    setBusy(true);
    try {
      const r = await memberships.create(business!.id, { planId, clientId, otherClientIds: others, startDate, agreed, signedName: signedName.trim() });
      navigate(`/memberships/${r.id}?new=1`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The membership was not saved. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle>Sign up a member</PageTitle>
      <form className="stack" onSubmit={submit} noValidate>
        {error && <Alert kind="error">{error}</Alert>}
        {clients.length === 0 && (
          <Alert kind="info">
            Add the person as a client first. <Link to="/clients">Clients</Link>
          </Alert>
        )}
        <div className="field">
          <label htmlFor="su-client">Who pays</label>
          <select id="su-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">Choose a client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="su-plan">Plan</label>
          <select
            id="su-plan"
            value={planId}
            onChange={(e) => {
              setPlanId(e.target.value);
              setOthers([]);
            }}
          >
            <option value="">Choose a plan</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}: {p.summary}
              </option>
            ))}
          </select>
        </div>

        {plan && plan.family !== "none" && (
          <fieldset className="card stack">
            <legend className="legend">Others on this membership</legend>
            <span className="hint">
              {plan.family === "addon" ? `${formatCents(plan.addonCents)} for each extra person. ` : ""}Up to {plan.maxPeople} people in all. Each gets their own check-in code.
            </span>
            {others.length > 0 && (
              <ul className="visit-list">
                {others.map((id) => (
                  <li key={id} className="row" style={{ justifyContent: "space-between" }}>
                    <span>{name(id)}</span>
                    <button type="button" className="btn btn-secondary" onClick={() => setOthers(others.filter((x) => x !== id))}>
                      Remove<span className="visually-hidden"> {name(id)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {people < maxPeople && (
              <div className="row" style={{ alignItems: "flex-end" }}>
                <div className="field" style={{ flex: "1 1 12rem" }}>
                  <label htmlFor="su-other">Add a person</label>
                  <select id="su-other" value={adding} onChange={(e) => setAdding(e.target.value)}>
                    <option value="">Choose a client</option>
                    {clients
                      .filter((c) => c.id !== clientId && !others.includes(c.id))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!adding}
                  onClick={() => {
                    setOthers([...others, adding]);
                    setAdding("");
                  }}
                >
                  Add
                </button>
              </div>
            )}
          </fieldset>
        )}

        <Field label="Starts" type="date" min={today} max={addDays(today, 366)} value={startDate} onChange={(e) => e.target.value && setStartDate(e.target.value)} />

        {plan && (
          <section className="card stack" aria-labelledby="su-terms">
            <h2 id="su-terms">Terms</h2>
            <p style={{ margin: 0 }}>
              <strong>{plan.name}</strong>
              {people > 1 ? ` for ${people} people` : ""}: {formatCents(periodCents(plan, people))} {plan.period === "month" ? "a month" : "a year"}
              {plan.signupFeeCents > 0 ? `, plus a ${formatCents(plan.signupFeeCents)} sign-up fee` : ""}.
            </p>
            <ul>
              {planTerms(plan, people).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
            <h3>Membership agreement and waiver</h3>
            <div className="waiver-text" tabIndex={0} role="region" aria-label="Membership agreement and waiver">
              {waiver}
            </div>
            <label className="choice">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>
                <strong>The member read and agrees to the terms and the agreement</strong>
                <span className="hint">Hand the phone to the member to read and sign.</span>
              </span>
            </label>
            <Field label="Member's full name, to sign" autoComplete="off" value={signedName} onChange={(e) => setSignedName(e.target.value)} maxLength={120} />
          </section>
        )}

        <button className="btn btn-block" type="submit" disabled={busy}>
          {busy ? "Signing up…" : "Sign up"}
        </button>
      </form>
    </div>
  );
}
