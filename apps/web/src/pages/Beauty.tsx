import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { PATCH_TEST_MONTHS } from "@sas/core";
import { Alert } from "../components/Alert";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { TextArea } from "../components/TextArea";
import { ApiError } from "../lib/api";
import { beauty, type BeautySettings } from "../lib/beauty";
import { useCurrentBusiness } from "../lib/business";

/** Lash, brow, waxing and tanning (owner, 2026-12-24): the consent wording and how long a patch test counts. */
export function Beauty() {
  const { business } = useCurrentBusiness();
  const [loaded, setLoaded] = useState<BeautySettings | null>(null);
  const [text, setText] = useState("");
  const [months, setMonths] = useState("");
  const [monthsError, setMonthsError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const businessId = business?.id;
  const canManage = !!business?.permissions.includes("business:manage");
  useEffect(() => {
    if (!businessId || !canManage) return;
    beauty
      .settings(businessId)
      .then((s) => {
        setLoaded(s);
        setText(s.consentText);
        setMonths(String(s.patchTestMonths));
      })
      .catch((e) => setMessage({ kind: "error", text: e instanceof ApiError ? e.message : "The settings didn't load." }));
  }, [businessId, canManage]);
  if (!business) return <p role="status">Loading…</p>;

  async function save(e: FormEvent) {
    e.preventDefault();
    const n = Number(months);
    const problem = !Number.isInteger(n) || n < PATCH_TEST_MONTHS.min || n > PATCH_TEST_MONTHS.max ? `Enter ${PATCH_TEST_MONTHS.min} to ${PATCH_TEST_MONTHS.max} months.` : undefined;
    setMonthsError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await beauty.save(businessId!, { consentText: text, patchTestMonths: n });
      setMessage({ kind: "success", text: "Saved. Forms already signed keep their wording." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiError ? err.message : "That didn't save. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageTitle sub="For lashes, brows, waxing and tanning.">Beauty form and patch tests</PageTitle>
      {!canManage && <p>Clients fill in the form before their visit, once a year. You'll find it, and their patch test, on the client's page. Only the owner changes the settings.</p>}
      {canManage && !loaded && !message && <p role="status">Loading…</p>}
      {loaded && (
        <>
          <section className="card stack" aria-labelledby="beauty-services-title">
            <h2 id="beauty-services-title" style={{ margin: 0 }}>Services that use it</h2>
            {loaded.services.length ? (
              <ul>
                {loaded.services.map((s) => (
                  <li key={s.id}>
                    {s.name}
                    {s.patchTest ? ": form and patch test" : ": form"}
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ margin: 0 }}>None yet. In Services, tick This is a lash, brow, waxing or tanning service on each one.</p>
            )}
            <Link to="/services">Change them in Services</Link>
          </section>
          <form className="card stack" onSubmit={save} noValidate>
            <Field label="A patch test counts for (months)" hint="After that, you're warned on the visit and the client's page. Booking is never stopped. Check what your products and insurance ask for." inputMode="numeric" value={months} error={monthsError} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ""))} />
            <TextArea label="Consent wording" hint="Clients read this and agree before signing, once a year. Leave a blank line between paragraphs. Have a lawyer check it." rows={12} value={text} onChange={(e) => setText(e.target.value)} />
            <button type="button" className="btn btn-secondary" style={{ justifySelf: "start" }} onClick={() => setText(loaded.defaultConsentText)}>
              Use the built-in wording
            </button>
            {message && <Alert kind={message.kind}>{message.text}</Alert>}
            <button type="submit" className="btn btn-block" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          </form>
        </>
      )}
      {!loaded && message && <Alert kind={message.kind}>{message.text}</Alert>}
    </div>
  );
}
