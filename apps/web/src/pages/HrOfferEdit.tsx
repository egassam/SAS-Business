import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import {
  EMPTY_HR_OFFER_DETAILS, HR_KIND_LABELS, HR_OFFER_REPLY_DAYS, PAYROLL_STATES, cleanOfferDetails, hrOfferLetter, hrOfferProblems, hrOfferRows, offerDocKind, parseDollars,
  type HrKind, type HrOfferDetails,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { OfferLetter, OfferLinkBox, OfferRows } from "../components/OfferParts";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { fileToBase64 } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { addDays, todayIn } from "../lib/dates";
import { hr, type HrDocument } from "../lib/hr";
import { hrOffers, offerLinkUrl, type HrOfferDetail } from "../lib/hrOffers";

const fid = (k: string) => `offer-${k}`;
const amount = (c: number) => (c ? (c / 100).toFixed(2) : "");

/** Make an offer, or change one that was sent (they get a new link; the old one stops working). */
export function HrOfferEdit() {
  const { offerId } = useParams();
  const { business } = useCurrentBusiness();
  const businessId = business?.id;
  const today = todayIn(business?.timezone);
  const [offer, setOffer] = useState<HrOfferDetail | null>(null);
  const [kind, setKind] = useState<HrKind>("employee");
  const [f, setF] = useState({ name: "", email: "", jobTitle: "", startDate: "", workState: "", hourly: "", salary: "", perService: "", commission: "", replyBy: "", message: "" });
  const [details, setDetails] = useState<HrOfferDetails>(EMPTY_HR_OFFER_DETAILS);
  const [file, setFile] = useState<File | null>(null);
  const [dropFile, setDropFile] = useState(false);
  const [docs, setDocs] = useState<HrDocument[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ id: string; url: string; emailed: boolean; tried: boolean } | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const setD = (patch: Partial<HrOfferDetails>) => setDetails((x) => ({ ...x, ...patch }));

  useEffect(() => {
    if (!businessId) return;
    hr.documents(businessId)
      .then((r) => setDocs(r.documents))
      .catch(() => setError("Could not load your offer letter."));
  }, [businessId]);
  useEffect(() => {
    if (!business || offerId) return;
    setF((x) => ({ ...x, workState: x.workState || business.state || "", replyBy: x.replyBy || addDays(todayIn(business.timezone), HR_OFFER_REPLY_DAYS) }));
  }, [business, offerId]);
  useEffect(() => {
    if (!businessId || !offerId) return;
    hrOffers
      .get(businessId, offerId)
      .then((o) => {
        setKind(o.kind);
        setF({
          name: o.name, email: o.email, jobTitle: o.jobTitle, startDate: o.startDate, workState: o.workState, hourly: amount(o.pay.hourlyCents), salary: amount(o.pay.salaryCents), perService: amount(o.pay.perServiceCents),
          commission: o.pay.commissionBps ? String(o.pay.commissionBps / 100) : "", replyBy: o.replyBy < o.today ? addDays(o.today, HR_OFFER_REPLY_DAYS) : o.replyBy, message: "",
        });
        setDetails(o.details);
        setOffer(o);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load this offer."));
  }, [businessId, offerId]);

  const employee = kind === "employee";
  const pct = Number(f.commission || "0");
  const money = { hourly: parseDollars(f.hourly || "0"), salary: parseDollars(f.salary || "0"), perService: parseDollars(f.perService || "0") };
  const terms = {
    kind, name: f.name.trim(), jobTitle: f.jobTitle.trim(), startDate: f.startDate, workState: f.workState,
    hourlyCents: money.hourly ?? 0, salaryCents: money.salary ?? 0, perServiceCents: money.perService ?? 0, commissionBps: Number.isFinite(pct) ? Math.round(pct * 100) : 0,
  };
  const ready = !!(terms.name && terms.jobTitle && terms.startDate && terms.workState);

  function check(): Record<string, string> {
    const p = hrOfferProblems({ ...terms, email: f.email, replyBy: f.replyBy }, today);
    if (Object.values(money).some((c) => c === null)) p.pay = "Enter pay in dollars, like 25.00.";
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) p.pay = "Enter the commission as a percent from 0 to 100.";
    return p;
  }

  async function submit(e: FormEvent | null, email: boolean) {
    e?.preventDefault();
    setError(null);
    const found = check();
    setProblems(found);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setBusy(true);
    try {
      const { kind: _kind, ...rest } = terms;
      const body = {
        ...rest, email: f.email.trim(), replyBy: f.replyBy, details: cleanOfferDetails(kind, details), message: f.message.trim(),
        ...(file ? { file: { name: file.name, dataBase64: await fileToBase64(file) } } : dropFile ? { file: null } : {}),
        ...(email ? { emailTo: { base: window.location.origin } } : {}),
      };
      const r = offerId ? await hrOffers.change(businessId!, offerId, body) : await hrOffers.create(businessId!, { ...body, kind });
      setSent({ id: r.id, url: offerLinkUrl(r.token), emailed: r.emailed, tried: email });
      window.scrollTo(0, 0);
    } catch (err) {
      if (err instanceof ApiError && err.code === "form_problems") {
        setProblems((err.data.problems as Record<string, string>) ?? {});
        requestAnimationFrame(() => summaryRef.current?.focus());
      } else setError(err instanceof ApiError ? err.message : "The offer was not sent.");
    } finally {
      setBusy(false);
    }
  }

  if (sent)
    return (
      <div className="stack" style={{ overflowWrap: "anywhere" }}>
        <Link to="/hr">← HR</Link>
        <PageTitle>{sent.emailed ? "Offer sent" : "Offer ready"}</PageTitle>
        <Alert kind={sent.tried && !sent.emailed ? "error" : "success"}>
          {sent.emailed ? `The offer was emailed to ${f.email.trim()}.` : sent.tried ? "The email could not be sent. Copy the link below and send it yourself." : `The offer for ${terms.name} is ready. Send them the link.`}
          {offerId ? " The old link no longer works." : ""}
        </Alert>
        <section className="card stack">
          <OfferLinkBox url={sent.url} name={terms.name} replyBy={f.replyBy} />
        </section>
        <p style={{ margin: 0 }}>You're emailed when they answer, if your business email is set up, and it shows in HR.</p>
        <Link className="btn btn-secondary btn-block" to={`/hr/offers/${sent.id}`}>
          Open the offer
        </Link>
      </div>
    );

  const back = offerId ? `/hr/offers/${offerId}` : "/hr";
  const title = offerId ? "Change the offer" : "Make an offer";
  if (offerId && (!offer || (offer.status !== "sent" && offer.status !== "declined")))
    return (
      <div className="stack">
        <Link to={back}>← {offer ? "The offer" : "HR"}</Link>
        <PageTitle>{title}</PageTitle>
        {error ? <Alert kind="error">{error}</Alert> : offer ? <Alert kind="info">This offer was accepted or closed, so it can't be changed.</Alert> : <p role="status">Loading…</p>}
      </div>
    );

  const problemList = Object.entries(problems);
  const doc = docs.find((d) => d.kind === offerDocKind(kind));
  const practice = business?.plan?.status === "practice";
  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <Link to={back}>← {offerId ? "The offer" : "HR"}</Link>
      <PageTitle sub={offerId ? "They get a new link with the changed offer. The old link stops working." : "They read it on their phone from a private link, and accept, decline or ask you a question."}>{title}</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      {problemList.length > 0 && (
        <div className="alert alert-error error-summary" role="alert" tabIndex={-1} ref={summaryRef} aria-labelledby="problems-title">
          <h2 id="problems-title">Please check {problemList.length === 1 ? "this answer" : `these ${problemList.length} answers`}</h2>
          <ul>
            {problemList.map(([k, v]) => (
              <li key={k}>
                <a href={`#${fid(k)}`}>{v}</a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="stack" onSubmit={(e) => submit(e, !practice)} noValidate>
        <fieldset className="card stack">
          <legend className="legend">Who</legend>
          {offerId ? (
            <p style={{ margin: 0 }}>{HR_KIND_LABELS[kind]}</p>
          ) : (
            <div className="choice-list compact-list">
              {(["employee", "contractor"] as const).map((k) => (
                <label key={k} className="choice compact">
                  <input type="radio" name="offer-kind" checked={kind === k} onChange={() => setKind(k)} />
                  <span>{HR_KIND_LABELS[k]}</span>
                </label>
              ))}
            </div>
          )}
          <Field id={fid("name")} label="Name" value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} error={problems.name} autoComplete="off" />
          <Field id={fid("email")} label="Email" type="email" value={f.email} maxLength={254} onChange={(e) => set({ email: e.target.value })} error={problems.email} autoComplete="off" />
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">{employee ? "The job" : "The work"}</legend>
          <Field id={fid("jobTitle")} label={employee ? "Job title" : "Kind of work"} value={f.jobTitle} maxLength={120} onChange={(e) => set({ jobTitle: e.target.value })} error={problems.jobTitle} hint={employee ? "For example Massage therapist or Front desk." : "For example massage therapy."} />
          <Field id={fid("startDate")} label="Start date" type="date" value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} error={problems.startDate} />
          <div className="field">
            <label htmlFor={fid("workState")}>State they'll work in</label>
            <select id={fid("workState")} value={f.workState} onChange={(e) => set({ workState: e.target.value })} aria-invalid={problems.workState ? true : undefined} aria-describedby={problems.workState ? `${fid("workState")}-error` : undefined}>
              <option value="">Choose</option>
              {PAYROLL_STATES.map((s) => (
                <option key={s.code} value={s.code}>
                  {s.name}
                </option>
              ))}
            </select>
            {problems.workState && <span id={`${fid("workState")}-error`} className="error-text">{problems.workState}</span>}
          </div>
          <TextArea label={employee ? "Schedule (optional)" : "When the work is (optional)"} rows={2} maxLength={1000} value={details.schedule} onChange={(e) => setD({ schedule: e.target.value })} hint={employee ? "Full or part time, hours a week and usual days." : "For example weekends, or as clients book."} />
          <Field label={employee ? "Where they'll work (optional)" : "Where the work is (optional)"} maxLength={300} value={details.location} onChange={(e) => setD({ location: e.target.value })} />
          {employee && <Field label="Who they'll report to (optional)" maxLength={120} value={details.reportsTo} onChange={(e) => setD({ reportsTo: e.target.value })} />}
        </fieldset>

        <fieldset className="card stack" id={fid("pay")} tabIndex={-1} aria-describedby={`${fid("pay")}-hint${problems.pay ? ` ${fid("pay")}-error` : ""}`}>
          <legend className="legend">Pay</legend>
          <p id={`${fid("pay")}-hint`} className="hint" style={{ margin: 0 }}>Fill in any that apply.</p>
          <div className="field-pair">
            <Field label="Hourly rate ($)" inputMode="decimal" value={f.hourly} onChange={(e) => set({ hourly: e.target.value })} />
            <Field label="Yearly salary ($)" inputMode="decimal" value={f.salary} onChange={(e) => set({ salary: e.target.value })} />
          </div>
          <div className="field-pair">
            <Field label="Per service ($)" inputMode="decimal" value={f.perService} onChange={(e) => set({ perService: e.target.value })} />
            <Field label="Commission (%)" inputMode="decimal" value={f.commission} onChange={(e) => set({ commission: e.target.value })} />
          </div>
          {problems.pay && <span id={`${fid("pay")}-error`} className="error-text">{problems.pay}</span>}
          {employee && <TextArea label="Benefits and extras (optional)" rows={3} maxLength={3000} value={details.benefits} onChange={(e) => setD({ benefits: e.target.value })} hint="Paid time off, health insurance, a signing bonus, discounts and so on." />}
        </fieldset>

        <fieldset className="card stack">
          <legend className="legend">The rest of the offer</legend>
          <TextArea label="What the offer depends on (optional)" rows={2} maxLength={2000} value={details.conditions} onChange={(e) => setD({ conditions: e.target.value })} hint="For example a current license, a background check or references." />
          <TextArea label="Personal note (optional)" rows={3} maxLength={2000} value={details.note} onChange={(e) => setD({ note: e.target.value })} hint="Shown at the top of the offer." />
          {offer?.file && !file && (
            <label className="choice">
              <input type="checkbox" checked={!dropFile} onChange={(e) => setDropFile(!e.target.checked)} />
              <span>Keep the attached PDF: {offer.file.name}</span>
            </label>
          )}
          <div className="field">
            <label htmlFor={fid("file")}>{offer?.file ? "Attach a different PDF (optional)" : "Attach a PDF (optional)"}</label>
            <span id={`${fid("file")}-hint`} className="hint">Such as a job description or benefits summary. Up to 8 MB.</span>
            <input id={fid("file")} type="file" accept="application/pdf" aria-describedby={`${fid("file")}-hint`} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <Field id={fid("replyBy")} label="Answer by" type="date" value={f.replyBy} onChange={(e) => set({ replyBy: e.target.value })} error={problems.replyBy} hint="They can accept through the end of this day." />
          {offerId && <TextArea label="Message to them (optional)" rows={3} maxLength={2000} value={f.message} onChange={(e) => set({ message: e.target.value })} hint="Answer their question, or say what changed." />}
        </fieldset>

        <section className="card stack" aria-labelledby="offer-preview">
          <h2 id="offer-preview">What they'll read</h2>
          {ready ? (
            <>
              <OfferRows rows={hrOfferRows(terms, cleanOfferDetails(kind, details))} />
              <details>
                <summary>Read the letter</summary>
                <OfferLetter text={hrOfferLetter(doc?.body, terms, business?.branding.displayName || business?.name || "")} />
              </details>
            </>
          ) : (
            <p style={{ margin: 0 }}>Fill in the name, {employee ? "job title" : "kind of work"}, start date and state to see it here.</p>
          )}
          <Link to="/hr/documents">Change the letter's wording</Link>
        </section>

        <div className="stack" style={{ gap: "0.5rem" }}>
          {!practice && (
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Email the offer"}
            </button>
          )}
          <button className={`btn btn-block${practice ? "" : " btn-secondary"}`} type="button" disabled={busy} onClick={() => submit(null, false)}>
            Get a link to send myself
          </button>
        </div>
      </form>
    </div>
  );
}
