import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { Field } from "../components/Field";
import { RememberDevice } from "../components/RememberDevice";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { rememberBusiness } from "../lib/business";
import { useSession } from "../lib/session";
import { ROLE_SHORT, team, type InviteInfo } from "../lib/team";

/**
 * Where an invited person joins a team: create an account with the invited email
 * (or sign in to one), then join. The link's token stays after "#".
 */
export function JoinPage() {
  const { me, refresh, signOut } = useSession();
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<"create" | "signin">("create");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(true);
  const [needCode, setNeedCode] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Join a team";
    if (!token) {
      setLoadError("This link is not complete. Open the whole link from the invitation, or ask for a new one.");
      return;
    }
    team
      .open(token)
      .then((r) => {
        setInfo(r);
        setName(r.name);
        document.title = `Join ${r.business}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This invitation is not available."));
  }, [token]);

  async function join() {
    const r = await team.accept(token);
    rememberBusiness(r.businessId);
    history.replaceState(null, "", "/");
    await refresh();
    window.location.assign("/");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!info) return;
    setError(null);
    const found: Record<string, string> = {};
    if (mode === "create" && !name.trim()) found.name = "Enter your name.";
    if (mode === "create" && password.length < 12) found.password = "Use at least 12 characters.";
    if (mode === "signin" && !password) found.password = "Enter your password.";
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      if (mode === "create") await api("/api/auth/register", { body: { name: name.trim(), email: info.email, password } });
      else await api("/api/auth/login", { body: { email: info.email, password, ...(needCode ? { code, remember } : {}) } });
      await join();
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_code_required") setNeedCode(true);
      if (err instanceof ApiError && err.code === "email_taken") setMode("signin");
      setError(err instanceof ApiError ? (err.code === "email_taken" ? "You already have an account with this email. Sign in to join." : err.message) : "That did not work. Try again.");
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  async function joinSignedIn() {
    setError(null);
    setBusy(true);
    try {
      await join();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError)
    return (
      <main className="booking stack" id="main">
        <h1>Join a team</h1>
        <Alert kind="error">{loadError}</Alert>
        <PoweredBy />
      </main>
    );
  if (!info)
    return (
      <main className="booking" id="main">
        <p role="status">Loading your invitation…</p>
      </main>
    );

  const as = info.specialtyTitle ? `${info.specialtyTitle.toLowerCase()}` : ROLE_SHORT[info.role].toLowerCase();
  const signedInAsOther = me && me.user.email.toLowerCase() !== info.email.toLowerCase();

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoDataUrl && <img src={info.logoDataUrl} alt="" className="business-logo" />}
        <div>
          <p className="muted" style={{ margin: 0 }}>{info.business}</p>
          <h1 style={{ margin: 0 }}>Join the team</h1>
        </div>
      </header>
      <p>
        {info.business} invited you to join as {/^[aeiou]/i.test(as) ? "an" : "a"} {as}. You will see your schedule, your clients and your notes.
      </p>
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <Alert kind="error">{error}</Alert>
        </div>
      )}

      {me && !signedInAsOther ? (
        <section className="card stack">
          <p style={{ margin: 0 }}>You are signed in as {me.user.email}.</p>
          <button className="btn btn-block" onClick={joinSignedIn} disabled={busy}>
            Join {info.business}
          </button>
        </section>
      ) : signedInAsOther ? (
        <section className="card stack">
          <p style={{ margin: 0 }}>
            You are signed in as {me!.user.email}, but this invitation is for {info.email}.
          </p>
          <button className="btn" onClick={() => void signOut()}>
            Sign out, then continue
          </button>
        </section>
      ) : (
        <form className="card stack" onSubmit={submit} noValidate>
          <div className="segmented" role="group" aria-label="Your account">
            <button type="button" aria-pressed={mode === "create"} onClick={() => setMode("create")}>
              Create my account
            </button>
            <button type="button" aria-pressed={mode === "signin"} onClick={() => setMode("signin")}>
              I have an account
            </button>
          </div>
          <Field label="Email" type="email" value={info.email} readOnly hint="The invitation is for this email." autoComplete="username" />
          {mode === "create" && <Field label="Your name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} autoComplete="name" />}
          <Field
            label="Password"
            type="password"
            hint={mode === "create" ? "At least 12 characters. A few words together is easy to remember." : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            autoComplete={mode === "create" ? "new-password" : "current-password"}
          />
          {mode === "signin" && needCode && (
            <>
              <Field label="6-digit code from the email we just sent" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
              <RememberDevice checked={remember} onChange={setRemember} />
            </>
          )}
          <button className="btn btn-block" type="submit" disabled={busy}>
            {busy ? "Joining…" : mode === "create" ? `Create account and join` : `Sign in and join`}
          </button>
        </form>
      )}
      <PoweredBy />
    </main>
  );
}
