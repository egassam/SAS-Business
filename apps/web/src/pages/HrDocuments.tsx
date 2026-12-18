import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { fileToBase64 } from "../lib/accounting";
import { ApiError } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";
import { hr, type HrDocument } from "../lib/hr";

const FOR: Record<HrDocument["appliesTo"], string> = { employee: "Employees", contractor: "1099 contractors", both: "Everyone" };
type Msg = { kind: "success" | "error"; text: string } | null;

/** The documents new hires sign: the app's ready-made ones (change the words) and the owner's own (typed or uploaded). */
export function HrDocuments() {
  const { business } = useCurrentBusiness();
  const [docs, setDocs] = useState<HrDocument[] | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const businessId = business?.id;
  const load = useCallback(() => {
    if (!businessId) return;
    hr.documents(businessId)
      .then((r) => setDocs(r.documents))
      .catch((e) => setMsg({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load the documents." }));
  }, [businessId]);
  useEffect(load, [load]);

  return (
    <div className="stack" style={{ overflowWrap: "anywhere" }}>
      <Link to="/hr">← HR</Link>
      <PageTitle sub="What new hires read and sign. {{name}}, {{business}}, {{jobTitle}}, {{startDate}}, {{pay}} and {{state}} are filled in for each person.">Documents to sign</PageTitle>
      <Alert kind="info">The app's wording is a starting point, not legal advice. Have an attorney look it over for your state before you use it.</Alert>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {!docs && !msg && <p role="status">Loading…</p>}
      {docs?.map((d) =>
        editing === d.id ? (
          <EditDoc key={d.id} doc={d} businessId={businessId!} done={(m) => { setEditing(null); setMsg(m); load(); }} />
        ) : (
          <section key={d.id} className="card stack" aria-labelledby={`doc-${d.id}`}>
            <h2 id={`doc-${d.id}`}>{d.title}</h2>
            <p className="hint" style={{ margin: 0 }}>
              For: {FOR[d.appliesTo]}. {d.isFile ? "Uploaded file." : d.kind === "custom" ? "Your wording." : d.changed ? "The app's, with your changes." : "The app's wording."}
            </p>
            {d.isFile ? (
              <a href={hr.documentUrl(businessId!, d.id)} target="_blank" rel="noreferrer">
                Open the file
              </a>
            ) : (
              <details>
                <summary>Read it</summary>
                <div className="consent-text">
                  {(d.body ?? "").split(/\n{2,}/).map((p, i) => (
                    <p key={i}>{p}</p>
                  ))}
                </div>
              </details>
            )}
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(d.id)}>
                Change
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  if (!window.confirm(`Remove "${d.title}"? Packets already sent keep it.`)) return;
                  try {
                    await hr.archiveDocument(businessId!, d.id);
                    setMsg({ kind: "success", text: "Removed." });
                    load();
                  } catch (e) {
                    setMsg({ kind: "error", text: e instanceof ApiError ? e.message : "Could not remove it." });
                  }
                }}
              >
                Remove
              </button>
            </div>
          </section>
        ),
      )}
      {businessId && <AddDoc businessId={businessId} done={(m) => { setMsg(m); load(); }} />}
    </div>
  );
}

function AppliesTo({ id, value, onChange }: { id: string; value: HrDocument["appliesTo"]; onChange: (v: HrDocument["appliesTo"]) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>Who signs it</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as HrDocument["appliesTo"])}>
        <option value="both">Everyone</option>
        <option value="employee">Employees</option>
        <option value="contractor">1099 contractors</option>
      </select>
    </div>
  );
}

function EditDoc({ doc, businessId, done }: { doc: HrDocument; businessId: string; done: (m: Msg) => void }) {
  const [title, setTitle] = useState(doc.title);
  const [appliesTo, setAppliesTo] = useState(doc.appliesTo);
  const [body, setBody] = useState(doc.body ?? "");
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await hr.saveDocument(businessId, doc.id, { title: title.trim(), appliesTo, ...(doc.isFile ? {} : { body: body.trim() }) });
      done({ kind: "success", text: "Saved. New packets use it; packets already sent keep what they had." });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save.");
    }
  }
  return (
    <form className="card stack" onSubmit={save} noValidate aria-label={`Change ${doc.title}`}>
      {error && <Alert kind="error">{error}</Alert>}
      <Field label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <AppliesTo id={`doc-for-${doc.id}`} value={appliesTo} onChange={setAppliesTo} />
      {!doc.isFile && <TextArea label="Wording" rows={14} value={body} onChange={(e) => setBody(e.target.value)} hint="Leave a blank line between paragraphs." />}
      <div className="row">
        <button className="btn" type="submit">
          Save
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => done(null)}>
          Cancel
        </button>
        {doc.kind !== "custom" && !doc.isFile && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={async () => {
              try {
                setBody((await hr.resetDocument(businessId, doc.id)).body);
              } catch {
                setError("Could not bring back the app's wording.");
              }
            }}
          >
            Use the app's wording
          </button>
        )}
      </div>
    </form>
  );
}

function AddDoc({ businessId, done }: { businessId: string; done: (m: Msg) => void }) {
  const [how, setHow] = useState<"upload" | "type">("upload");
  const [title, setTitle] = useState("");
  const [appliesTo, setAppliesTo] = useState<HrDocument["appliesTo"]>("both");
  const [body, setBody] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError("Enter a title.");
    if (how === "upload" && !file) return setError("Choose a PDF or photo.");
    if (how === "type" && !body.trim()) return setError("Type the wording.");
    setBusy(true);
    try {
      await hr.addDocument(businessId, { title: title.trim(), appliesTo, ...(how === "upload" ? { dataBase64: await fileToBase64(file!) } : { body: body.trim() }) });
      setTitle("");
      setBody("");
      setFile(null);
      (e.target as HTMLFormElement).reset();
      done({ kind: "success", text: "Added." });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not add it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="card stack" onSubmit={add} noValidate aria-labelledby="add-doc">
      <h2 id="add-doc">Add your own</h2>
      <p className="hint" style={{ margin: 0 }}>For example your employee handbook, a non-compete or a job description.</p>
      {error && <Alert kind="error">{error}</Alert>}
      <fieldset>
        <legend className="legend">How</legend>
        <div className="choice-list compact-list">
          <label className="choice compact">
            <input type="radio" name="add-how" checked={how === "upload"} onChange={() => setHow("upload")} />
            <span>Upload a PDF or photo</span>
          </label>
          <label className="choice compact">
            <input type="radio" name="add-how" checked={how === "type"} onChange={() => setHow("type")} />
            <span>Type or paste the wording</span>
          </label>
        </div>
      </fieldset>
      <Field label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <AppliesTo id="add-doc-for" value={appliesTo} onChange={setAppliesTo} />
      {how === "upload" ? (
        <div className="field">
          <label htmlFor="add-doc-file">PDF or photo</label>
          <input id="add-doc-file" type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </div>
      ) : (
        <TextArea label="Wording" rows={10} value={body} onChange={(e) => setBody(e.target.value)} hint="Leave a blank line between paragraphs." />
      )}
      <button className="btn" type="submit" disabled={busy}>
        Add
      </button>
    </form>
  );
}
