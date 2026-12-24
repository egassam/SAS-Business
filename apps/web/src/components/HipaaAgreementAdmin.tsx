import { useEffect, useState, type FormEvent } from "react";
import { hipaaAgreement, type HipaaAgreementUs } from "@sas/core";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { HipaaAgreementSignatures, HipaaAgreementText } from "./HipaaAgreementText";
import { ApiError } from "../lib/api";
import { hipaaAgreementApi, type HipaaAgreementAdmin as Admin } from "../lib/hipaa-agreement";

const EMPTY: HipaaAgreementUs = { company: "", address: "", signer: "", title: "Owner" };

/** No SAS Business's side of the HIPAA agreement, and who has signed (the admin page). */
export function HipaaAgreementAdmin({ contact }: { contact: string }) {
  const [v, setV] = useState<Admin | null>(null);
  const [us, setUs] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    hipaaAgreementApi
      .admin()
      .then((a) => {
        setV(a);
        if (a.us) setUs(a.us);
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load." }));
  }, []);

  async function save(next: HipaaAgreementUs | null) {
    setMessage(null);
    setBusy(true);
    try {
      setV(await hipaaAgreementApi.saveAdmin(next));
      setMessage({ kind: "success", text: next ? "Saved. Businesses where HIPAA applies are now asked to sign." : "Saved. Nobody is asked to sign." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }
  if (!v) return message ? <Alert kind={message.kind}>{message.text}</Alert> : null;
  const set = (k: keyof HipaaAgreementUs) => (e: { target: { value: string } }) => setUs({ ...us, [k]: e.target.value });
  return (
    <section className="card stack" aria-labelledby="platform-hipaa">
      <h2 id="platform-hipaa">HIPAA agreement with customers</h2>
      <p style={{ margin: 0 }}>
        {v.us
          ? "On. A business where HIPAA applies signs before its first client goes in. One that already has clients is asked the next time its owner opens the app."
          : "Off. Fill in who the agreement is with, and businesses where HIPAA applies are asked to sign."}
      </p>
      <form
        className="stack"
        noValidate
        aria-labelledby="platform-hipaa"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save(us);
        }}
      >
        <Field label="Your legal name" hint="Who runs No SAS Business. For a sole proprietor, your full legal name (you can add: doing business as No SAS Business)." autoComplete="off" value={us.company} onChange={set("company")} maxLength={120} />
        <div className="field">
          <label htmlFor="ha-address">Mailing address for notices</label>
          <textarea id="ha-address" rows={3} autoComplete="off" value={us.address} onChange={set("address")} maxLength={300} />
        </div>
        <Field label="Who signs for No SAS Business" hint="Saving puts this name on every agreement as your electronic signature." autoComplete="off" value={us.signer} onChange={set("signer")} maxLength={120} />
        <Field label="Their title" autoComplete="off" value={us.title} onChange={set("title")} maxLength={80} />
        <details>
          <summary>Read the agreement</summary>
          <HipaaAgreementText level={3} doc={hipaaAgreement({ company: us.company || "(your legal name)", address: us.address || "(your mailing address)" }, "(the customer's legal name)", contact)} />
        </details>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <div className="row">
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Saving…" : v.us ? "Save" : "Save and start asking"}
          </button>
          {v.us && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                setUs(EMPTY);
                void save(null);
              }}
            >
              Stop asking
            </button>
          )}
        </div>
      </form>
      {v.waiting.length > 0 && (
        <>
          <h3>Not signed yet ({v.waiting.length})</h3>
          <ul>
            {v.waiting.map((b) => (
              <li key={b.id}>{b.name}</li>
            ))}
          </ul>
        </>
      )}
      <h3>Signed ({v.signed.length})</h3>
      {v.signed.length === 0 ? (
        <p style={{ margin: 0 }}>None yet.</p>
      ) : (
        <ul className="visit-list">
          {v.signed.map((s) => (
            <li key={s.id}>
              <details>
                <summary>{s.customer}</summary>
                <HipaaAgreementSignatures s={s} />
                <HipaaAgreementText level={4} doc={s.doc} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
