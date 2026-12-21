import { useEffect, useState } from "react";
import { NotesToFinish } from "../components/NotesToFinish";
import { PageTitle } from "../components/PageTitle";
import { api } from "../lib/api";
import { useCurrentBusiness } from "../lib/business";

/** Notes to finish (owner, 2026-12-20): opened from the home screen card and the evening email. */
export function NotesToFinishPage() {
  const { business } = useCurrentBusiness();
  if (!business) return <p role="status">Loading…</p>;
  const writes = business.permissions.includes("notes:write");
  return (
    <div className="stack" style={{ maxWidth: "48rem" }}>
      <PageTitle sub="Your visits of the last two weeks without a signed SOAP note">Notes to finish</PageTitle>
      {writes ? <NotesToFinish businessId={business.id} /> : <p>SOAP notes are written by providers.</p>}
      {writes && <EveningEmail businessId={business.id} />}
    </div>
  );
}

/** The person's own on/off for the evening email (owner, 2026-12-21: after it was reported as spam). */
function EveningEmail({ businessId }: { businessId: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    api<{ on: boolean }>(`/api/businesses/${businessId}/notes/email`)
      .then((r) => setOn(r.on))
      .catch(() => setOn(null));
  }, [businessId]);
  if (on === null) return null;
  async function change(next: boolean) {
    setOn(next);
    try {
      const r = await api<{ on: boolean }>(`/api/businesses/${businessId}/notes/email`, { method: "PUT", body: { on: next } });
      setOn(r.on);
      setMessage(r.on ? "Saved: you'll get the evening email." : "Saved: no evening email.");
    } catch {
      setOn(!next);
      setMessage("Not saved. Check your connection and try again.");
    }
  }
  return (
    <section className="card stack" aria-labelledby="evening-email">
      <h2 id="evening-email">Evening email</h2>
      <label className="choice">
        <input type="checkbox" checked={on} onChange={(e) => void change(e.target.checked)} />
        Email me in the evening when I have notes to finish
      </label>
      <p className="muted">It comes once, after 6 pm, with the count only: no client names.</p>
      <p role="status" aria-live="polite">
        {message}
      </p>
    </section>
  );
}
