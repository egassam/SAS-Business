import { useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { useCurrentBusiness } from "../lib/business";
import { useSession } from "../lib/session";


/**
 * Your data: the owner downloads everything the business has in the app, as one ZIP
 * file (a spreadsheet per kind of record, plus receipt photos and the logo).
 */
export function YourData() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!business || !me) return <p role="status">Loading…</p>;
  if (!business.permissions.includes("business:manage")) {
    return (
      <div className="stack">
        <PageTitle>Your data</PageTitle>
        <Alert kind="info">Only the business's owner can download its data.</Alert>
      </div>
    );
  }
  const needsCode = me.user.mfaEnabled;

  async function download(e: FormEvent) {
    e.preventDefault();
    if (!business) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await fetch(`/api/businesses/${business.id}/export`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "x-sas-request": "1", "content-type": "application/json" },
        body: JSON.stringify({ password, ...(needsCode ? { code } : {}) }),
      });
      if (!res.ok) {
        const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : {};
        setError(data.message ?? "The download didn't work. Please try again.");
        return;
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "business-data.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setPassword("");
      setCode("");
      setDone(true);
    } catch {
      setError("The download didn't work. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="Everything your business has in No SAS Business, in one file you keep.">Your data</PageTitle>
      <section className="card stack" aria-labelledby="download-title">
        <h2 id="download-title">Download all your data</h2>
        <p>
          One ZIP file with a spreadsheet (CSV) for each kind of record: clients, appointments, intake forms, SOAP notes, sales, invoices, expenses,
          payroll, the activity log and more, plus receipt photos and your logo. Open the spreadsheets in Excel, Numbers or Google Sheets.
        </p>
        <Alert kind="info">
          The file holds your clients' health information and your employees' details. Keep it only on an encrypted computer or drive, don't email it,
          and delete it when you no longer need it. Passwords and sign-in secrets are never included.
        </Alert>
        <form className="stack" onSubmit={download} noValidate>
          <p className="muted" style={{ margin: 0 }}>To keep your clients safe, confirm it's you.</p>
          <Field label="Your password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {needsCode && (
            <Field
              label="Two-step code"
              hint="The 6-digit code from your authenticator app."
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
          )}
          {error && <Alert kind="error">{error}</Alert>}
          {done && <Alert kind="success">Your data is downloading. Look for it in your Downloads folder.</Alert>}
          <div>
            <button className="btn btn-block" type="submit" disabled={busy || !password || (needsCode && code.length !== 6)}>
              {busy ? "Preparing your file…" : "Download all data"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
