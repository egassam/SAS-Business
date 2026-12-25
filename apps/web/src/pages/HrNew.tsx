import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { HR_KIND_LABELS, PAYROLL_STATES, isOfferDoc, parseDollars, type HrKind } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { hr, hrLinkUrl, type HrDocument } from "../lib/hr";
import { hrOffers } from "../lib/hrOffers";

/**
 * Start a new-hire packet: who, employee or contractor, the job, pay and which documents they sign.
 * After an accepted offer (?offer=), everything in the offer is filled in to check and send.
 */
export function HrNew() {
  const { business } = useCurrentBusiness();
  const [search] = useSearchParams();
  const offerId = search.get("offer");
  const [offerReady, setOfferReady] = useState(false);
  const [kind, setKind] = useState<HrKind>("employee");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [startDate, setStartDate] = useState("");
  const [workState, setWorkState] = useState("");
  const [hourly, setHourly] = useState("");
  const [salary, setSalary] = useState("");
  const [perService, setPerService] = useState("");
  const [commission, setCommission] = useState("");
  const [askLicense, setAskLicense] = useState(true);
  const [askInsurance, setAskInsurance] = useState(true);
  const [docs, setDocs] = useState<HrDocument[]>([]);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; url: string; emailed: boolean; tried: boolean } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const businessId = business?.id;
  useEffect(() => {
    if (!businessId) return;
    hr.documents(businessId)
      .then((r) => setDocs(r.documents))
      .catch(() => setError("Could not load your documents to sign."));
  }, [businessId]);
  useEffect(() => {
    if (business?.state && !workState) setWorkState(business.state);
  }, [business?.state, workState]);

  useEffect(() => {
    if (!businessId || !offerId) return;
    const amount = (c: number) => (c ? (c / 100).toFixed(2) : "");
    hrOffers
      .get(businessId, offerId)
      .then((o) => {
        if (o.state !== "accepted") return setError("This offer isn't accepted, or its paperwork has already started.");
        setKind(o.kind);
        setName(o.name);
        setEmail(o.email);
        setJobTitle(o.jobTitle);
        setStartDate(o.startDate);
        setWorkState(o.workState);
        setHourly(amount(o.pay.hourlyCents));
        setSalary(amount(o.pay.salaryCents));
        setPerService(amount(o.pay.perServiceCents));
        setCommission(o.pay.commissionBps ? String(o.pay.commissionBps / 100) : "");
        setOfferReady(true);
      })
      .catch(() => setError("Could not load the offer."));
  }, [businessId, offerId]);

  // The documents that fit this kind of person are checked to start with.
  const fits = docs.filter((d) => (d.appliesTo === "both" || d.appliesTo === kind) && d.kind !== "contractor_offer" && !(offerId && isOfferDoc(d.kind)));
  const chosen = picked ?? fits.map((d) => d.id);
  const toggle = (id: string) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  async function submit(e: FormEvent, sendEmail: boolean) {
    e.preventDefault();
    setError(null);
    const money = (label: string, v: string) => {
      const c = parseDollars(v || "0");
      if (c === null) throw new Error(`Enter ${label} in dollars, like 25.00.`);
      return c;
    };
    let body;
    try {
      if (!name.trim()) throw new Error("Enter their name.");
      if (!/^\S+@\S+\.\S+$/.test(email.trim())) throw new Error("Enter their email address.");
      if (!startDate) throw new Error("Choose their start date.");
      if (!workState) throw new Error("Choose the state they work in.");
      const pct = Number(commission || "0");
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error("Enter the commission as a percent from 0 to 100.");
      body = {
        kind, name: name.trim(), email: email.trim(), jobTitle: jobTitle.trim(), startDate, workState,
        hourlyCents: money("the hourly rate", hourly), salaryCents: money("the yearly salary", salary), perServiceCents: money("the amount per service", perService), commissionBps: Math.round(pct * 100),
        askLicense, askInsurance: kind === "contractor" && askInsurance,
        documentIds: fits.filter((d) => chosen.includes(d.id)).map((d) => d.id),
        ...(offerId ? { offerId } : {}),
        ...(sendEmail ? { emailTo: { base: window.location.origin } } : {}),
      };
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setBusy(true);
    try {
      const r = await hr.create(business!.id, body);
      setMade({ id: r.id, url: hrLinkUrl(r.token), emailed: r.emailed, tried: sendEmail });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "The packet was not made.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.url);
      setCopied("Link copied.");
    } catch {
      setCopied("Select the link and copy it.");
    }
  }

  if (made)
    return (
      <div className="stack" style={{ overflowWrap: "anywhere" }}>
        <Link to="/hr">← HR</Link>
        <PageTitle>Packet ready</PageTitle>
        <Alert kind="success">{made.tried ? (made.emailed ? `The link was emailed to ${email.trim()}.` : "The email could not be sent. Copy the link below and send it yourself.") : `The packet for ${name.trim()} is ready. Send them the link.`}</Alert>
        <section className="card stack">
          <label htmlFor="hr-link" style={{ overflowWrap: "anywhere" }}>
            Link for {name.trim()} (works for 14 days)
          </label>
          <input id="hr-link" readOnly value={made.url} onFocus={(e) => e.target.select()} />
          <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} onClick={copy}>
            Copy link
          </button>
          {copied && <p role="status">{copied}</p>}
          <p className="hint" style={{ margin: 0 }}>Anyone with the link can fill in this packet, so send it only to them. You'll see it under "Needs you" once they've sent it.</p>
        </section>
        <Link className="btn btn-secondary btn-block" to={`/hr/packets/${made.id}`}>
          Open the packet
        </Link>
      </div>
    );

  if (offerId && !offerReady)
    return (
      <div className="stack" style={{ overflowWrap: "anywhere" }}>
        <Link to="/hr">← HR</Link>
        <PageTitle>Start a new-hire packet</PageTitle>
        {error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading the offer…</p>}
      </div>
    );

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <Link to="/hr">← HR</Link>
      <PageTitle sub="They get a link to fill in and sign everything on their phone. You review it and add them to payroll.">Start a new-hire packet</PageTitle>
      {offerId && <Alert kind="info">Filled in from the offer {name.split(" ")[0]} accepted. Check it, then send it. The offer letter is already signed, so it isn't asked for again.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      <form className="stack" onSubmit={(e) => submit(e, false)} noValidate>
        <fieldset className="card stack">
          <legend className="legend">Who</legend>
          <div className="choice-list compact-list">
            {(["employee", "contractor"] as const).filter((k) => !offerId || k === kind).map((k) => (
              <label key={k} className="choice compact">
                <input
                  type="radio"
                  name="hr-kind"
                  checked={kind === k}
                  onChange={() => {
                    setKind(k);
                    setPicked(null);
                  }}
                />
                <span>{HR_KIND_LABELS[k]}</span>
              </label>
            ))}
          </div>
          <p className="hint" style={{ margin: 0 }}>
            {kind === "employee"
              ? "They fill in a W-4, the state's withholding form, Form I-9 (Section 1) and direct deposit. You finish the I-9 on their first day."
              : "They fill in a W-9 and how they're paid. No taxes are taken out; you'll send them a 1099-NEC."}
          </p>
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" hint="Where the link goes." />
          <Field label="Job title (optional)" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} hint="For example Massage therapist or Front desk." />
          <Field label="Start date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          <div className="field">
            <label htmlFor="hr-state">State they work in</label>
            <select id="hr-state" value={workState} onChange={(e) => setWorkState(e.target.value)}>
              <option value="">Choose</option>
              {PAYROLL_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Pay</legend>
          <p className="hint" style={{ margin: 0 }}>Fill in any that apply. It goes into payroll and the offer letter or agreement.</p>
          <div className="field-pair">
            <Field label="Hourly rate ($)" inputMode="decimal" value={hourly} onChange={(e) => setHourly(e.target.value)} />
            <Field label="Yearly salary ($)" inputMode="decimal" value={salary} onChange={(e) => setSalary(e.target.value)} />
          </div>
          <div className="field-pair">
            <Field label="Per service ($)" inputMode="decimal" value={perService} onChange={(e) => setPerService(e.target.value)} />
            <Field label="Commission (%)" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
          </div>
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Copies to ask for</legend>
          <label className="choice">
            <input type="checkbox" checked={askLicense} onChange={() => setAskLicense(!askLicense)} />
            <span>
              <strong>License or certification</strong>
              <span className="hint">A photo or PDF, with its expiration date. You're emailed 30 days before it expires.</span>
            </span>
          </label>
          {kind === "contractor" && (
            <label className="choice">
              <input type="checkbox" checked={askInsurance} onChange={() => setAskInsurance(!askInsurance)} />
              <span>
                <strong>Liability insurance</strong>
                <span className="hint">Their own professional liability insurance, with its expiration date.</span>
              </span>
            </label>
          )}
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">Documents to sign</legend>
          {fits.length === 0 && <p style={{ margin: 0 }}>None for {kind === "employee" ? "employees" : "contractors"} yet.</p>}
          {fits.map((d) => (
            <label key={d.id} className="choice">
              <input type="checkbox" checked={chosen.includes(d.id)} onChange={() => toggle(d.id)} />
              <span>
                <strong>{d.title}</strong>
                <span className="hint">{d.isFile ? "Your uploaded file" : d.changed || d.kind === "custom" ? "Your wording" : "The app's wording"}</span>
              </span>
            </label>
          ))}
          <Link to="/hr/documents">Change the wording or add your own</Link>
        </fieldset>

        <div className="stack" style={{ gap: "0.5rem" }}>
          <button className="btn btn-block" type="submit" disabled={busy}>
            Get the link
          </button>
          {business?.plan?.status !== "practice" && (
            <button className="btn btn-secondary btn-block" type="button" disabled={busy} onClick={(e) => submit(e as unknown as FormEvent, true)}>
              Email them the link
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
