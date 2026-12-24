import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { addressLine, addressProblem, formatCents, formatMinute, reachBy } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { CancelPolicy } from "../components/CancelPolicy";
import { BackToPortal, ClientDetailsFields, useClientDetails } from "../components/ClientDetails";
import { Field } from "../components/Field";
import { TextArea } from "../components/TextArea";
import { PoweredBy } from "../components/SasLogo";
import { WaitlistJoin } from "../components/WaitlistJoin";
import { api, ApiError, type BrandPalette } from "../lib/api";
import { addDays, longDate } from "../lib/dates";
import { BookedScreen } from "../components/BookedScreen";
import { useStripeCard } from "../lib/use-stripe-card";

interface PageInfo {
  name: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  phoneVia?: string;
  today: string;
  daysAhead: number;
  services: Array<{ id: string; name: string; durationMinutes: number; priceCents: number; depositCents?: number; /** Where it happens; null where the business doesn't use job addresses. */ place?: "client" | "business" | "remote" | null; /** Who offers it. */ staffIds?: string[] }>;
  /** Stripe's public key for the card form, when a service takes a deposit. */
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
  /** Clients can agree now, but texts aren't being sent yet. */
  textsSoon?: boolean;
  /** "Join the waitlist" when no time fits. */
  waitlist?: boolean;
  /** Lessons: a parent can book for their child. */
  students?: boolean;
  /** The business comes to the client: the address of the job is asked. */
  askAddress?: boolean;
  /** The business page's address, for Directions. */
  address?: string | null;
}

/** Open times under Morning (before 12), Afternoon (12 to 5) and Evening (5 on) (owner, 2026-12-14). */
export function timeGroups(times: number[]): Array<{ label: string; times: number[] }> {
  return [
    { label: "Morning", times: times.filter((t) => t < 720) },
    { label: "Afternoon", times: times.filter((t) => t >= 720 && t < 1020) },
    { label: "Evening", times: times.filter((t) => t >= 1020) },
  ].filter((g) => g.times.length > 0);
}

/** What "You're booked" shows beyond the time (owner, 2026-12-20). */
interface BookedExtras {
  staffName?: string | null;
  /** Only for a client the booking just added, when they still need forms. */
  formsLink?: string | null;
  calendar?: { uid: string; timezone: string; durationMinutes: number };
  jobAddress?: string | null;
  remote?: boolean;
}

/** `share_needed`: only for a client signed in to the portal, before anything is booked or charged. */
type BookAnswer =
  | ({ status?: "booked"; date: string; startMinute: number; emailed: boolean; changeByLink?: boolean; depositCents?: number } & BookedExtras)
  | { status: "not_booked" }
  | { status: "share_needed"; staffId: string; staffName: string }
  | { status: "action"; depositId: string; clientSecret: string }
  | { status: "failed"; message: string };

const booked = (r: Extract<BookAnswer, { date: string }>) => ({
  date: r.date, minute: r.startMinute, emailed: r.emailed, changeByLink: r.changeByLink === true, depositCents: r.depositCents ?? 0,
  staffName: r.staffName ?? null, formsLink: r.formsLink ?? null, calendar: r.calendar, jobAddress: r.jobAddress ?? null, remote: r.remote === true,
});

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
  const details = useClientDetails(slug!);
  /** A signed-in client's OK for a provider who can't see their record yet. */
  const [share, setShare] = useState<{ staffId: string; staffName: string; ok: boolean } | null>(null);
  /** Where the job is: one of the signed-in client's own, or typed. */
  const [place, setPlace] = useState("new");
  const [address, setAddress] = useState("");
  const saved = details.client?.addresses ?? [];
  useEffect(() => setPlace(details.client?.addresses?.[0]?.id ?? "new"), [details.client?.id]);
  const [website, setWebsite] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [textOk, setTextOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  /** The person chosen ("" is Anyone). */
  const [staffId, setStaffId] = useState("");
  /** Soonest openings for the service (and person); null while loading. */
  const [soonest, setSoonest] = useState<Array<{ date: string; startMinute: number }> | null>(null);
  /** A soonest opening tapped: picked once that day's times have loaded. */
  const [pending, setPending] = useState<number | null>(null);
  const [done, setDone] = useState<({ date: string; minute: number; emailed: boolean; changeByLink: boolean; depositCents: number } & BookedExtras) | null>(null);
  /** The child, when a parent books a lesson for them. */
  const [studentName, setStudentName] = useState("");
  /** Not booked online (an unpaid charge): the page says so, and why goes by email to the address on file. */
  const [notBooked, setNotBooked] = useState(false);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "center" });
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

  // A different day, time, person or client may not need the client's OK.
  useEffect(() => setShare(null), [serviceId, date, minute, staffId, details.client?.id]);
  const sharing = share !== null;

  const who = staffId ? `&staffId=${staffId}` : "";

  useEffect(() => {
    if (!serviceId || !date) return;
    setTimes(null);
    setMinute(null);
    api<{ times: number[] }>(`/api/book/${slug}/slots?serviceId=${serviceId}&date=${date}${who}`)
      .then((r) => {
        setTimes(r.times);
        if (pending !== null && r.times.includes(pending)) setMinute(pending);
        setPending(null);
      })
      .catch(() => {
        setTimes([]);
        setPending(null);
      });
    // `pending` is read once, when the day changes with it.
  }, [slug, serviceId, date, who]);

  useEffect(() => {
    if (!serviceId) return;
    setSoonest(null);
    api<{ openings: Array<{ date: string; startMinute: number }> }>(`/api/book/${slug}/soonest?serviceId=${serviceId}${who}`)
      .then((r) => setSoonest(r.openings))
      .catch(() => setSoonest([]));
  }, [slug, serviceId, who]);

  /** Tap a soonest opening: go to that day and pick the time. */
  function pickSoonest(o: { date: string; startMinute: number }) {
    if (o.date === date) {
      if (times?.includes(o.startMinute)) setMinute(o.startMinute);
      return;
    }
    setPending(o.startMinute);
    setDate(o.date);
  }

  useEffect(() => {
    if (done || notBooked) doneRef.current?.focus();
  }, [done, notBooked]);

  const deposit = info?.services.find((s) => s.id === serviceId)?.depositCents ?? 0;
  // Only a service at the client's address asks where.
  const asksAddress = !!info?.askAddress && (info.services.find((s) => s.id === serviceId)?.place ?? "client") === "client";
  // The card form shows with "Your details", once a time is picked.
  const card = useStripeCard(deposit > 0 && minute !== null ? info?.publishableKey : null, deposit > 0 ? deposit : null, false);

  // Coming back from a bank's check that opened another page: finish the booking.
  const returning = search.get("deposit");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    api<BookAnswer>(`/api/book/${slug}/deposit/finish`, { body: { depositId: returning } })
      .then((r) =>
        r.status === "failed"
          ? setError(r.message)
          : r.status === "action"
            ? setError("Your bank hasn't confirmed the card yet. Please check your email in a few minutes.")
            : r.status === "not_booked"
              ? setNotBooked(true)
              : r.status === "share_needed"
                ? undefined
                : setDone(booked(r)),
      )
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the booking."));
  }, [slug, returning]);

  // Only when the page itself didn't load. A problem while booking shows in the form, with everything still filled in.
  if (error && !info) {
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
  // "Who would you like?" only when more than one person offers the service.
  const people = info.staff.filter((p) => service?.staffIds?.includes(p.id));
  const choosing = people.length > 1;
  const chosenName = people.find((p) => p.id === staffId)?.name;
  // Steps are numbered in order; the person step only shows when there's a choice.
  const step = (n: number) => (choosing || n < 2 ? n : n - 1);

  async function book(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (minute === null) return;
    if (asksAddress && place === "new" && addressProblem(address)) return setError(addressProblem(address));
    setBusy(true);
    try {
      const confirmationTokenId = deposit > 0 ? await card.token() : undefined;
      let r = await details.send<BookAnswer>("book", {
        serviceId, date, startMinute: minute, website, ad, agreePolicy: agreed,
        ...(staffId ? { staffId } : {}),
        ...(share?.ok ? { shareWith: share.staffId } : {}),
        ...(info?.students && !details.client?.student && studentName.trim() ? { studentName: studentName.trim() } : {}),
        ...(asksAddress ? (place === "new" ? { address: address.trim() } : { addressId: place }) : {}),
        ...(info?.textReminders && textOk ? { textOk: true } : {}),
        ...(confirmationTokenId ? { confirmationTokenId } : {}),
      });
      if (r.status === "action") {
        try {
          await card.confirm(r.clientSecret);
        } catch (e) {
          return setError(e instanceof Error ? e.message : "Your bank didn't confirm it. Your card wasn't charged.");
        }
        r = await api<BookAnswer>(`/api/book/${slug}/deposit/finish`, { body: { depositId: r.depositId } });
      }
      if (r.status === "failed") return setError(r.message);
      if (r.status === "action") return setError("Your bank hasn't confirmed the card yet. Please check your email in a few minutes.");
      if (r.status === "not_booked") return setNotBooked(true);
      if (r.status === "share_needed") return setShare({ staffId: r.staffId, staffName: r.staffName, ok: false });
      setShare(null);
      setDone(booked(r));
    } catch (err) {
      if (err instanceof ApiError && err.code === "slot_taken") {
        setMinute(null);
        const r = await api<{ times: number[] }>(`/api/book/${slug}/slots?serviceId=${serviceId}&date=${date}${who}`).catch(() => ({ times: [] }));
        setTimes(r.times);
      }
      setError(err instanceof ApiError ? err.message : "The booking did not go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // By the Book button, or at the top when the time has to be chosen again.
  const problem = error && (
    <div ref={errorRef}>
      <Alert kind="error">{error}</Alert>
    </div>
  );

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>Book with {info.name}</h1>
      </header>

      {waiting && service ? (
        <WaitlistJoin
          details={details}
          business={info.name}
          serviceId={service.id}
          serviceName={service.name}
          staff={info.staff}
          today={info.today}
          daysAhead={info.daysAhead}
          date={date || info.today}
          onClose={() => setWaiting(false)}
        />
      ) : notBooked ? (
        <section className="card stack" aria-labelledby="done-title">
          <h2 id="done-title" ref={doneRef} tabIndex={-1}>
            We couldn't book this online
          </h2>
          <p>Nothing was booked. If we have your email on file, we've sent the details there.</p>
          <p>{info.phone ? `Please ${reachBy(info.phoneVia, info.phone)} to book.` : `Please contact ${info.name} to book.`}</p>
        </section>
      ) : done ? (
        <BookedScreen
          info={info}
          done={done}
          email={details.email}
          serviceName={service?.name ?? null}
          staffName={done.staffName ?? chosenName ?? null}
          headingRef={doneRef}
          onAnother={() => {
            setDone(null);
            setMinute(null);
            setAgreed(false);
            window.scrollTo(0, 0);
          }}
        />
      ) : (
        <form className="stack" onSubmit={book} noValidate>
          {minute === null && problem}
          <fieldset className="card stack">
            <legend className="legend">1. What would you like to book?</legend>
            {info.services.length === 0 ? (
              <p>Online booking is not available right now{info.phone ? `. Please ${reachBy(info.phoneVia, info.phone)}.` : "."}</p>
            ) : (
              <div className="choice-list">
                {info.services.map((s) => (
                  <label key={s.id} className="choice">
                    <input
                      type="radio"
                      name="service"
                      checked={serviceId === s.id}
                      onChange={() => {
                        setServiceId(s.id);
                        if (staffId && !s.staffIds?.includes(staffId)) setStaffId("");
                      }}
                    />
                    <span>
                      <strong>{s.name}</strong>
                      <span className="hint">
                        {s.durationMinutes} minutes{s.priceCents ? ` · ${formatCents(s.priceCents)}` : ""}
                        {s.depositCents ? ` · ${formatCents(s.depositCents)} deposit to book` : ""}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>

          {serviceId && choosing && (
            <fieldset className="card stack">
              <legend className="legend">2. Who would you like?</legend>
              <div className="choice-list">
                {[{ id: "", name: "Anyone" }, ...people].map((p) => (
                  <label key={p.id || "anyone"} className="choice">
                    <input type="radio" name="person" checked={staffId === p.id} onChange={() => setStaffId(p.id)} />
                    <span>
                      {p.id ? p.name : <strong>Anyone</strong>}
                      {!p.id && <span className="hint">The soonest time with whoever is free.</span>}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {serviceId && (
            <fieldset className="card stack">
              <legend className="legend">{step(3)}. Soonest openings{chosenName ? ` with ${chosenName}` : ""}</legend>
              {soonest === null ? (
                <p role="status">Finding the soonest times…</p>
              ) : soonest.length === 0 ? (
                <p role="status">No openings in the next {info.daysAhead} days{info.waitlist ? ". You can join the waitlist below" : info.phone ? `. Please ${reachBy(info.phoneVia, info.phone)}` : ""}.</p>
              ) : (
                <>
                  <div className="choice-list">
                    {soonest.map((o) => (
                      <label key={`${o.date}-${o.startMinute}`} className="choice">
                        <input type="radio" name="soonest" checked={date === o.date && (minute === o.startMinute || pending === o.startMinute)} onChange={() => pickSoonest(o)} />
                        <span>
                          {o.date === info.today ? "Today" : shortDay(o.date)} at {formatMinute(o.startMinute)}
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className="hint" style={{ margin: 0 }}>
                    Or choose a day and time below.
                  </p>
                </>
              )}
            </fieldset>
          )}

          {serviceId && (
            <fieldset className="card stack">
              <legend className="legend">{step(4)}. Choose a day</legend>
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
              <legend className="legend">{step(5)}. Choose a time on {longDate(date)}</legend>
              {times === null ? (
                <p role="status">Finding open times…</p>
              ) : times.length === 0 ? (
                <p role="status">No open times this day. Please try another day{info.waitlist ? ", or join the waitlist" : ""}.</p>
              ) : (
                timeGroups(times).map((g) => (
                  <div key={g.label} className="stack" style={{ gap: "0.5rem" }} role="group" aria-labelledby={`times-${g.label}`}>
                    <h3 id={`times-${g.label}`} className="legend" style={{ margin: 0 }}>
                      {g.label}
                    </h3>
                    <div className="time-grid">
                      {g.times.map((t) => (
                        <label key={t} className="choice compact">
                          <input type="radio" name="time" checked={minute === t} onChange={() => setMinute(t)} />
                          <span>{formatMinute(t)}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))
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
              <legend className="legend">{step(6)}. Your details</legend>
              <ClientDetailsFields details={details} who="Who is this appointment for?" emailHint="Your confirmation is sent here." />
              {info.students && !details.client?.student && (
                <Field label="Student's name (optional)" hint="If the lesson is for your child. Leave it empty if it's for you." maxLength={120} value={studentName} onChange={(e) => setStudentName(e.target.value)} />
              )}
              {service?.place === "remote" && <p>This visit is by phone or video.</p>}
              {service?.place === "business" && <p style={{ overflowWrap: "anywhere" }}>This visit is at {info.address ? addressLine(info.address) : info.name}.</p>}
              {asksAddress && (
                <>
                  {saved.length > 0 && (
                    <div role="radiogroup" aria-labelledby="place-title" className="stack" style={{ gap: "0.5rem" }}>
                      <strong id="place-title">Where should we come?</strong>
                      <div className="choice-list">
                        {[...saved, { id: "new", label: "A new address", address: "" }].map((a) => (
                          <label key={a.id} className="choice">
                            <input type="radio" name="place" checked={place === a.id} onChange={() => setPlace(a.id)} />
                            <span style={{ overflowWrap: "anywhere" }}>
                              {a.label}
                              {a.address && <span className="hint">{a.address}</span>}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  {place === "new" && (
                    <TextArea label="Address of the job" hint="Where we should come: street, city, state and ZIP code." rows={2} autoComplete="street-address" required value={address} onChange={(e) => setAddress(e.target.value)} />
                  )}
                </>
              )}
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
                      From {info.name}, about one text per appointment. Message and data rates may apply. Reply STOP to stop, HELP for help{info.phone ? `, or ${reachBy(info.phoneVia, info.phone)}` : ""}. Optional: you can book without it.{" "}
                      {info.textsSoon && "Texts are starting soon: until then, none are sent. "}
                      <a href={`/sms-terms/${slug}`} target="_blank" rel="noopener">Texting terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a> (open in a new tab).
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
                    Paid by card now and taken off the price at your visit. If you cancel in time under the policy above, it goes back to your card; a late cancellation or a missed
                    appointment keeps it. No card fee is added to the deposit.
                  </p>
                  {card.error && <Alert kind="error">{card.error}</Alert>}
                  <div ref={card.ref} />
                </div>
              )}
              <label className="choice">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>I agree to the cancellation policy.</span>
              </label>
              {problem}
              {sharing && (
                <div className="stack" style={{ gap: "0.5rem" }}>
                  <Alert kind="info">
                    Not booked yet. {share!.staffName} can't see your client record. To book with {share!.staffName}, tick the box below, or choose someone else or another time.
                  </Alert>
                  <label className="choice">
                    <input type="checkbox" checked={share!.ok} onChange={(e) => setShare({ ...share!, ok: e.target.checked })} />
                    <span>{share!.staffName} may see my client record.</span>
                  </label>
                </div>
              )}
              <button className="btn btn-block" type="submit" disabled={busy || !details.ready || !agreed || (sharing && !share!.ok) || (deposit > 0 && !card.ready)}>
                {busy ? "Booking…" : deposit > 0 ? `Pay ${formatCents(deposit)} deposit and book` : `Book ${service?.name ?? ""} on ${shortDay(date)} at ${formatMinute(minute)}`}
              </button>
            </fieldset>
          )}
        </form>
      )}
      <BackToPortal slug={slug!} details={details} />
      {details.clients.length === 0 && info.portalPath && (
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
