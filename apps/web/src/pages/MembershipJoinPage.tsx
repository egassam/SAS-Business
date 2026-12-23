import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams, useSearchParams } from "react-router";
import { formatCents, periodCents } from "@sas/core";
import { Alert } from "../components/Alert";
import { BrandTheme } from "../components/BrandTheme";
import { BackToPortal, OwnDetails, useClientDetails } from "../components/ClientDetails";
import { Field } from "../components/Field";
import { PoweredBy } from "../components/SasLogo";
import { ApiError } from "../lib/api";
import { joinPage, type JoinInfo, type JoinPerson, type PayDone, type Quote } from "../lib/memberships";
import { useStripeCard } from "../lib/use-stripe-card";

const EMPTY: JoinPerson = { name: "", email: "", phone: "" };

/**
 * Joining online (owner, 2026-12-11): the plans the owner offers on the Join page; the payer types each
 * person's name, agrees to the terms and the waiver (signing for anyone under 18 as their parent or guardian),
 * and pays the sign-up fee and first period by card, which is saved for the next payments. No sign-in; a client signed in to the portal has their details filled in (owner, 2026-12-23).
 */
export function MembershipJoinPage() {
  const { slug = "" } = useParams();
  const [search] = useSearchParams();
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [planId, setPlanId] = useState("");
  const details = useClientDetails(slug);
  const [others, setOthers] = useState<JoinPerson[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [signedName, setSignedName] = useState("");
  const [guardian, setGuardian] = useState(false);
  const [website, setWebsite] = useState("");
  const [quote, setQuote] = useState<(Quote & { tokenId: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ memberLink: string | null } | null>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = "Become a member";
    joinPage
      .get(slug)
      .then((r) => {
        setInfo(r);
        document.title = `Become a member of ${r.name}`;
        if (r.plans.length === 1) setPlanId(r.plans[0]!.id);
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Memberships aren't offered online here right now."));
  }, [slug]);

  // Coming back from a bank's check that opened another page: finish joining.
  const returning = search.get("payment");
  useEffect(() => {
    if (!returning || !/^[0-9a-f-]{36}$/.test(returning)) return;
    joinPage
      .finish(slug, returning)
      .then(finished)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't finish joining."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, returning]);

  const plan = info?.plans.find((p) => p.id === planId) ?? null;
  const people = 1 + others.length;
  const firstCents = plan ? plan.signupFeeCents + periodCents({ priceCents: plan.priceCents, family: plan.family, addonCents: plan.addonCents }, people) : null;
  const card = useStripeCard(info?.publishableKey, firstCents && firstCents > 0 ? firstCents : 100, true, info?.methodTypes);
  const choices = (info?.methodTypes?.length ?? 0) > 1;
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => setQuote(null), [planId, people]);
  useEffect(() => {
    if (plan && others.length > plan.maxPeople - 1) setOthers((o) => o.slice(0, plan.maxPeople - 1));
  }, [plan, others.length]);
  // Whoever is joining and paying isn't added a second time.
  const payerId = details.client?.id;
  useEffect(() => {
    if (payerId) setOthers((o) => (o.some((x) => x.clientId === payerId) ? o.filter((x) => x.clientId !== payerId) : o));
  }, [payerId]);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  useEffect(() => {
    if (quote) reviewRef.current?.focus();
  }, [quote]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  function finished(r: PayDone) {
    if (r.status === "paid") setDone({ memberLink: r.memberLink ?? null });
    else if (r.status === "pending") {
      setSent(r.message);
      setDone({ memberLink: null });
    } else {
      setQuote(null);
      setError(r.status === "failed" ? r.message : "It isn't finished yet. Please check your email in a few minutes.");
    }
  }

  if (loadError) return <main className="booking stack" id="main"><h1>Become a member</h1><Alert kind="error">{loadError}</Alert></main>;
  if (!info) return <main className="booking stack" id="main"><p role="status">Loading…</p></main>;

  function problem(): string | null {
    if (!plan) return "Choose a plan.";
    if (details.clients.length && !details.client) return "Choose who's joining and paying.";
    if (details.client?.member) return `${details.client.name} already has a membership here.`;
    if (details.name.trim().length < 2) return "Enter your full name.";
    if (!details.client && !details.email.trim()) return "Enter your email. Your membership link is sent there.";
    if (details.phone.trim().length < 7) return "Enter your phone number.";
    if (others.some((o) => o.name.trim().length < 2)) return "Enter each person's full name, or remove the empty one.";
    if (!agreed) return "Agree to the membership terms and the waiver to join.";
    if (signedName.trim().length < 2) return "Type your full name to sign.";
    if (!card.ready) return choices ? "Enter your payment details." : "Enter your card details.";
    return null;
  }

  async function review(e: FormEvent) {
    e.preventDefault();
    const p = problem();
    if (p) return setError(p);
    setBusy(true);
    setError(null);
    try {
      const tokenId = await card.token();
      setQuote({ tokenId, ...(await joinPage.quote(slug, { confirmationTokenId: tokenId, planId, people })) });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      let r = await details.send<PayDone>("join", { confirmationTokenId: quote.tokenId, planId, payer: { name: details.name, email: details.email, phone: details.phone }, others, agreed, signedName, guardian, expectedTotalCents: quote.totalCents, website });
      if (r.status === "action") {
        await card.confirm(r.clientSecret);
        r = await joinPage.finish(slug, r.paymentId);
      }
      finished(r);
    } catch (err) {
      setQuote(null);
      setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const setOther = (i: number, patch: Partial<JoinPerson>) => setOthers((o) => o.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const period = plan?.period === "year" ? "year" : "month";

  return (
    <main className="booking stack" id="main">
      <BrandTheme palette={info.palette} />
      <header className="booking-head">
        {info.logoUrl && <img src={info.logoUrl} alt="" className="business-logo" />}
        <h1>Become a member of {info.name}</h1>
      </header>

      {done && sent ? (
        <section className="card stack" aria-labelledby="join-done">
          <h2 id="join-done" ref={doneRef} tabIndex={-1}>
            Bank payment pending
          </h2>
          <p>{sent} Your membership starts then, and your welcome email brings your check-in {people === 1 ? "code" : "codes"}.</p>
        </section>
      ) : done ? (
        <section className="card stack" aria-labelledby="join-done">
          <h2 id="join-done" ref={doneRef} tabIndex={-1}>
            Welcome! You're a member.
          </h2>
          <p>Your payment went through and your {choices ? "way to pay is" : "card is"} saved for your next payments. Your membership page has your check-in {people === 1 ? "code" : "codes"}: bookmark it, or find the link in your welcome email.</p>
          {done.memberLink && (
            <p>
              <a className="btn" href={new URL(done.memberLink).pathname + new URL(done.memberLink).hash}>
                Open my membership
              </a>
            </p>
          )}
        </section>
      ) : (
        <form className="stack" onSubmit={review} noValidate>
          <fieldset className="card stack" disabled={!!quote}>
            <legend className="legend">1. Choose a plan</legend>
            <div className="choice-list">
              {info.plans.map((p) => (
                <label key={p.id} className="choice">
                  <input type="radio" name="join-plan" checked={planId === p.id} onChange={() => setPlanId(p.id)} />
                  <span>
                    <strong>{p.name}</strong>
                    <span className="hint">{p.summary}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="card stack" disabled={!!quote}>
            <legend className="legend">2. Who's joining</legend>
            <OwnDetails
              details={details}
              who="Who's joining and paying?"
              emailFor="Your membership link and receipts are sent to"
              phoneLabel="Your phone"
              memberNote={(name) => `${name} already has a membership here. The link to it is in the welcome email.`}
            >
              <Field label="Your full name" autoComplete="name" maxLength={80} value={details.name} onChange={(e) => details.setName(e.target.value)} />
              <Field label="Your email" type="email" autoComplete="email" maxLength={254} hint="Your membership link and receipts are sent here." value={details.email} onChange={(e) => details.setEmail(e.target.value)} />
              <Field label="Your phone" type="tel" autoComplete="tel" maxLength={30} value={details.phone} onChange={(e) => details.setPhone(e.target.value)} />
            </OwnDetails>
            {others.map((o, i) => o.clientId && details.client ? (
              <div key={i} className="card stack" role="group" aria-labelledby={`join-person-${i}`}>
                <h3 id={`join-person-${i}`}>Person {i + 2}</h3>
                <p style={{ margin: 0 }}>{o.name}</p>
                <div>
                  <button type="button" className="btn btn-secondary" onClick={() => setOthers((x) => x.filter((_, j) => j !== i))}>
                    Remove person {i + 2}
                  </button>
                </div>
              </div>
            ) : (
              <div key={i} className="card stack" role="group" aria-labelledby={`join-person-${i}`}>
                <h3 id={`join-person-${i}`}>Person {i + 2}</h3>
                <Field label="Full name" autoComplete="off" maxLength={80} value={o.name} onChange={(e) => setOther(i, { name: e.target.value })} />
                <Field label="Email (optional)" type="email" autoComplete="off" maxLength={254} value={o.email} onChange={(e) => setOther(i, { email: e.target.value })} />
                <Field label="Phone (optional)" type="tel" autoComplete="off" maxLength={30} value={o.phone} onChange={(e) => setOther(i, { phone: e.target.value })} />
                <div>
                  <button type="button" className="btn btn-secondary" onClick={() => setOthers((x) => x.filter((_, j) => j !== i))}>
                    Remove person {i + 2}
                  </button>
                </div>
              </div>
            ))}
            {plan && plan.maxPeople > people && (
              <div>
                <div className="row">
                  {details.client && details.clients.filter((c) => c.id !== details.client!.id && !c.member && !others.some((o) => o.clientId === c.id)).map((c) => (
                    <button key={c.id} type="button" className="btn btn-secondary" onClick={() => setOthers((x) => [...x, { name: c.name, email: c.email, phone: c.phone, clientId: c.id }])}>
                      Add {c.name}
                    </button>
                  ))}
                  <button type="button" className="btn btn-secondary" onClick={() => setOthers((x) => [...x, { ...EMPTY }])}>
                    {details.clients.length > 1 && details.client ? "Add someone else" : "Add a person"}
                  </button>
                </div>
                {plan.family === "addon" && <p className="hint">{formatCents(plan.addonCents)} a {period} for each extra person. Up to {plan.maxPeople} people.</p>}
                {plan.family === "flat" && <p className="hint">One price for up to {plan.maxPeople} people.</p>}
              </div>
            )}
            <p className="hint">Each person gets their own check-in code.</p>
            {/* Hidden from people; spam robots fill it in. */}
            <div className="visually-hidden" aria-hidden="true">
              <label>
                Website
                <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
              </label>
            </div>
          </fieldset>

          <section className="card stack" aria-labelledby="join-agreement">
            <h2 id="join-agreement" className="legend">
              3. Membership agreement
            </h2>
            {plan && (
              <ul>
                {plan.terms.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            )}
            {/* Outside the fieldset below, so it stays scrollable by keyboard while the payment is reviewed. */}
            <div className="waiver-text" tabIndex={0} role="region" aria-label="Membership agreement and waiver">
              {info.waiver}
            </div>
            <fieldset className="stack" disabled={!!quote}>
              <legend className="visually-hidden">Agree and sign</legend>
              <label className="choice">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                <span>I agree to the membership terms and the waiver{plan ? ", and to automatic payments with my card" : ""}.</span>
              </label>
              {others.length > 0 && (
                <label className="choice">
                  <input type="checkbox" checked={guardian} onChange={(e) => setGuardian(e.target.checked)} />
                  <span>For anyone under 18 on this membership, I sign as their parent or guardian.</span>
                </label>
              )}
              <Field label="Type your full name to sign" autoComplete="name" maxLength={120} value={signedName} onChange={(e) => setSignedName(e.target.value)} />
            </fieldset>
          </section>

          <section className="card stack" aria-labelledby="join-card">
            <h2 id="join-card" className="legend">
              4. {choices ? "How you'll pay" : "Card"}
            </h2>
            <p className="hint">
              Saved securely with Stripe; your {choices ? "card or account" : "card"} number never reaches {info.name}. You pay {plan && plan.signupFeeCents ? "the sign-up fee and " : ""}the first {period} now, then each {period} automatically.
              {info.taxRateBps > 0 && plan?.taxable ? " Sales tax is added." : ""}
              {info.surchargeNotice ? ` ${info.surchargeNotice}` : ""}
              {info.methodTypes?.includes("us_bank_account") ? " A bank payment takes 3 to 5 business days to clear; your membership starts once it does." : ""}
            </p>
            {card.error && <Alert kind="error">{card.error}</Alert>}
            <div ref={card.ref} />
          </section>

          <div ref={errorRef} tabIndex={-1}>
            {error && <Alert kind="error">{error}</Alert>}
          </div>

          {quote && plan ? (
            <section className="card stack" aria-labelledby="join-review">
              <h2 id="join-review" ref={reviewRef} tabIndex={-1}>
                Review and pay
              </h2>
              <dl className="totals">
                {plan.signupFeeCents > 0 && (
                  <div>
                    <dt>Sign-up fee</dt>
                    <dd>{formatCents(plan.signupFeeCents)}</dd>
                  </div>
                )}
                <div>
                  <dt>
                    First {period}
                    {people > 1 ? ` for ${people} people` : ""}
                  </dt>
                  <dd>{formatCents(quote.amountCents - (quote.taxCents ?? 0) - plan.signupFeeCents)}</dd>
                </div>
                {(quote.taxCents ?? 0) > 0 && (
                  <div>
                    <dt>Sales tax</dt>
                    <dd>{formatCents(quote.taxCents!)}</dd>
                  </div>
                )}
                {quote.feeCents > 0 && (
                  <div>
                    <dt>{quote.feeLabel}</dt>
                    <dd>{formatCents(quote.feeCents)}</dd>
                  </div>
                )}
                <div>
                  <dt>
                    <strong>Total today</strong>
                  </dt>
                  <dd>
                    <strong>{formatCents(quote.totalCents)}</strong>
                  </dd>
                </div>
              </dl>
              <button className="btn btn-block" type="button" onClick={pay} disabled={busy}>
                {busy ? "Paying…" : `Pay ${formatCents(quote.totalCents)} and join`}
              </button>
              <button className="btn btn-secondary btn-block" type="button" onClick={() => setQuote(null)} disabled={busy}>
                Change something
              </button>
            </section>
          ) : (
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Checking…" : "Review"}
            </button>
          )}
        </form>
      )}
      {info.phone && <p className="hint">Questions? Call {info.name} at {info.phone}.</p>}
      {info.bookingPath && (
        <p className="hint">
          Want to book a visit? <a href={info.bookingPath}>Book online</a>.
        </p>
      )}
      <BackToPortal slug={slug} details={details} />
      <PoweredBy />
    </main>
  );
}
