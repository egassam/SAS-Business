import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";
import { Alert } from "./Alert";
import { Field } from "./Field";

/** Account and security: set, change or remove the PIN that unlocks No Sass Business after inactivity. */
export function PinSettings() {
  const { me, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  if (!me) return null;
  const hasPin = me.user.hasPin;

  async function save(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const found: Record<string, string> = {};
    if (!/^\d{4,8}$/.test(pin)) found.pin = "Use 4 to 8 digits.";
    else if (confirm !== pin) found.confirm = "The two PINs do not match.";
    if (!password) found.password = "Enter your password.";
    setErrors(found);
    if (Object.keys(found).length) return;
    try {
      await api("/api/auth/pin", { method: "PUT", body: { pin, password } });
      setMessage({ kind: "success", text: hasPin ? "Your PIN is changed." : "PIN lock is on. After a while without activity, No Sass Business locks and asks for your PIN." });
      setOpen(false);
      setPin("");
      setConfirm("");
      setPassword("");
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "invalid_pin") setErrors({ pin: err.message });
      else if (err instanceof ApiError && err.code === "invalid_password") setErrors({ password: err.message });
      else setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save." });
    }
  }

  async function remove() {
    await api("/api/auth/pin", { method: "DELETE" }).catch(() => {});
    setMessage({ kind: "success", text: "PIN lock is off. After a while without activity, you are signed out instead." });
    await refresh();
  }

  return (
    <section className="card stack" aria-labelledby="pin-title">
      <h2 id="pin-title">PIN lock</h2>
      <p style={{ margin: 0 }}>
        <strong>{hasPin ? "On" : "Off"}</strong>
        {hasPin
          ? ": after a while without activity, No Sass Business locks and a short PIN opens it again. After 5 wrong PINs, or 12 hours, you sign in with your password."
          : ": after a while without activity, you are signed out. With a PIN, No Sass Business locks instead, and a short PIN opens it again."}
      </p>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!open && (
        <div className="row">
          <button className="btn" onClick={() => setOpen(true)}>
            {hasPin ? "Change PIN" : "Set a PIN"}
          </button>
          {hasPin && (
            <button className="btn btn-secondary" onClick={() => void remove()}>
              Turn off PIN lock
            </button>
          )}
        </div>
      )}
      {open && (
        <form className="stack" onSubmit={save} noValidate>
          <Field label="New PIN" hint="4 to 8 digits. Not 1234 or 1111." type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} error={errors.pin} />
          <Field label="New PIN again" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))} error={errors.confirm} />
          <Field label="Your password" hint="To confirm it is you." type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
          <div className="row">
            <button className="btn" type="submit">
              Save PIN
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
