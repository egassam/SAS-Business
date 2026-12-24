import { useState } from "react";
import { SUBSCRIPTION_PRICES as P, formatCents, planPrice } from "@sas/core";
import { Link } from "react-router";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";

const count = (v: string, max: number) => Math.min(max, Math.max(1, Math.floor(Number(v)) || 1));

/**
 * Every fee, in one place (review idea 7, 2026-12-22): public, no sign-in. The amounts come from the same
 * SUBSCRIPTION_PRICES and planPrice the bills are made from, so this page always matches what's charged.
 */
export function Fees() {
  const $ = formatCents;
  const [people, setPeople] = useState("1");
  const [locations, setLocations] = useState("1");
  const [banks, setBanks] = useState("0");
  const [texts, setTexts] = useState(false);
  const u = count(people, 500);
  const l = count(locations, 100);
  const b = Math.min(200, Math.max(0, Math.floor(Number(banks)) || 0));
  const month = planPrice(u, l, P, "monthly", b, texts);
  const year = planPrice(u, l, P, "yearly", b, texts);
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Everything No SAS Business charges, and everything it doesn't.">Prices and fees</PageTitle>

      <section className="card stack" aria-labelledby="f-price">
        <h2 id="f-price">What your business would pay</h2>
        <div className="row">
          <Field label="People on your team" type="number" inputMode="numeric" min={1} max={500} value={people} onChange={(e) => setPeople(e.target.value)} />
          <Field label="Locations" type="number" inputMode="numeric" min={1} max={100} value={locations} onChange={(e) => setLocations(e.target.value)} />
          <Field label="Connected bank accounts" type="number" inputMode="numeric" min={0} max={200} value={banks} onChange={(e) => setBanks(e.target.value)} />
        </div>
        <label className="choice">
          <input type="checkbox" checked={texts} onChange={(e) => setTexts(e.target.checked)} />
          <span>Texting (add-on)</span>
        </label>
        <ul style={{ margin: 0 }}>
          {month.lines.map((x) => (
            <li key={x.kind}>
              {x.label}: {$(x.cents)} a month
            </li>
          ))}
        </ul>
        <p role="status" style={{ margin: 0 }}>
          <strong>{$(month.totalCents)} a month</strong>, or <strong>{$(year.totalCents)} for a year paid up front</strong> (12 months for the price of {P.yearPaidMonths}). Plus any sales tax that applies.{texts && ` Texting also has a ${$(P.textingSetupCents)} setup charge, once.`}
        </p>
        <p className="hint" style={{ margin: 0 }}>
          The first {P.trialDays} days are free, with no card needed. Cancel any time. Accountants on your team are free.
        </p>
      </section>

      <section className="stack" aria-labelledby="f-all">
        <h2 id="f-all">Every price</h2>
        <ul>
          <li>Solo, 1 person: {$(P.soloCents)} a month.</li>
          <li>Team, up to {P.teamUsers} people: {$(P.teamCents)} a month.</li>
          <li>Each {P.tierUsers} more people: {$(P.userTierCents)} a month.</li>
          <li>Each location after the first: {$(P.extraLocationCents)} a month.</li>
          <li>
            Bank accounts connected to the books: {P.bankLinkAccounts} included, then {$(P.bankLinkExtraCents)} a month each. Uploading a bank statement is free. (Connecting a bank isn&apos;t available to businesses HIPAA applies to; they upload statements.)
          </li>
          <li>
            Texting, only if you ask for it: {$(P.textingSetupCents)} once to register your own number with the phone carriers (refunded if they won&apos;t approve it), then {$(P.textingCents)} a month with {P.textingIncluded} texts from the
            day it&apos;s approved. Past {P.textingIncluded}, you choose: {P.textingExtraCents} cents a text, or stop until next month.
          </li>
        </ul>
      </section>

      <section className="stack" aria-labelledby="f-included">
        <h2 id="f-included">Included in every plan</h2>
        <p>
          Every tool in the app except texting: online booking, reminders by email, intake forms and visit notes, checkout, packages and gift certificates, memberships and classes, invoices, email campaigns and the
          design studio, the books and reports, and the AI helper.
        </p>
      </section>

      <section className="stack" aria-labelledby="f-never">
        <h2 id="f-never">What we never charge for</h2>
        <ul>
          <li>New clients or bookings. There&apos;s no fee for a client who finds you, and none for one you bring.</li>
          <li>Your card payments. We add nothing on top of Stripe&apos;s fee.</li>
          <li>Setting up your business, or bringing your data in from another app.</li>
          <li>Downloading your data, cancelling or leaving.</li>
        </ul>
      </section>

      <section className="stack" aria-labelledby="f-others">
        <h2 id="f-others">Fees other companies charge</h2>
        <ul>
          <li>
            <strong>Card payments.</strong> If you take cards in the app, Stripe takes its own fee from each payment. You have your own Stripe account, and the fee is between you and Stripe. See{" "}
            <a href="https://stripe.com/pricing" target="_blank" rel="noreferrer">
              Stripe&apos;s prices<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
            .
          </li>
          <li>
            <strong>Your email account.</strong> Emails to your clients go out through your own email address. If you pay for that address, that doesn&apos;t change.
          </li>
        </ul>
        <p>If you choose to pass card fees on to your clients, your business sets that and keeps it. None of it comes to us.</p>
      </section>

      <p>
        Billing, cancelling and refunds are in the <Link to="/terms">subscription terms</Link>. <Link to="/">Back to No SAS Business</Link>
      </p>
    </div>
  );
}
