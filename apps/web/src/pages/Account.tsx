import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { PinSettings } from "../components/PinSettings";
import { SignedInDevices } from "../components/SignedInDevices";
import { CloseAccount } from "../components/CloseAccount";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { useSession } from "../lib/session";

export function Account() {
  const { me, refresh } = useSession();
  const { business, reload } = useCurrentBusiness();
  const [turningOff, setTurningOff] = useState(false);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  if (!me) return null;

  const isOwner = business?.permissions.includes("business:manage") ?? false;
  const businessRequires = business?.requireMfa ?? false;

  async function turnOff(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      // For the owner, the server also stops the business requiring it, in the same step.
      await api("/api/auth/mfa/disable", { body: { password, ...(businessRequires && isOwner ? { stopRequiringFor: business!.id } : {}) } });
      setMessage({ kind: "success", text: "Two-step sign-in is off. You now sign in with your email and password only." });
      setTurningOff(false);
      setPassword("");
      await refresh();
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That did not work. Try again." });
    }
  }

  async function forgetDevices() {
    setMessage(null);
    try {
      await api("/api/auth/remembered-devices/forget", { body: {} });
      setMessage({ kind: "success", text: "Remembered devices forgotten. Each device asks for a code at its next sign-in." });
      await refresh();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That did not work. Try again." });
    }
  }

  async function setRequirement(requireMfa: boolean) {
    setMessage(null);
    try {
      await api(`/api/businesses/${business!.id}/security`, { method: "PUT", body: { requireMfa } });
      setMessage({ kind: "success", text: requireMfa ? "Everyone in this business must now use two-step sign-in." : "Two-step sign-in is no longer required in this business." });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  return (
    <div className="stack">
      <PageTitle>Account and security</PageTitle>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <section className="card stack" aria-labelledby="profile-title">
        <h2 id="profile-title">Profile</h2>
        <dl>
          <dt className="legend">Name</dt>
          <dd>{me.user.name}</dd>
          <dt className="legend">Email</dt>
          {/* Long addresses wrap instead of pushing a narrow phone screen sideways. */}
          <dd style={{ overflowWrap: "anywhere" }}>{me.user.email}</dd>
        </dl>
      </section>
      <section className="card stack" aria-labelledby="business-title">
        <h2 id="business-title">Your business</h2>
        <p className="muted">Your logo, the name customers see, and your brand color.</p>
        <Link className="btn btn-secondary" to="/branding">
          Branding
        </Link>
      </section>
      <PinSettings />
      <section className="card stack" aria-labelledby="security-title">
        <h2 id="security-title">Two-step sign-in</h2>
        <p>
          For your account: <strong>{me.user.mfaEnabled ? "On" : "Off"}</strong>
          {me.user.mfaEnabled ? " (we email you a code when you sign in)" : " (you sign in with your email and password)"}
        </p>
        {!me.user.mfaEnabled && (
          <Link className="btn" to="/account/two-step">
            Turn on two-step sign-in
          </Link>
        )}
        {me.user.mfaEnabled && (
          <p>
            Remembered devices (no code needed for 30 days): <strong>{me.user.rememberedDevices ?? 0}</strong>
          </p>
        )}
        {me.user.mfaEnabled && (me.user.rememberedDevices ?? 0) > 0 && (
          <button className="btn btn-secondary" type="button" onClick={forgetDevices}>
            Forget remembered devices
          </button>
        )}
        {me.user.mfaEnabled && !turningOff && (
          <button className="btn btn-secondary" onClick={() => setTurningOff(true)}>
            Turn off two-step sign-in
          </button>
        )}
        {turningOff && (
          <form className="stack" onSubmit={turnOff} noValidate>
            <Alert kind="info">
              Without it, anyone who learns your password can see your client records. We recommend turning it back on before No SAS Business is used outside your own computer and Wi-Fi.
              {businessRequires && isOwner && " This also stops requiring it for everyone in your business."}
            </Alert>
            <Field label="Your password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="row">
              <button className="btn" type="submit" disabled={!password}>
                Turn off
              </button>
              <button className="btn btn-secondary" type="button" onClick={() => { setTurningOff(false); setPassword(""); }}>
                Keep it on
              </button>
            </div>
          </form>
        )}
        {business?.healthcare && isOwner && (
          <label className="choice">
            <input type="checkbox" checked={businessRequires} onChange={(e) => setRequirement(e.target.checked)} />
            <span>
              <strong>Require two-step sign-in for everyone in this business</strong>
              <span className="hint">Recommended for businesses that keep health information.</span>
            </span>
          </label>
        )}
        <p className="muted">For your protection you are signed out after {me.sessionIdleMinutes} minutes without activity.</p>
      </section>
      <SignedInDevices />
      <CloseAccount />
      <PoweredBy />
    </div>
  );
}
