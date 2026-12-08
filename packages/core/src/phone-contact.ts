/**
 * How clients may reach the business by phone (owner, 2026-12-08: "I only accept text"). Every
 * client-facing message that gives the phone number uses these words: "call", "text" or "call or text".
 */
export const PHONE_VIA = ["call", "text", "both"] as const;
export type PhoneVia = (typeof PHONE_VIA)[number];

export const PHONE_VIA_LABELS: Record<PhoneVia, string> = {
  call: "Call",
  text: "Text only",
  both: "Call or text",
};

/** "call", "text" or "call or text" (anything unknown reads as "call", as before the setting). */
export function phoneVerb(via: string | null | undefined): string {
  return via === "text" ? "text" : via === "both" ? "call or text" : "call";
}

/** "text (785) 555-0100": how to reach the business, lower case to go mid-sentence. */
export function reachBy(via: string | null | undefined, phone: string): string {
  return `${phoneVerb(via)} ${phone}`;
}

/** "Text (785) 555-0100": the same at the start of a sentence. */
export function ReachBy(via: string | null | undefined, phone: string): string {
  const s = reachBy(via, phone);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The link for the phone number: sms: for text only, tel: otherwise. */
export function phoneHref(via: string | null | undefined, phone: string): string {
  const digits = phone.replace(/[^\d+]/g, "");
  return via === "text" ? `sms:${digits}` : `tel:${digits}`;
}
