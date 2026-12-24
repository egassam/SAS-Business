/**
 * The HIPAA business associate agreement a customer signs with No SAS Business (owner, 2026-12-24). Our own wording,
 * reviewed by the owner's attorney; don't change it without them. Change HIPAA_AGREEMENT_VERSION with any wording change.
 * `docs/legal/No-SAS-Business-BAA.pdf` is made from this file.
 */
export const HIPAA_AGREEMENT_VERSION = "2026-12-24";

/** Our side, entered on the admin page. */
export interface HipaaAgreementUs {
  /** The legal name of whoever runs No SAS Business. */
  company: string;
  address: string;
  signer: string;
  title: string;
}
export interface HipaaAgreementSection {
  title: string;
  /** A paragraph, or lettered points (a, b, c). */
  text?: string;
  points?: string[];
}
export interface HipaaAgreementDoc {
  version: string;
  intro: string;
  sections: HipaaAgreementSection[];
}

export function hipaaAgreement(us: Pick<HipaaAgreementUs, "company" | "address">, customer: string, contact: string): HipaaAgreementDoc {
  return {
    version: HIPAA_AGREEMENT_VERSION,
    intro: `This agreement is between ${us.company} ("we", "us"), which runs No SAS Business, and ${customer} ("Customer"). It starts on the day Customer signs it, or on the day Customer first puts protected health information in the app, if that is earlier.`,
    sections: [
      {
        title: "Why there is an agreement",
        text: `Customer uses No SAS Business ("the app") under its subscription terms ("the Terms"). In the app, Customer keeps information about its clients that HIPAA protects. HIPAA requires this agreement before we hold that information for Customer. It applies when Customer is a covered entity, or is a business associate of one.`,
      },
      {
        title: "Words used here",
        text: `"HIPAA" means the Health Insurance Portability and Accountability Act of 1996, the HITECH Act, and their rules at 45 CFR Parts 160 and 164, as they change over time. "PHI" means protected health information that we create, receive, maintain or transmit for Customer. Breach, unsecured protected health information, security incident, subcontractor, designated record set, individual and Secretary have the meanings HIPAA gives them.`,
      },
      {
        title: "How we may use and share PHI",
        points: [
          "We may use and share PHI only to provide, support and secure the app for Customer, as this agreement allows, or as the law requires.",
          "We may use PHI for our own proper management and administration, and to meet our legal responsibilities. We may share it for those purposes only if the law requires it, or if the person receiving it gives us reasonable assurances that they will keep it confidential, use or share it further only as the law requires or for the purpose we gave it, and tell us of any breach of its confidentiality they learn of.",
          "We will not use or share PHI in a way that would break HIPAA's Privacy Rule if Customer did it, except as (b) allows.",
          "We will use, share and ask for only the minimum PHI needed.",
          "We will not sell PHI or use it for advertising.",
        ],
      },
      {
        title: "How we protect PHI",
        text: "We will use appropriate safeguards, and will comply with the parts of HIPAA's Security Rule (45 CFR Part 164, Subpart C) that apply to us, to prevent any use or sharing of PHI that this agreement does not allow. This includes encrypting PHI where the app stores it and when it travels between a person's device and the app.",
      },
      {
        title: "What we report to Customer",
        points: [
          "Breaches. We will tell Customer about a breach of unsecured PHI without unreasonable delay, and no later than 60 calendar days after we discover it. As far as we can, we will say who is affected and give the other information Customer needs for its own notices, and send the rest as we learn it.",
          "Other uses, sharing and security incidents. We will report any use or sharing of PHI that this agreement does not allow, and any successful security incident involving PHI, without unreasonable delay and within 60 calendar days after we become aware of it.",
          "Unsuccessful attempts. Pings, port scans, failed sign-ins and similar attempts that do not reach PHI happen all the time. This paragraph is our notice of them, and we will not report each one.",
          "We will take reasonable steps to limit any harm we know of from a use or sharing of PHI by us or our subcontractors that breaks this agreement.",
        ],
      },
      {
        title: "Our subcontractors",
        points: [
          "Any subcontractor that creates, receives, maintains or transmits PHI for us must first agree in writing to the same restrictions and conditions that apply to us, and to comply with the parts of the Security Rule that apply to it.",
          "On the date of this agreement, our only subcontractor for PHI is Amazon Web Services. We will give Customer a current list when asked.",
          "Services that Customer chooses and connects to the app with its own account, such as its own email, calendar or payment account, are Customer's vendors, not our subcontractors. Customer is responsible for any agreement HIPAA requires with them.",
        ],
      },
      {
        title: "Clients' rights to their information",
        points: [
          "Access. Customer can see and download the PHI it keeps in the app. If Customer needs our help to answer a client's request for access, we will give it within 10 business days after Customer asks.",
          "Changes. Customer can correct or add to records in the app. A signed note stays as signed, and corrections are added to it. If Customer needs our help, we will make the amendment, or make it possible, within 10 business days after Customer asks.",
          "List of disclosures. We will keep a record of the disclosures we make that HIPAA requires to be counted, and give it to Customer within 10 business days after Customer asks.",
          "If a client asks us directly, we will send the request to Customer within 10 business days. Customer answers it.",
        ],
      },
      {
        title: "Customer's own duties, and government review",
        points: [
          "If we agree to carry out one of Customer's duties under the Privacy Rule, we will follow the rules that apply to Customer for that duty.",
          "We will make our internal practices, books and records about the use and sharing of PHI available to the Secretary of Health and Human Services, to check compliance with HIPAA.",
        ],
      },
      {
        title: "What Customer agrees to",
        points: [
          "Customer will have any permission or authorization the law requires before it puts PHI in the app or uses the app to share it.",
          "Customer will tell us about limits in its notice of privacy practices, restrictions it has agreed to, and permissions a client changes or takes back, if they affect how we may use or share PHI.",
          "Customer will not ask us to use or share PHI in a way that would break HIPAA if Customer did it.",
          "Customer decides who on its team can use the app and what each person can see. It will keep sign-ins private, remove people who leave, and tell us promptly if it thinks an account was misused.",
          "The app is not meant for substance use disorder treatment records protected by 42 CFR Part 2. Customer will not put those records in the app.",
        ],
      },
      {
        title: "How long this lasts, and ending it",
        points: [
          "This agreement lasts as long as we hold PHI for Customer, even after the Terms end.",
          "If Customer determines that we have broken an important term of this agreement, it may end this agreement and its subscription. It may first give us 30 days to fix the problem.",
          "If Customer breaks an important term of this agreement and does not fix it within 30 days after we tell it in writing, we may end this agreement and its subscription.",
        ],
      },
      {
        title: "Returning and deleting PHI",
        points: [
          "Customer can download its data before it closes its business in the app.",
          "After Customer closes its business in the app, it has 30 days to reopen it or have the data deleted sooner. After that, we delete its PHI from the live app.",
          "Deleted PHI stays in our encrypted backups until they expire, no later than 13 months after it is deleted from the live app. Removing one customer's information from a backup is not feasible. Until those backups expire, we will keep protecting that PHI under this agreement and will not use or share it for anything except restoring the app after a failure. If we restore a backup, we will delete that PHI again.",
          "We keep the app's security activity log for at least 6 years. It records who did what and when, using ID numbers. It does not hold clients' names or health information.",
        ],
      },
      {
        title: "General",
        points: [
          "If this agreement and the Terms disagree about PHI, this agreement controls.",
          "If something here is unclear, it will be read in the way that lets both sides comply with HIPAA.",
          "If HIPAA changes, both sides will change this agreement as needed to comply. Other changes must be in writing and agreed by both sides.",
          "This agreement gives no rights to anyone except Customer and us.",
          "Kansas law governs the interpretation and enforcement of this agreement. Any action based on it may be filed only in the District Court of Riley County, Kansas.",
          "Damages for violation of this agreement are limited to the total amount Customer has paid for its subscription.",
          `Notices to us go to ${contact} and ${us.address.trim().replace(/\s*\n\s*/g, ", ")}. Notices to Customer go to the owner's email address in the app.`,
          "This agreement is signed electronically. Each side's electronic signature counts the same as one on paper.",
        ],
      },
    ],
  };
}

/** The signed agreement as plain text, for the owner's emailed copy. */
export function hipaaAgreementText(doc: HipaaAgreementDoc): string {
  return [
    doc.intro,
    ...doc.sections.map((s, i) => [`${i + 1}. ${s.title}`, ...(s.text ? [s.text] : []), ...(s.points ?? []).map((p, j) => `(${"abcdefghij"[j]}) ${p}`)].join("\n")),
  ].join("\n\n");
}
