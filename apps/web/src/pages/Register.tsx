import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { api, ApiError } from "../lib/api";
import { useSession } from "../lib/session";

export function Register() {
  const { refresh } = useSession();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!/^\S+@\S+\.\S+$/.test(form.email)) next.email = "Enter a valid email, like name@example.com.";
    if (form.password.length < 12) next.password = "Use at least 12 characters.";
    setErrors(next);
    if (Object.keys(next).length) {
      setError("Please fix the highlighted fields.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/register", { body: form });
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create your account. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });

  return (
    <div className="narrow">
      <PageTitle sub="Free to start. Set up your business in a few minutes.">Create your account</PageTitle>
      <form className="card stack" onSubmit={submit} noValidate>
        {error && <Alert kind="error">{error}</Alert>}
        <Field label="Your name" autoComplete="name" required value={form.name} onChange={set("name")} error={errors.name} />
        <Field label="Email" type="email" autoComplete="email" required value={form.email} onChange={set("email")} error={errors.email} />
        <Field
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          hint="At least 12 characters. A short sentence is easy to remember."
          value={form.password}
          onChange={set("password")}
          error={errors.password}
        />
        <button className="btn btn-block" type="submit" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
        <p>
          Already have an account? <Link to="/">Sign in</Link>
        </p>
      </form>
    </div>
  );
}
