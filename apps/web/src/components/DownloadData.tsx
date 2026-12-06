import { useState, type FormEvent } from "react";
import { useSession } from "../lib/session";
import { Alert } from "./Alert";
import { ReauthFields, reauthReady } from "./ReauthFields";

/** Download all the business's data as one ZIP file (owner only), after the password and code. */
export function DownloadData({ businessId, headingLevel = 2 }: { businessId: string; headingLevel?: 2 | 3 }) {
  const { me } = useSession();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const needsCode = !!me?.user.mfaEnabled;
  const H = headingLevel === 2 ? "h2" : "h3";

  async function download(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await fetch(`/api/businesses/${businessId}/export`, {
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
    <section className="card stack" aria-labelledby="download-title">
      <H id="download-title">Download all your data</H>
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
        <ReauthFields needsCode={needsCode} password={password} setPassword={setPassword} code={code} setCode={setCode} />
        {error && <Alert kind="error">{error}</Alert>}
        {done && <Alert kind="success">Your data is downloading. Look for it in your Downloads folder.</Alert>}
        <div>
          <button className="btn btn-block" type="submit" disabled={busy || !reauthReady(needsCode, password, code)}>
            {busy ? "Preparing your file…" : "Download all data"}
          </button>
        </div>
      </form>
    </section>
  );
}
