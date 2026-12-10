import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";

/** Where No SAS Business answers questions (also in Terms and the API's PLATFORM_CONTACT). */
export const PLATFORM_CONTACT = "info@bcswellnessmhk.com";

/**
 * Texting terms for appointment reminders (owner, 2026-12-10). Public: linked from the booking page's text
 * tick box and the toll-free number's carrier registration, which needs terms that match what clients see when
 * they agree. Keep in step with `reminderText` (packages/core/src/text-reminders.ts). Draft: to be reviewed by
 * the owner's lawyer.
 */
export function SmsTerms() {
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Last updated December 10, 2026">Appointment reminder texts: terms</PageTitle>
      <p>
        Businesses that use No SAS Business can send their clients text reminders about appointments. These terms explain what you get when you agree, and how to stop. Questions:{" "}
        <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a>.
      </p>

      <section className="stack" aria-labelledby="s-what">
        <h2 id="s-what">What you get</h2>
        <ul>
          <li>Reminders about appointments you booked with that business, about one text per appointment, sent ahead of it at a time the business sets (often the day before).</li>
          <li>Each text starts with the business&apos;s name and gives the date and time, with a link or phone number to change or cancel. Texts never include health details.</li>
          <li>No marketing or promotional texts.</li>
        </ul>
        <p>For example: &quot;Sunrise Massage: Reminder of your appointment Fri, Dec 11 at 10:00 AM. Change or cancel: (link) Reply STOP to opt out.&quot;</p>
      </section>

      <section className="stack" aria-labelledby="s-agree">
        <h2 id="s-agree">How you agree</h2>
        <p>
          Tick &quot;Text me appointment reminders at this number&quot; when you book online, or tell the business you&apos;d like texts and they&apos;ll turn them on for you. It&apos;s optional: you can book without texts.
        </p>
      </section>

      <section className="stack" aria-labelledby="s-stop">
        <h2 id="s-stop">How to stop, or get help</h2>
        <ul>
          <li>
            Reply <strong>STOP</strong> to any text to stop all texts from this number. You&apos;ll get one text confirming it.
          </li>
          <li>
            Reply <strong>HELP</strong> for help, or email <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a>.
          </li>
          <li>You can also ask the business to stop texts. Changing your phone number with the business stops them too, until you agree again.</li>
        </ul>
      </section>

      <section className="stack" aria-labelledby="s-cost">
        <h2 id="s-cost">Cost and delivery</h2>
        <p>
          The texts are free from us. <strong>Message and data rates may apply</strong> from your phone company. Phone carriers aren&apos;t responsible for texts that are late or don&apos;t arrive. Texts are for US phone
          numbers only.
        </p>
      </section>

      <section className="stack" aria-labelledby="s-privacy">
        <h2 id="s-privacy">Privacy</h2>
        <p>
          Your phone number is used only to send these texts. It isn&apos;t shared with or sold to anyone for marketing. See the <Link to="/privacy">privacy policy</Link>.
        </p>
      </section>
      <p>
        <Link to="/">Back to No SAS Business</Link>
      </p>
    </div>
  );
}
