import { clientVisitIcs, type ClientVisitEvent } from "@sas/core";
import type { Db } from "./db.js";

/**
 * Add to calendar (owner, 2026-12-20). The confirmation and reminder emails carry a calendar file with the
 * business, the provider, the time and the address: never the service (no health details in emails). The file
 * downloaded on the booking screen adds the service. Both use the same id, so a calendar keeps one entry.
 * No change or cancel link goes in a calendar entry (it works like a key); only plain words and the phone.
 */

type Q = { query: Db["query"] };

/** The same for a visit wherever its calendar file comes from. */
export const visitUid = (appointmentId: string, date: string) => `${appointmentId}-${date}@nosasbusiness`;

/** The address the owner put on the business page (for Directions), or null. */
export async function businessAddress(db: Q, businessId: string): Promise<string | null> {
  const page = (await db.query<{ page: { address?: string } | null }>("SELECT page FROM businesses WHERE id = $1", [businessId])).rows[0]?.page;
  const a = page?.address?.trim();
  return a ? a : null;
}

/** Plain words for changing or cancelling, in the calendar entry. */
export function calendarNote(phone: string | null | undefined): string {
  return `To change or cancel, use the link in your email${phone ? ` or call ${phone}` : ""}.`;
}

/** The calendar file for an email: no service name. */
export function emailCalendarFile(e: Omit<ClientVisitEvent, "serviceName">): { filename: string; content: Buffer; contentType: string } {
  return { filename: "appointment.ics", content: Buffer.from(clientVisitIcs({ ...e, serviceName: null }), "utf8"), contentType: "text/calendar; charset=utf-8; method=PUBLISH" };
}
