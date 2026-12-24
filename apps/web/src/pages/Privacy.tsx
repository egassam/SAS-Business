import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";
import { PLATFORM_CONTACT } from "./SmsTerms";

/**
 * No SAS Business privacy policy (owner, 2026-12-10). Public: linked from the booking page's text tick box,
 * the texting terms and the toll-free number's carrier registration, which needs a privacy policy that covers
 * texts. Plain language, matching what the app really does (docs/HIPAA.md). Draft: to be reviewed by the
 * owner's lawyer.
 */
export function Privacy() {
  return (
    <div className="stack" style={{ maxWidth: "44rem" }}>
      <PageTitle sub="Last updated December 24, 2026">No SAS Business privacy policy</PageTitle>
      <p>
        No SAS Business (&quot;the app&quot;) is scheduling, client records and checkout software for small wellness businesses, such as massage therapists. This policy explains what information the app keeps, why, and who
        can see it. Questions: <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a>.
      </p>

      <section className="stack" aria-labelledby="p-who">
        <h2 id="p-who">1. Who this covers</h2>
        <ul>
          <li>
            <strong>Businesses</strong> that use the app, and the owners and staff who sign in to it.
          </li>
          <li>
            <strong>Clients</strong> of those businesses: people who book online, get reminders, or whose visits are kept in the app.
          </li>
        </ul>
        <p>
          A business decides what it keeps about its own clients and is responsible for its own privacy practices. The app keeps that information for the business and uses it only to run the business&apos;s app. If you&apos;re a client,
          you can ask the business you booked with to see, correct or delete your information.
        </p>
      </section>

      <section className="stack" aria-labelledby="p-what">
        <h2 id="p-what">2. What the app keeps</h2>
        <ul>
          <li>For people who sign in: name, email address, a scrambled (hashed) password and sign-in settings.</li>
          <li>For clients: what you or the business enter, such as name, email, phone number, appointments, visit notes and forms, purchases, and whether you agreed to texts and when.</li>
          <li>Records of who opened or changed client information, kept for security, without the information itself.</li>
        </ul>
        <p>The app uses only the cookies it needs to keep you signed in. It has no advertising or tracking cookies and no analytics that follow you.</p>
      </section>

      <section className="stack" aria-labelledby="p-protect">
        <h2 id="p-protect">3. How it&apos;s protected</h2>
        <p>
          Client information, including health information, is encrypted when it&apos;s stored and when it travels over the internet. Staff see only what their role allows. The app is built to follow HIPAA, the US health privacy
          law, and its hosting (Amazon Web Services) is under a HIPAA Business Associate Agreement.
        </p>
      </section>

      <section className="stack" aria-labelledby="p-texts">
        <h2 id="p-texts">4. Text messages</h2>
        <p>
          If you agree to text reminders from a business, the app uses your phone number to text you about your appointments with that business. You can say no and still book. The texts contain the business&apos;s name, the
          date and time, and a way to change the appointment. They never contain health details.
        </p>
        <p>
          <strong>
            Your phone number and your agreement to receive texts are not shared with or sold to anyone for marketing. No mobile information is shared with third parties or affiliates for marketing or promotional purposes.
          </strong>{" "}
          Texts are sent through Amazon Web Services and the phone carriers, only to deliver them.
        </p>
        <p>
          Reply STOP to stop texts and HELP for help. See the <Link to="/sms-terms">texting terms</Link>.
        </p>
      </section>

      <section className="stack" aria-labelledby="p-share">
        <h2 id="p-share">5. Who else sees it</h2>
        <p>The app doesn&apos;t sell information or use it for advertising. These are the companies that receive information from it, and what each one gets.</p>
        <h3>For every business</h3>
        <ul>
          <li>Amazon Web Services: hosting, storage, emails the app itself sends (such as sign-in codes), text messages, and the in-app help assistant (questions are stripped of personal details first).</li>
          <li>The phone carriers and the companies that check texting numbers for them: a text&apos;s phone number and words, to deliver it, and, for a business that asks for texting, its legal name, tax number if it has one, website, address and contact person, sent through Amazon Web Services.</li>
          <li>
            Stripe: card, bank and Cash App payments, and the business&apos;s own No SAS Business plan. Card and bank numbers go straight to Stripe; the app never sees or stores them, and no health information is sent.
          </li>
        </ul>
        <h3>Only if the business turns it on or connects it</h3>
        <ul>
          <li>The business&apos;s own email company, such as Google, Yahoo, Apple, Microsoft or Amazon: the emails the business sends you, with your name and email address.</li>
          <li>Google, Apple or Microsoft calendars: appointment times, shown only as &quot;Appointment&quot;. Clients&apos; names or initials are included only if the business confirms its calendar company has signed a HIPAA agreement.</li>
          <li>Meta (Facebook and Instagram): the business&apos;s own marketing posts, never client information. See section 6.</li>
          <li>Plaid or Stripe: if a business connects its bank account, the information needed to bring in that account&apos;s transactions. Businesses covered by HIPAA can&apos;t connect a bank.</li>
          <li>Kisi: which door to unlock, for a gym that opens its door from the app. It isn&apos;t told who opened it.</li>
        </ul>
        <h3>Only when you tap a link</h3>
        <ul>
          <li>Your map app, or Google Maps: the address you want directions to, never whose it is.</li>
          <li>Google, Apple or Microsoft calendars: the time and place of a visit you add to your own calendar.</li>
          <li>Venmo: the amount and the business&apos;s Venmo name, when you choose to pay that way.</li>
        </ul>
        <p>If another company is added, it&apos;s put on this list before it receives anything.</p>
        <p>Information may also be shared when required by federal or state statute or regulation, or in response to a valid subpoena.</p>
      </section>

      <section className="stack" aria-labelledby="p-facebook">
        <h2 id="p-facebook">6. Facebook and Instagram</h2>
        <p>
          A business&apos;s owner can connect the business&apos;s Facebook Page, and the Instagram account linked to it, to post the business&apos;s own marketing posts from the app. For that connection the app keeps the
          Page&apos;s and Instagram account&apos;s names and ids, the Page&apos;s sign-in key from Facebook, and the id Facebook gives the person who connected it, all encrypted. It uses them only to post what the business
          chooses, when it chooses. Posts never contain client or health information.
        </p>
        <p>
          The app doesn&apos;t read anyone&apos;s Facebook profile, friends or messages, and doesn&apos;t use anything from Facebook or Instagram for advertising. Facebook and Instagram (Meta) receive only the posts the
          business sends. To delete this data, see <Link to="/data-deletion">deleting your Facebook and Instagram data</Link>.
        </p>
      </section>

      <section className="stack" aria-labelledby="p-keep">
        <h2 id="p-keep">7. How long it&apos;s kept</h2>
        <p>
          Information is kept while the business uses the app. When a business closes, it has 30 days to reopen or download its data; after that its information is deleted. Security records are kept for 6 years, as HIPAA
          requires.
        </p>
      </section>

      <section className="stack" aria-labelledby="p-changes">
        <h2 id="p-changes">8. Changes</h2>
        <p>If this policy changes, the new version is posted here with a new date. Businesses are emailed about important changes.</p>
      </section>

      <section className="stack" aria-labelledby="p-contact">
        <h2 id="p-contact">9. Contact</h2>
        <p>
          Email <a href={`mailto:${PLATFORM_CONTACT}`}>{PLATFORM_CONTACT}</a> with any questions about this policy.
        </p>
      </section>
      <p>
        <Link to="/">Back to No SAS Business</Link>
      </p>
    </div>
  );
}
