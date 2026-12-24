import { SUBSCRIPTION_PRICES as P, formatCents } from "@sas/core";
import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";

/** Where No SAS Business answers plan questions (also in the API's PLATFORM_CONTACT). */
const CONTACT = "info@bcswellnessmhk.com";

/**
 * No SAS Business subscription terms (owner, 2026-12-10; Solo and Team prices 2026-12-20), linked from sign-up, Your plan, Stripe's
 * payment page and the confirmation email. Prices come from SUBSCRIPTION_PRICES. Draft: to be
 * reviewed by the owner's lawyer.
 */
export function Terms() {
  const $ = formatCents;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Last updated December 24, 2026">No SAS Business subscription terms</PageTitle>
      <p>
        These terms cover paying for No SAS Business (&quot;the app&quot;). &quot;You&quot; means the business that subscribes, and the owner who signs up for it. Questions:{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>

      <section className="stack" aria-labelledby="t-trial">
        <h2 id="t-trial">1. Free trial</h2>
        <p>A new business can use the app free for {P.trialDays} days. Nothing is charged during the trial. If you subscribe during the trial, the days left stay free and your first payment is when the trial ends.</p>
        <p>If you don't subscribe by the end of the trial, the business becomes read-only: you can still see and download everything, but you can't add or change anything until you subscribe.</p>
      </section>

      <section className="stack" aria-labelledby="t-prices">
        <h2 id="t-prices">2. Prices</h2>
        <p>Everything in the app except texting is included in one price, for 1 location:</p>
        <ul>
          <li>
            <strong>Solo: {$(P.soloCents)} a month</strong> for 1 person.
          </li>
          <li>
            <strong>Team: {$(P.teamCents)} a month</strong> for up to {P.teamUsers} people, plus {$(P.userTierCents)} a month for each {P.tierUsers} more people ({P.teamUsers + 1} to {P.teamUsers + P.tierUsers},{" "}
            {P.teamUsers + P.tierUsers + 1} to {P.teamUsers + 2 * P.tierUsers}, and so on).
          </li>
        </ul>
        <p>
          Everyone on your team counts toward these, except accountants, who join free. The plan follows your team: adding a second person moves Solo to Team, and going back to 1 person moves it back. Each extra
          location is {$(P.extraLocationCents)} a month.
        </p>
        <p>
          Included at no extra cost: the live bank connection for up to {P.bankLinkAccounts} connected accounts ({$(P.bankLinkExtraCents)} a month for each one
          after that). We don't charge fees on your clients or on bookings. Card payments your clients make go through Stripe at Stripe's own fee, with nothing added by us.
        </p>
        <p>
          <strong>Texting is an add-on,</strong> only if you ask for it: {$(P.textingSetupCents)} once to register your own number with the phone carriers, then {$(P.textingCents)} a month with{" "}
          {P.textingIncluded} texts, starting the day they approve it ({$(P.textingCents * P.yearPaidMonths)} a year if you pay for the year). Past {P.textingIncluded} texts in a calendar month, you choose: pay{" "}
          {P.textingExtraCents} cents for each one, billed after the month ends, or stop texting until the next month. A text longer than 160 characters, or with unusual characters, counts as more than one. Your number
          is approved by the phone carriers, not by us. If you turn texting off, we may give the number up, and starting again means a new setup charge.
        </p>
        <p>Prices are in US dollars, plus any sales tax that applies. <Link to="/fees">Every price and fee, with what your business would pay</Link>.</p>
      </section>

      <section className="stack" aria-labelledby="t-billing">
        <h2 id="t-billing">3. Two ways to pay</h2>
        <ul>
          <li>
            <strong>Month to month.</strong> Billed each month in advance. When people or locations change, the next bill is adjusted for the part of the month left.
          </li>
          <li>
            <strong>The year up front.</strong> 12 months for the price of {P.yearPaidMonths}, billed once a year in advance. When people or locations are added during the year, the added amount for the rest of
            the year is charged right away; when they're removed, the unused part is credited to your next bill.
          </li>
        </ul>
        <p>
          You can switch in More, Your plan. To the year up front: right away, charged that day less the unused part of the month already paid. To month to month: when the year already paid ends.
        </p>
        <p>There is no commitment either way. Payments are by card, through Stripe. Your clients' information is never sent to Stripe.</p>
        <p>
          If a payment fails, everything keeps working for {P.graceDays} days while you update your card (More, Your plan, Manage billing). After that the business is read-only until the payment goes through.
        </p>
      </section>

      <section className="stack" aria-labelledby="t-cancel">
        <h2 id="t-cancel">4. Cancelling and closing</h2>
        <p>
          You can cancel any time in More, Your plan, Manage billing. The plan ends at the end of the month, or the year, you've already paid for. Closing the business in the app also ends the plan then.
        </p>
        <p>A closed business can be reopened for 30 days; after that everything in it is deleted for good. Download your data first if you need to keep records.</p>
      </section>

      <section className="stack" aria-labelledby="t-refunds">
        <h2 id="t-refunds">5. Refunds</h2>
        <p>Payments aren't refunded, including for partial months or partial years. A cancel takes effect at the end of the period you've paid for.</p>
        <p>
          Texting is different: if the phone carriers won't approve your number, or you cancel before your application is sent to them, the {$(P.textingSetupCents)} setup charge is refunded. If you turn texting off
          later, the part you've paid for and not used comes off your next bill.
        </p>
      </section>

      <section className="stack" aria-labelledby="t-changes">
        <h2 id="t-changes">6. Price changes</h2>
        <p>We may change our prices. A new price applies to you only after we've emailed the owner at least 30 days before. If you paid for the year, your price doesn't change until that year ends.</p>
      </section>

      <section className="stack" aria-labelledby="t-law">
        <h2 id="t-law">7. Kansas law and limits</h2>
        <p>Kansas law governs the interpretation and enforcement of these terms. Any action based on them may be filed only in the District Court of Riley County, Kansas.</p>
        <p>Damages for violation of these terms are limited to the total amount you have paid for your subscription.</p>
      </section>

      <section className="stack" aria-labelledby="t-contact">
        <h2 id="t-contact">8. Contact</h2>
        <p>
          Email <a href={`mailto:${CONTACT}`}>{CONTACT}</a> with any questions about your plan or these terms.
        </p>
      </section>
      <p>
        <Link to="/">Back to No SAS Business</Link>
      </p>
    </div>
  );
}
