import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

interface SetupData {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
}

/** Turns on two-step sign-in with an authenticator app (TOTP). */
export function TwoStep() {
  const { me, refresh } = useSession();
  const [params] = useSearchParams();
  const [data, setData] = useState<SetupData | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (me?.user.mfaEnabled) return;
    let current = true;
    api<SetupData>("/api/auth/mfa/setup", { body: {} })
      .then((d) => current && setData(d))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [me?.user.mfaEnabled]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/api/auth/mfa/enable", { body: { code } });
      setDone(true);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    }
  }

  if (done || me?.user.mfaEnabled) {
    return (
      <div className="narrow">
        <PageTitle>Two-step sign-in is on</PageTitle>
        <div className="stack">
          <Alert kind="success">Your account is protected. You will enter a code from your app each time you sign in.</Alert>
          <Link className="btn" to="/">Go to your dashboard</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="narrow">
      <PageTitle sub={params.get("setup") ? "Your business handles health information, so this is required." : "Adds a code from your phone to every sign-in."}>
        Turn on two-step sign-in
      </PageTitle>
      <form className="card stack" onSubmit={submit} noValidate>
        {error && <Alert kind="error">{error}</Alert>}
        <ol className="stack" style={{ paddingLeft: "1.25rem" }}>
          <li>Install an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password.</li>
          <li>
            In the app, add an account and scan this code.
            {data && (
              <div className="qr" role="img" aria-label="QR code for your authenticator app. If you cannot scan it, use the setup key below." dangerouslySetInnerHTML={{ __html: data.qrSvg }} />
            )}
          </li>
          <li>
            Cannot scan? Choose “enter a setup key” and type: <br />
            {data ? <code className="secret">{data.secret.match(/.{1,4}/g)?.join(" ")}</code> : <span className="muted">Loading…</span>}
            {data && (
              <p className="hint">
                On this phone? <a href={data.otpauthUrl}>Open in your authenticator app</a>
              </p>
            )}
          </li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        <Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        <button className="btn" type="submit" disabled={code.length !== 6}>
          Turn on two-step sign-in
        </button>
      </form>
    </div>
  );
}
