import { useEffect, useRef, useState } from "react";
import { Alert } from "../components/Alert";
import { PageTitle } from "../components/PageTitle";
import { ApiError } from "../lib/api";
import { bankLink, openPlaid, openStripe } from "../lib/bank-link";
import { useCurrentBusiness } from "../lib/business";

const BACK = "/accounting/books/bank";
/** The Plaid window's token while the person is away on their bank's own sign-in page (this tab only). */
const KEY = "sas-bank-link";

/**
 * The bank's sign-in window (Plaid's or Stripe's). It's its own page, opened with a full page load, because it's
 * the only signed-in page allowed to load the provider's script. Back to the Bank screen with a full load too.
 */
export function BankConnect() {
  const { business } = useCurrentBusiness();
  const [state, setState] = useState<"working" | "closed" | "error">("working");
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const started = useRef(-1);
  const q = new URLSearchParams(window.location.search);
  const month = q.get("month");
  const reconnect = q.get("reconnect");

  useEffect(() => {
    if (!business || started.current === tries) return;
    started.current = tries;
    setState("working");
    (async () => {
      try {
        // Back from a bank's own sign-in page (Plaid OAuth): carry on with the same window.
        const saved = q.get("oauth_state_id") ? sessionStorage.getItem(KEY) : null;
        const back = saved ? (JSON.parse(saved) as { token: string; start: string; reconnect: string | null }) : null;
        const s = back
          ? { provider: "plaid" as const, token: back.token, start: back.start }
          : await bankLink.start(business.id, { month: /^\d{4}-\d{2}$/.test(month ?? "") ? month : null, connectionId: reconnect });
        if (s.provider === "plaid") {
          const again = back ? back.reconnect : reconnect;
          if (!back) sessionStorage.setItem(KEY, JSON.stringify({ token: s.token, start: s.start, reconnect }));
          const r = await openPlaid(s.token, back ? window.location.href : undefined);
          sessionStorage.removeItem(KEY);
          if (!r) return setState("closed");
          if (again) {
            await bankLink.reconnected(business.id, again);
            return window.location.assign(`${BACK}?relinked=1`);
          }
          const f = await bankLink.finish(business.id, { publicToken: r.publicToken, institution: r.institution, start: s.start });
          return window.location.assign(`${BACK}?linked=${f.id}`);
        }
        const shared = await openStripe(s.publishableKey, s.token);
        if (!shared) return setState("closed");
        const f = await bankLink.finish(business.id, { sessionId: s.sessionId, start: s.start });
        window.location.assign(`${BACK}?linked=${f.id}`);
      } catch (e) {
        setError(e instanceof ApiError || e instanceof Error ? e.message : "The bank couldn't be connected. Please try again.");
        setState("error");
      }
    })();
  }, [business, tries, month, reconnect]);

  return (
    <div className="stack" style={{ maxWidth: "36rem" }}>
      <PageTitle sub="Your bank's secure sign-in">{reconnect ? "Sign in to your bank again" : "Connect a bank"}</PageTitle>
      {state === "working" && <p role="status">Opening your bank&rsquo;s sign-in…</p>}
      {state === "closed" && <Alert kind="info">The bank sign-in was closed before it finished. Nothing was connected.</Alert>}
      {state === "error" && <Alert kind="error">{error}</Alert>}
      {state !== "working" && (
        <div className="row">
          <button type="button" className="btn" onClick={() => setTries((t) => t + 1)}>
            Try again
          </button>
          <a className="btn btn-secondary" href={BACK}>
            Back to bank accounts
          </a>
        </div>
      )}
    </div>
  );
}
