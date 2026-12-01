import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { useSession } from "../lib/session";

export interface AgreementInfo {
  required: boolean;
  signedAt: string | null;
  text: string;
  signed: { text: string; name: string; at: string } | null;
}

/** The confidentiality agreement: read and sign it (front desk), or read the copy you signed. */
export function AgreementPage() {
  const { business, reload } = useCurrentBusiness();
  const { me } = useSession();
  const navigate = useNavigate();
  const [info, setInfo] = useState<AgreementInfo | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (business) api<AgreementInfo>(`/api/businesses/${business.id}/agreement`).then(setInfo).catch(() => setError("Could not load the agreement."));
  }, [business]);
  useEffect(() => {
    if (me) setName((n) => n || me.user.name);
  }, [me]);

  if (error) return <Alert kind="error">{error}</Alert>;
  if (!business || !info) return <p role="status">Loading…</p>;

  async function sign(e: FormEvent) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!agreed) found.agreed = "Check the box to agree.";
    if (name.trim().length < 2) found.name = "Type your full name to sign.";
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      await api(`/api/businesses/${business!.id}/agreement/sign`, { body: { name: name.trim(), agreed: true } });
      reload();
      navigate("/schedule?signed=1");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not sign. Try again.");
    }
  }

  const shown = info.signedAt && info.signed ? info.signed.text : info.text;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub={business.branding.displayName}>Confidentiality agreement</PageTitle>
      {info.signedAt && info.signed && (
        <Alert kind="success">
          Signed by {info.signed.name} on {new Date(info.signed.at).toLocaleString()}. This is the wording you signed.
        </Alert>
      )}
      <section className="card stack" aria-label="Agreement wording">
        <div className="consent-text">
          {shown.split(/\n{2,}/).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      </section>
      {!info.signedAt && (
        <form className="card stack" onSubmit={sign} noValidate>
          <p style={{ margin: 0 }}>Client names, contact details and the schedule show only after you sign.</p>
          <div>
            <label className="choice">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} aria-describedby={errors.agreed ? "agree-error" : undefined} />
              <span>I have read this agreement and I agree to it.</span>
            </label>
            {errors.agreed && (
              <span id="agree-error" className="error-text">
                {errors.agreed}
              </span>
            )}
          </div>
          <Field label="Your full name" hint="Typing your name here is your signature." value={name} onChange={(e) => setName(e.target.value)} error={errors.name} autoComplete="name" />
          <button className="btn" type="submit" style={{ justifySelf: "start" }}>
            Sign the agreement
          </button>
        </form>
      )}
    </div>
  );
}
