import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  EMPTY_HR_CONTACT,
  EMPTY_I9_SECTION1,
  EMPTY_W9,
  FILING_STATUSES,
  FILING_STATUS_LABELS,
  I9_STATUSES,
  I9_STATUS_LABELS,
  NO_STATE_W4,
  PAYROLL_STATES,
  STATE_FORMS,
  W9_CLASSES,
  W9_CLASS_LABELS,
  hrSubmitProblems,
  normalizeEin,
  normalizeSsn,
  parseDollars,
  payrollState,
  type FilingStatus,
  type HrAnswers,
  type HrContact,
  type HrI9Section1,
  type HrPayMethod,
  type HrW9,
  type StateW4,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { SignaturePad } from "../components/SignaturePad";
import { StateFormSection, type StateW4Text } from "../components/StateFormSection";
import { fileToBase64 } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { hrLink, type HrLinkInfo } from "../lib/hr";

/** Field ids for error links ("contact.zip" -> "f-contact-zip"). */
const fid = (key: string) => `f-${key.replace(/\./g, "-")}`;
const dollars = (c: number) => (c ? (c / 100).toFixed(2) : "");

interface W4Text {
  filingStatus: FilingStatus;
  multipleJobs: boolean;
  dependents: string;
  otherIncome: string;
  deductions: string;
  extra: string;
  exempt: boolean;
}

const stText = (w: StateW4): StateW4Text => ({
  onFile: w.onFile, status: w.status, allowances: w.allowances ? String(w.allowances) : "", allowances2: w.allowances2 ? String(w.allowances2) : "",
  allowances3: w.allowances3 ? String(w.allowances3) : "", allowances4: w.allowances4 ? String(w.allowances4) : "", allowanceAmount: dollars(w.allowanceCents),
  percentBps: w.percentBps ? String(w.percentBps) : "", extra: dollars(w.extraCents), exempt: w.exempt, locality: w.locality ?? "", localExtra: dollars(w.localExtraCents ?? 0), rateTable: w.rateTable ?? "",
});

/** What's kept while they fill it in (see saveDraft). */
interface HireDraft {
  contact: HrContact;
  w4: W4Text;
  stateW4: StateW4Text;
  i9: HrI9Section1;
  w9: HrW9;
  pay: HrPayMethod;
  licenseNumber: string;
  licenseState: string;
  agreed: string[];
}

/**
 * The new hire's own page: their contact details, tax forms (W-4 and the state's form, or W-9),
 * Form I-9 Section 1, how they're paid, license and insurance copies, and the documents to sign.
 * No sign-in: the private link's token (after "#") is the key. Made for a phone.
 */
export function HrPacketPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<HrLinkInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contact, setContact] = useState<HrContact>(EMPTY_HR_CONTACT);
  const [w4, setW4] = useState<W4Text>({ filingStatus: "single", multipleJobs: false, dependents: "", otherIncome: "", deductions: "", extra: "", exempt: false });
  const [st, setSt] = useState<StateW4Text>(stText(NO_STATE_W4));
  const [i9, setI9] = useState<HrI9Section1>(EMPTY_I9_SECTION1);
  const [w9, setW9] = useState<HrW9>(EMPTY_W9);
  const [pay, setPay] = useState<HrPayMethod>({ method: "direct_deposit", holder: "", accountType: "checking" });
  const [taxId, setTaxId] = useState("");
  const [routing, setRouting] = useState("");
  const [account, setAccount] = useState("");
  const [licenseNumber, setLicenseNumber] = useState("");
  const [licenseState, setLicenseState] = useState("");
  const [agreed, setAgreed] = useState<string[]>([]);
  const [attest, setAttest] = useState(false);
  const [sig, setSig] = useState<{ name: string; method: "typed" | "drawn"; drawing: string }>({ name: "", method: "typed", drawing: "" });
  const [files, setFiles] = useState<HrLinkInfo["files"]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [sendError, setSendError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [save, setSave] = useState<"idle" | "saved" | "offline">("idle");
  const [restored, setRestored] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = "Your new-hire paperwork";
    if (!token) {
      setLoadError("This link is not complete. Please open the whole link from your email, or ask for a new one.");
      return;
    }
    hrLink
      .open(token)
      .then((r) => {
        setInfo(r);
        setFiles(r.files);
        document.title = `New-hire paperwork for ${r.business}`;
        const a = r.answers;
        if (a) {
          setContact(a.contact);
          if (a.w4) setW4({ filingStatus: a.w4.filingStatus, multipleJobs: a.w4.multipleJobs, dependents: dollars(a.w4.dependentsCents), otherIncome: dollars(a.w4.otherIncomeCents), deductions: dollars(a.w4.deductionsCents), extra: dollars(a.w4.extraCents), exempt: a.w4.exempt });
          if (a.stateW4) setSt(stText({ ...NO_STATE_W4, ...a.stateW4 }));
          if (a.i9) setI9(a.i9);
          if (a.w9) setW9(a.w9);
          setPay(a.pay);
          setLicenseNumber(a.licenseNumber);
          setLicenseState(a.licenseState);
          setAgreed(a.agreed);
        }
        const d = r.draft as HireDraft | null;
        if (d) {
          setContact({ ...EMPTY_HR_CONTACT, ...d.contact });
          setW4((x) => ({ ...x, ...d.w4 }));
          setSt((x) => ({ ...x, ...d.stateW4 }));
          setI9({ ...EMPTY_I9_SECTION1, ...d.i9 });
          setW9({ ...EMPTY_W9, ...d.w9 });
          setPay(d.pay);
          setLicenseNumber(d.licenseNumber);
          setLicenseState(d.licenseState);
          setAgreed(d.agreed.filter((id) => r.documents.some((x) => x.id === id)));
          setRestored(true);
        } else if (!a) {
          setContact({ ...EMPTY_HR_CONTACT, legalName: r.name, email: r.email, state: r.workState });
          setW9({ ...EMPTY_W9, name: r.name });
          setPay((p) => ({ ...p, holder: r.name }));
          setLicenseState(r.workState);
        }
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This link is not available."));
  }, [token]);

  // Saved as they go, so closing the page loses nothing. Not the Social Security, tax ID or bank numbers, or the signature.
  const draft = JSON.stringify({ contact, w4, stateW4: st, i9, w9, pay, licenseNumber, licenseState, agreed } satisfies HireDraft);
  const lastSaved = useRef<string | null>(null);
  const saving = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;
  const ready = !!info && !done;
  const flush = useCallback(async () => {
    if (saving.current || lastSaved.current === latest.current) return;
    saving.current = true;
    const sent = latest.current;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      await hrLink.saveDraft(token, JSON.parse(sent), ctl.signal);
      lastSaved.current = sent;
      // Something typed while it was saving isn't saved yet: don't say it is.
      setSave(latest.current === sent ? "saved" : "idle");
    } catch {
      setSave("offline");
    } finally {
      clearTimeout(timer);
      saving.current = false;
    }
  }, [token]);
  useEffect(() => {
    if (!ready) return;
    // What the page opened with isn't a change.
    if (lastSaved.current === null) {
      lastSaved.current = draft;
      return;
    }
    if (lastSaved.current !== draft) setSave((s) => (s === "saved" ? "idle" : s));
    const t = setTimeout(() => void flush(), 1500);
    return () => clearTimeout(t);
  }, [draft, ready, flush]);
  useEffect(() => {
    if (!ready) return;
    const now = () => void flush();
    const every = setInterval(now, 5000);
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    window.addEventListener("pagehide", now);
    return () => {
      clearInterval(every);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("pagehide", now);
    };
  }, [ready, flush]);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  if (loadError)
    return (
      <main className="booking stack" id="main">
        <h1>Your new-hire paperwork</h1>
        <Alert kind="error">{loadError}</Alert>
        <PoweredBy />
      </main>
    );
  if (!info)
    return (
      <main className="booking" id="main">
        <p role="status">Loading your paperwork…</p>
      </main>
    );

  const employee = info.kind === "employee";
  const stateName = payrollState(info.workState)?.name ?? info.workState;
  const err = (k: string) => problems[k];
  const setC = (patch: Partial<HrContact>) => setContact((c) => ({ ...c, ...patch }));

  /** What they typed, as the server takes it, plus any money amounts that aren't numbers. */
  function build(): { answers: HrAnswers; local: Record<string, string> } {
    const local: Record<string, string> = {};
    const money = (key: string, v: string) => {
      const c = parseDollars(v || "0");
      if (c === null) {
        local[key] = "Enter a dollar amount, like 25.00, or leave it empty.";
        return 0;
      }
      return c;
    };
    const whole = (v: string) => {
      const n = Number(v || "0");
      if (!Number.isInteger(n) || n < 0 || n > 99) {
        local.stateW4 = "Enter allowances as a whole number from 0 to 99.";
        return 0;
      }
      return n;
    };
    const sf = STATE_FORMS[info!.workState];
    const stateW4: StateW4 | undefined = employee
      ? sf?.form && st.onFile
        ? {
            ...NO_STATE_W4,
            onFile: true,
            status: sf.statuses.length ? st.status : "",
            allowances: whole(st.allowances),
            allowances2: whole(st.allowances2),
            allowances3: whole(st.allowances3),
            allowances4: whole(st.allowances4),
            allowanceCents: money("stateW4", st.allowanceAmount),
            percentBps: st.exempt ? 0 : Number(st.percentBps || "0"),
            extraCents: money("stateW4", st.extra),
            exempt: st.exempt,
            locality: sf.localities ? st.locality : "",
            localExtraCents: sf.localExtra && st.locality ? money("stateW4", st.localExtra) : 0,
            rateTable: (sf.fields.some((x) => x.field === "rateTable") ? st.rateTable : "") as StateW4["rateTable"],
          }
        : sf?.localities && st.locality
          ? { ...NO_STATE_W4, locality: st.locality }
          : NO_STATE_W4
      : undefined;
    const answers: HrAnswers = {
      contact,
      ...(employee
        ? {
            w4: {
              filingStatus: w4.filingStatus,
              multipleJobs: w4.multipleJobs,
              exempt: w4.exempt,
              dependentsCents: money("w4.dependentsCents", w4.dependents),
              otherIncomeCents: money("w4.otherIncomeCents", w4.otherIncome),
              deductionsCents: money("w4.deductionsCents", w4.deductions),
              extraCents: money("w4.extraCents", w4.extra),
            },
            stateW4,
            i9,
          }
        : { w9 }),
      pay,
      licenseNumber,
      licenseState,
      agreed,
    };
    return { answers, local };
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    setSendError(null);
    const { answers, local } = build();
    const signature = sig.method === "drawn" ? sig : { name: sig.name, method: "typed" as const };
    const body = { token, answers, taxId, routing, account, signature, attest };
    const found = {
      ...hrSubmitProblems(
        body,
        {
          kind: info!.kind, today: info!.today, docIds: info!.documents.map((d) => d.id), hasTaxId: info!.hasTaxId, hasAccount: info!.hasAccount,
          askLicense: info!.askLicense, askInsurance: info!.askInsurance,
          files: { license: files.filter((f) => f.kind === "license").length, insurance: files.filter((f) => f.kind === "insurance").length },
        },
        (v) => !!normalizeSsn(v),
        (v) => !!normalizeEin(v),
      ),
      ...local,
    };
    setProblems(found);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }
    setBusy(true);
    try {
      await hrLink.submit(body);
      setDone(true);
      history.replaceState(null, "", window.location.pathname);
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code === "form_problems") {
        setProblems((e2.data.problems as Record<string, string>) ?? {});
        requestAnimationFrame(() => summaryRef.current?.focus());
      } else setSendError(e2 instanceof ApiError ? e2.message : "Your paperwork could not be sent. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const problemList = Object.entries(problems);

  return (
    <main className="booking stack" id="main" style={{ overflowWrap: "anywhere" }}>
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoDataUrl && <img src={info.logoDataUrl} alt="" className="business-logo" />}
        <div>
          <p className="muted" style={{ margin: 0 }}>{info.business}</p>
          <h1 style={{ margin: 0 }}>Your new-hire paperwork</h1>
        </div>
      </header>

      {done ? (
        <section className="card stack" aria-labelledby="done-title">
          <h2 id="done-title" ref={doneRef} tabIndex={-1}>
            Thank you, your paperwork is sent
          </h2>
          <p>{info.business} has it now. {employee ? "On your first day, bring the original documents you'll show for Form I-9 (for example your driver's license and Social Security card, or your passport)." : ""} You can close this page.</p>
        </section>
      ) : (
        <form className="stack" onSubmit={send} noValidate>
          <p>
            Welcome, {info.name.split(" ")[0]}! {info.business} needs a few things before you start{info.jobTitle ? ` as ${info.jobTitle}` : ""} on {longDate(info.startDate)}. It takes about 15
            minutes, and it saves as you go. Have ready: your Social Security number{employee ? "" : " (or your business's EIN)"}, your bank's routing and account numbers
            {info.askLicense ? ", a photo of your license" : ""}
            {info.askInsurance ? ", a photo of your liability insurance" : ""}. Everything is private and goes only to {info.business}.
          </p>
          {restored && <Alert kind="info">Welcome back. What you filled in before is below. Your {employee ? "Social Security" : "tax"} number, bank numbers and signature weren't kept, to protect you; type those before you send.</Alert>}
          {info.answers && !restored && <Alert kind="info">{info.business} sent this link again so you can fix something. What you filled in before is below.</Alert>}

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

          <fieldset className="card stack">
            <legend className="legend">About you</legend>
            <Field id={fid("contact.legalName")} label="Full legal name" hint="As on your Social Security card." value={contact.legalName} onChange={(e) => setC({ legalName: e.target.value })} error={err("contact.legalName")} autoComplete="name" />
            {employee && <Field id={fid("contact.otherLastNames")} label="Other last names used (optional)" value={contact.otherLastNames} onChange={(e) => setC({ otherLastNames: e.target.value })} />}
            <Field id={fid("contact.street")} label="Street address" value={contact.street} onChange={(e) => setC({ street: e.target.value })} error={err("contact.street")} autoComplete="address-line1" />
            <Field id={fid("contact.apt")} label="Apartment or unit (optional)" value={contact.apt} onChange={(e) => setC({ apt: e.target.value })} autoComplete="address-line2" />
            <Field id={fid("contact.city")} label="City" value={contact.city} onChange={(e) => setC({ city: e.target.value })} error={err("contact.city")} autoComplete="address-level2" />
            <div className="field-pair">
              <StateSelect id={fid("contact.state")} label="State" value={contact.state} onChange={(v) => setC({ state: v })} error={err("contact.state")} />
              <Field id={fid("contact.zip")} label="ZIP code" inputMode="numeric" value={contact.zip} onChange={(e) => setC({ zip: e.target.value })} error={err("contact.zip")} autoComplete="postal-code" />
            </div>
            <Field id={fid("contact.phone")} label="Phone" type="tel" value={contact.phone} onChange={(e) => setC({ phone: e.target.value })} error={err("contact.phone")} autoComplete="tel" />
            <Field id={fid("contact.email")} label="Email" type="email" value={contact.email} onChange={(e) => setC({ email: e.target.value })} error={err("contact.email")} autoComplete="email" />
            {employee && <Field id={fid("contact.dateOfBirth")} label="Date of birth" type="date" max={info.today} value={contact.dateOfBirth} onChange={(e) => setC({ dateOfBirth: e.target.value })} error={err("contact.dateOfBirth")} autoComplete="bday" />}
          </fieldset>

          <fieldset className="card stack">
            <legend className="legend">Emergency contact</legend>
            <Field id={fid("contact.emergencyName")} label="Name" value={contact.emergencyName} onChange={(e) => setC({ emergencyName: e.target.value })} error={err("contact.emergencyName")} />
            <Field id={fid("contact.emergencyRelationship")} label="Relationship to you (optional)" value={contact.emergencyRelationship} onChange={(e) => setC({ emergencyRelationship: e.target.value })} />
            <Field id={fid("contact.emergencyPhone")} label="Phone" type="tel" value={contact.emergencyPhone} onChange={(e) => setC({ emergencyPhone: e.target.value })} error={err("contact.emergencyPhone")} />
          </fieldset>

          {employee ? (
            <>
              <section className="card stack" aria-labelledby="w4-title">
                <h2 id="w4-title">Federal tax withholding (Form W-4)</h2>
                <p className="hint" style={{ margin: 0 }}>
                  This decides how much federal income tax is taken out of each paycheck. Not sure? The IRS's Tax Withholding Estimator at irs.gov/w4app can help.
                </p>
                <Field
                  id={fid("taxId")}
                  label="Social Security number"
                  hint={info.hasTaxId ? "Already on file. Leave empty to keep it, or type it again to change it." : "9 digits, like 123-45-6789."}
                  inputMode="numeric"
                  autoComplete="off"
                  value={taxId}
                  onChange={(e) => setTaxId(e.target.value)}
                  error={err("taxId")}
                />
                <Choices id={fid("w4.filingStatus")} legend="Step 1(c): filing status" error={err("w4.filingStatus")}>
                  {FILING_STATUSES.map((s) => (
                    <label key={s} className="choice compact">
                      <input type="radio" name="w4-status" checked={w4.filingStatus === s} onChange={() => setW4({ ...w4, filingStatus: s })} />
                      <span>{FILING_STATUS_LABELS[s]}</span>
                    </label>
                  ))}
                </Choices>
                <label className="choice">
                  <input type="checkbox" checked={w4.multipleJobs} onChange={() => setW4({ ...w4, multipleJobs: !w4.multipleJobs })} />
                  <span>
                    <strong>Step 2(c): I have two jobs, or I'm married filing jointly and my spouse works</strong>
                    <span className="hint">Check only if the two jobs pay about the same.</span>
                  </span>
                </label>
                <Field id={fid("w4.dependentsCents")} label="Step 3: amount for dependents ($ per year, optional)" inputMode="decimal" value={w4.dependents} onChange={(e) => setW4({ ...w4, dependents: e.target.value })} error={err("w4.dependentsCents")} />
                <Field id={fid("w4.otherIncomeCents")} label="Step 4(a): other income ($ per year, optional)" inputMode="decimal" value={w4.otherIncome} onChange={(e) => setW4({ ...w4, otherIncome: e.target.value })} error={err("w4.otherIncomeCents")} />
                <Field id={fid("w4.deductionsCents")} label="Step 4(b): deductions ($ per year, optional)" inputMode="decimal" value={w4.deductions} onChange={(e) => setW4({ ...w4, deductions: e.target.value })} error={err("w4.deductionsCents")} />
                <Field id={fid("w4.extraCents")} label="Step 4(c): extra withholding ($ per paycheck, optional)" inputMode="decimal" value={w4.extra} onChange={(e) => setW4({ ...w4, extra: e.target.value })} error={err("w4.extraCents")} />
                <label className="choice">
                  <input type="checkbox" checked={w4.exempt} onChange={() => setW4({ ...w4, exempt: !w4.exempt })} />
                  <span>
                    <strong>I claim exemption from federal withholding</strong>
                    <span className="hint">Only if you owed no federal income tax last year and expect to owe none this year. It lasts for this year only.</span>
                  </span>
                </label>
              </section>

              {STATE_FORMS[info.workState] && (
                <div id={fid("stateW4")} tabIndex={-1} className="stack">
                  <StateFormSection name={stateName} code={info.workState} st={st} setSt={(p) => setSt((x) => ({ ...x, ...p }))} you />
                  {err("stateW4") && <span className="error-text">{err("stateW4")}</span>}
                </div>
              )}

              <section className="card stack" aria-labelledby="i9-title">
                <h2 id="i9-title">Form I-9, Section 1: you may work in the U.S.</h2>
                <p className="hint" style={{ margin: 0 }}>Every employer must have this from every new employee. On your first day you'll show your original documents.</p>
                <Choices id={fid("i9.status")} legend="I am:" error={err("i9.status")}>
                  {I9_STATUSES.map((s) => (
                    <label key={s} className="choice compact">
                      <input type="radio" name="i9-status" checked={i9.status === s} onChange={() => setI9({ ...i9, status: s })} />
                      <span>{I9_STATUS_LABELS[s]}</span>
                    </label>
                  ))}
                </Choices>
                {i9.status === "permanent_resident" && <Field id={fid("i9.uscisNumber")} label="USCIS number (A-Number)" value={i9.uscisNumber} onChange={(e) => setI9({ ...i9, uscisNumber: e.target.value })} error={err("i9.uscisNumber")} />}
                {i9.status === "authorized" && (
                  <>
                    <Field id={fid("i9.workUntil")} label="My work authorization ends on" type="date" disabled={i9.noEndDate} value={i9.workUntil} onChange={(e) => setI9({ ...i9, workUntil: e.target.value })} error={err("i9.workUntil")} />
                    <label className="choice">
                      <input type="checkbox" checked={i9.noEndDate} onChange={() => setI9({ ...i9, noEndDate: !i9.noEndDate, workUntil: "" })} />
                      <span>It doesn't end (N/A)</span>
                    </label>
                    <Choices id={fid("i9.numberKind")} legend="I'll give one of these" error={err("i9.numberKind")}>
                      {([["uscis", "USCIS number (A-Number)"], ["i94", "Form I-94 admission number"], ["passport", "Foreign passport number and country"]] as const).map(([k, label]) => (
                        <label key={k} className="choice compact">
                          <input type="radio" name="i9-number" checked={i9.numberKind === k} onChange={() => setI9({ ...i9, numberKind: k })} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </Choices>
                    {i9.numberKind === "uscis" && <Field id={fid("i9.uscisNumber")} label="USCIS number (A-Number)" value={i9.uscisNumber} onChange={(e) => setI9({ ...i9, uscisNumber: e.target.value })} error={err("i9.uscisNumber")} />}
                    {i9.numberKind === "i94" && <Field id={fid("i9.i94Number")} label="Form I-94 admission number" value={i9.i94Number} onChange={(e) => setI9({ ...i9, i94Number: e.target.value })} error={err("i9.i94Number")} />}
                    {i9.numberKind === "passport" && (
                      <>
                        <Field id={fid("i9.passportNumber")} label="Foreign passport number" value={i9.passportNumber} onChange={(e) => setI9({ ...i9, passportNumber: e.target.value })} error={err("i9.passportNumber")} />
                        <Field id={fid("i9.passportCountry")} label="Country of issuance" value={i9.passportCountry} onChange={(e) => setI9({ ...i9, passportCountry: e.target.value })} error={err("i9.passportCountry")} />
                      </>
                    )}
                  </>
                )}
                <label className="choice">
                  <input type="checkbox" checked={i9.preparerUsed} onChange={() => setI9({ ...i9, preparerUsed: !i9.preparerUsed })} />
                  <span>Someone helped me fill this in (a preparer or translator)</span>
                </label>
                {i9.preparerUsed && (
                  <>
                    <Field id={fid("i9.preparerName")} label="Their name" value={i9.preparerName} onChange={(e) => setI9({ ...i9, preparerName: e.target.value })} error={err("i9.preparerName")} />
                    <Field id={fid("i9.preparerAddress")} label="Their address" value={i9.preparerAddress} onChange={(e) => setI9({ ...i9, preparerAddress: e.target.value })} error={err("i9.preparerAddress")} />
                  </>
                )}
              </section>
            </>
          ) : (
            <section className="card stack" aria-labelledby="w9-title">
              <h2 id="w9-title">Your tax details (Form W-9)</h2>
              <p className="hint" style={{ margin: 0 }}>As a contractor, no taxes are taken out of your pay. {info.business} uses this for your Form 1099-NEC.</p>
              <Field id={fid("w9.name")} label="Name, as on your income tax return" value={w9.name} onChange={(e) => setW9({ ...w9, name: e.target.value })} error={err("w9.name")} />
              <Field id={fid("w9.businessName")} label="Business name, if different (optional)" value={w9.businessName} onChange={(e) => setW9({ ...w9, businessName: e.target.value })} />
              <Choices id={fid("w9.taxClass")} legend="Federal tax classification" error={err("w9.taxClass")}>
                {W9_CLASSES.map((c) => (
                  <label key={c} className="choice compact">
                    <input type="radio" name="w9-class" checked={w9.taxClass === c} onChange={() => setW9({ ...w9, taxClass: c, taxIdKind: c === "individual" ? w9.taxIdKind : "ein" })} />
                    <span>{W9_CLASS_LABELS[c]}</span>
                  </label>
                ))}
              </Choices>
              {w9.taxClass === "llc" && (
                <Choices id={fid("w9.llcClass")} legend="The LLC is taxed as" error={err("w9.llcClass")}>
                  {([["C", "C corporation"], ["S", "S corporation"], ["P", "Partnership"]] as const).map(([k, label]) => (
                    <label key={k} className="choice compact">
                      <input type="radio" name="w9-llc" checked={w9.llcClass === k} onChange={() => setW9({ ...w9, llcClass: k })} />
                      <span>{label}</span>
                    </label>
                  ))}
                </Choices>
              )}
              {w9.taxClass === "other" && <Field id={fid("w9.otherClass")} label="What kind" value={w9.otherClass} onChange={(e) => setW9({ ...w9, otherClass: e.target.value })} error={err("w9.otherClass")} />}
              <Choices id={fid("w9.taxIdKind")} legend="Tax number" error={err("w9.taxIdKind")}>
                {([["ssn", "My Social Security number"], ["ein", "My business's EIN"]] as const).map(([k, label]) => (
                  <label key={k} className="choice compact">
                    <input type="radio" name="w9-tin" checked={w9.taxIdKind === k} onChange={() => setW9({ ...w9, taxIdKind: k })} />
                    <span>{label}</span>
                  </label>
                ))}
              </Choices>
              <Field
                id={fid("taxId")}
                label={w9.taxIdKind === "ein" ? "EIN" : "Social Security number"}
                hint={info.hasTaxId ? "Already on file. Leave empty to keep it, or type it again to change it." : w9.taxIdKind === "ein" ? "9 digits, like 12-3456789." : "9 digits, like 123-45-6789."}
                inputMode="numeric"
                autoComplete="off"
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
                error={err("taxId")}
              />
              <label className="choice">
                <input type="checkbox" checked={w9.backupWithholding} onChange={() => setW9({ ...w9, backupWithholding: !w9.backupWithholding })} />
                <span>
                  <strong>The IRS has told me I'm subject to backup withholding</strong>
                  <span className="hint">Most people leave this unchecked.</span>
                </span>
              </label>
            </section>
          )}

          <fieldset className="card stack">
            <legend className="legend">How you're paid</legend>
            <div className="choice-list compact-list">
              <label className="choice compact">
                <input type="radio" name="pay-method" checked={pay.method === "direct_deposit"} onChange={() => setPay({ ...pay, method: "direct_deposit" })} />
                <span>Direct deposit to my bank account</span>
              </label>
              <label className="choice compact">
                <input type="radio" name="pay-method" checked={pay.method === "check"} onChange={() => setPay({ ...pay, method: "check" })} />
                <span>Paper check</span>
              </label>
            </div>
            {pay.method === "direct_deposit" && (
              <>
                <Field id={fid("pay.holder")} label="Name on the account" value={pay.holder} onChange={(e) => setPay({ ...pay, holder: e.target.value })} error={err("pay.holder")} />
                <Choices legend="Account type">
                  {(["checking", "savings"] as const).map((k) => (
                    <label key={k} className="choice compact">
                      <input type="radio" name="pay-type" checked={pay.accountType === k} onChange={() => setPay({ ...pay, accountType: k })} />
                      <span>{k === "checking" ? "Checking" : "Savings"}</span>
                    </label>
                  ))}
                </Choices>
                <Field
                  id={fid("routing")}
                  label="Routing number"
                  hint={info.hasAccount ? "Already on file. Leave both numbers empty to keep them." : "9 digits, at the bottom left of a check."}
                  inputMode="numeric"
                  autoComplete="off"
                  value={routing}
                  onChange={(e) => setRouting(e.target.value)}
                  error={err("routing")}
                />
                <Field id={fid("account")} label="Account number" inputMode="numeric" autoComplete="off" value={account} onChange={(e) => setAccount(e.target.value)} error={err("account")} />
              </>
            )}
          </fieldset>

          {(info.askLicense || info.askInsurance) && (
            <section className="card stack" aria-labelledby="copies-title">
              <h2 id="copies-title">Copies {info.business} needs</h2>
              {info.askLicense && (
                <>
                  <div className="field-pair">
                    <Field label="License or certification number (optional)" value={licenseNumber} onChange={(e) => setLicenseNumber(e.target.value)} />
                    <StateSelect id="hire-license-state" label="Issued by (state)" value={licenseState} onChange={setLicenseState} />
                  </div>
                  <Upload id={fid("license")} kind="license" label="License or certification" token={token} files={files} setFiles={setFiles} error={err("license")} />
                </>
              )}
              {info.askInsurance && <Upload id={fid("insurance")} kind="insurance" label="Liability insurance" token={token} files={files} setFiles={setFiles} error={err("insurance")} />}
            </section>
          )}

          {info.documents.length > 0 && (
            <section className="stack" aria-labelledby="docs-title">
              <h2 id="docs-title">Read and agree</h2>
              {info.documents.map((d) => (
                <article key={d.id} className="card stack" aria-labelledby={`doc-${d.id}`}>
                  <h3 id={`doc-${d.id}`} style={{ margin: 0 }}>{d.title}</h3>
                  {d.text !== null ? (
                    <div className="consent-text" tabIndex={0} role="region" aria-label={`${d.title} wording`} style={{ maxHeight: "18rem", overflowY: "auto" }}>
                      {d.text.split(/\n{2,}/).map((p, i) => (
                        <p key={i}>{p}</p>
                      ))}
                    </div>
                  ) : (
                    <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => hrLink.openDocument(token, d.id).catch(() => setSendError("That document could not be opened. Please try again."))}>
                      Open {d.title}
                    </button>
                  )}
                  <div id={fid(`doc.${d.id}`)} tabIndex={-1}>
                    <label className="choice">
                      <input
                        type="checkbox"
                        checked={agreed.includes(d.id)}
                        onChange={(e) => setAgreed(e.target.checked ? [...agreed, d.id] : agreed.filter((x) => x !== d.id))}
                        aria-describedby={err(`doc.${d.id}`) ? `doc-${d.id}-error` : undefined}
                      />
                      <span>I have read and agree to the {d.title.toLowerCase()}.</span>
                    </label>
                    {err(`doc.${d.id}`) && (
                      <span id={`doc-${d.id}-error`} className="error-text">
                        {err(`doc.${d.id}`)}
                      </span>
                    )}
                  </div>
                </article>
              ))}
            </section>
          )}

          <fieldset className="card stack">
            <legend className="legend">Sign</legend>
            <div id={fid("attest")} tabIndex={-1}>
              <label className="choice">
                <input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} aria-describedby={err("attest") ? "attest-error" : undefined} />
                <span>
                  {employee
                    ? "Under penalties of perjury, I declare that my W-4 is true, correct and complete. I am aware that federal law provides for imprisonment and/or fines for false statements, or the use of false documents, in connection with Form I-9. I attest that I am who I say I am and that my I-9 answers are true."
                    : "Under penalties of perjury, I certify that the tax number I gave is correct, that I am a U.S. citizen or other U.S. person, and (unless I checked the box above) that I am not subject to backup withholding."}
                </span>
              </label>
              {err("attest") && (
                <span id="attest-error" className="error-text">
                  {err("attest")}
                </span>
              )}
            </div>
            <Choices legend="How do you want to sign?">
              <label className="choice compact">
                <input type="radio" name="sign-method" checked={sig.method === "typed"} onChange={() => setSig({ ...sig, method: "typed" })} />
                <span>Type my name</span>
              </label>
              <label className="choice compact">
                <input type="radio" name="sign-method" checked={sig.method === "drawn"} onChange={() => setSig({ ...sig, method: "drawn" })} />
                <span>Draw my signature</span>
              </label>
            </Choices>
            {sig.method === "drawn" && (
              <div className="stack" style={{ gap: "0.5rem" }}>
                <p id="draw-hint" className="hint" style={{ margin: 0 }}>
                  Draw with your finger, a stylus or the mouse in the box below.
                </p>
                <SignaturePad id={fid("signature.drawing")} value={sig.drawing} onChange={(d) => setSig((x) => ({ ...x, drawing: d }))} error={err("signature.drawing")} describedBy="draw-hint" />
              </div>
            )}
            <Field
              id={fid("signature.name")}
              label="Your full name"
              hint={sig.method === "drawn" ? "Under your signature, so we know who signed." : "Typing your name here is your signature on every form and document above."}
              value={sig.name}
              onChange={(e) => setSig({ ...sig, name: e.target.value })}
              error={err("signature.name")}
              autoComplete="name"
            />
            <p style={{ margin: 0 }}>Date: {longDate(info.today)}</p>
            {sendError && <Alert kind="error">{sendError}</Alert>}
            <p role="status" className="hint" style={{ margin: 0 }}>
              {save === "saved" ? "Saved. You can close this page and finish later with the same link." : save === "offline" ? "Not saved yet: check your connection. We'll keep trying while this page is open." : ""}
            </p>
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Sign and send"}
            </button>
          </fieldset>
          {info.phone && <p className="hint">Questions? Call {info.business} at {info.phone}.</p>}
        </form>
      )}
      <PoweredBy />
    </main>
  );
}

function Choices({ id, legend, error, children }: { id?: string; legend: string; error?: string; children: ReactNode }) {
  const errId = id ? `${id}-error` : undefined;
  return (
    <fieldset id={id} tabIndex={id ? -1 : undefined} aria-describedby={error ? errId : undefined}>
      <legend className="legend">{legend}</legend>
      <div className="choice-list compact-list">{children}</div>
      {error && (
        <span id={errId} className="error-text">
          {error}
        </span>
      )}
    </fieldset>
  );
}

function StateSelect({ id, label, value, onChange, error }: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}>
        <option value="">Choose</option>
        {PAYROLL_STATES.map((s) => (
          <option key={s.code} value={s.code}>
            {s.name}
          </option>
        ))}
      </select>
      {error && (
        <span id={`${id}-error`} className="error-text">
          {error}
        </span>
      )}
    </div>
  );
}

/** A photo or PDF the new hire adds (license or insurance), with its expiration date. */
function Upload({ id, kind, label, token, files, setFiles, error }: { id: string; kind: "license" | "insurance"; label: string; token: string; files: HrLinkInfo["files"]; setFiles: (f: HrLinkInfo["files"]) => void; error?: string }) {
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const mine = files.filter((f) => f.kind === kind);
  async function add(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await hrLink.addFile(token, { kind, label, expiresOn: expires || null, dataBase64: await fileToBase64(file) });
      setFiles([...files, { id: r.id, kind, label, expiresOn: expires || null }]);
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "That file could not be added. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function remove(fileId: string) {
    try {
      await hrLink.removeFile(token, fileId);
      setFiles(files.filter((f) => f.id !== fileId));
    } catch {
      setMsg("That file could not be removed. Please try again.");
    }
  }
  return (
    <div className="stack" id={id} tabIndex={-1} style={{ gap: "0.5rem" }}>
      <strong>{label}</strong>
      {mine.length > 0 && (
        <ul className="stack" style={{ margin: 0, paddingLeft: "1.2rem" }}>
          {mine.map((f) => (
            <li key={f.id}>
              Added{f.expiresOn ? `, expires ${longDate(f.expiresOn)}` : ""}.{" "}
              <button type="button" className="btn btn-secondary" onClick={() => remove(f.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <Field label={`${label}: expiration date (optional)`} type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
      <div className="field">
        <label htmlFor={`${id}-file`}>{mine.length ? "Add another photo or PDF" : "Add a photo or PDF"}</label>
        <input id={`${id}-file`} type="file" accept="image/*,application/pdf" disabled={busy} onChange={(e) => add(e.target.files?.[0]).then(() => (e.target.value = ""))} aria-describedby={error ? `${id}-error` : undefined} />
      </div>
      {busy && <p role="status">Adding…</p>}
      {msg && <Alert kind="error">{msg}</Alert>}
      {error && (
        <span id={`${id}-error`} className="error-text">
          {error}
        </span>
      )}
    </div>
  );
}
