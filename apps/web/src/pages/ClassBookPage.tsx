import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, formatMinute } from "@sas/core";
import { AddToCalendar } from "../components/AddToCalendar";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { BackToPortal, OwnDetails, useClientDetails } from "../components/ClientDetails";
import { Field } from "../components/Field";
import { OpenMembership } from "../components/PortalMembership";
import { PoweredBy } from "../components/SasLogo";
import { SurchargeReview } from "../components/SurchargeReview";
import { ApiError } from "../lib/api";
import { classEvent, publicClasses, publicPacks, type DropinDone, type PackDone, type PackOffer, type PublicClasses } from "../lib/classes";
import { longDate } from "../lib/dates";
import { useStripeCard } from "../lib/use-stripe-card";

type Session = PublicClasses["sessions"][number];

/**
 * The public class page (owner, 2026-12-11): drop-ins see the schedule and book, paying the drop-in price by
 * card (the business's Stripe) or at the desk. A full class takes a waitlist. Members are pointed to their
 * own membership page. No sign-in; a client signed in to the portal has their details filled in (owner, 2026-12-23).
 */
export function ClassBookPage() {
  const { slug = "" } = useParams();
  const [search] = useSearchParams();
  const [page, setPage] = useState<PublicClasses | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pick, setPick] = useState<Session | null>(null);
  const details = useClientDetails(slug);
  const { name, email, phone, setName, setEmail, setPhone } = details;
  const mine = details.clients.find((c) => c.membershipId)?.membershipId;
  /** On a membership someone else pays for. */
  const covered = !mine && details.clients.some((c) => c.member);
  const [waitlist, setWaitlist] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState<{ tokenId: string; amountCents: number; feeCents: number; totalCents: number; feeLabel: string } | null>(null);
  const [done, setDone] = useState<Extract<DropinDone, { status: "booked" | "waitlist" }> | null>(null);
  // A class pack (owner, 2026-12-17): bought by card; the private link to book from it is shown and emailed.
  const [packPick, setPackPick] = useState<PackOffer | null>(null);
  const [packDone, setPackDone] = useState<{ link: string | null } | null>(null);
  const formRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const byCard = !!page?.cardPayments && !!pick && pick.priceCents > 0 && pick.spotsLeft > 0;
  const cardCents = packPick ? packPick.priceCents : byCard ? pick!.priceCents : null;
  const card = useStripeCard(cardCents ? page?.publishableKey : null, cardCents, false);

  useEffect(() => {
    document.title = "Classes";
    publicClasses
      .view(slug)
      .then((r) => {
        setPage(r);
        document.title = `Classes at ${r.name}`;
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "This class page isn't available."));
  }, [slug]);

  // Coming back from a bank's check that opened another page: finish the booking.
  const returning = search.get("booking");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    publicClasses
      .finish(slug, returning)
      .then((r) => (r.status === "booked" || r.status === "waitlist" ? setDone(r) : setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Please check your email in a few minutes.")))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the payment."));
  }, [slug, returning]);

  // Coming back from a bank's check for a class pack.
  const returningPack = search.get("pack");
  useEffect(() => {
    if (!returningPack || !/^[0-9a-f-]{36}$/.test(returningPack)) return;
    publicPacks
      .finish(slug, returningPack)
      .then((r) => (r.status === "active" ? setPackDone({ link: r.link }) : setError(r.status === "failed" ? r.message : "The payment isn't finished yet. Please check your email in a few minutes.")))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish the payment."));
  }, [slug, returningPack]);

  useEffect(() => {
    if (pick || packPick) formRef.current?.focus();
  }, [pick, packPick]);
  useEffect(() => {
    if (done || packDone) doneRef.current?.focus();
  }, [done, packDone]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  if (loadError) {
    return (
      <main className="booking stack" id="main">
        <h1>Classes</h1>
        <Alert kind="error">{loadError}</Alert>
      </main>
    );
  }
  if (!page) {
    return (
      <main className="booking stack" id="main">
        <p role="status">Loading…</p>
      </main>
    );
  }

  const days = [...new Set(page.sessions.map((s) => s.date))];

  async function finish(r: DropinDone) {
    if (r.status === "action") {
      try {
        await card.confirm(r.clientSecret);
        return finish(await publicClasses.finish(slug, r.bookingId));
      } catch (e) {
        return setError(e instanceof Error ? e.message : "Your bank didn't confirm it. Your card wasn't charged.");
      }
    }
    if (r.status === "failed") return setError(r.message);
    setDone(r);
  }

  const missing = (what: string) => {
    if (details.clients.length) return details.client ? null : "Choose who it's for.";
    if (name.trim().length < 2) return "Enter your name.";
    return /^\S+@\S+\.\S+$/.test(email.trim()) ? null : `Enter your email, so we can send ${what}.`;
  };
  /** Signed out for being idle: back to the form, to check the details. */
  function failed(err: unknown, words: string) {
    if (err instanceof ApiError && err.status === 401) setQuote(null);
    setError(err instanceof Error ? err.message : words);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!pick) return;
    setError(null);
    const problem = missing("your booking");
    if (problem) return setError(problem);
    setBusy(true);
    try {
      if (byCard) {
        const tokenId = await card.token();
        const q = await publicClasses.quote(slug, pick.classId, tokenId);
        if (q.feeCents > 0) {
          setQuote({ tokenId, ...q });
          return;
        }
        await finish(await details.send<DropinDone>("class", { classId: pick.classId, date: pick.date, confirmationTokenId: tokenId }));
      } else {
        await finish(await details.send<DropinDone>("class", { classId: pick.classId, date: pick.date, waitlist }));
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "full") {
        setWaitlist(true);
        setError("This class just filled up. You can join the waitlist instead.");
      } else setError(err instanceof Error ? err.message : "Couldn't book it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function finishPack(r: PackDone) {
    if (r.status === "action") {
      try {
        await card.confirm(r.clientSecret);
        return finishPack(await publicPacks.finish(slug, r.packId));
      } catch (e) {
        return setError(e instanceof Error ? e.message : "Your bank didn't confirm it. Your card wasn't charged.");
      }
    }
    if (r.status === "failed") return setError(r.message);
    setPackDone({ link: r.link });
  }

  async function submitPack(e: FormEvent) {
    e.preventDefault();
    if (!packPick) return;
    setError(null);
    const problem = missing("your pack's link");
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const tokenId = await card.token();
      const q = await publicPacks.quote(slug, packPick.id, tokenId);
      if (q.feeCents > 0) {
        setQuote({ tokenId, ...q });
        return;
      }
      await finishPack(await details.send<PackDone>("pack", { typeId: packPick.id, confirmationTokenId: tokenId }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't buy the pack. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function payWithFee() {
    if (packPick && quote) {
      setBusy(true);
      setError(null);
      try {
        await finishPack(await details.send<PackDone>("pack", { typeId: packPick.id, confirmationTokenId: quote.tokenId }));
        setQuote(null);
      } catch (err) {
        failed(err, "Couldn't buy the pack. Please try again.");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!pick || !quote) return;
    setBusy(true);
    setError(null);
    try {
      await finish(await details.send<DropinDone>("class", { classId: pick.classId, date: pick.date, confirmationTokenId: quote.tokenId }));
      setQuote(null);
    } catch (err) {
      failed(err, "Couldn't book it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={page.palette} />
      <header className="booking-head">
        {page.logoUrl && <img src={page.logoUrl} alt="" className="business-logo" />}
        <h1>Classes at {page.name}</h1>
      </header>
      <div ref={errorRef} tabIndex={-1}>
        {error && <Alert kind="error">{error}</Alert>}
      </div>

      {packDone ? (
        <section className="card stack" aria-labelledby="cb-done">
          <h2 id="cb-done" ref={doneRef} tabIndex={-1}>
            Your class pack is ready
          </h2>
          <p>Thank you! The private link to your pack is on its way to your email. Use it to book classes from your pack. Please keep it to yourself.</p>
          {packDone.link && (
            <p>
              <a href={packDone.link}>Open my class pack and book</a>
            </p>
          )}
        </section>
      ) : packPick ? (
        quote ? (
          <SurchargeReview itemLabel={packPick.name} quote={quote} busy={busy} onPay={payWithFee} onBack={() => setQuote(null)} />
        ) : (
          <form className="card stack" onSubmit={submitPack} noValidate aria-labelledby="cb-form">
            <h2 id="cb-form" ref={formRef} tabIndex={-1}>
              {packPick.name}
            </h2>
            <p className="hint">{packWords(packPick)}</p>
            <OwnDetails slug={slug} details={details} who="Who is this pack for?" emailFor="Your pack's private link is sent to" phoneLabel="Phone (optional)" memberNote={memberNote}>
              <Field label="Your name" autoComplete="name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              <Field label="Email" type="email" autoComplete="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} hint="Your pack's private link is sent here." />
              <Field label="Phone (optional)" type="tel" autoComplete="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
            </OwnDetails>
            <div className="stack" style={{ gap: "0.5rem" }}>
              <h3>Card</h3>
              {page.surchargeNotice && <p className="hint">{page.surchargeNotice}</p>}
              {card.error && <Alert kind="error">{card.error}</Alert>}
              <div ref={card.ref} />
            </div>
            <p className="hint">The pack is for you only. A late cancel or no-show uses a class.</p>
            <div className="row">
              <button type="submit" className="btn" disabled={busy || !card.ready}>
                Pay {formatCents(packPick.priceCents)}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setPackPick(null);
                  setError(null);
                }}
              >
                Back to classes
              </button>
            </div>
          </form>
        )
      ) : done ? (
        <section className="card stack" aria-labelledby="cb-done">
          <h2 id="cb-done" ref={doneRef} tabIndex={-1}>
            {done.status === "waitlist" ? "You're on the waitlist" : "You're booked"}
          </h2>
          <p>
            {done.status === "waitlist"
              ? "If a spot opens up, it's yours: we'll email you."
              : `See you there.${done.payAtDesk ? " Please pay the drop-in price at the front desk when you arrive." : ""} A confirmation is on its way to your email.`}
          </p>
          {done.status === "booked" && pick && page && <AddToCalendar event={classEvent({ ...pick, className: pick.name }, { business: page.name, timezone: page.timezone, address: page.address, phone: page.phone })} />}
          {done.link && (
            <p>
              <a href={done.link}>See or cancel your booking</a>
            </p>
          )}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setDone(null);
              setPick(null);
              setWaitlist(false);
              publicClasses.view(slug).then(setPage).catch(() => {});
            }}
          >
            Book another class
          </button>
        </section>
      ) : pick ? (
        quote ? (
          <SurchargeReview itemLabel={`${pick.name} drop-in`} quote={quote} busy={busy} onPay={payWithFee} onBack={() => setQuote(null)} />
        ) : (
          <form className="card stack" onSubmit={submit} noValidate aria-labelledby="cb-form">
            <h2 id="cb-form" ref={formRef} tabIndex={-1}>
              {pick.name}, {longDate(pick.date)} at {formatMinute(pick.startMinute)}
            </h2>
            <p className="hint">
              {pick.durationMinutes} min{pick.instructor ? ` with ${pick.instructor}` : ""} · {pick.priceCents > 0 ? `Drop-in ${formatCents(pick.priceCents)}` : "Free"}
              {waitlist || pick.spotsLeft === 0 ? " · Waitlist" : ""}
            </p>
            {pick.description && <p>{pick.description}</p>}
            <OwnDetails slug={slug} details={details} who="Who is this class for?" emailFor="Your confirmation is sent to" phoneLabel="Phone (optional)" memberNote={memberNote}>
              <Field label="Your name" autoComplete="name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              <Field label="Email" type="email" autoComplete="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />
              <Field label="Phone (optional)" type="tel" autoComplete="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
            </OwnDetails>
            {byCard && !waitlist && (
              <div className="stack" style={{ gap: "0.5rem" }}>
                <h3>Card</h3>
                {page.surchargeNotice && <p className="hint">{page.surchargeNotice}</p>}
                {card.error && <Alert kind="error">{card.error}</Alert>}
                <div ref={card.ref} />
              </div>
            )}
            {!byCard && pick.priceCents > 0 && pick.spotsLeft > 0 && <p className="hint">Pay at the front desk when you arrive.</p>}
            {(waitlist || pick.spotsLeft === 0) && <p className="hint">Nothing is charged now. If a spot opens, it's yours and you pay at the desk.</p>}
            {page.cancelHours > 0 && <p className="hint">Cancel at least {page.cancelHours} hour{page.cancelHours === 1 ? "" : "s"} before class from the link in your email{byCard ? " for a full refund" : ""}.</p>}
            <div className="row">
              <button type="submit" className="btn" disabled={busy || (byCard && !waitlist && !card.ready)}>
                {waitlist || pick.spotsLeft === 0 ? "Join the waitlist" : byCard ? `Pay ${formatCents(pick.priceCents)} and book` : "Book"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setPick(null);
                  setWaitlist(false);
                  setError(null);
                }}
              >
                Choose another class
              </button>
            </div>
          </form>
        )
      ) : (
        <>
          <p>
            {mine ? (
              "You have a membership here. To use it for classes, book from your membership page."
            ) : covered ? (
              <>
                You're on a membership here. To use it for classes, <a href={`/portal/${slug}`}>book from your client portal</a>.
              </>
            ) : (
              <>
                Members: book from your membership page (the link in your welcome email, or ask the front desk). Not a member yet? <a href={page.joinPath}>See memberships</a>.
              </>
            )}
          </p>
          {mine && <OpenMembership slug={slug} id={mine} />}
          {page.packs.length > 0 && (
            <section className="stack" aria-labelledby="cb-packs">
              <h2 id="cb-packs">Class packs</h2>
              <p className="hint">Buy a set of classes and book them with your pack's private link, with no card each time.</p>
              <ul className="plain-list stack" aria-label="Class packs">
                {page.packs.map((x) => (
                  <li key={x.id} className="card stack" style={{ gap: "0.25rem" }}>
                    <strong>{x.name}</strong>
                    <span className="hint">{packWords(x)}</span>
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          setPackPick(x);
                          setPick(null);
                          setError(null);
                        }}
                      >
                        Buy<span className="visually-hidden"> {x.name}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {days.length === 0 && <p className="muted">No classes coming up.</p>}
          {days.map((d) => (
            <section key={d} className="stack" aria-labelledby={`cb-${d}`}>
              <h2 id={`cb-${d}`}>{longDate(d)}</h2>
              <ul className="plain-list stack" aria-label={`Classes on ${longDate(d)}`}>
                {page.sessions
                  .filter((s) => s.date === d)
                  .map((s) => (
                    <li key={`${s.classId}-${s.date}`} className="card stack" style={{ gap: "0.25rem" }}>
                      <strong>
                        {s.time} {s.name}
                      </strong>
                      <span className="hint">
                        {s.durationMinutes} min{s.instructor ? ` with ${s.instructor}` : ""} · {s.priceCents > 0 ? formatCents(s.priceCents) : "Free"} ·{" "}
                        {s.spotsLeft > 0 ? `${s.spotsLeft} spot${s.spotsLeft === 1 ? "" : "s"} left` : "Full"}
                      </span>
                      <div className="row">
                        <button
                          type="button"
                          className={s.spotsLeft > 0 ? "btn" : "btn btn-secondary"}
                          onClick={() => {
                            setPick(s);
                            setWaitlist(s.spotsLeft === 0);
                            setError(null);
                          }}
                        >
                          {s.spotsLeft > 0 ? "Book" : "Join the waitlist"}
                          <span className="visually-hidden">
                            {" "}
                            {s.name} on {longDate(s.date)} at {s.time}
                          </span>
                        </button>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </>
      )}
      <BackToPortal slug={slug} details={details} />
      <PoweredBy />
    </main>
  );
}

const memberNote = (name: string, pays: boolean) =>
  `${name} has a membership here. To use it for classes, ${pays ? "book from your membership page instead." : "adults book from the front page of the client portal, and the person who pays books for anyone under 18."}`;
const packWords = (x: PackOffer) =>
  `${x.classes} class${x.classes === 1 ? "" : "es"} for ${formatCents(x.priceCents)}${x.validDays ? ` · use within ${x.validDays} day${x.validDays === 1 ? "" : "s"}` : " · never expires"}`;
