import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useCurrentBusiness } from "../lib/business";
import { timeIn } from "../lib/dates";
import { problems, type ServiceStatus } from "../lib/problems";

const EVERY_MS = 2 * 60 * 1000;

/** At the top of every screen when a service isn't working (review idea 21); goes away by itself when it is again. */
export function ServiceNotice() {
  const { business } = useCurrentBusiness();
  const [s, setS] = useState<ServiceStatus | null>(null);
  const id = business && !business.mfaRequired ? business.id : null;
  useEffect(() => {
    if (!id) return;
    let on = true;
    const look = () => {
      if (document.visibilityState === "hidden") return;
      problems.status(id).then((r) => on && setS(r)).catch(() => {});
    };
    setS(null);
    look();
    const t = setInterval(look, EVERY_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      on = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, [id]);
  const cards = s?.down.find((d) => d.service === "cards");
  const email = s?.down.find((d) => d.service === "email");
  const sells = business?.permissions.includes("sales:write");
  // The live region is always there, so a notice that appears is read out.
  return (
    <div aria-live="polite" className="no-print">
      {s && (cards || email || s.notice) && (
        <div className="alert alert-info stack" style={{ marginBottom: "1rem", gap: "0.5rem" }}>
          {s.notice && (
            <p style={{ margin: 0 }}>
              <strong>From No SAS Business:</strong> {s.notice}
            </p>
          )}
          {cards && (
            <p style={{ margin: 0 }}>
              <strong>Card payments aren&rsquo;t working right now</strong> (since {timeIn(cards.since, business?.timezone)}): Stripe isn&rsquo;t answering. Take another kind of payment
              {sells ? ", or choose Card, charge later at checkout and charge it once this notice is gone" : ""}.
            </p>
          )}
          {email && (
            <p style={{ margin: 0 }}>
              <strong>Emails to your clients aren&rsquo;t going out</strong> (since {timeIn(email.since, business?.timezone)}). Your email account isn&rsquo;t answering or didn&rsquo;t accept the sign-in.{" "}
              {business?.permissions.includes("business:manage") ? <Link to="/email">Check your email settings</Link> : "Ask the owner to check Email and reminders."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
