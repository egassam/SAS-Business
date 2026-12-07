import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { Alert } from "./Alert";
import { Field } from "./Field";

type Contact = { name: string; phone: string; email: string };

/** A client's name, phone and email, with a form to change them. */
export function ClientContact(props: { businessId: string; clientId: string; contact: Contact; canEdit: boolean; onSaved: (c: Contact) => void }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Contact>(props.contact);
  const [errors, setErrors] = useState<{ name?: string; email?: string }>({});
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  function start() {
    setForm(props.contact);
    setErrors({});
    setMessage(null);
    setEditing(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (!form.name.trim()) next.name = "Enter the client's name.";
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = "Enter an email address like name@example.com.";
    setErrors(next);
    if (Object.keys(next).length) return;
    const body = { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() };
    try {
      await api(`/api/businesses/${props.businessId}/clients/${props.clientId}`, { method: "PUT", body });
      props.onSaved(body);
      setEditing(false);
      setMessage({ kind: "success", text: "Contact details saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "Could not save. Try again." });
    }
  }

  const { phone, email } = props.contact;
  return (
    <section className="card stack" aria-labelledby="contact-title">
      <h2 id="contact-title">Contact details</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {!editing ? (
        <>
          <dl>
            <dt className="legend">Phone</dt>
            <dd>{phone || <span className="muted">None</span>}</dd>
            <dt className="legend">Email</dt>
            <dd style={{ overflowWrap: "anywhere" }}>{email || <span className="muted">None. Add one to email reminders and forms.</span>}</dd>
          </dl>
          {props.canEdit && (
            <button className="btn btn-secondary" type="button" onClick={start} style={{ justifySelf: "start" }}>
              {email ? "Edit contact details" : "Add email or phone"}
            </button>
          )}
        </>
      ) : (
        <form className="stack" onSubmit={save} noValidate aria-label="Edit contact details">
          <Field label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errors.name} autoComplete="off" />
          <Field label="Phone (optional)" type="tel" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} autoComplete="off" />
          <Field label="Email (optional)" type="email" inputMode="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} error={errors.email} autoComplete="off" />
          <div className="row">
            <button className="btn" type="submit">
              Save
            </button>
            <button className="btn btn-secondary" type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
