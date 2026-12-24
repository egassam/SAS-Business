import { useEffect, useRef, useState } from "react";
import { addressProblem, formatMinute, reachBy } from "@sas/core";
import { AddToCalendar } from "../components/AddToCalendar";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { CancelPolicy } from "../components/CancelPolicy";
import { TextArea } from "../components/TextArea";
import { PoweredBy } from "../components/SasLogo";
import { api, ApiError, type BrandPalette } from "../lib/api";
import { longDate } from "../lib/dates";

interface OfferInfo {
  business: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  staffName: string;
  available: boolean;
  /** This provider can't see the client's record yet: booking needs the client's OK. */
  shareNeeded?: boolean;
  /** The business comes to the client: asked here, or already on their record. */
  askAddress?: boolean;
  addressOnFile?: boolean;
  /** By phone or video. */
  remote?: boolean;
  cancelPolicy?: string[];
}

interface OfferCalendar {
  uid: string;
  timezone: string;
  address: string | null;
}

type Done = { kind: "booked"; emailed: boolean; changeByLink: boolean; calendar: OfferCalendar } | { kind: "left" };

/**
 * The page someone on the waitlist opens from the "a time opened up" email: book the opening (the first
 * to book gets it) or leave the waitlist. No sign-in: the token after "#" is the key, sent only in request bodies.
 */
export function WaitlistOfferPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [info, setInfo] = useState<OfferInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [shareOk, setShareOk] = useState(false);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    return () => window.removeEventListener("hashchange", reload);
  }, []);

  useEffect(() => {
    document.title = "A time opened up";
    if (!token) {
      setLoadError("This link is not complete. Please open it again from your email.");
      return;
    }
    api<OfferInfo>("/api/waitlist-offer/open", { body: { token } })
      .then((r) => {
        setInfo(r);
        document.title = `A time opened up at ${r.business}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This link no longer works."));
  }, [token]);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  function finished(d: Done) {
    history.replaceState(null, "", window.location.pathname);
    setDone(d);
  }

  async function book() {
    setError(info?.askAddress ? addressProblem(address) : null);
    if (info?.askAddress && addressProblem(address)) return;
    setBusy(true);
    try {
      const r = await api<{ emailed: boolean; changeByLink: boolean; calendar: OfferCalendar }>("/api/waitlist-offer/book", { body: { token, agreePolicy: agreed, ...(shareOk ? { shareOk: true } : {}), ...(info?.askAddress ? { address: address.trim() } : {}) } });
      finished({ kind: "booked", emailed: r.emailed, changeByLink: r.changeByLink, calendar: r.calendar });
    } catch (err) {
      if (err instanceof ApiError && err.code === "slot_taken" && info) setInfo({ ...info, available: false });
      setError(err instanceof ApiError ? err.message : "That did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    setError(null);
    setBusy(true);
    try {
      await api("/api/waitlist-offer/leave", { body: { token } });
      finished({ kind: "left" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "That did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <main className="booking stack" id="main">
        <h1>A time opened up</h1>
        <Alert kind="error">{loadError}</Alert>
        <PoweredBy />
      </main>
    );
  }
  if (!info) {
    return (
      <main className="booking" id="main">
        <p role="status">Loading…</p>
      </main>
    );
  }

  const when = `${longDate(info.date)} at ${formatMinute(info.startMinute)}`;
  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>A time opened up at {info.business}</h1>
      </header>
      {done ? (
        <section className="card stack" aria-labelledby="offer-done">
          <h2 id="offer-done" ref={doneRef} tabIndex={-1}>
            {done.kind === "booked" ? "You're booked!" : "You've left the waitlist"}
          </h2>
          {done.kind === "booked" ? (
            <>
              <p>
                Your appointment with {info.staffName} is on <strong>{when}</strong>.
              </p>
              {done.emailed && <p>We sent you a confirmation email.</p>}
              <AddToCalendar
                event={{
                  uid: done.calendar.uid, timezone: done.calendar.timezone, address: done.calendar.address, date: info.date, startMinute: info.startMinute, durationMinutes: info.durationMinutes,
                  business: info.business, staffName: info.staffName || null, note: `To change or cancel, use the link in your email${info.phone ? ` or call ${info.phone}` : ""}.`,
                }}
              />
              {done.changeByLink ? (
                <p>To change or cancel, use the link in that email, up to 24 hours before your appointment{info.phone ? `. After that, ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
              ) : (
                info.phone && <p>To change or cancel, {reachBy(info.phoneVia, info.phone)}.</p>
              )}
            </>
          ) : (
            <p>You won't get any more emails about openings.</p>
          )}
        </section>
      ) : (
        <section className="card stack" aria-labelledby="offer-title">
          <h2 id="offer-title">{when}</h2>
          <p>
            {info.durationMinutes} minutes with {info.staffName}.
          </p>
          {error && <Alert kind="error">{error}</Alert>}
          {info.available ? (
            <>
              <p className="hint">Other people on the waitlist were told too. The first to book gets it.</p>
              {info.askAddress && (
                <TextArea label="Address of the job" hint="Where we should come: street, city, state and ZIP code." rows={2} autoComplete="street-address" value={address} onChange={(e) => setAddress(e.target.value)} />
              )}
              {info.remote && <p>This visit is by phone or video.</p>}
              {info.addressOnFile && <p>We'll come to the main address we have for you.</p>}
              <CancelPolicy lines={info.cancelPolicy} heading="h3" />
              <label className="choice">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>I agree to the cancellation policy.</span>
              </label>
              {info.shareNeeded && (
                <label className="choice">
                  <input type="checkbox" checked={shareOk} onChange={(e) => setShareOk(e.target.checked)} />
                  <span>
                    {info.staffName} may see my client record.
                    <span className="hint">{info.staffName} can't see it yet, and needs to for this appointment.</span>
                  </span>
                </label>
              )}
              <button className="btn btn-block" type="button" onClick={book} disabled={busy || !agreed || (info.shareNeeded && !shareOk)}>
                {busy ? "Booking…" : `Book ${formatMinute(info.startMinute)}`}
              </button>
            </>
          ) : (
            !error && <Alert kind="info">Sorry, someone else booked this time first. You're still on the waitlist, and we'll email you if another time opens up.</Alert>
          )}
          <button className="btn btn-secondary" type="button" onClick={leave} disabled={busy}>
            Leave the waitlist
          </button>
        </section>
      )}
      <PoweredBy />
    </main>
  );
}
