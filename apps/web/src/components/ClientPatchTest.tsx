import { useEffect, useState, type FormEvent } from "react";
import { PATCH_TEST_WARNINGS } from "@sas/core";
import { ApiError } from "../lib/api";
import { beauty, type ClientPatch } from "../lib/beauty";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";
import { Field } from "./Field";

/** The client's last patch test (owner, 2026-12-24): a warning when it's missing, old or went badly. It never stops a booking. */
export function ClientPatchTest({ businessId, clientId, clientName, canSet }: { businessId: string; clientId: string; clientName: string; canSet: boolean }) {
  const [data, setData] = useState<ClientPatch | null>(null);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [reacted, setReacted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const first = clientName.split(" ")[0]!;
  useEffect(() => {
    beauty.patchTest(businessId, clientId).then(setData).catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "The patch test didn't load." }));
  }, [businessId, clientId]);
  if (!data) return message ? <Alert kind="error">{message.text}</Alert> : null;

  async function save(e: FormEvent | null, day: string | null) {
    e?.preventDefault();
    setBusy(true);
    try {
      setData(await beauty.setPatchTest(businessId, clientId, day, reacted));
      setOpen(false);
      setMessage({ kind: "success", text: day ? "Patch test saved." : "Patch test taken off." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }
  const { test, status } = data;
  return (
    <section className="card stack" aria-labelledby="patch-title" id="patch-test">
      <h2 id="patch-title" style={{ margin: 0 }}>Patch test</h2>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      {status !== "ok" && (
        <p style={{ margin: 0 }}>
          <span className="badge badge-warn">{status === "missing" ? "Needed" : status === "old" ? "Out of date" : "Reacted"}</span> {PATCH_TEST_WARNINGS[status]}
        </p>
      )}
      {test ? (
        <p style={{ margin: 0 }}>
          <strong>{longDate(test.date)}</strong>, {test.reacted ? "reacted" : "no reaction"}
          {test.from === "form" ? " (from their form)" : ""}. {test.reacted ? "" : `Counts until ${longDate(test.until)}.`}
        </p>
      ) : (
        status === "ok" && <p style={{ margin: 0 }}>Up to date.</p>
      )}
      <p className="hint" style={{ margin: 0 }}>A patch test counts for {data.months} {data.months === 1 ? "month" : "months"} here. This is only a reminder: you can still book {first}.</p>
      {canSet && !open && (
        <div className="row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setDate(data.today);
              setReacted(false);
              setMessage(null);
              setOpen(true);
            }}
          >
            {test ? "Add a newer patch test" : "Add a patch test"}
          </button>
          {test && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => window.confirm("Take this patch test off their record?") && void save(null, null)}>
              Take it off
            </button>
          )}
        </div>
      )}
      {open && (
        <form className="stack" onSubmit={(e) => save(e, date)} noValidate aria-label="Add a patch test">
          <Field label="Date of the patch test" type="date" max={data.today} value={date} onChange={(e) => setDate(e.target.value)} />
          <label className="choice">
            <input type="checkbox" checked={reacted} onChange={(e) => setReacted(e.target.checked)} />
            <span>Their skin reacted</span>
          </label>
          <div className="row">
            <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Save patch test"}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
