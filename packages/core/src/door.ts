/**
 * Opening the door from a phone (a Kisi smart lock): the owner's door hours and the
 * "near the gym" check. Members' locations are compared and never kept.
 */

/** One day's door hours in minutes from midnight (close up to 1440), or null when closed all day. */
export type DoorDay = { open: number; close: number } | null;
/** Sunday first, as Date.getUTCDay() counts. Null for the whole week: open any time (24/7). */
export type DoorHours = DoorDay[] | null;

/** How close the phone must be (meters): about 150 feet. */
export const DOOR_RADIUS_METERS = 46;
/** A phone's location fix counts for at most this much (meters) in its favor. */
export const DOOR_MAX_ACCURACY_METERS = 100;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** What is wrong with these hours, or null. */
export function doorHoursProblem(hours: DoorHours): string | null {
  if (hours === null) return null;
  if (hours.length !== 7) return "Set hours for each day of the week.";
  for (const [i, d] of hours.entries()) {
    if (d === null) continue;
    if (!Number.isInteger(d.open) || !Number.isInteger(d.close) || d.open < 0 || d.close > 1440) return `Check the hours for ${WEEKDAY_NAMES[i]}.`;
    if (d.close <= d.open) return `On ${WEEKDAY_NAMES[i]}, the door has to close after it opens.`;
  }
  return null;
}

/** The weekday (0 = Sunday) of a YYYY-MM-DD date. */
export const weekdayOfDate = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Whether the door may be opened at this local date and minute. */
export function doorOpenAt(hours: DoorHours, date: string, minute: number): boolean {
  if (hours === null) return true;
  const d = hours[weekdayOfDate(date)];
  return !!d && minute >= d.open && minute < d.close;
}

/** Meters between two points (haversine). */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6_371_000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Whether a phone is near enough to the door. Its fix's accuracy counts in its favor,
 * but only up to DOOR_MAX_ACCURACY_METERS, so a vague fix from across town never passes.
 */
export function nearDoor(door: { lat: number; lng: number; radiusMeters: number }, phone: { lat: number; lng: number; accuracyMeters: number }): boolean {
  const slack = Math.min(Math.max(phone.accuracyMeters, 0), DOOR_MAX_ACCURACY_METERS);
  return distanceMeters(door.lat, door.lng, phone.lat, phone.lng) - slack <= door.radiusMeters;
}
