import { useEffect, useState, type FormEvent } from "react";
import { stateName } from "@sas/core";
import { Alert } from "./Alert";
import { Field } from "./Field";
import { ApiError } from "../lib/api";
import { dayIn, shortDate } from "../lib/dates";
import { texting, type TextingAdmin as Admin, type TextingAdminBusiness, type TextingStep } from "../lib/texting";

const STATUS: Record<TextingAdminBusiness["status"], string> = {
  unpaid: "Not paid yet",
  requested: "New: get a number and send the application",
  submitted: "With the phone carriers",
  needs_info: "Waiting for the business's answer",
  on: "Approved: texting is on",
  turned_down: "Turned down",
  canceled: "Turned off by the business",
};

/** The admin page: businesses that asked for texting, and each step of their application. */
export function TextingAdmin() {
  const [v, setV] = useState<Admin | null>(null);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    texting
      .admin()
      .then(setV)
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not load texting." }));
  }, []);
  async function step(id: string, s: TextingStep) {
    setMessage(null);
    try {
      const r = await texting.step(id, s);
      setV(r);
      setMessage({ kind: "success", text: s.step === "number_gone" ? "Saved." : r.emailed ? "Saved, and the owner was emailed." : "Saved. The owner couldn't be emailed; their Texting screen shows it." });
      return true;
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "Could not save." });
      return false;
    }
  }
  return (
    <section className="stack" aria-labelledby="platform-texting">
      <h2 id="platform-texting">Texting for businesses</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {v && !v.serverOn && <p className="hint" style={{ margin: 0 }}>Texting isn't switched on for the server yet, so nothing is texted for anyone.</p>}
      {v?.businesses.length === 0 && <p style={{ margin: 0 }}>Nobody has asked for texting yet.</p>}
      <ul className="visit-list">
        {v?.businesses.map((b) => (
          <One key={`${b.id}-${b.status}-${b.numberId}`} b={b} step={(s) => step(b.id, s)} />
        ))}
      </ul>
    </section>
  );
}

function One({ b, step }: { b: TextingAdminBusiness; step: (s: TextingStep) => Promise<boolean> }) {
  const [numberId, setNumberId] = useState(b.numberId ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const go = (s: TextingStep) => {
    setBusy(true);
    void step(s).finally(() => setBusy(false));
  };
  const d = b.details;
  const open = ["requested", "submitted", "needs_info"].includes(b.status);
  const when = [b.requestedAt && `asked ${shortDate(dayIn(b.requestedAt))}`, b.submittedAt && `sent ${shortDate(dayIn(b.submittedAt))}`, b.approvedAt && `approved ${shortDate(dayIn(b.approvedAt))}`].filter(Boolean).join(", ");
  return (
    <li className="card stack">
      <h3 style={{ margin: 0 }}>{b.name}</h3>
      <p style={{ margin: 0 }}>
        {STATUS[b.status]}
        {b.ended && b.status !== "canceled" ? ". Its plan has ended" : ""}
      </p>
      <p className="hint" style={{ margin: 0 }}>
        {[when, b.setupPaid ? (b.setupRefunded ? "setup refunded" : "setup paid") : "", b.numberId ? `number ${b.numberId}` : ""].filter(Boolean).join(" · ")}
      </p>
      {b.note && <p style={{ margin: 0, whiteSpace: "pre-line" }}>Your note to them: {b.note}</p>}
      {d && (
        <details>
          <summary>Application for {b.name}</summary>
          <ul style={{ overflowWrap: "anywhere" }}>
            <li>Legal name: {d.legalName}</li>
            <li>Kind: {d.businessType === "sole" ? "Sole proprietor" : d.businessType === "company" ? "Company" : "Nonprofit"}</li>
            {d.ein && <li>EIN: {d.ein}</li>}
            <li>Website: {d.website}</li>
            <li>Address: {[d.address1, d.address2, d.city, `${stateName(d.state) ?? d.state} ${d.zip}`].filter(Boolean).join(", ")}</li>
            <li>
              Contact: {d.firstName} {d.lastName}, {d.phone}, {d.email}
            </li>
          </ul>
          {b.bookingSlug && (
            <p style={{ margin: 0 }}>
              <a href={`/book/${b.bookingSlug}`}>Booking page</a> · <a href={`/sms-terms/${b.bookingSlug}`}>Texting terms</a>
            </p>
          )}
        </details>
      )}
      {open && (
        <>
          <form
            className="stack"
            noValidate
            aria-label={`Number for ${b.name}`}
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              go({ step: "submitted", numberId });
            }}
          >
            <Field label="Number's id from AWS" hint="Starts with phone-. Save it before sending the application: it puts the texting box on their booking page." autoComplete="off" value={numberId} onChange={(e) => setNumberId(e.target.value)} />
            <button className="btn" type="submit" disabled={busy || !numberId}>
              {b.status === "submitted" ? "Save the number again" : "Save number, application sent"}
            </button>
          </form>
          {b.status === "submitted" && (
            <button className="btn" type="button" disabled={busy} onClick={() => go({ step: "approved" })}>
              Approved: turn texting on
            </button>
          )}
          <details>
            <summary>Ask {b.name} something, or say it was turned down</summary>
            <div className="stack">
              <div className="field">
                <label htmlFor={`note-${b.id}`}>What to tell them</label>
                <textarea id={`note-${b.id}`} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <div className="row">
                <button className="btn btn-secondary" type="button" disabled={busy || !note.trim()} onClick={() => go({ step: "ask", note })}>
                  Ask them
                </button>
                <button className="btn btn-danger" type="button" disabled={busy || !note.trim()} onClick={() => go({ step: "turned_down", note })}>
                  Turned down{b.setupPaid && !b.setupRefunded ? ": refund the setup charge" : ""}
                </button>
              </div>
            </div>
          </details>
        </>
      )}
      {b.numberId && (b.status === "canceled" || b.ended) && (
        <>
          <p style={{ margin: 0 }}>Give the number back on AWS (it costs about $2 a month), then tap the button.</p>
          <button className="btn btn-secondary" type="button" disabled={busy} onClick={() => go({ step: "number_gone" })}>
            The number is given back
          </button>
        </>
      )}
    </li>
  );
}
