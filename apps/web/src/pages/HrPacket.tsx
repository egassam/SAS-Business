import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import {
  EMPTY_I9_SECTION2,
  FILING_STATUS_LABELS,
  HR_FILE_KINDS,
  HR_FILE_LABELS,
  HR_KIND_LABELS,
  HR_STATUS_LABELS,
  I9_LIST_A,
  I9_LIST_B,
  I9_LIST_C,
  I9_STATUS_LABELS,
  STATE_FORMS,
  W9_CLASS_LABELS,
  formatCents,
  hrPayText,
  newHireRegistry,
  payrollState,
  type HrFileKind,
  type HrI9Section2,
  type I9Document,
} from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { SignatureImage } from "../components/SignaturePad";
import { fileToBase64 } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { longDate } from "../lib/dates";
import { hr, hrLinkUrl, type HrPacketDetail } from "../lib/hr";
import { team, type TeamMember } from "../lib/team";

type Msg = { kind: "success" | "error"; text: string } | null;
const fail = (e: unknown, text: string) => ({ kind: "error" as const, text: e instanceof ApiError ? e.message : text });

/** One new hire's packet: what they sent, the I-9, the new-hire report, copies, and adding them to payroll. */
export function HrPacket() {
  const { packetId = "" } = useParams();
  const { business } = useCurrentBusiness();
  const [p, setP] = useState<HrPacketDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [link, setLink] = useState<string | null>(null);
  const businessId = business?.id;

  const load = useCallback(() => {
    if (!businessId) return;
    hr.packet(businessId, packetId)
      .then(setP)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Could not load this packet."));
  }, [businessId, packetId]);
  useEffect(load, [load]);

  if (loadError)
    return (
      <div className="stack" style={{ overflowWrap: "anywhere" }}>
        <Link to="/hr">← HR</Link>
        <Alert kind="error">{loadError}</Alert>
      </div>
    );
  if (!p || !businessId) return <p role="status">Loading…</p>;

  const a = p.answers;
  const employee = p.kind === "employee";
  const open = p.status === "sent" || p.status === "submitted";

  async function resend(email: boolean) {
    setMsg(null);
    try {
      const r = await hr.resend(businessId!, p!.id, email ? { base: window.location.origin } : undefined);
      setLink(hrLinkUrl(r.token));
      setMsg({ kind: "success", text: email ? (r.emailed ? `A new link was emailed to ${p!.email}.` : "The email could not be sent. Copy the link below.") : "Here's a new link. The old one no longer works." });
      load();
    } catch (e) {
      setMsg(fail(e, "Could not make a new link."));
    }
  }

  async function cancel() {
    if (!window.confirm(`Cancel ${p!.name}'s packet? The link stops working.`)) return;
    try {
      await hr.cancel(businessId!, p!.id);
      setMsg({ kind: "success", text: "Cancelled." });
      load();
    } catch (e) {
      setMsg(fail(e, "Could not cancel."));
    }
  }

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <Link to="/hr">← HR</Link>
      <PageTitle sub={`${HR_KIND_LABELS[p.kind]}${p.jobTitle ? `, ${p.jobTitle}` : ""}. Starts ${longDate(p.startDate)}. Works in ${payrollState(p.workState)?.name ?? p.workState}.`}>{p.name}</PageTitle>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}

      <section className="card stack" aria-labelledby="hp-status">
        <h2 id="hp-status">
          {HR_STATUS_LABELS[p.status]} {p.linkExpired && <span className="badge badge-warn">Link expired</span>}
        </h2>
        {p.toDo.length > 0 ? (
          <ol style={{ margin: 0 }}>
            {p.toDo.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ol>
        ) : (
          p.status === "approved" && <p style={{ margin: 0 }}>Everything is done.</p>
        )}
        <p style={{ margin: 0 }}>Pay: {hrPayText(p.pay)}.</p>
        {p.offerId && (
          <p style={{ margin: 0 }}>
            <Link to={`/hr/offers/${p.offerId}`}>Open the offer they accepted</Link>
          </p>
        )}
        {p.payrollPersonId && (
          <p style={{ margin: 0 }}>
            <Link to={`/payroll/people/${p.payrollPersonId}`}>Open them in payroll</Link>
          </p>
        )}
        {open && (
          <div className="stack" style={{ gap: "0.5rem" }}>
            <button type="button" className="btn btn-secondary btn-block" onClick={() => resend(false)}>
              {p.status === "submitted" ? "Ask them to fix something: get a new link" : "Get a new link"}
            </button>
            {business?.plan?.status !== "practice" && (
              <button type="button" className="btn btn-secondary btn-block" onClick={() => resend(true)}>
                Email them a new link
              </button>
            )}
            <p className="hint" style={{ margin: 0 }}>A new link keeps what they already filled in, so they only change what's needed.</p>
          </div>
        )}
        {link && (
          <div className="stack">
            <label htmlFor="hp-link" style={{ overflowWrap: "anywhere" }}>
              Link for {p.name} (works for 14 days)
            </label>
            <input id="hp-link" readOnly value={link} onFocus={(e) => e.target.select()} />
          </div>
        )}
        {a && (
          <button type="button" className="btn btn-secondary btn-block no-print" onClick={() => window.print()}>
            Print the packet
          </button>
        )}
      </section>

      {a && (
        <>
          <Section id="hp-about" title="About them">
            <Rows
              rows={[
                ["Legal name", a.contact.legalName],
                ["Other last names", a.contact.otherLastNames],
                ["Address", `${a.contact.street}${a.contact.apt ? ` ${a.contact.apt}` : ""}, ${a.contact.city}, ${a.contact.state} ${a.contact.zip}`],
                ["Phone", a.contact.phone],
                ["Email", a.contact.email],
                ["Date of birth", a.contact.dateOfBirth ? longDate(a.contact.dateOfBirth) : ""],
                ["Emergency contact", [a.contact.emergencyName, a.contact.emergencyRelationship, a.contact.emergencyPhone].filter(Boolean).join(", ")],
                ["License", [a.licenseNumber, a.licenseState].filter(Boolean).join(", ")],
              ]}
            />
          </Section>

          <Section id="hp-tax" title={employee ? "Tax forms (W-4)" : "Tax form (W-9)"}>
            <Secret label={employee ? "Social Security number" : a.w9?.taxIdKind === "ein" ? "EIN" : "Social Security number"} masked={p.taxIdMasked} reveal={async () => (await hr.reveal(businessId, p.id, "taxId")).taxId ?? ""} />
            {employee && a.w4 && (
              <Rows
                rows={[
                  ["Filing status", FILING_STATUS_LABELS[a.w4.filingStatus]],
                  ["Step 2(c) checked", a.w4.multipleJobs ? "Yes" : "No"],
                  ["Step 3: dependents", formatCents(a.w4.dependentsCents)],
                  ["Step 4(a): other income", formatCents(a.w4.otherIncomeCents)],
                  ["Step 4(b): deductions", formatCents(a.w4.deductionsCents)],
                  ["Step 4(c): extra per paycheck", formatCents(a.w4.extraCents)],
                  ["Exempt", a.w4.exempt ? "Yes" : "No"],
                  ...(STATE_FORMS[p.workState]?.form ? ([[`State form ${STATE_FORMS[p.workState]!.form}`, a.stateW4?.onFile ? "Filled in (in payroll once added)" : "Not filled in: the state's default applies"]] as Array<[string, string]>) : []),
                ]}
              />
            )}
            {!employee && a.w9 && (
              <Rows
                rows={[
                  ["Name on tax return", a.w9.name],
                  ["Business name", a.w9.businessName],
                  ["Tax classification", a.w9.taxClass ? `${W9_CLASS_LABELS[a.w9.taxClass]}${a.w9.taxClass === "llc" ? ` (${a.w9.llcClass})` : ""}${a.w9.taxClass === "other" ? ` (${a.w9.otherClass})` : ""}` : ""],
                  ["Subject to backup withholding", a.w9.backupWithholding ? "Yes: withhold 24% of payments" : "No"],
                ]}
              />
            )}
          </Section>

          {employee && a.i9 && (
            <Section id="hp-i9-1" title="Form I-9, Section 1 (theirs)">
              <Rows
                rows={[
                  ["Status", a.i9.status ? I9_STATUS_LABELS[a.i9.status] : ""],
                  ["USCIS number", a.i9.uscisNumber],
                  ["Authorized until", a.i9.status === "authorized" ? (a.i9.noEndDate ? "N/A" : a.i9.workUntil ? longDate(a.i9.workUntil) : "") : ""],
                  ["Form I-94 number", a.i9.i94Number],
                  ["Foreign passport", [a.i9.passportNumber, a.i9.passportCountry].filter(Boolean).join(", ")],
                  ["Preparer or translator", a.i9.preparerUsed ? `${a.i9.preparerName}, ${a.i9.preparerAddress}` : "None"],
                ]}
              />
            </Section>
          )}

          <Section id="hp-pay" title="How they're paid">
            {a.pay.method === "check" ? (
              <p style={{ margin: 0 }}>Paper check.</p>
            ) : (
              <>
                <Rows rows={[["Direct deposit to", `${a.pay.holder}, ${a.pay.accountType}`]]} />
                <Secret label="Routing and account numbers" masked={`${p.routingMasked} / ${p.accountMasked}`} reveal={async () => {
                  const r = await hr.reveal(businessId, p.id, "bank");
                  return `Routing ${r.routing}, account ${r.account}`;
                }} />
              </>
            )}
          </Section>

          {p.documents.length > 0 && (
            <Section id="hp-docs" title="Documents they agreed to">
              <ul className="stack" style={{ margin: 0, paddingLeft: "1.2rem" }}>
                {p.documents.map((d) => (
                  <li key={d.id}>
                    <strong>{d.title}</strong>: {d.agreed ? "agreed" : "not agreed"}
                    {d.text !== null ? (
                      <details>
                        <summary>Read what they signed</summary>
                        <div className="consent-text">
                          {d.text.split(/\n{2,}/).map((x, i) => (
                            <p key={i}>{x}</p>
                          ))}
                        </div>
                      </details>
                    ) : (
                      d.docId && (
                        <>
                          {" "}
                          <a href={hr.documentUrl(businessId, d.docId)} target="_blank" rel="noreferrer">
                            Open the file
                          </a>
                        </>
                      )
                    )}
                  </li>
                ))}
              </ul>
              {p.signature && (
                <div className="stack" style={{ gap: "0.25rem" }}>
                  <p style={{ margin: 0 }}>
                    Signed by {p.signature.name} on {longDate(p.signature.signedOn)}, {p.signature.method === "drawn" ? "drawn" : "typed name"}.
                  </p>
                  {p.signature.method === "drawn" && p.signature.drawing && <SignatureImage drawing={p.signature.drawing} name={p.signature.name} />}
                </div>
              )}
            </Section>
          )}
        </>
      )}

      {p.status !== "cancelled" && <Files p={p} businessId={businessId} reload={load} setMsg={setMsg} />}
      {employee && a && <I9Section2Form p={p} businessId={businessId} reload={load} setMsg={setMsg} />}
      {employee && a && <NewHireReport p={p} businessId={businessId} reload={load} setMsg={setMsg} />}
      {p.status === "submitted" && <AddToPayroll p={p} businessId={businessId} reload={load} setMsg={setMsg} />}

      {open && (
        <button type="button" className="btn btn-danger btn-block no-print" onClick={cancel}>
          Cancel this packet
        </button>
      )}
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="card stack" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="stack" style={{ margin: 0, gap: "0.4rem" }}>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k}>
            <dt className="hint">{k}</dt>
            <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A masked number with a Show button (each Show is in the activity log). */
function Secret({ label, masked, reveal }: { label: string; masked: string; reveal: () => Promise<string> }) {
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState(false);
  return (
    <div>
      <p className="hint" style={{ margin: 0 }}>{label}</p>
      <p style={{ margin: 0, overflowWrap: "anywhere" }}>
        {shown ?? (masked || "Not given")}{" "}
        {masked && (
          <button
            type="button"
            className="btn btn-secondary no-print"
            onClick={async () => {
              if (shown) return setShown(null);
              try {
                setShown(await reveal());
              } catch {
                setError(true);
              }
            }}
          >
            {shown ? "Hide" : "Show"}
          </button>
        )}
      </p>
      {error && <Alert kind="error">Could not show it. Please try again.</Alert>}
    </div>
  );
}

interface Part {
  p: HrPacketDetail;
  businessId: string;
  reload: () => void;
  setMsg: (m: Msg) => void;
}

function Files({ p, businessId, reload, setMsg }: Part) {
  const [kind, setKind] = useState<HrFileKind>(p.kind === "employee" ? "license" : "insurance");
  const [label, setLabel] = useState("");
  const [expires, setExpires] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; label: string; expires: string } | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!file) return setMsg({ kind: "error", text: "Choose a photo or PDF." });
    setBusy(true);
    try {
      await hr.addFile(businessId, p.id, { kind, label: label.trim(), expiresOn: expires || null, dataBase64: await fileToBase64(file) });
      setMsg({ kind: "success", text: "Copy added." });
      setLabel("");
      setExpires("");
      setFile(null);
      (e.target as HTMLFormElement).reset();
      reload();
    } catch (err) {
      setMsg(fail(err, "The copy was not added."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="hp-files" title="Copies on file">
      {p.files.length === 0 && <p style={{ margin: 0 }}>None yet.</p>}
      {p.files.length > 0 && (
        <ul className="stack" style={{ margin: 0, paddingLeft: "1.2rem" }}>
          {p.files.map((f) =>
            editing?.id === f.id ? (
              <li key={f.id} className="stack">
                <Field label="Name (optional)" value={editing.label} onChange={(e) => setEditing({ ...editing, label: e.target.value })} />
                <Field label="Expires (optional)" type="date" value={editing.expires} onChange={(e) => setEditing({ ...editing, expires: e.target.value })} />
                <div className="row">
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      try {
                        await hr.saveFile(businessId, p.id, f.id, { label: editing.label.trim(), expiresOn: editing.expires || null });
                        setEditing(null);
                        reload();
                      } catch (err) {
                        setMsg(fail(err, "Could not save."));
                      }
                    }}
                  >
                    Save
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </li>
            ) : (
              <li key={f.id}>
                <a href={hr.fileUrl(businessId, p.id, f.id)} target="_blank" rel="noreferrer">
                  {f.label || HR_FILE_LABELS[f.kind]}
                </a>{" "}
                ({HR_FILE_LABELS[f.kind]}
                {f.expiresOn ? `, expires ${longDate(f.expiresOn)}` : ""}
                {f.fromHire ? ", from them" : ""}){" "}
                {f.state === "expired" && <span className="badge badge-warn">Expired</span>}
                {f.state === "soon" && <span className="badge badge-warn">Expires soon</span>}{" "}
                <span className="row no-print" style={{ display: "inline-flex" }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setEditing({ id: f.id, label: f.label, expires: f.expiresOn ?? "" })}>
                    Change
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={async () => {
                      if (!window.confirm("Remove this copy?")) return;
                      try {
                        await hr.removeFile(businessId, p.id, f.id);
                        reload();
                      } catch (err) {
                        setMsg(fail(err, "Could not remove it."));
                      }
                    }}
                  >
                    Remove
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}
      <form className="stack no-print" onSubmit={add} noValidate>
        <h3 style={{ margin: 0 }}>Add a copy</h3>
        <div className="field">
          <label htmlFor="hp-file-kind">What it is</label>
          <select id="hp-file-kind" value={kind} onChange={(e) => setKind(e.target.value as HrFileKind)}>
            {HR_FILE_KINDS.map((k) => (
              <option key={k} value={k}>
                {HR_FILE_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        <Field label="Name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} hint="For example Kansas massage license." />
        <Field label="Expires (optional)" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
        <div className="field">
          <label htmlFor="hp-file">Photo or PDF</label>
          <input id="hp-file" type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
        {kind === "id_document" && <p className="hint" style={{ margin: 0 }}>If you keep copies of I-9 documents, keep them for every employee, not just some.</p>}
        <button className="btn" type="submit" disabled={busy}>
          Add the copy
        </button>
      </form>
    </Section>
  );
}

function DocFields({ prefix, title, list, doc, set, errors }: { prefix: "docA" | "docB" | "docC"; title: string; list: readonly string[]; doc: I9Document; set: (d: I9Document) => void; errors: Record<string, string> }) {
  const id = `hp-${prefix}`;
  return (
    <fieldset className="stack">
      <legend className="legend">{title}</legend>
      <div className="field">
        <label htmlFor={`${id}-title`}>Document</label>
        <select id={`${id}-title`} value={doc.title} onChange={(e) => set({ ...doc, title: e.target.value })} aria-invalid={errors[`${prefix}.title`] ? true : undefined} aria-describedby={errors[`${prefix}.title`] ? `${id}-title-error` : undefined}>
          <option value="">Choose</option>
          {list.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {errors[`${prefix}.title`] && (
          <span id={`${id}-title-error`} className="error-text">
            {errors[`${prefix}.title`]}
          </span>
        )}
      </div>
      <Field label="Issued by" value={doc.issuer} onChange={(e) => set({ ...doc, issuer: e.target.value })} error={errors[`${prefix}.issuer`]} hint="For example Kansas, or U.S. Department of State." />
      <Field label="Document number" value={doc.number} onChange={(e) => set({ ...doc, number: e.target.value })} error={errors[`${prefix}.number`]} autoComplete="off" />
      <Field label="Expires (leave empty if it doesn't)" type="date" value={doc.expires} onChange={(e) => set({ ...doc, expires: e.target.value })} error={errors[`${prefix}.expires`]} />
    </fieldset>
  );
}

function I9Section2Form({ p, businessId, reload, setMsg }: Part) {
  const [s, setS] = useState<HrI9Section2>(() => p.i9Section2 ?? { ...EMPTY_I9_SECTION2, firstDay: p.startDate });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await hr.saveI9(businessId, p.id, s);
      setMsg({ kind: "success", text: "Form I-9, Section 2 saved." });
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "form_problems") {
        setErrors((err.data.problems as Record<string, string>) ?? {});
        setMsg({ kind: "error", text: "Some answers in Form I-9, Section 2 need attention." });
      } else setMsg(fail(err, "Could not save."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section id="hp-i9-2" title="Form I-9, Section 2 (yours)">
      <p style={{ margin: 0 }}>
        {p.i9Section2At ? `Done on ${longDate(p.i9Section2At.slice(0, 10))}.` : `Due by ${longDate(p.i9Due ?? p.startDate)}: within 3 business days of their first day.`} Look at their original documents in
        person: one from List A, or one from List B and one from List C. Don't ask for specific documents; they choose.
      </p>
      <form className="stack" onSubmit={save} noValidate>
        <Field label="First day of work for pay" type="date" value={s.firstDay} onChange={(e) => setS({ ...s, firstDay: e.target.value })} error={errors.firstDay} />
        <fieldset>
          <legend className="legend">Documents they showed</legend>
          <div className="choice-list compact-list">
            <label className="choice compact">
              <input type="radio" name="i9-list" checked={s.list === "A"} onChange={() => setS({ ...s, list: "A" })} />
              <span>One from List A (for example a U.S. passport)</span>
            </label>
            <label className="choice compact">
              <input type="radio" name="i9-list" checked={s.list === "BC"} onChange={() => setS({ ...s, list: "BC" })} />
              <span>One from List B and one from List C (for example a driver's license and a Social Security card)</span>
            </label>
          </div>
        </fieldset>
        {s.list === "A" ? (
          <DocFields prefix="docA" title="List A document" list={I9_LIST_A} doc={s.docA} set={(d) => setS({ ...s, docA: d })} errors={errors} />
        ) : (
          <>
            <DocFields prefix="docB" title="List B document (who they are)" list={I9_LIST_B} doc={s.docB} set={(d) => setS({ ...s, docB: d })} errors={errors} />
            <DocFields prefix="docC" title="List C document (may work in the U.S.)" list={I9_LIST_C} doc={s.docC} set={(d) => setS({ ...s, docC: d })} errors={errors} />
          </>
        )}
        <Field label="Your name" value={s.examinerName} onChange={(e) => setS({ ...s, examinerName: e.target.value })} error={errors.examinerName} autoComplete="name" />
        <Field label="Your title" value={s.examinerTitle} onChange={(e) => setS({ ...s, examinerTitle: e.target.value })} error={errors.examinerTitle} hint="For example Owner." />
        <Field label="Additional information (optional)" value={s.notes} onChange={(e) => setS({ ...s, notes: e.target.value })} />
        <div>
          <label className="choice">
            <input type="checkbox" checked={s.attest} onChange={() => setS({ ...s, attest: !s.attest })} aria-describedby={errors.attest ? "i9-attest-error" : undefined} />
            <span>
              Under penalties of perjury, I attest that I have examined the documents presented by the employee, that they appear to be genuine and to relate to the employee named, and that to the
              best of my knowledge the employee is authorized to work in the United States.
            </span>
          </label>
          {errors.attest && (
            <span id="i9-attest-error" className="error-text">
              {errors.attest}
            </span>
          )}
        </div>
        <button className="btn" type="submit" disabled={busy}>
          {p.i9Section2 ? "Save changes" : "Save Section 2"}
        </button>
      </form>
    </Section>
  );
}

function NewHireReport({ p, businessId, reload, setMsg }: Part) {
  const [on, setOn] = useState(p.today);
  const a = p.answers!;
  async function save(reportedOn: string | null) {
    try {
      await hr.newHireReport(businessId, p.id, reportedOn);
      setMsg({ kind: "success", text: reportedOn ? "Marked as reported." : "Marked as not reported." });
      reload();
    } catch (err) {
      setMsg(fail(err, "Could not save."));
    }
  }
  const state = payrollState(p.workState)?.name ?? p.workState;
  const registry = newHireRegistry(p.workState);
  return (
    <Section id="hp-report" title="New-hire report">
      {p.newHireReportedOn ? (
        <>
          <p style={{ margin: 0 }}>Reported to {state} on {longDate(p.newHireReportedOn)}.</p>
          <button type="button" className="btn btn-secondary no-print" style={{ justifySelf: "start" }} onClick={() => save(null)}>
            Undo
          </button>
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            Report every new employee to {state}'s new-hire registry by {longDate(p.newHireReportDue ?? p.startDate)}
            {registry && registry.days < 20
              ? ` (${state} gives ${registry.days} days from the start date, sooner than the federal 20).`
              : " (20 days from the start date)."}{" "}
            {registry ? "Report it on the state's website" : `Search "${state} new hire reporting" to find the state's website`}. You'll need:
          </p>
          {registry && (
            <>
              <a className="btn btn-secondary no-print" style={{ justifySelf: "start" }} href={registry.url} target="_blank" rel="noopener noreferrer">
                Open {state}'s new-hire report site<span className="visually-hidden"> (opens in a new tab)</span>
              </a>
              <p style={{ margin: 0, fontSize: "0.9em" }}>
                {registry.url}
              </p>
            </>
          )}
          <Rows
            rows={[
              ["Employee", a.contact.legalName],
              ["Address", `${a.contact.street}${a.contact.apt ? ` ${a.contact.apt}` : ""}, ${a.contact.city}, ${a.contact.state} ${a.contact.zip}`],
              ["Social Security number", `${p.taxIdMasked} (Show it under Tax forms)`],
              ["Date of birth", a.contact.dateOfBirth ? longDate(a.contact.dateOfBirth) : ""],
              ["Start date", longDate(p.i9Section2?.firstDay || p.startDate)],
              ["Your business", p.employer ? `${p.employer.legalName}, ${p.employer.taxIdKind === "ein" ? "EIN" : "tax ID"} ${p.employer.taxId}, ${p.employer.address}` : "Fill in your business details in Payroll first."],
            ]}
          />
          <div className="field-pair no-print">
            <Field label="Reported on" type="date" value={on} onChange={(e) => setOn(e.target.value)} />
          </div>
          <button type="button" className="btn no-print" style={{ justifySelf: "start" }} disabled={!on} onClick={() => save(on)}>
            Mark as reported
          </button>
        </>
      )}
    </Section>
  );
}

function AddToPayroll({ p, businessId, reload, setMsg }: Part) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [userId, setUserId] = useState("");
  const [alsoVendor, setAlsoVendor] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    team
      .list(businessId)
      .then((t) => setMembers(t.members))
      .catch(() => setMembers([]));
  }, [businessId]);
  async function approve() {
    setBusy(true);
    try {
      await hr.approve(businessId, p.id, { userId: userId || null, alsoVendor });
      setMsg({ kind: "success", text: `${p.name} is in payroll${alsoVendor ? " and your 1099 vendors" : ""}.` });
      reload();
    } catch (err) {
      setMsg(fail(err, "Could not add them to payroll."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section id="hp-payroll" title="Add to payroll">
      <p style={{ margin: 0 }}>
        Look over what they sent, then add them. Their name, address, {p.kind === "employee" ? "Social Security number, W-4 and state form" : "tax number"}, pay and start date go into payroll.
        {p.kind === "employee" && !p.i9Done ? " You can finish the I-9 before or after." : ""}
      </p>
      {members.length > 0 && (
        <div className="field">
          <label htmlFor="hp-member">Also on your team in the app? (optional)</label>
          <select id="hp-member" aria-describedby="hp-member-hint" value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">No, or not yet</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </select>
          <span id="hp-member-hint" className="hint">
            Then their visits, services and tips count toward their pay. Invite them under Team first if they'll use the app.
          </span>
        </div>
      )}
      {p.kind === "contractor" && (
        <label className="choice">
          <input type="checkbox" checked={alsoVendor} onChange={() => setAlsoVendor(!alsoVendor)} />
          <span>
            <strong>Also add them to Vendors as a 1099 vendor</strong>
            <span className="hint">Only if you'll pay them through Bills to pay instead of payroll, so their 1099 total isn't counted twice.</span>
          </span>
        </label>
      )}
      <button type="button" className="btn btn-block" disabled={busy} onClick={approve}>
        Add {p.name} to payroll
      </button>
    </Section>
  );
}
