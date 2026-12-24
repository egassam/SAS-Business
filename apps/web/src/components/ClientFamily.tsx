import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ApiError } from "../lib/api";
import { family, type Family } from "../lib/lessons";
import { scheduling, type Client } from "../lib/scheduling";
import { Alert } from "./Alert";
import { Field } from "./Field";

type Form = "student" | "parent" | null;

/**
 * On a client's page: their students, or their parent (owner, 2026-12-24: "parent with students"). The parent books, pays
 * and gets the emails; each student has their own page. `offer` shows the add buttons; an existing link always shows.
 */
export function ClientFamily({ businessId, clientId, clientName, canEdit, offer, onChanged }: { businessId: string; clientId: string; clientName: string; canEdit: boolean; offer: boolean; onChanged: () => void }) {
  const [data, setData] = useState<Family | null>(null);
  const [form, setForm] = useState<Form>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const first = clientName.split(" ")[0]!;
  useEffect(() => {
    family.get(businessId, clientId).then(setData).catch(() => setMessage({ kind: "error", text: "The family didn't load." }));
  }, [businessId, clientId]);
  if (!data) return message ? <Alert kind="error">{message.text}</Alert> : null;
  const { parent, students } = data;
  if (!parent && !students.length && !(offer && canEdit)) return null;

  function saved(next: Family, text: string) {
    setData(next);
    setForm(null);
    setMessage({ kind: "success", text });
    onChanged();
  }
  async function unlink(id: string, name: string) {
    if (!window.confirm(`Take the parent link off ${name}? They keep the phone and email they have now, and you can change them after.`)) return;
    try {
      await family.unlink(businessId, id);
      saved(await family.get(businessId, clientId), `${name} is on their own now.`);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    }
  }

  return (
    <section className="card stack" aria-labelledby="family-title">
      <h2 id="family-title" style={{ margin: 0 }}>{parent ? "Parent" : "Students"}</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {parent ? (
        <>
          <p style={{ margin: 0 }}>
            {parent.open ? <Link to={`/clients/${parent.id}`}>{parent.name}</Link> : <strong>{parent.name}</strong>}
          </p>
          <p className="hint" style={{ margin: 0 }}>
            {parent.name.split(" ")[0]} gets the emails about {first}'s lessons. {first} uses the same phone and email: changing them on either page changes both.
          </p>
          {canEdit && (
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => unlink(clientId, clientName)}>
              Take the parent off
            </button>
          )}
        </>
      ) : (
        <>
          {students.length ? (
            <ul className="visit-list">
              {students.map((s) => (
                <li key={s.id} className="row" style={{ justifyContent: "space-between" }}>
                  <Link to={`/clients/${s.id}`}>{s.name}</Link>
                  {canEdit && (
                    <button type="button" className="btn btn-secondary" onClick={() => unlink(s.id, s.name)}>
                      Take off<span className="visually-hidden"> {s.name}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint" style={{ margin: 0 }}>
              If {first} is a parent, add their child here: each child gets their own page, lessons and notes, and {first} gets the emails. If {first} is the student, add their parent.
            </p>
          )}
          {canEdit && !form && (
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => setForm("student")}>
                {students.length ? "Add another student" : "Add a student"}
              </button>
              {!students.length && (
                <button type="button" className="btn btn-secondary" onClick={() => setForm("parent")}>
                  Add a parent
                </button>
              )}
            </div>
          )}
          {form && <FamilyForm key={form} kind={form} businessId={businessId} clientId={clientId} first={first} onCancel={() => setForm(null)} onSaved={saved} />}
        </>
      )}
    </section>
  );
}

function FamilyForm({ kind, businessId, clientId, first, onCancel, onSaved }: { kind: "student" | "parent"; businessId: string; clientId: string; first: string; onCancel: () => void; onSaved: (f: Family, text: string) => void }) {
  const [people, setPeople] = useState<Client[]>([]);
  const [pick, setPick] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const id = useId();
  const title = kind === "student" ? "Add a student" : "Add a parent";
  useEffect(() => {
    scheduling
      .clients(businessId)
      // Someone who already has a parent can't be linked again.
      .then((r) => setPeople(r.clients.filter((c) => c.id !== clientId && !c.parentName)))
      .catch(() => {});
  }, [businessId, clientId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setNameError(!pick && !name.trim() ? "Enter the name." : undefined);
    if (!pick && !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const next =
        kind === "student"
          ? await family.addStudent(businessId, clientId, pick ? { studentId: pick } : { name: name.trim() })
          : await family.setParent(businessId, clientId, pick ? { parentId: pick } : { name: name.trim(), phone: phone.trim(), email: email.trim() });
      onSaved({ parent: next.parent, students: next.students }, `${pick ? people.find((p) => p.id === pick)?.name : name.trim()} added.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That didn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate aria-label={title}>
      {error && <Alert kind="error">{error}</Alert>}
      {people.length > 0 && (
        <div className="field">
          <label htmlFor={id}>Already on your list?</label>
          <span id={`${id}-hint`} className="hint">
            {kind === "student" ? `Their phone and email change to ${first}'s.` : `${first}'s phone and email change to theirs.`}
          </span>
          <select id={id} aria-describedby={`${id}-hint`} value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">No, someone new</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      )}
      {!pick && <Field label={kind === "student" ? "Student's name" : "Parent's name"} value={name} error={nameError} maxLength={120} autoComplete="off" onChange={(e) => setName(e.target.value)} />}
      {!pick && kind === "parent" && (
        <>
          <Field label="Parent's phone (optional)" hint={`Left empty, ${first}'s phone is used.`} type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Field label="Parent's email (optional)" hint={`Left empty, ${first}'s email is used.`} type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </>
      )}
      <div className="row">
        <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : kind === "student" ? "Save student" : "Save parent"}</button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
