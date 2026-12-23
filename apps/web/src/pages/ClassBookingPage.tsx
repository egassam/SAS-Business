import { useEffect, useRef, useState } from "react";
import { formatCents, formatMinute, ownEmailNote } from "@sas/core";
import { AddToCalendar } from "../components/AddToCalendar";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { STATUS_LABEL, classEvent, dropinBooking, type DropinBooking } from "../lib/classes";
import { longDate } from "../lib/dates";

/** One class booking (a drop-in's, or someone's on a membership another person pays for), from the link in their email (the private key is after "#"). See it or cancel it. */
export function ClassBookingPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [v, setV] = useState<DropinBooking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLDivElement>(null);

  const load = () => {
    if (!token) return setError("This link is not complete. Open it again from your email.");
    dropinBooking
      .view(token)
      .then((r) => {
        setV(r);
        document.title = `Your class at ${r.business}`;
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't open your booking."));
  };
  useEffect(() => {
    document.title = "Your class";
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useEffect(() => {
    if (note || error) noteRef.current?.focus();
  }, [note, error]);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      const r = await dropinBooking.cancel(token);
      setNote(r.refundedCents ? `Cancelled. ${formatCents(r.refundedCents)} is being refunded to your card; it can take 5 to 10 days to show up. ${ownEmailNote(r.email)}` : `Cancelled. ${ownEmailNote(r.email)}`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't cancel it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={v?.palette ?? null} />
      <h1>{v ? `Your class at ${v.business}` : "Your class"}</h1>
      <div ref={noteRef} tabIndex={-1}>
        {error && <Alert kind="error">{error}</Alert>}
        {note && <Alert kind="success">{note}</Alert>}
      </div>
      {!v ? (
        !error && <p role="status">Loading…</p>
      ) : (
        <section className="card stack" aria-labelledby="cbk-what">
          <h2 id="cbk-what">
            {v.className}, {longDate(v.date)} at {formatMinute(v.startMinute)}
          </h2>
          <p>
            <strong>{v.status === "failed" ? "Not booked: the payment didn't go through" : STATUS_LABEL[v.status]}</strong>
            {v.status === "gym_cancelled" && `. ${v.business} cancelled this class.${v.refunded ? " Your payment was refunded." : ""}`}
          </p>
          {v.paidCents > 0 && <p>{v.refunded ? `${formatCents(v.paidCents)} refunded to your card.` : `Paid ${formatCents(v.paidCents)} by card.`}</p>}
          {v.pay === "desk" && v.status === "booked" && <p>Please pay {formatCents(v.priceCents)} at the front desk when you arrive.</p>}
          {v.status === "booked" && <AddToCalendar event={classEvent(v, v)} />}
          {v.canCancel ? (
            <div className="row">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={cancel}>
                {v.status === "waitlist" ? "Leave the waitlist" : "Cancel my booking"}
              </button>
            </div>
          ) : (
            v.status === "booked" && <p className="hint">It's less than {v.cancelHours} hours before class, so it can't be cancelled here.{v.phone ? ` Please call ${v.phone}.` : ""}</p>
          )}
          {v.classesPath && (
            <p>
              <a href={v.classesPath}>{v.classesPath.startsWith("/portal/") ? "Book another class in your client portal" : "See other classes"}</a>
            </p>
          )}
        </section>
      )}
      <PoweredBy />
    </main>
  );
}
