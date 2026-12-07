/**
 * The business page: a public page about the business (who, what, prices, hours,
 * how to reach them, book online) to share on Google, social media and flyers.
 * Only business information; never anything about customers.
 */
import type { HoursRange } from "./availability.js";

export interface BusinessPageContent {
  tagline: string;
  about: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  instagram: string;
  facebook: string;
  tiktok: string;
  /** Where people leave a review (for example the Google review link). */
  reviewUrl: string;
  /** Hours typed in; empty means "from the working hours in the app". */
  hoursText: string;
  showPrices: boolean;
  /** Services to list; empty means all bookable services. */
  serviceIds: string[];
}

export const EMPTY_PAGE: BusinessPageContent = {
  tagline: "", about: "", address: "", phone: "", email: "", website: "", instagram: "", facebook: "", tiktok: "", reviewUrl: "", hoursText: "", showPrices: true, serviceIds: [],
};

export const PAGE_LIMITS = { tagline: 120, about: 2000, address: 300, phone: 40, email: 254, link: 300, hoursText: 500 } as const;

const isWebLink = (v: string) => /^https?:\/\/[^\s<>"]+$/i.test(v);

/** A problem with the page, in plain words, or null. */
export function pageProblem(p: BusinessPageContent): string | null {
  if (p.tagline.length > PAGE_LIMITS.tagline) return `Keep the tagline to ${PAGE_LIMITS.tagline} characters.`;
  if (p.about.length > PAGE_LIMITS.about) return `Keep "About" to ${PAGE_LIMITS.about.toLocaleString("en-US")} characters.`;
  if (p.address.length > PAGE_LIMITS.address) return `Keep the address to ${PAGE_LIMITS.address} characters.`;
  if (p.hoursText.length > PAGE_LIMITS.hoursText) return `Keep the hours to ${PAGE_LIMITS.hoursText} characters.`;
  if (p.phone.length > PAGE_LIMITS.phone) return "Check the phone number.";
  if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) return "Check the email address, like hello@example.com.";
  const links: Array<[string, string]> = [["website", p.website], ["Instagram", p.instagram], ["Facebook", p.facebook], ["TikTok", p.tiktok], ["review", p.reviewUrl]];
  for (const [label, v] of links) {
    if (v && (!isWebLink(v) || v.length > PAGE_LIMITS.link)) return `Enter the ${label} link as a full web address, starting with https://.`;
  }
  return null;
}

/** A link to the address on a map (opens Google Maps or the phone's map app). */
export function mapLink(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.replace(/\s+/g, " ").trim())}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const time = (minute: number) => {
  const h = Math.floor(minute / 60) % 24;
  const m = minute % 60;
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

/**
 * Opening hours from the team's working hours: for each day, from the earliest start
 * to the latest end. Monday first. Days nobody works say "Closed".
 */
export function openingHours(hours: Array<Pick<HoursRange, "weekday" | "startMinute" | "endMinute">>): Array<{ day: string; text: string }> {
  return [1, 2, 3, 4, 5, 6, 0].map((d) => {
    const today = hours.filter((h) => h.weekday === d);
    if (!today.length) return { day: DAY_NAMES[d]!, text: "Closed" };
    // Everyone's times together; a gap when nobody works (such as a lunch break) shows as two periods.
    const merged: Array<[number, number]> = [];
    for (const h of [...today].sort((a, b) => a.startMinute - b.startMinute)) {
      const last = merged[merged.length - 1];
      if (last && h.startMinute <= last[1]) last[1] = Math.max(last[1], h.endMinute);
      else merged.push([h.startMinute, h.endMinute]);
    }
    return { day: DAY_NAMES[d]!, text: merged.map(([open, close]) => `${time(open)} to ${time(close)}`).join(", ") };
  });
}
