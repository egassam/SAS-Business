import { useCallback, useEffect, useRef, useState } from "react";
import { ACCIDENT_LABELS, RELATIONSHIPS, type ClaimPerson, type InsuranceIntake } from "@sas/core";
import { ApiError } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { intake, type InsuranceToCheck } from "../lib/intake";
import { Alert } from "./Alert";
import { Select } from "./InsuranceFields";

const personText = (p: ClaimPerson) => [[p.firstName, p.middle, p.lastName].filter(Boolean).join(" "), p.dob && `born ${shortDate(p.dob)}`, p.sex, p.address, p.city, [p.state, p.zip].filter(Boolean).join(" "), p.phone].filter(Boolean).join(", ");

/** What the client answered about their insurance, in words. */
export function InsuranceAnswers({ v }: { v: InsuranceIntake }) {
  if (!v.using) return <p style={{ margin: 0 }}>No insurance: the client pays.</p>;
  return (
    <dl className="answers">
      <dt>Client</dt>
      <dd>{personText(v.person)}</dd>
      {v.policies.map((p, i) => (
        <div key={i} style={{ display: "contents" }}>
          <dt>{i === 0 ? "Pays first" : "Pays second"}</dt>
          <dd>
            <strong>{p.company}</strong>
            {p.memberId && <><br />Member ID {p.memberId}</>}
            {p.group && <><br />Group {p.group}</>}
            {p.planName && <><br />Plan {p.planName}</>}
            {p.claimNumber && <><br />Claim number {p.claimNumber}</>}
            {p.relationship !== "self" && <><br />In the name of ({RELATIONSHIPS.find((r) => r.id === p.relationship)!.label.toLowerCase().replace("child", "their parent")}): {personText(p.insured)}</>}
          </dd>
        </div>
      ))}
      <dt>Accident</dt>
      <dd>{v.accident.kind ? ACCIDENT_LABELS[v.accident.kind] : "Not asked"}{v.accident.date && `, ${longDate(v.accident.date)}`}{v.accident.state && `, ${v.accident.state}`}</dd>
      <dt>Signed permission to bill</dt>
      <dd>{v.permission.agreed ? "Yes" : "No"}</dd>
    </dl>
  );
}

/** Insurance the client typed on their form, to compare with the card and use in one tap (owner, 2026-12-22). */
export function InsuranceCheck({ businessId, clientId, onUsed }: { businessId: string; clientId: string; onUsed?: () => void }) {
  const [data, setData] = useState<InsuranceToCheck | null>(null);
  const [payers, setPayers] = useState<string[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const doneRef = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    intake
      .toCheck(businessId, clientId)
      .then((r) => {
        setData(r.waiting);
        setPayers(r.waiting?.matches.map((m) => m ?? "") ?? []);
      })
      .catch(() => setData(null));
  }, [businessId, clientId]);
  useEffect(load, [load]);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  async function finish(use: boolean) {
    setBusy(true);
    setError(null);
    try {
      await intake.finishCheck(businessId, clientId, data!.formId, { use, payerIds: payers.map((p) => p || null) });
      setData(null);
      setDone(use ? "Insurance details saved. They fill in this client's claims." : "Set aside. Nothing was changed; the signed form is kept.");
      onUsed?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (done) return <div ref={doneRef} tabIndex={-1}><Alert kind="success">{done}</Alert></div>;
  if (!data) return null;
  const v = data.answers;
  return (
    <section className="card stack" aria-labelledby="ins-check">
      <h2 id="ins-check" style={{ margin: 0 }}>Insurance to check</h2>
      <p style={{ margin: 0 }}>
        {v.using ? `The client filled this in on ${longDate(data.date)}. Compare it with the card, then tap once.` : `On ${longDate(data.date)} the client said they pay themselves now.`}
      </p>
      <InsuranceAnswers v={v} />
      {data.cards.length > 0 && (
        <ul className="card-photos">
          {data.cards.map((c) => (
            <li key={c.id}>
              <a href={intake.cardUrl(businessId, c.id)} target="_blank" rel="noreferrer">
                <img src={intake.cardUrl(businessId, c.id)} alt={`${c.side === "front" ? "Front" : "Back"} of the ${c.policy === 0 ? "" : "second "}insurance card (opens large)`} className="card-photo" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {v.using && !data.cards.length && <p className="hint" style={{ margin: 0 }}>They sent no photo of the card. Ask to see it.</p>}
      {v.using &&
        v.policies.map((p, i) => (
          <Select key={i} label={`"${p.company}" is`} hint={payers[i] ? undefined : "Not on your list by this name. Choose yours if it's there under another name."} value={payers[i] ?? ""} onChange={(x) => setPayers(payers.map((y, j) => (j === i ? x : y)))}>
            <option value="">New: add {p.company}</option>
            {data.payers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </Select>
        ))}
      {data.ends.length > 0 && <p style={{ margin: 0 }}>This ends {data.ends.join(" and ")} for this client. Claims already made are kept.</p>}
      {data.keeps && <p className="hint" style={{ margin: 0 }}>{data.keeps} isn't on this form and stays on file as their second insurance.</p>}
      {error && <Alert kind="error">{error}</Alert>}
      <div className="row">
        <button className="btn" type="button" disabled={busy} onClick={() => finish(true)}>{v.using ? "It matches: use it" : "OK: end their insurance"}</button>
        <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => finish(false)}>Don't use it</button>
      </div>
      {v.using && <p className="hint" style={{ margin: 0 }}>A wrong letter or digit? Use it, then a provider can change it under Insurance and claims. Or ask the client for a new form.</p>}
    </section>
  );
}
