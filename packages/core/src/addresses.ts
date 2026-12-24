/** Job addresses (owner, 2026-12-24): where the work is done, for businesses that go to their clients. */
export const ADDRESS_MAX = 300;
export const ADDRESS_LABEL_MAX = 60;
export const ACCESS_NOTES_MAX = 500;
/** Where a service happens (owner, 2026-12-24). Only "client" asks for an address. */
export const SERVICE_PLACES = ["client", "business", "remote"] as const;
export type ServicePlace = (typeof SERVICE_PLACES)[number];
export const SERVICE_PLACE_LABELS: Record<ServicePlace, string> = { client: "At the client's address", business: "At your place", remote: "By phone or video" };

/** Where a visit is, in the client's emails, calendar and portal: an address on the visit always wins. Null when there's nothing to say. */
export function visitWhereText(v: { place: ServicePlace; address: string | null; business: string; businessAddress: string | null }): string | null {
  if (v.address) return addressLine(v.address);
  if (v.place === "remote") return SERVICE_PLACE_LABELS.remote;
  return v.place === "business" ? addressLine(v.businessAddress?.trim() || v.business) : null;
}

/** Names offered when adding one. */
export const ADDRESS_LABELS = ["Home", "Rental", "Office", "Other"] as const;

export function addressProblem(address: string): string | null {
  const a = address.trim();
  if (a.length < 5) return "Enter the address: street, city, state and ZIP code.";
  return a.length > ADDRESS_MAX ? `Keep the address under ${ADDRESS_MAX} letters.` : null;
}

/** The same place typed two ways ("12 Oak St." and "12 oak st") counts as one. */
export const sameAddress = (a: string, b: string): boolean => {
  const plain = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain(a) === plain(b);
};

/** One line, for emails, calendars and maps. */
export const addressLine = (a: string): string => a.split(/\r?\n/).map((l) => l.trim().replace(/,$/, "")).filter(Boolean).join(", ");

/**
 * Directions in the phone's own map app: only the address, never whose it is. Phones hand it straight to the app;
 * a computer opens Google Maps.
 */
export function directionsLink(address: string, userAgent: string): string {
  const q = encodeURIComponent(addressLine(address));
  if (/iPhone|iPad|iPod/i.test(userAgent)) return `maps://?daddr=${q}`;
  if (/Android/i.test(userAgent)) return `geo:0,0?q=${q}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${q}`;
}
