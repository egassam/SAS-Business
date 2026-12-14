import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, formatMinute, reachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { CancelPolicy } from "../components/CancelPolicy";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { SurchargeReview, type SurchargeQuote } from "../components/SurchargeReview";
import { TimeGroups } from "../components/TimeGroups";
import { WaitlistJoin } from "../components/WaitlistJoin";
import { api, ApiError, type BrandPalette } from "../lib/api";
import { addDays, longDate } from "../lib/dates";
import { useStripeCard } from "../lib/use-stripe-card";

interface PageInfo {
  name: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  today: string;
  daysAhead: number;
  /** depositCents: paid by card when booking (0 = none). */
  services: Array<{ id: string; name: string; durationMinutes: number; priceCents: number; depositCents?: number }>;
  /** Stripe's publishable key, when a service takes a deposit. */
  publishableKey?: string | null;
  staff: Array<{ id: string; name: string }>;
  portalPath?: string | null;
  giftPath?: string | null;
  joinPath?: string | null;
  cancelPolicy?: string[];
  /** The credit card surcharge notice, or null when there is none. */
  surchargeNotice?: string | null;
  /** The business sends reminder texts to clients who tick the box. */
  textReminders?: boolean;
  /** "Join the waitlist" when no time fits. */
  waitlist?: boolean;
}

type BookAnswer =
  | { status?: "booked"; date: string; startMinute: number; emailed: boolean; changeByLink?: boolean; depositCents?: number }
  | { status: "action"; depositId: string; clientSecret: string }
  | { status: "failed"; message: string };

const shortDay = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** The public booking page clients use. No sign-in. */
export function BookingPage() {
  const { slug } = useParams();
  // The code of the ad whose link brought them here, so the business can see which ads bring bookings. Only that code is sent.
  const [search] = useSearchParams();
  const ad = /^[a-z0-9-]{1,40}$/.test(search.get("ad") ?? "") ? search.get("ad")! : undefined;
  const [info, setInfo] = useState<PageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [date, setDate] = useState("");
  const [times, setTimes] = useState<number[] | null>(null);
  const [minute, setMinute] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [website, setWebsite] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [textOk, setTextOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [done, setDone] = useState<{ date: string; minute: number; emailed: boolean; changeByLink: boolean; depositCents?: number } | null>(null);
  const [quote, setQuote] = useState<(SurchargeQuote & { tokenId: string }) | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const chosen = info?.services.find((s) => s.id === serviceId);
  // A deposit is paid by card when booking (owner, 2026-12-14); the card form shows with the details.
  const deposit = chosen?.depositCents ?? 0;
  const card = useStripeCard(deposit > 0 && minute !== null ? info?.publishableKey : null, deposit > 0 ? deposit : null, false);

  // Coming back from a bank's check that opened another page: finish the booking.
  const returning = search.get("deposit");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    api<BookAnswer>(`/api/book/${slug}/finish`, { body: { depositId: returning } })
      .then((r) => (r.status === "failed" ? setError(r.message) : r.status === "action" ? setError("Your bank hasn't confirmed the payment yet. Please check your email in a few minutes.") : setDone({ date: r.date, minute: r.startMinute, emailed: r.emailed, changeByLink: r.changeByLink === true, depositCents: r.depositCents })))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the booking."));
  }, [slug, returning]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    document.title = "Book an appointment";
    api<PageInfo>(`/api/book/${slug}`)
      .then((r) => {
        setInfo(r);
        setDate(addDays(r.today, 1));
        if (r.services.length === 1) setServiceId(r.services[0]!.id);
        document.title = `Book with ${r.name}`;
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "This booking page is not available."));
  }, [slug]);

  useEffect(() => {
    if (!serviceId || !date) return;
    setTimes(null);
    setMinute(null);
    api<{ times: number[] }>(`/api/book/${slug}/slots?serviceId=${serviceId}&date=${date}`)
      .then((r) => setTimes(r.times))
      .catch(() => setTimes([]));
  }, [slug, serviceId, date]);

  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  if (error) {
    return (
      <main className="booking" id="main">
        <Alert kind="error">{error}</Alert>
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

  const days = Array.from({ length: Math.min(14, info.daysAhead + 1) }, (_, i) => addDays(info.today, i));
  const service = info.services.find((s) => s.id === serviceId);

  /** Sends the booking (with the deposit's card, if any) and follows the answer: booked, the bank's check, or refused. */
  async function send(tokenId?: string) {
    let r = await api<BookAnswer>(`/api/book/${slug}`, {
      body: { serviceId, date, startMinute: minute, name, email, phone, website, ad, agreePolicy: agreed, ...(info?.textReminders && textOk ? { textOk: true } : {}), ...(tokenId ? { confirmationTokenId: tokenId } : {}) },
    });
    if (r.status === "action") {
      try {
        await card.confirm(r.clientSecret);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Your bank didn't confirm it. Your card wasn't charged.");
        return;
      }
      r = await api<BookAnswer>(`/api/book/${slug}/finish`, { body: { depositId: r.depositId } });
    }
    if (r.status === "failed") return setError(r.message);
    if (r.status === "action") return setError("Your bank hasn't confirmed the payment yet. Please check your email in a few minutes.");
    setQuote(null);
    setDone({ date: r.date, minute: r.startMinute, emailed: r.emailed, changeByLink: r.changeByLink === true, depositCents: r.depositCents });
  }

  async function payWithFee() {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      await send(quote.tokenId);
    } catch (err) {
      setQuote(null);
      setError(err instanceof ApiError ? err.message : "The booking did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function book(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (minute === null) return;
    setBusy(true);
    try {
      if (deposit > 0) {
        const tokenId = await card.token();
        const q = await api<SurchargeQuote>(`/api/book/${slug}/deposit-quote`, { body: { serviceId, confirmationTokenId: tokenId } });
        // With a credit card surcharge, the client sees the total before paying.
        if (q.feeCents > 0) {
          setQuote({ ...q, tokenId });
          return;
        }
        await send(tokenId);
      } else await send();
    } catch (err) {
      if (err instanceof ApiError && err.code === "slot_taken") {
        setMinute(null);
        const r = await api<{ times: number[] }>(`/api/book/${slug}/slots?serviceId=${serviceId}&date=${date}`).catch(() => ({ times: [] }));
        setTimes(r.times);
      }
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "The booking did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>Book with {info.name}</h1>
      </header>

      {waiting && service ? (
        <WaitlistJoin
          slug={slug!}
          business={info.name}
          serviceId={service.id}
          serviceName={service.name}
          staff={info.staff}
          today={info.today}
          daysAhead={info.daysAhead}
          date={date || info.today}
          onClose={() => setWaiting(false)}
        />
      ) : quote && service && minute !== null ? (
        <>
          <div ref={errorRef} tabIndex={-1}>
            {error && <Alert kind="error">{error}</Alert>}
          </div>
          <SurchargeReview itemLabel={`Deposit for ${service.name}`} quote={quote} busy={busy} onPay={payWithFee} onBack={() => setQuote(null)} />
        </>
      ) : done ? (
        <section className="card stack" aria-labelledby="done-title">
          <h2 id="done-title" ref={doneRef} tabIndex={-1}>
            {done.emailed ? "Thanks! Check your email to confirm." : "Thanks!"}
          </h2>
          {/* The same screen for every booking (owner, 2026-12-10): it never shows whether the person is a client. */}
          <p>
            You asked for <strong>{service?.name}</strong> on <strong>{longDate(done.date)}</strong> at <strong>{formatMinute(done.minute)}</strong>.
          </p>
          {!!done.depositCents && <p>Your deposit of {formatCents(done.depositCents)} is paid. It comes off the price at your visit.</p>}
          <p>{done.emailed ? `We sent an email to ${email}.` : "Please keep a note of this time."}</p>
          {done.changeByLink ? (
            <p>To change or cancel, use the link in that email, up to 24 hours before your appointment{info.phone ? `. After that, ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
          ) : (
            info.phone && <p>To change or cancel, {reachBy(info.phoneVia, info.phone)}.</p>
          )}
        </section>
      ) : (
        <form className="stack" onSubmit={book} noValidate>
          <div ref={errorRef} tabIndex={-1}>
            {error && <Alert kind="error">{error}</Alert>}
          </div>
          <fieldset className="card stack">
            <legend className="legend">1. What would you like to book?</legend>
            {info.services.length === 0 ? (
              <p>Online booking is not available right now{info.phone ? `. Please ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
            ) : (
              <div className="choice-list">
                {info.services.map((s) => (
                  <label key={s.id} className="choice">
                    <input type="radio" name="service" checked={serviceId === s.id} onChange={() => setServiceId(s.id)} />
                    <span>
                      <strong>{s.name}</strong>
                      <span className="hint">
                        {s.durationMinutes} minutes{s.priceCents ? ` · ${formatCents(s.priceCents)}` : ""}
                        {s.depositCents ? ` · ${formatCents(s.depositCents)} deposit when you book` : ""}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          {serviceId && (
            <fieldset className="card stack">
              <legend className="legend">2. Choose a day</legend>
              <div className="day-grid">
                {days.map((d) => (
                  <label key={d} className="choice compact">
                    <input type="radio" name="day" checked={date === d} onChange={() => setDate(d)} />
                    <span>{d === info.today ? "Today" : shortDay(d)}</span>
                  </label>
                ))}
              </div>
              <Field label="Or pick another date" type="date" min={info.today} max={addDays(info.today, info.daysAhead)} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </fieldset>
          )}

          {serviceId && date && (
            <fieldset className="card stack">
              <legend className="legend">3. Choose a time on {longDate(date)}</legend>
              {times === null ? (
                <p role="status">Finding open times…</p>
              ) : times.length === 0 ? (
                <p role="status">No open times this day. Please try another day{info.waitlist ? ", or join the waitlist" : ""}.</p>
              ) : (
                <TimeGroups times={times} value={minute} onChange={setMinute} />
              )}
              {info.waitlist && times !== null && (
                <p className="hint" style={{ margin: 0 }}>
                  {times.length ? "None of these work? " : ""}
                  <button type="button" className="btn btn-secondary" onClick={() => setWaiting(true)}>
                    Join the waitlist
                  </button>
                </p>
              )}
            </fieldset>
          )}

          {minute !== null && (
            <fieldset className="card stack">
              <legend className="legend">4. Your details</legend>
              <Field label="Your name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
              <Field label="Email" type="email" autoComplete="email" hint="Your confirmation is sent here." value={email} onChange={(e) => setEmail(e.target.value)} />
              <Field label="Phone" type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
              {/* Hidden from people; spam robots fill it in. */}
              <div className="visually-hidden" aria-hidden="true">
                <label>
                  Website
                  <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
                </label>
              </div>
              {info.textReminders && (
                <label className="choice">
                  <input type="checkbox" checked={textOk} onChange={(e) => setTextOk(e.target.checked)} aria-describedby="text-ok-terms" />
                  <span>
                    Text me appointment reminders at this number
                    <span className="hint" id="text-ok-terms">
                      From {info.name}, about one text per appointment. Message and data rates may apply. Reply STOP to stop, HELP for help. Optional: you can book without it.{" "}
                      <a href="/sms-terms" target="_blank" rel="noopener">Texting terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a> (open in a new tab).
                    </span>
                  </span>
                </label>
              )}
              <p className="hint">Please do not include health details here. You can share those at your appointment.</p>
              <CancelPolicy lines={info.cancelPolicy} heading="h3" />
              {info.surchargeNotice && (
                <p className="hint" style={{ margin: 0 }}>
                  <strong>Paying by card:</strong> {info.surchargeNotice}
                </p>
              )}
              {deposit > 0 && (
                <div className="stack" style={{ gap: "0.5rem" }}>
                  <h3>Deposit: {formatCents(deposit)}</h3>
                  <p className="hint" style={{ margin: 0 }}>
                    Paid now by card. It comes off the price at your visit, is refunded if you cancel in time, and is kept for a late cancellation or a no-show.
                  </p>
                  {card.error && <Alert kind="error">{card.error}</Alert>}
                  <div ref={card.ref} />
                </div>
              )}
              <label className="choice">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>I agree to the cancellation policy.</span>
              </label>
              <button className="btn btn-block" type="submit" disabled={busy || !name || !email || !phone || !agreed || (deposit > 0 && !card.ready)}>
                {busy ? "Booking…" : deposit > 0 ? `Pay ${formatCents(deposit)} deposit and book` : `Book ${service?.name ?? ""} at ${formatMinute(minute)}`}
              </button>
            </fieldset>
          )}
        </form>
      )}
      {info.portalPath && (
        <p className="hint">
          Already a client? <a href={info.portalPath}>Sign in</a> to see or change your appointments.
        </p>
      )}
      {info.giftPath && (
        <p className="hint">
          Looking for a gift? <a href={info.giftPath}>Buy a gift certificate</a>.
        </p>
      )}
      {info.joinPath && (
        <p className="hint">
          Come often? <a href={info.joinPath}>Become a member</a>.
        </p>
      )}
      <PoweredBy />
    </main>
  );
}
