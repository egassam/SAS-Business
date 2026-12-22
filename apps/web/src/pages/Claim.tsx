import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CLAIM_LATE_DAYS, CLAIM_STATUS_LABELS, DIAGNOSIS_LETTERS, MAX_DIAGNOSES, formatCents, formatDiagnosis, parseDollars, type ClaimDetails, type ClaimLine, type ClaimProblem } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { Check, Select } from "../components/InsuranceFields";
import { PageTitle } from "../components/PageTitle";
import { downloadFile } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { shortDate } from "../lib/dates";
import { dollars, errText, insurance, useLoad, type ClaimData, type ClientInsuranceData, type InsuranceHome } from "../lib/insurance";

type Msg = { kind: "success" | "error"; text: string } | null;

/** One claim: what's on it, what's missing, printing, and the insurer's answers. */
export function Claim() {
  const { claimId } = useParams();
  const { business } = useCurrentBusiness();
  const navigate = useNavigate();
  const { data, error, reload } = useLoad(
    business && claimId
      ? async () => {
          const claim = await insurance.claim(business.id, claimId);
          return { claim, home: await insurance.home(business.id), client: await insurance.client(business.id, claim.clientId) };
        }
      : null,
    `${business?.id}:${claimId}`,
  );
  const [msg, setMsg] = useState<Msg>(null);
  const [version, setVersion] = useState(0);
  const [asking, setAsking] = useState(false);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !data || data.claim.id !== claimId) return <p role="status">Loading…</p>;
  const { claim: c, home, client } = data;
  const draft = c.status === "draft";
  const closed = c.status === "closed";
  const act = async (fn: () => Promise<unknown>, text: string) => {
    try {
      await fn();
      setMsg({ kind: "success", text });
      setVersion((v) => v + 1);
      reload();
    } catch (e) {
      setMsg({ kind: "error", text: errText(e, "Could not do that.") });
    }
  };
  const download = (file: "form.pdf" | "summary.pdf") => downloadFile(insurance.file(business.id, c.id, file), `claim-${c.number}.pdf`).catch((e) => setMsg({ kind: "error", text: errText(e, "Could not make the file.") }));
  const ready = !c.problems.some((p) => p.kind === "fix");
  return (
    <div className="stack">
      <PageTitle sub={`${c.payer}, ${formatCents(c.totalCents)}`}>{`Claim ${c.number} for ${c.clientName}`}</PageTitle>
      <p style={{ margin: 0 }}>
        <Link to={`/clients/${c.clientId}/insurance`}>{c.clientName}'s insurance</Link>
      </p>
      <p style={{ margin: 0 }}>
        <strong>{CLAIM_STATUS_LABELS[c.status]}</strong>
        {!draft && c.sentOn && `, sent ${shortDate(c.sentOn)}`}
      </p>
      {c.firstClaim && (
        <p style={{ margin: 0 }}>
          For the second insurance, after <Link to={`/insurance/claims/${c.firstClaim.id}`}>claim {c.firstClaim.number}</Link>. The first one paid {formatCents(c.priorPaidCents)}. Send a copy of its answer with this claim.
        </p>
      )}
      {c.secondClaim && <p style={{ margin: 0 }}>Second insurance: <Link to={`/insurance/claims/${c.secondClaim.id}`}>claim {c.secondClaim.number}</Link></p>}
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}

      {draft ? (
        <>
          <Problems problems={c.problems} clientId={c.clientId} />
          <ClaimForm key={version} businessId={business.id} c={c} home={home} client={client} onSaved={() => act(async () => {}, "Claim saved.")} onError={(text) => setMsg({ kind: "error", text })} />
        </>
      ) : (
        <Sent c={c} client={client} />
      )}

      <section className="card stack" aria-labelledby="claim-print">
        <h2 id="claim-print" style={{ margin: 0 }}>{draft ? "Print and send" : "Print again"}</h2>
        {draft && !ready && <p style={{ margin: 0 }}>Fix what's listed above and save, then you can print it.</p>}
        <div className="row">
          {(ready || !draft) && <button className="btn btn-secondary" type="button" onClick={() => download("form.pdf")}>Print on the CMS-1500 form</button>}
          <button className="btn btn-secondary" type="button" onClick={() => download("summary.pdf")}>Box-by-box list (PDF)</button>
        </div>
        <p className="hint" style={{ margin: 0 }}>Print the form at 100% size on the red form. The box-by-box list is for typing the claim into the insurer's website.</p>
        {draft && ready && <button className="btn" type="button" style={{ justifySelf: "start" }} onClick={() => act(() => insurance.send(business.id, c.id), "Marked as sent.")}>I sent it: mark as sent</button>}
      </section>

      {!draft && <Answers key={`a${version}`} businessId={business.id} c={c} act={act} onSecond={() => setMsg({ kind: "success", text: "Answer saved. A claim for the second insurance is ready to check." })} reload={() => (setVersion((v) => v + 1), reload())} />}

      <div className="row">
        {!draft && !closed && <button className="btn btn-secondary" type="button" onClick={() => act(() => insurance.setStatus(business.id, c.id, "draft"), "You can change the claim now, then print and send it again.")}>Correct it and send again</button>}
        {!draft && !closed && <button className="btn btn-secondary" type="button" onClick={() => act(() => insurance.setStatus(business.id, c.id, "closed"), "Claim closed.")}>Close the claim</button>}
        {closed && <button className="btn btn-secondary" type="button" onClick={() => act(() => insurance.setStatus(business.id, c.id, "open"), "Claim open again.")}>Open it again</button>}
        {draft && !c.sentOn &&
          (asking ? (
            <span className="row" role="group" aria-label="Delete this claim?">
              <span>Delete this claim?</span>
              <button className="btn btn-secondary" type="button" autoFocus onClick={() => insurance.deleteClaim(business.id, c.id).then(() => navigate(`/clients/${c.clientId}/insurance`), (e) => setMsg({ kind: "error", text: errText(e, "Could not delete it.") }))}>Yes, delete it</button>
              <button className="btn btn-secondary" type="button" onClick={() => setAsking(false)}>Keep it</button>
            </span>
          ) : (
            <button className="btn btn-secondary" type="button" onClick={() => setAsking(true)}>Delete claim</button>
          ))}
      </div>
    </div>
  );
}

function Problems({ problems, clientId }: { problems: ClaimProblem[]; clientId: string }) {
  const link = (w: ClaimProblem["where"]) =>
    w === "client" ? <Link to={`/clients/${clientId}/insurance`}>Client's insurance</Link> : w === "payer" ? <Link to="/insurance">Insurance companies</Link> : w === "practice" ? <Link to="/statement-settings">Your details</Link> : w === "phone" ? <Link to="/email">Phone number for changes</Link> : null;
  const list = (kind: ClaimProblem["kind"], title: string) => {
    const items = problems.filter((p) => p.kind === kind);
    return items.length ? (
      <>
        <h3 style={{ margin: 0 }}>{title}</h3>
        <ul>
          {items.map((p) => <li key={p.text}>{p.text} {link(p.where)}</li>)}
        </ul>
      </>
    ) : null;
  };
  return (
    <section className="card stack" aria-labelledby="claim-check">
      <h2 id="claim-check" style={{ margin: 0 }}>Checked for you</h2>
      {!problems.some((p) => p.kind === "fix") && <p style={{ margin: 0 }}>Nothing has to be fixed. It's ready to print.</p>}
      {list("fix", "Fix before sending")}
      {list("check", "Take a look")}
    </section>
  );
}

const newLine = (d: ClaimDetails, client: ClientInsuranceData): ClaimLine => {
  const prev = d.lines[d.lines.length - 1];
  return { date: prev?.date ?? "", place: prev?.place ?? "11", code: "", modifiers: [], pointers: prev?.pointers ?? (d.diagnoses.length ? "A" : ""), chargeCents: 0, units: 1, providerId: prev?.providerId ?? (client.providers.length === 1 ? client.providers[0]!.id : "") };
};
interface LineText extends Omit<ClaimLine, "modifiers" | "chargeCents" | "units"> { key: number; modifiers: string; charge: string; units: string }
let keys = 0;
const asText = (l: ClaimLine): LineText => ({ ...l, key: ++keys, modifiers: l.modifiers.join(" "), charge: dollars(l.chargeCents), units: String(l.units) });

function ClaimForm({ businessId, c, home, client, onSaved, onError }: { businessId: string; c: ClaimData; home: InsuranceHome; client: ClientInsuranceData; onSaved: () => void; onError: (t: string) => void }) {
  const [d, setD] = useState<ClaimDetails>(c.details);
  const [codes, setCodes] = useState(c.details.diagnoses.map(formatDiagnosis).join(", "));
  const [lines, setLines] = useState<LineText[]>(c.details.lines.map(asText));
  const [paid, setPaid] = useState(dollars(c.details.clientPaidCents));
  const set = (p: Partial<ClaimDetails>) => setD({ ...d, ...p });
  const diagnoses = codes.split(/[\s,;]+/).filter(Boolean).slice(0, MAX_DIAGNOSES).map(formatDiagnosis);
  const setLine = (key: number, p: Partial<LineText>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...p } : l)));
  function pickCode(l: LineText, id: string) {
    const k = home.codes.find((x) => x.id === id);
    if (k) setLine(l.key, { code: k.code, modifiers: k.modifiers.join(" "), charge: dollars(k.chargeCents), units: String(k.units) });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const clientPaidCents = paid.trim() ? parseDollars(paid) : 0;
    if (clientPaidCents === null) return onError("Enter what the client paid like 20.00, or leave it empty.");
    const out: ClaimLine[] = [];
    for (const [i, l] of lines.entries()) {
      const chargeCents = l.charge.trim() ? parseDollars(l.charge) : 0;
      if (chargeCents === null) return onError(`Service ${i + 1}: enter the charge like 45.00.`);
      if (!/^\d{1,3}$/.test(l.units.trim())) return onError(`Service ${i + 1}: units are a whole number.`);
      out.push({ date: l.date, place: l.place, code: l.code, modifiers: l.modifiers.split(/[\s,]+/).filter(Boolean), pointers: l.pointers, chargeCents, units: Number(l.units), providerId: l.providerId });
    }
    try {
      await insurance.saveClaim(businessId, c.id, { ...d, diagnoses, lines: out, clientPaidCents });
      onSaved();
    } catch (err) {
      onError(errText(err, "Could not save."));
    }
  }
  return (
    <form className="stack" onSubmit={save} noValidate aria-label="Claim">
      <section className="card stack" aria-labelledby="claim-dx">
        <h2 id="claim-dx" style={{ margin: 0 }}>Diagnoses</h2>
        <Field label="ICD-10 codes" hint={`The main one first, with commas between. Up to ${MAX_DIAGNOSES}.`} autoComplete="off" value={codes} onChange={(e) => setCodes(e.target.value)} />
        {diagnoses.length > 0 && <p style={{ margin: 0 }}>{diagnoses.map((x, i) => `${DIAGNOSIS_LETTERS[i]}: ${x}`).join("  ·  ")}</p>}
      </section>
      <section className="card stack" aria-labelledby="claim-lines">
        <h2 id="claim-lines" style={{ margin: 0 }}>Services</h2>
        {lines.map((l, i) => (
          <fieldset key={l.key} className="stack">
            <legend>Service {i + 1}</legend>
            <Field label="Date" type="date" value={l.date} onChange={(e) => setLine(l.key, { date: e.target.value })} />
            {home.codes.length > 0 && (
              <Select label="Use one of your codes" value="" onChange={(id) => pickCode(l, id)}>
                <option value="">Choose, or type below</option>
                {home.codes.map((k) => <option key={k.id} value={k.id}>{[k.code, ...k.modifiers].join(" ")}{k.label && `, ${k.label}`}</option>)}
              </Select>
            )}
            <Field label="Procedure code" autoComplete="off" maxLength={5} value={l.code} onChange={(e) => setLine(l.key, { code: e.target.value.toUpperCase() })} />
            <Field label="Modifiers (optional)" autoComplete="off" maxLength={11} value={l.modifiers} onChange={(e) => setLine(l.key, { modifiers: e.target.value.toUpperCase() })} />
            <Field label="Units" inputMode="numeric" autoComplete="off" value={l.units} onChange={(e) => setLine(l.key, { units: e.target.value })} />
            <Field label="Charge ($)" hint="For all the units." inputMode="decimal" autoComplete="off" value={l.charge} onChange={(e) => setLine(l.key, { charge: e.target.value })} />
            <Field label="Place of service" hint="11 is an office, 12 the client's home." inputMode="numeric" autoComplete="off" maxLength={2} value={l.place} onChange={(e) => setLine(l.key, { place: e.target.value })} />
            <Select label="Done by" value={l.providerId} onChange={(providerId) => setLine(l.key, { providerId })}>
              <option value="">Choose</option>
              {client.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            {diagnoses.length > 0 && (
              <fieldset className="stack">
                <legend>For which diagnosis</legend>
                {diagnoses.map((x, n) => {
                  const letter = DIAGNOSIS_LETTERS[n]!;
                  return <Check key={letter} label={`${letter}: ${x}`} checked={l.pointers.includes(letter)} onChange={(on) => setLine(l.key, { pointers: on ? l.pointers + letter : l.pointers.replace(letter, "") })} />;
                })}
              </fieldset>
            )}
            <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>Remove service {i + 1}</button>
          </fieldset>
        ))}
        <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => setLines([...lines, asText(newLine({ ...d, diagnoses, lines: lines.map((l) => ({ ...l, modifiers: [], chargeCents: 0, units: 1 })) }, client))])}>Add a service</button>
      </section>
      <section className="card stack" aria-labelledby="claim-more">
        <h2 id="claim-more" style={{ margin: 0 }}>The rest of the form</h2>
        <fieldset className="stack">
          <legend>Is it because of</legend>
          <Check label="Their work" checked={d.work} onChange={(work) => set({ work })} />
          <Check label="An auto accident" checked={d.auto} onChange={(auto) => set({ auto })} />
          <Check label="Another accident" checked={d.otherAccident} onChange={(otherAccident) => set({ otherAccident })} />
        </fieldset>
        {d.auto && <Field label="State of the accident (2 letters)" autoComplete="off" maxLength={2} value={d.autoState} onChange={(e) => set({ autoState: e.target.value.toUpperCase() })} />}
        <Field label="Date it started or happened (optional)" hint="Needed for an accident or injury." type="date" value={d.onsetDate} onChange={(e) => set({ onsetDate: e.target.value })} />
        <Field label="Referring provider (optional)" autoComplete="off" maxLength={60} value={d.referringName} onChange={(e) => set({ referringName: e.target.value })} />
        <Field label="Referring provider's NPI (optional)" inputMode="numeric" autoComplete="off" maxLength={10} value={d.referringNpi} onChange={(e) => set({ referringNpi: e.target.value })} />
        <Field label="Prior authorization number (optional)" autoComplete="off" maxLength={40} value={d.authNumber} onChange={(e) => set({ authNumber: e.target.value })} />
        <Field label="Paid by the client already (optional, $)" inputMode="decimal" autoComplete="off" value={paid} onChange={(e) => setPaid(e.target.value)} />
        <Select label="New or corrected" value={d.resubmission} onChange={(v) => set({ resubmission: v as ClaimDetails["resubmission"] })}>
          <option value="">A new claim</option>
          <option value="7">Replaces a claim they already worked on</option>
          <option value="8">Cancels a claim they already worked on</option>
        </Select>
        {d.resubmission && <Field label="The insurer's number for that claim" autoComplete="off" maxLength={30} value={d.originalRef} onChange={(e) => set({ originalRef: e.target.value })} />}
        <Check label="The client signed to release their records to the insurer and to have it pay us" checked={d.signatureOnFile} onChange={(signatureOnFile) => set({ signatureOnFile })} />
        <Check label="Accept assignment: we take the insurer's allowed amount as full payment" checked={d.acceptAssignment} onChange={(acceptAssignment) => set({ acceptAssignment })} />
      </section>
      <button className="btn" type="submit" style={{ justifySelf: "start" }}>Save and check the claim</button>
    </form>
  );
}

function Sent({ c, client }: { c: ClaimData; client: ClientInsuranceData }) {
  return (
    <section className="card stack" aria-labelledby="claim-sent">
      <h2 id="claim-sent" style={{ margin: 0 }}>What was sent</h2>
      <p style={{ margin: 0 }}>Diagnoses: {c.details.diagnoses.map((x, i) => `${DIAGNOSIS_LETTERS[i]} ${formatDiagnosis(x)}`).join(", ")}</p>
      <ul className="setup-list">
        {c.details.lines.map((l, i) => (
          <li key={i}>{shortDate(l.date)}, {[l.code, ...l.modifiers].join(" ")}, {l.units} unit{l.units === 1 ? "" : "s"}, {formatCents(l.chargeCents)}{client.providers.find((p) => p.id === l.providerId) && `, ${client.providers.find((p) => p.id === l.providerId)!.name}`}</li>
        ))}
      </ul>
    </section>
  );
}

function Answers({ businessId, c, act, onSecond, reload }: { businessId: string; c: ClaimData; act: (fn: () => Promise<unknown>, text: string) => Promise<void>; onSecond: () => void; reload: () => void }) {
  const [v, setV] = useState({ date: c.today, paid: "", adjustment: "", client: "", denied: false, method: "check" as "check" | "bank", note: "" });
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => setV({ ...v, ...p });
  async function save(e: FormEvent) {
    e.preventDefault();
    const amount = (t: string) => {
      const s = t.trim();
      if (!s) return 0;
      const n = parseDollars(s.replace(/^-/, ""));
      return n === null ? null : s.startsWith("-") ? -n : n;
    };
    const [paidCents, adjustmentCents, clientCents] = v.denied ? [0, 0, 0] : [amount(v.paid), amount(v.adjustment), amount(v.client)];
    if (paidCents === null || adjustmentCents === null || clientCents === null) return setError("Enter amounts like 45.00.");
    try {
      const r = await insurance.answer(businessId, c.id, { date: v.date, paidCents: paidCents!, adjustmentCents: adjustmentCents!, clientCents: clientCents!, denied: v.denied, method: v.method, note: v.note });
      if (r.secondId) {
        onSecond();
        reload();
      } else await act(async () => {}, "Answer saved.");
    } catch (err) {
      setError(errText(err, "Could not save."));
    }
  }
  return (
    <section className="card stack" aria-labelledby="claim-answers">
      <h2 id="claim-answers" style={{ margin: 0 }}>What the insurer answered</h2>
      {c.answers.length === 0 && <p className="hint" style={{ margin: 0 }}>Nothing yet. If there's no answer in {CLAIM_LATE_DAYS} days, it shows under To follow up.</p>}
      {c.answers.length > 0 && (
        <ul className="setup-list">
          {c.answers.map((a) => (
            <li key={a.id} className="stack" style={{ gap: "0.25rem" }}>
              <span>
                {shortDate(a.date)}: {a.denied ? "Denied" : [a.paidCents && `paid ${formatCents(a.paidCents)}`, a.adjustmentCents && `${formatCents(a.adjustmentCents)} written off`, a.clientCents && `${formatCents(a.clientCents)} for the client`].filter(Boolean).join(", ")}
              </span>
              {a.note && <span className="hint">{a.note}</span>}
              <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={() => act(() => insurance.removeAnswer(businessId, c.id, a.id), "Answer removed, and taken out of the books.")}>Remove<span className="visually-hidden"> the answer from {shortDate(a.date)}</span></button>
            </li>
          ))}
        </ul>
      )}
      <p style={{ margin: 0 }}>Not answered yet: <strong>{formatCents(Math.max(0, c.openCents))}</strong></p>
      {c.status !== "closed" && (
        <form className="stack" onSubmit={save} noValidate aria-label="Add an answer">
          <h3 style={{ margin: 0 }}>Add an answer</h3>
          <p className="hint" style={{ margin: 0 }}>From the explanation of benefits they send with the check.</p>
          {error && <Alert kind="error">{error}</Alert>}
          <Field label="Date paid or answered" type="date" value={v.date} max={c.today} onChange={(e) => set({ date: e.target.value })} />
          <Check label="Denied" checked={v.denied} onChange={(denied) => set({ denied })} />
          {!v.denied && (
            <>
              <Field label="They paid ($)" hint="With a minus if they took money back." autoComplete="off" value={v.paid} onChange={(e) => set({ paid: e.target.value })} />
              <Field label="Written off by contract ($)" hint="The part you agreed not to charge anyone." autoComplete="off" value={v.adjustment} onChange={(e) => set({ adjustment: e.target.value })} />
              <Field label="The client's part ($)" hint="Copay, coinsurance and deductible. If the client has a second insurance, its claim is made for you; otherwise charge the client at checkout or on an invoice." autoComplete="off" value={v.client} onChange={(e) => set({ client: e.target.value })} />
              <Select label="How they paid" value={v.method} onChange={(m) => set({ method: m as "check" | "bank" })}>
                <option value="check">Check</option>
                <option value="bank">Bank transfer</option>
              </Select>
            </>
          )}
          <Field label={v.denied ? "Why" : "Check number or note (optional)"} autoComplete="off" maxLength={300} value={v.note} onChange={(e) => set({ note: e.target.value })} />
          <button className="btn" type="submit" style={{ justifySelf: "start" }}>Save answer</button>
        </form>
      )}
    </section>
  );
}
