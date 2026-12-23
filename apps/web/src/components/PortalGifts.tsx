import { useCallback, useEffect, useState } from "react";
import { formatCents } from "@sas/core";
import { api, ApiError } from "../lib/api";
import { longDate, shortDate } from "../lib/dates";
import { Alert } from "./Alert";

interface Gift {
  id: string;
  clientId: string;
  boughtOn: string;
  recipient: string;
  goodFor: string;
  amountCents: number;
  state: "sent" | "waiting" | "scheduled" | "refunded" | "void" | "expired";
  deliverOn: string;
  sentOn: string | null;
  toBuyer: boolean;
  /** Where it was sent, or null when the business has changed the address since. */
  email: string | null;
  canSend: boolean;
}

function stateWords(g: Gift): string {
  const to = g.email ? ` to ${g.toBuyer ? `you at ${g.email}` : g.email}` : "";
  if (g.state === "sent") return `Emailed${to} on ${longDate(g.sentOn!)}`;
  if (g.state === "scheduled") return `Will be emailed${to} on ${longDate(g.deliverOn)}`;
  if (g.state === "waiting") return "Not emailed yet";
  if (g.state === "refunded") return "Refunded";
  if (g.state === "expired") return "Expired";
  return "Cancelled by the business";
}

/** Gift certificates in the client portal (owner, 2026-12-23): buy one, see the ones they bought, and email one again. */
export function PortalGifts({ slug, buyPath, several, clients, signedOut }: { slug: string; buyPath: string | null; several: boolean; clients: Array<{ id: string; name: string }>; signedOut: (err: unknown) => boolean }) {
  const [gifts, setGifts] = useState<Gift[]>([]);
  const [message, setMessage] = useState<{ id: string | null; kind: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api<{ gifts: Gift[] }>(`/api/portal/${slug}/gifts`)
        .then((r) => setGifts(r.gifts))
        .catch((err) => {
          if (!signedOut(err)) setMessage({ id: null, kind: "error", text: "The gifts you bought didn't load. Reload this page to try again." });
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slug],
  );
  useEffect(() => void load(), [load]);
  if (!buyPath && !gifts.length) return null;

  async function sendAgain(g: Gift) {
    setBusy(g.id);
    setMessage(null);
    try {
      await api(`/api/portal/${slug}/gifts/${g.id}/send`, { method: "POST", body: {} });
      setMessage({ id: g.id, kind: "success", text: `Emailed${g.email ? ` to ${g.email}` : ""}.` });
      await load();
    } catch (err) {
      if (!signedOut(err)) setMessage({ id: g.id, kind: "error", text: err instanceof ApiError ? err.message : "That didn't work. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card stack" aria-labelledby="gifts-title">
      <h2 id="gifts-title">Gift certificates</h2>
      {message && !message.id && <Alert kind={message.kind}>{message.text}</Alert>}
      {buyPath && (
        <a className="btn" href={buyPath} style={{ justifySelf: "start" }}>
          Buy a gift certificate
        </a>
      )}
      {gifts.length > 0 && (
        <>
          <h3 style={{ margin: "0.5rem 0 0" }}>Gifts you bought</h3>
          <ul className="visit-list">
            {gifts.map((g) => (
              <li key={g.id} className="stack">
                <div>
                  <strong style={{ display: "block", overflowWrap: "anywhere" }}>
                    {formatCents(g.amountCents)} for {g.recipient}
                  </strong>
                  <span className="hint" style={{ display: "block", overflowWrap: "anywhere" }}>
                    Bought {shortDate(g.boughtOn)}
                    {several && ` by ${clients.find((c) => c.id === g.clientId)?.name ?? ""}`}
                    {g.goodFor && ` · ${g.goodFor}`}
                  </span>
                  <span className="hint" style={{ display: "block", overflowWrap: "anywhere" }}>{stateWords(g)}</span>
                </div>
                {message?.id === g.id && <Alert kind={message.kind}>{message.text}</Alert>}
                {g.canSend && (
                  <button className="btn btn-secondary" type="button" style={{ justifySelf: "start" }} disabled={busy === g.id} onClick={() => void sendAgain(g)}>
                    {busy === g.id ? "Sending…" : g.state === "sent" ? "Send it again" : "Send it now"}
                    <span className="visually-hidden">{` to ${g.recipient}, ${formatCents(g.amountCents)}`}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
