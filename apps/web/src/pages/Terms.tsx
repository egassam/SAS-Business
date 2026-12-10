import { SUBSCRIPTION_PRICES as P, formatCents } from "@sas/core";
import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";

/** Where No SAS Business answers plan questions (also in the API's PLATFORM_CONTACT). */
const CONTACT = "info@bcswellnessmhk.com";

/**
 * No SAS Business subscription terms (owner, 2026-12-10), linked from sign-up, Your plan, Stripe's
 * payment page and the confirmation email. Prices come from SUBSCRIPTION_PRICES. Draft: to be
 * reviewed by the owner's lawyer.
 */
export function Terms() {
  const $ = formatCents;
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Last updated December 10, 2026">No SAS Business subscription terms</PageTitle>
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
        <p>Each month, for up to {P.baseUsers} users and 1 location, you choose one of two ways to pay:</p>
        <ul>
          <li>
            <strong>First-year price: {$(P.introBaseCents)} a month, with a 1-year commitment.</strong> Available once per business. After {P.introMonths} months it becomes the regular price.
          </li>
          <li>
            <strong>Regular price: {$(P.baseCents)} a month, no commitment.</strong>
          </li>
        </ul>
        <p>
          Added to either price: {$(P.userTierCents)} a month for {P.baseUsers + 1} to {P.firstTierMaxUsers} users, and {$(P.userTierCents)} a month more for each {P.tierUsers} users after that. Each extra location is{" "}
          {$(P.extraLocationCents)} a month. Prices are in US dollars, plus any sales tax that applies.
        </p>
      </section>

      <section className="stack" aria-labelledby="t-commitment">
        <h2 id="t-commitment">3. The 1-year commitment</h2>
        <p>Choosing the first-year price means agreeing to {P.introMonths} monthly payments, starting on your first payment date. During those {P.introMonths} months:</p>
        <ul>
          <li>You can't cancel the plan. If you ask to cancel, the plan keeps working, and billing continues, until the {P.introMonths} months are up; then it ends.</li>
          <li>You can't close the business in the app. You can always download its data.</li>
          <li>If your team grows, the added users and locations are billed on top, as in section 2.</li>
        </ul>
        <p>We email the owner 30 days before the first-year price ends. After that the plan continues at the regular price, month to month, and you can cancel any time.</p>
      </section>

      <section className="stack" aria-labelledby="t-billing">
        <h2 id="t-billing">4. Billing</h2>
        <p>You're billed each month in advance, by card, through Stripe. When users or locations change, the next bill is adjusted for the part of the month left. Your clients' information is never sent to Stripe.</p>
        <p>
          If a payment fails, everything keeps working for {P.graceDays} days while you update your card (More, Your plan, Manage billing). After that the business is read-only until the payment goes through.
        </p>
      </section>

      <section className="stack" aria-labelledby="t-cancel">
        <h2 id="t-cancel">5. Cancelling and closing</h2>
        <p>
          Without a commitment (the regular price, or after the first year), you can cancel any time in More, Your plan, Manage billing. The plan ends at the end of the month you've already paid for. Closing the business
          in the app also ends the plan then.
        </p>
        <p>A closed business can be reopened for 30 days; after that everything in it is deleted for good. Download your data first if you need to keep records.</p>
      </section>

      <section className="stack" aria-labelledby="t-refunds">
        <h2 id="t-refunds">6. Refunds</h2>
        <p>Payments aren't refunded, including for partial months. A cancel takes effect at the end of the month you've paid for, or at the end of the 1-year commitment.</p>
      </section>

      <section className="stack" aria-labelledby="t-changes">
        <h2 id="t-changes">7. Price changes</h2>
        <p>We may change the regular prices. A new price applies to you only after we've emailed the owner at least 30 days before. The first-year price doesn't change during your first year.</p>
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
