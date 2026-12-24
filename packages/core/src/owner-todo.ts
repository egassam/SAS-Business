/**
 * "Your to-do" (the ideas list, 2026-12-18): steps outside the app that only the owner of No SAS Business can take,
 * each with where to do it. Shown only in No SAS Business's own business. The app ticks off the ones it can check
 * itself (`auto`); the rest are ticked by hand. Keep it in step with "Waiting on the owner" in docs/ROADMAP.md.
 */
export interface OwnerTodo {
  id: string;
  title: string;
  /** What it's for and what to do, in plain words. */
  steps: string;
  links: Array<{ label: string; url: string }>;
  /** The app can tell by itself whether it's done. */
  auto?: boolean;
}

export const OWNER_TODOS: OwnerTodo[] = [
  {
    id: "stripe_live", auto: true, title: "Connect No SAS Business's live Stripe account",
    steps: "So businesses can pay for their plan. In Stripe, set up the customer portal (payment methods, invoices, cancel at the end of the billing period), make a restricted live key, then enter the keys on the admin page.",
    links: [{ label: "Stripe API keys", url: "https://dashboard.stripe.com/apikeys" }, { label: "Admin page", url: "/admin" }],
  },
  {
    id: "stripe_tax", auto: true, title: "Turn on Stripe Tax",
    steps: "Adds sales tax to plans where a state requires it. In Stripe, open Tax, enter your business address, then add each state after you've registered with it. The admin page says On once it works.",
    links: [{ label: "Stripe Tax", url: "https://dashboard.stripe.com/tax" }],
  },
  {
    id: "tax_registrations", title: "Register for sales tax where you need to",
    steps: "Ask your accountant which states, starting with whether Kansas taxes online software. Register with the state before adding it in Stripe.",
    links: [{ label: "Kansas business tax registration", url: "https://www.kdor.ks.gov/Apps/kcsc/login.aspx" }],
  },
  {
    id: "texting", auto: true, title: "Get the texting number approved",
    steps: "AWS sent the application back on December 14, 2026. A new one, for BCS Wellness only, was sent in on December 24, 2026. Keep Send reminder texts and online booking on while they review it. When it's approved, ask Claude to finish turning on texts (AWS setup, step 16c).",
    links: [{ label: "AWS phone numbers", url: "https://console.aws.amazon.com/sms-voice/home" }],
  },
  {
    id: "meta_review", title: "Finish Meta's review for Facebook and Instagram posting",
    steps: "Steps 1 to 5 are done. Step 6: connect Instagram and make a test post. After that comes Meta's App Review, so other businesses can connect too.",
    links: [{ label: "Meta apps", url: "https://developers.facebook.com/apps/" }],
  },
  {
    id: "bank_partner", auto: true, title: "Sign up for the live bank connection",
    steps: "Apply to Plaid for production access and confirm its price, or ask Stripe for Financial Connections. Then choose the partner on the admin page.",
    links: [{ label: "Plaid", url: "https://dashboard.plaid.com/" }, { label: "Admin page", url: "/admin" }],
  },
  {
    id: "lawyer", title: "Have a lawyer review the legal wording",
    steps: "Everything is in one PDF in the project: docs/legal/No-SAS-Business-legal-review.pdf. It covers the terms, privacy policy, text message terms and the HR documents.",
    links: [],
  },
  {
    id: "accountant", title: "Ask your accountant the open questions",
    steps: "They're in docs/legal/No-SAS-Business-accountant-questions.pdf. Give the answers to Claude, which updates the app's rules.",
    links: [],
  },
  {
    id: "hipaa_paperwork", title: "Finish the HIPAA paperwork",
    steps: "Security policies, a plan for incidents and breaches, a record of training, a restore test, and an outside security check. To have customers sign the HIPAA agreement in the app, fill in your legal name and mailing address on the admin page, HIPAA agreement with customers. The checklist is in docs/HIPAA.md.",
    links: [{ label: "HHS security risk assessment tool", url: "https://www.healthit.gov/topic/privacy-security-and-hipaa/security-risk-assessment-tool" }],
  },
  {
    id: "practice_testers", title: "Invite testers to the practice business",
    steps: "On the admin page, make the practice business and open it. In Team choose Tester (owner: everything), get an invitation link for each person and send it to them yourself.",
    links: [{ label: "Admin page", url: "/admin" }],
  },
  {
    id: "payroll_tables", title: "Approve the 2027 payroll tax tables",
    steps: "Needed only before payroll is used for real in 2027. When the IRS's final 2027 Publication 15 is out, ask Claude to finish and merge the tax update.",
    links: [{ label: "IRS Publication 15", url: "https://www.irs.gov/publications/p15" }],
  },
  {
    id: "google_review", title: "Add your Google review link",
    steps: "In your practice's own business, put it on the Business page, then turn on Ask for a review under Automatic emails.",
    links: [{ label: "Google Business Profile", url: "https://business.google.com/" }],
  },
];
