import { useEffect, useState } from "react";
import { formatCents } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { longDate } from "../lib/dates";
import { Alert } from "./Alert";

interface Basics { id: string; planName: string; status: string; statusLabel: string; endsOn: string | null; frozenUntil: string | null }
type Membership = Basics &
  (
    | { pays: true; planSummary: string; people: string[]; nextBill: string | null; nextBillCents: number | null; dueCents: number; bankPendingCents: number; autopay: boolean; card: string | null }
    | { pays: false; codes: Array<{ id: string; name: string; code: string; qrSvg: string }> }
  );

/** Opens the full membership page with no second code, signed in only as long as the client portal. */
export function OpenMembership({ slug, id, signedOut, about }: { slug: string; id: string; signedOut?: (err: unknown) => boolean; about?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function open() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ path: string }>(`/api/portal/${slug}/membership`, { body: { id } });
      try {
        sessionStorage.setItem("sas-portal-return", `/portal/${slug}`);
      } catch {
        // Only the way back after being signed out; the page has its own link.
      }
      window.location.assign(r.path);
    } catch (err) {
      setBusy(false);
      if (signedOut?.(err)) return;
      setError(err instanceof ApiError ? (err.status === 401 ? "You were signed out of the client portal. Sign in there again to open your membership." : err.message) : "That didn't work. Please try again.");
    }
  }
  return (
    <div className="stack" style={{ gap: "0.5rem" }}>
      {error && <Alert kind="error">{error}</Alert>}
      <button className="btn" type="button" style={{ justifySelf: "start" }} disabled={busy} onClick={() => void open()}>
        Open my membership
        {about && <span className="visually-hidden">{`: ${about}`}</span>}
      </button>
    </div>
  );
}

/**
 * The membership in the client portal (owner, 2026-12-23): a summary and a button for whoever pays. Others on the plan see
 * the plan, its status and their own check-in code. Nothing for clients without one.
 */
export function PortalMembership({ slug, signedOut }: { slug: string; signedOut: (err: unknown) => boolean }) {
  const [list, setList] = useState<Membership[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ memberships: Membership[] }>(`/api/portal/${slug}/membership`)
      .then((r) => setList(r.memberships))
      .catch((err) => {
        if (!signedOut(err)) setError("Your membership didn't load. Reload this page to try again.");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);
  if (!list.length && !error) return null;

  return (
    <section className="card stack" aria-labelledby="membership-title">
      <h2 id="membership-title">{list.length > 1 ? "Memberships" : "Membership"}</h2>
      {error && <Alert kind="error">{error}</Alert>}
      {list.map((m) => (
        <div key={m.id} className="stack" style={{ gap: "0.5rem" }}>
          <p style={{ margin: 0 }}>
            <strong style={{ display: "block" }}>
              {m.planName}: <span className={m.status === "past_due" || m.status === "stopped" ? "error-text" : undefined}>{m.statusLabel}</span>
            </strong>
            {m.pays && <span className="hint" style={{ display: "block" }}>{m.planSummary}</span>}
            {m.pays && m.people.length > 1 && <span className="hint" style={{ display: "block" }}>Covers {new Intl.ListFormat("en-US").format(m.people)}</span>}
            {m.frozenUntil && <span className="hint" style={{ display: "block" }}>Frozen until {longDate(m.frozenUntil)}</span>}
            {m.endsOn && <span className="hint" style={{ display: "block" }}>{m.status === "ended" ? "Ended" : "Ends"} {longDate(m.endsOn)}</span>}
          </p>
          {m.pays ? (
            <>
              {m.dueCents > 0 && m.bankPendingCents === 0 && <p style={{ margin: 0 }}><strong>Due now: {formatCents(m.dueCents)}</strong></p>}
              {m.bankPendingCents > 0 && <p style={{ margin: 0 }}>Bank payment of {formatCents(m.bankPendingCents)} is clearing.</p>}
              {m.nextBill && m.nextBillCents !== null && (
                <p style={{ margin: 0 }}>
                  Next payment: {formatCents(m.nextBillCents)} on {longDate(m.nextBill)}
                  {m.autopay && m.card ? `, automatically with your ${m.card}` : ""}.
                </p>
              )}
              <p className="hint" style={{ margin: 0 }}>Your check-in code, classes and payments are on your membership page.</p>
              <OpenMembership slug={slug} id={m.id} signedOut={signedOut} about={list.length > 1 ? m.planName : undefined} />
            </>
          ) : (
            <>
              <p className="hint" style={{ margin: 0 }}>Show {m.codes.length === 1 ? "this code" : "these codes"} at the front desk to check in. Keep {m.codes.length === 1 ? "it" : "them"} private, like a key.</p>
              <ul className="member-cards plain-list" aria-label="Check-in codes">
                {m.codes.map((p) => (
                  <li key={p.id} className="member-card">
                    <span>{p.name}</span>
                    {/* The server makes the QR code from the member's code alone. */}
                    <span role="img" aria-label={`QR code for ${p.name}'s check-in code`} dangerouslySetInnerHTML={{ __html: p.qrSvg }} />
                    <code>{p.code}</code>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ))}
    </section>
  );
}
