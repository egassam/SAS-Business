import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

interface Settings {
  taxId: string;
  npi: string;
  address: string;
  providers: Array<{ userId: string; name: string; license: string; npi: string }>;
}

/** What goes on the statements clients make in the portal for their insurance (owner, 2026-12-14). */
export function StatementSettings() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<Settings | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const businessId = business?.id;

  useEffect(() => {
    if (!businessId) return;
    let current = true;
    api<Settings>(`/api/businesses/${businessId}/statement-settings`)
      .then((r) => current && setS(r))
      .catch((e) => current && setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the settings." }));
    return () => {
      current = false;
    };
  }, [businessId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s || !businessId) return;
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/businesses/${businessId}/statement-settings`, { method: "PUT", body: { taxId: s.taxId, npi: s.npi, address: s.address, providers: s.providers.map((p) => ({ userId: p.userId, license: p.license, npi: p.npi })) } });
      setMessage({ kind: "success", text: "Saved. Statements clients make from now on show these details." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  if (!s) return message ? <Alert kind="error">{message.text}</Alert> : <p role="status">Loading…</p>;
  const setProvider = (i: number, patch: Partial<Settings["providers"][number]>) => setS({ ...s, providers: s.providers.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  return (
    <form className="stack" onSubmit={save} noValidate>
      <PageTitle sub="Clients make statements of their visits in the client portal, to send to their insurance. These details go on them.">Statements for insurance</PageTitle>
      <section className="card stack" aria-labelledby="st-business">
        <h2 id="st-business" style={{ margin: 0 }}>Your business</h2>
        <Field label="Tax ID (EIN)" hint="Many insurers ask for it. Leave blank to leave it off." autoComplete="off" value={s.taxId} maxLength={40} onChange={(e) => setS({ ...s, taxId: e.target.value })} />
        <Field label="Business NPI (optional)" hint="10 digits, if your business has a group NPI." inputMode="numeric" autoComplete="off" value={s.npi} maxLength={10} onChange={(e) => setS({ ...s, npi: e.target.value })} />
        <TextArea label="Business address" hint="Also used on your invoices." rows={3} value={s.address} maxLength={500} onChange={(e) => setS({ ...s, address: e.target.value })} />
      </section>
      <section className="card stack" aria-labelledby="st-providers">
        <h2 id="st-providers" style={{ margin: 0 }}>Providers</h2>
        <p className="hint" style={{ margin: 0 }}>
          Shown next to each visit they did.
        </p>
        {s.providers.map((p, i) => (
          <fieldset key={p.userId} className="stack">
            <legend className="legend">{p.name}</legend>
            <Field label={`License number for ${p.name}`} hint="For example LMT 12345 (Kansas)." autoComplete="off" value={p.license} maxLength={80} onChange={(e) => setProvider(i, { license: e.target.value })} />
            <Field label={`NPI for ${p.name} (optional)`} inputMode="numeric" autoComplete="off" value={p.npi} maxLength={10} onChange={(e) => setProvider(i, { npi: e.target.value })} />
          </fieldset>
        ))}
      </section>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <button className="btn" type="submit" disabled={busy} style={{ justifySelf: "start" }}>
        {busy ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
