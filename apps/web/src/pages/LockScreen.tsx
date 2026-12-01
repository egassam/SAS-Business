import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

/**
 * Shown while the session is locked (after inactivity, or "Lock"): nothing from
 * the app is on screen until the PIN is entered. The page underneath stays where
 * it was, so unlocking goes straight back to it.
 */
export function LockScreen({ firstName }: { firstName: string }) {
  const { refresh, signOut } = useSession();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const focusPin = () => document.getElementById("lock-pin")?.focus();

  useEffect(() => {
    document.title = "Locked · No Sass Business";
    focusPin();
  }, []);

  async function unlock(e: FormEvent) {
    e.preventDefault();
    if (!pin) return setError("Enter your PIN.");
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/unlock", { body: { pin } });
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "signed_out") {
        await signOut(err.message);
        return;
      }
      setError(err instanceof ApiError ? err.message : "That did not work. Try again.");
      setPin("");
      focusPin();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack lock-screen" onSubmit={unlock} noValidate>
      <PageTitle sub={`Hi ${firstName}. Enter your PIN to continue where you left off.`}>Locked</PageTitle>
      {error && <Alert kind="error">{error}</Alert>}
      <Field
        id="lock-pin"
        label="PIN"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={8}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
        style={{ maxWidth: "12rem", fontSize: "1.5rem", letterSpacing: "0.3em" }}
      />
      <button className="btn" type="submit" disabled={busy} style={{ justifySelf: "start" }}>
        Unlock
      </button>
      <p className="hint">
        Forgot your PIN, or not you?{" "}
        <button type="button" className="link-button" onClick={() => void signOut()}>
          Sign out
        </button>{" "}
        and sign in with your password.
      </p>
    </form>
  );
}
