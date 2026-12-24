import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { HipaaAgreementSignatures, HipaaAgreementText } from "../components/HipaaAgreementText";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { hipaaAgreementApi, type HipaaAgreementInfo } from "../lib/hipaa-agreement";

/**
 * The HIPAA agreement with No SAS Business (owner, 2026-12-24): the business's owner reads and signs it, and reads or
 * prints the signed copy after. `asked`: shown in place of the app, for an owner whose business already has clients.
 */
export function HipaaAgreementPage({ asked = false }: { asked?: boolean }) {
  const { business, reload } = useCurrentBusiness();
  const [info, setInfo] = useState<HipaaAgreementInfo | null>(null);
  const [form, setForm] = useState({ customer: "", name: "", title: "", agreed: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [emailed, setEmailed] = useState<boolean | null>(null);
  const done = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const id = business?.id;

  useEffect(() => {
    if (!id) return;
    hipaaAgreementApi
      .get(id)
      .then((i) => {
        setInfo(i);
        setForm((f) => ({ ...f, customer: f.customer || i.business }));
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Could not load the agreement."));
  }, [id]);
  useEffect(() => {
    if (emailed !== null) done.current?.focus();
  }, [emailed]);
  useEffect(() => {
    if (Object.keys(errors).length) formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [errors]);

  if (!business || !info) return error ? <Alert kind="error">{error}</Alert> : <p role="status">Loading…</p>;

  async function sign(e: FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (form.customer.trim().length < 2) found.customer = "Enter the business's legal name.";
    if (form.name.trim().length < 2) found.name = "Type your full name to sign.";
    if (form.title.trim().length < 2) found.title = "Enter your title, like Owner.";
    if (!form.agreed) found.agreed = "Check the box to agree.";
    setErrors(found);
    setError(null);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const r = await hipaaAgreementApi.sign(business!.id, { customer: form.customer.trim(), name: form.name.trim(), title: form.title.trim(), agreed: true, version: info!.doc!.version });
      setInfo({ ...info!, need: null, doc: null, signed: r.signed });
      setEmailed(r.emailed);
      // In place of the app, the app comes back with Continue.
      if (!asked) reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not sign. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const set = (k: "customer" | "name" | "title") => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const signed = info.need ? null : info.signed;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Business Associate Agreement with No SAS Business">HIPAA agreement</PageTitle>
      {emailed !== null && (
        <div ref={done} tabIndex={-1} className="stack">
          <Alert kind="success">{emailed ? "Signed. A copy is on its way to your email." : "Signed. The copy couldn't be emailed. You can print it here."} It&rsquo;s always in More, HIPAA agreement.</Alert>
          {asked && (
            <button type="button" className="btn no-print" onClick={reload}>
              Continue
            </button>
          )}
        </div>
      )}
      {info.need && (
        <>
          <p style={{ margin: 0 }}>
            HIPAA asks for this agreement before No SAS Business keeps your clients&rsquo; health information for you.{" "}
            {info.need === "first" ? "Sign it, and you can start adding clients." : "Please read and sign it to go on. Your team can keep working meanwhile."}
          </p>
          <p style={{ margin: 0 }}>
            Not covered by HIPAA? <Link to="/hipaa">Change your HIPAA setting</Link>.{" "}
            {asked && (
              <>
                Don&rsquo;t want to sign? You can still open <Link to="/your-data">Your data</Link> and <Link to="/plan">Your plan</Link>.
              </>
            )}
          </p>
        </>
      )}
      {!info.need && !signed && <p>There&rsquo;s nothing to sign.</p>}
      {(info.doc ?? signed?.doc) && (
        <section className="card stack" aria-label="Agreement wording">
          <HipaaAgreementText doc={(signed?.doc ?? info.doc)!} />
        </section>
      )}
      {signed && (
        <section className="card stack" aria-labelledby="ha-signed">
          <h2 id="ha-signed">Signatures</h2>
          <HipaaAgreementSignatures s={signed} />
          <button type="button" className="btn btn-secondary no-print" onClick={() => window.print()}>
            Print or save as PDF
          </button>
        </section>
      )}
      {info.need && info.us && !info.canSign && <Alert kind="info">Only the owner can sign this.</Alert>}
      {info.need && info.us && info.canSign && (
        <form ref={formRef} className="card stack" onSubmit={sign} noValidate aria-labelledby="ha-sign">
          <h2 id="ha-sign">Sign for your business</h2>
          <p style={{ margin: 0 }}>
            Signed for No SAS Business by {info.us.signer}, {info.us.title}, {info.us.company}.
          </p>
          <Field label="Business's legal name" hint="As it's registered, like Healing Hands LLC. If you run it in your own name, enter your full name." value={form.customer} onChange={set("customer")} error={errors.customer} autoComplete="organization" maxLength={120} />
          <Field label="Your title" hint="Like Owner or President." value={form.title} onChange={set("title")} error={errors.title} autoComplete="organization-title" maxLength={80} />
          <div>
            <label className="choice">
              <input type="checkbox" checked={form.agreed} onChange={(e) => setForm({ ...form, agreed: e.target.checked })} aria-invalid={errors.agreed ? true : undefined} aria-describedby={errors.agreed ? "ha-agree-error" : undefined} />
              <span>I have read this agreement, I can sign for this business, and the business agrees to it.</span>
            </label>
            {errors.agreed && (
              <span id="ha-agree-error" className="error-text">
                {errors.agreed}
              </span>
            )}
          </div>
          <Field label="Your full name" hint="Typing your name here is your signature." value={form.name} onChange={set("name")} error={errors.name} autoComplete="name" maxLength={120} />
          {error && <Alert kind="error">{error}</Alert>}
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Signing…" : "Sign the agreement"}
          </button>
        </form>
      )}
    </div>
  );
}
