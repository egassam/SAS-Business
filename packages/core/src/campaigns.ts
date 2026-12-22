/**
 * Email campaigns: specials, news and "we miss you" emails to a business's own
 * customers, from its own mailbox. Every email has the business's mailing address
 * and a way to stop them; customers who said no never get one. Messages are the
 * same for everyone except the first name, and never hold health details.
 */

export const CAMPAIGN_AUDIENCES = [
  { id: "all", label: "Everyone with an email address" },
  { id: "lapsed", label: "People who haven't been in for a while" },
  { id: "recent", label: "People who came in recently" },
] as const;
export type CampaignAudience = (typeof CAMPAIGN_AUDIENCES)[number]["id"];
export const CAMPAIGN_AUDIENCE_IDS = CAMPAIGN_AUDIENCES.map((a) => a.id) as CampaignAudience[];
export const CAMPAIGN_DAYS = [30, 60, 90, 180, 365] as const;

export const CAMPAIGN_LIMITS = { subject: 120, body: 4000, buttonText: 40, buttonUrl: 300 } as const;

export interface CampaignFields {
  subject: string;
  body: string;
  buttonText: string;
  buttonUrl: string;
}

export interface CampaignStarter extends Omit<CampaignFields, "buttonUrl"> {
  id: string;
  label: string;
}

/** Ready-written campaigns to start from. {first name} and {business} are filled in for each person. */
export function campaignStarters(business: string, thing = "visit"): CampaignStarter[] {
  return [
    {
      id: "special",
      label: "Special offer",
      subject: `A little something for you from ${business}`,
      body: `Hi {first name},\n\nThis month only, enjoy 20% off any ${thing}. Book by the end of the month to get the special price.\n\nWe'd love to see you soon!`,
      buttonText: "Book now",
    },
    {
      id: "miss-you",
      label: "We miss you",
      subject: "We miss you, {first name}!",
      body: `Hi {first name},\n\nIt's been a while, and we'd love to see you again. Your next ${thing} is just a few taps away.\n\nAs a welcome back, mention this email for $10 off.`,
      buttonText: "Book a visit",
    },
    {
      id: "holiday",
      label: "Holiday hours",
      subject: `Holiday hours at ${business}`,
      body: "Hi {first name},\n\nA quick note about our holiday hours: we'll be closed December 24 to 26. Book early to get your favorite time before the holidays!",
      buttonText: "Book before the holidays",
    },
    {
      id: "gift",
      label: "Gift certificates",
      subject: "The easiest gift this year",
      body: `Hi {first name},\n\nLooking for a gift? ${business} gift certificates come in any amount and can be printed or emailed in minutes.`,
      buttonText: "Ask about gift certificates",
    },
    {
      id: "new",
      label: "Something new",
      subject: `Something new at ${business}`,
      body: "Hi {first name},\n\nWe're excited to share something new: [tell them what's new].\n\nCome try it!",
      buttonText: "Book now",
    },
    {
      id: "thanks",
      label: "Thank you",
      subject: "Thank you, {first name}",
      body: `Hi {first name},\n\nThank you for choosing ${business}. It means a lot to a small business like ours.\n\nIf you have a moment, a review on Google helps others find us.`,
      buttonText: "Leave a review",
    },
    {
      id: "moved",
      label: "We've moved our booking",
      subject: `${business}: we've moved our booking`,
      body: `Hi {first name},\n\nWe've moved to a new booking system. Any ${thing} you already have booked with us is still on; there's nothing you need to do.\n\nFrom now on, please book with the button below, and save the new link. The old booking page won't work anymore.\n\nWe look forward to seeing you!`,
      buttonText: "Book here from now on",
    },
  ];
}

/** The first word of a name, for "Hi Jamie". */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** Fills in {first name} and {business}. Someone without a first name gets "there" ("Hi there"). */
export function personalize(text: string, v: { name: string; business: string }): string {
  const first = firstName(v.name) || "there";
  return text.replace(/\{\s*first\s*name\s*\}/gi, first).replace(/\{\s*business\s*\}/gi, v.business);
}

/** A problem with the campaign, in plain words, or null. */
export function campaignProblem(f: CampaignFields): string | null {
  if (!f.subject.trim()) return "Add a subject line.";
  if (!f.body.trim()) return "Write the message.";
  if (f.subject.length > CAMPAIGN_LIMITS.subject) return `Keep the subject to ${CAMPAIGN_LIMITS.subject} characters.`;
  if (f.body.length > CAMPAIGN_LIMITS.body) return `Keep the message to ${CAMPAIGN_LIMITS.body.toLocaleString("en-US")} characters.`;
  if (f.buttonText.length > CAMPAIGN_LIMITS.buttonText) return `Keep the button to ${CAMPAIGN_LIMITS.buttonText} characters.`;
  if (f.buttonText.trim() && !/^https?:\/\/[^\s<>"]+$/i.test(f.buttonUrl.trim())) return "Add the web address the button goes to (starting with https://), or leave the button empty.";
  if (/\{[^}]*\}/.test(f.subject.replace(/\{\s*(first\s*name|business)\s*\}/gi, "")) || /\{[^}]*\}/.test(f.body.replace(/\{\s*(first\s*name|business)\s*\}/gi, ""))) {
    return "Only {first name} and {business} are filled in. Check the other words in { }.";
  }
  if (/\[tell them/i.test(f.body)) return "Replace [tell them what's new] with your news.";
  return null;
}
