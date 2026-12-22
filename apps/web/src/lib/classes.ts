import type { BrandPalette, ClientVisitEvent, LateAction, VisitEmailResult } from "@sas/core";
import { api } from "./api";

export interface ClassSettings {
  cancelHours: number;
  lateAction: LateAction;
  lateFeeCents: number;
  daysAhead: number;
  maxBooked: number;
  online: boolean;
  reminderHours: number;
  publicPath: string | null;
  cardPayments: boolean;
  instructors: Array<{ id: string; name: string }>;
  rooms: Array<{ id: string; name: string }>;
  canManage: boolean;
}

export interface GymClass {
  id: string;
  name: string;
  description: string;
  instructorUserId: string;
  instructor: string;
  roomId: string | null;
  room: string;
  weekdays: number[];
  startMinute: number;
  durationMinutes: number;
  capacity: number;
  dropinCents: number;
  startsOn: string;
  endsOn: string | null;
  when: string;
  ended: boolean;
}

export type ClassBody = Omit<GymClass, "id" | "instructor" | "room" | "when" | "ended">;

export interface ClassSession {
  classId: string;
  date: string;
  name: string;
  startMinute: number;
  durationMinutes: number;
  capacity: number;
  instructor: string;
  room: string;
  booked: number;
  waiting: number;
  cancelled: boolean;
  changed: boolean;
  started: boolean;
}

export interface RosterPerson {
  id: string;
  clientId: string | null;
  name: string;
  kind: "member" | "dropin";
  status: "paying" | "booked" | "waitlist" | "cancelled" | "late_cancel" | "attended" | "no_show" | "gym_cancelled";
  pay: "none" | "card" | "desk" | "pack";
  priceCents: number;
  refunded: boolean;
  refundDue: boolean;
  feeCharged: boolean;
  visitUsed: boolean;
  fromPack: boolean;
  packWaived: boolean;
}

export interface Roster {
  classId: string;
  date: string;
  name: string;
  description: string;
  startMinute: number;
  durationMinutes: number;
  capacity: number;
  dropinCents: number;
  instructorUserId: string;
  instructor: string;
  roomId: string | null;
  room: string;
  cancelled: boolean;
  started: boolean;
  pastCutoff: boolean;
  lateAction: LateAction;
  lateFeeCents: number;
  booked: number;
  people: RosterPerson[];
}

export const STATUS_LABEL: Record<RosterPerson["status"], string> = {
  paying: "Paying now",
  booked: "Booked",
  waitlist: "Waitlist",
  cancelled: "Cancelled",
  late_cancel: "Late cancel",
  attended: "Checked in",
  no_show: "No-show",
  gym_cancelled: "Class cancelled",
};

const b = (id: string) => `/api/businesses/${id}`;
export const classes = {
  settings: (id: string) => api<ClassSettings>(`${b(id)}/classes/settings`),
  saveSettings: (id: string, body: { cancelHours: number; lateAction: LateAction; lateFeeCents: number; daysAhead: number; maxBooked: number; online: boolean; reminderHours: number }) =>
    api(`${b(id)}/classes/settings`, { method: "PUT", body }),
  list: (id: string) => api<{ today: string; classes: GymClass[] }>(`${b(id)}/classes`),
  add: (id: string, body: ClassBody) => api<{ id: string }>(`${b(id)}/classes`, { body }),
  save: (id: string, classId: string, body: ClassBody) => api(`${b(id)}/classes/${classId}`, { method: "PUT", body }),
  remove: (id: string, classId: string) => api(`${b(id)}/classes/${classId}`, { method: "DELETE" }),
  schedule: (id: string, from: string, days: number) => api<{ today: string; from: string; to: string; sessions: ClassSession[] }>(`${b(id)}/class-schedule?from=${from}&days=${days}`),
  roster: (id: string, classId: string, date: string) => api<Roster>(`${b(id)}/class-sessions/${classId}/${date}`),
  changeDate: (id: string, classId: string, date: string, body: { instructorUserId: string; roomId: string | null; startMinute: number }) =>
    api(`${b(id)}/class-sessions/${classId}/${date}`, { method: "PUT", body }),
  cancelDate: (id: string, classId: string, date: string) => api<{ ok: true; told: number; refundFailed: number }>(`${b(id)}/class-sessions/${classId}/${date}/cancel`, { body: {} }),
  restoreDate: (id: string, classId: string, date: string) => api(`${b(id)}/class-sessions/${classId}/${date}/restore`, { body: {} }),
  book: (id: string, classId: string, date: string, body: { clientId: string; waitlist?: boolean; override?: boolean; asDropin?: boolean; emailClient?: boolean }) =>
    api<{ id: string; status: "booked" | "waitlist"; kind: "member" | "dropin" | "pack"; email: VisitEmailResult | null }>(`${b(id)}/class-sessions/${classId}/${date}/bookings`, { body }),
  act: (id: string, bookingId: string, action: "cancel" | "late-cancel" | "attended" | "no-show" | "undo" | "refund", waive = false, emailClient = true) =>
    api<{ ok: true; rule?: "fee" | "visit" | null; gaveSpot?: number; email?: VisitEmailResult }>(`${b(id)}/class-bookings/${bookingId}/${action}`, { body: { waive, emailClient } }),
  /** Moves someone to another class with room; their payment or pack class goes with them. */
  move: (id: string, bookingId: string, body: { classId: string; date: string; override: boolean; emailClient: boolean }) =>
    api<{ ok: true; gaveSpot: number; email: VisitEmailResult; keptPrice: boolean }>(`${b(id)}/class-bookings/${bookingId}/move`, { body }),
  noShows: (id: string, classId: string, date: string) => api<{ ok: true; count: number }>(`${b(id)}/class-sessions/${classId}/${date}/no-shows`, { body: {} }),
};

// ---- Members (their own page) -----------------------------------------------------------------

export interface MemberClassSession {
  classId: string;
  date: string;
  name: string;
  description: string;
  startMinute: number;
  durationMinutes: number;
  instructor: string;
  spotsLeft: number;
  waiting: number;
  pastCutoff: boolean;
  bookings: Array<{ id: string; memberId: string; status: "booked" | "waitlist" }>;
}

export type MemberClasses =
  | { offered: false }
  | {
      offered: true;
      included: boolean;
      usesVisit: boolean;
      cancelHours: number;
      lateAction: LateAction;
      lateFeeCents: number;
      maxBooked: number;
      daysAhead: number;
      people: string[];
      sessions: MemberClassSession[];
    };

export const memberClasses = {
  view: (token: string) => api<MemberClasses>("/api/member/classes", { body: { token } }),
  book: (token: string, body: { memberId: string; classId: string; date: string; waitlist?: boolean }) => api<{ id: string; status: "booked" | "waitlist" }>("/api/member/classes/book", { body: { token, ...body } }),
  cancel: (token: string, bookingId: string) => api("/api/member/classes/cancel", { body: { token, bookingId } }),
};

// ---- Drop-ins (the public class page) ------------------------------------------------------------

export interface PublicClasses {
  name: string;
  palette: BrandPalette | null;
  logoUrl: string | null;
  phone: string;
  today: string;
  timezone: string;
  address: string | null;
  cancelHours: number;
  cardPayments: boolean;
  publishableKey: string | null;
  feeBps: number;
  surchargeNotice: string | null;
  joinPath: string;
  packs: PackOffer[];
  sessions: Array<{ classId: string; date: string; name: string; description: string; startMinute: number; durationMinutes: number; instructor: string; spotsLeft: number; priceCents: number; time: string }>;
}

export type DropinDone =
  | { status: "booked" | "waitlist"; link: string | null; payAtDesk: boolean }
  | { status: "action"; bookingId: string; clientSecret: string }
  | { status: "failed"; message: string };

export const publicClasses = {
  view: (slug: string) => api<PublicClasses>(`/api/classes/${encodeURIComponent(slug)}`),
  quote: (slug: string, classId: string, confirmationTokenId: string) =>
    api<{ amountCents: number; feeCents: number; totalCents: number; feeLabel: string }>(`/api/classes/${encodeURIComponent(slug)}/quote`, { body: { classId, confirmationTokenId } }),
  book: (slug: string, body: { classId: string; date: string; name: string; email: string; phone: string; waitlist?: boolean; confirmationTokenId?: string }) =>
    api<DropinDone>(`/api/classes/${encodeURIComponent(slug)}/book`, { body }),
  finish: (slug: string, bookingId: string) => api<DropinDone>(`/api/classes/${encodeURIComponent(slug)}/finish`, { body: { bookingId } }),
};

export interface DropinBooking {
  business: string;
  palette: BrandPalette | null;
  phone: string;
  classId: string;
  timezone: string;
  address: string | null;
  className: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  status: RosterPerson["status"] | "failed";
  pay: "none" | "card" | "desk" | "pack";
  priceCents: number;
  paidCents: number;
  refunded: boolean;
  canCancel: boolean;
  cancelHours: number;
  classesPath: string | null;
}

export const dropinBooking = {
  view: (token: string) => api<DropinBooking>("/api/class-booking/view", { body: { token } }),
  cancel: (token: string) => api<{ ok: true; refundedCents: number }>("/api/class-booking/cancel", { body: { token } }),
};

// ---- Class packs (owner, 2026-12-17) ------------------------------------------------------------

export interface PackType {
  id: string;
  name: string;
  classes: number;
  priceCents: number;
  /** Days the pack lasts from purchase (null: never expires). */
  validDays: number | null;
  online: boolean;
  active: boolean;
}
export type PackTypeBody = Omit<PackType, "id">;
export type PackOffer = Pick<PackType, "id" | "name" | "classes" | "priceCents" | "validDays">;

export interface ClassPack {
  id: string;
  clientId: string;
  client: string;
  name: string;
  classes: number;
  left: number;
  used: number;
  priceCents: number;
  paidCents: number;
  pay: "card" | "desk";
  boughtOn: string;
  expiresOn: string | null;
  status: "active" | "closed";
  refundedClasses: number;
  refundCents: number;
  keptClasses: number;
  closedOn: string | null;
}

export const DESK_METHODS = [
  { value: "cash", label: "Cash" },
  { value: "card_external", label: "Card (card machine)" },
  { value: "check", label: "Check" },
  { value: "venmo", label: "Venmo" },
  { value: "cashapp", label: "Cash App" },
  { value: "other", label: "Other" },
] as const;
export type DeskMethod = (typeof DESK_METHODS)[number]["value"];

export const classPacks = {
  types: (id: string) => api<{ types: PackType[]; canManage: boolean }>(`${b(id)}/class-pack-types`),
  addType: (id: string, body: PackTypeBody) => api<{ id: string }>(`${b(id)}/class-pack-types`, { body }),
  saveType: (id: string, typeId: string, body: PackTypeBody) => api(`${b(id)}/class-pack-types/${typeId}`, { method: "PUT", body }),
  list: (id: string, o: { clientId?: string; all?: boolean } = {}) =>
    api<{ packs: ClassPack[]; canRefund: boolean }>(`${b(id)}/class-packs?${o.clientId ? `clientId=${o.clientId}&` : ""}${o.all ? "all=1" : ""}`),
  sell: (id: string, body: { clientId: string; typeId: string; method: DeskMethod }) => api<{ id: string; emailed: boolean }>(`${b(id)}/class-packs`, { body }),
  sendLink: (id: string, packId: string) => api(`${b(id)}/class-packs/${packId}/send-link`, { body: {} }),
  refund: (id: string, packId: string, method?: DeskMethod) =>
    api<{ ok: true; classes: number; refundedCents: number }>(`${b(id)}/class-packs/${packId}/refund`, { body: method ? { method } : {} }),
};

export type PackDone = { status: "active"; link: string | null } | { status: "action"; packId: string; clientSecret: string } | { status: "failed"; message: string };

export const publicPacks = {
  quote: (slug: string, typeId: string, confirmationTokenId: string) =>
    api<{ amountCents: number; feeCents: number; totalCents: number; feeLabel: string }>(`/api/classes/${encodeURIComponent(slug)}/pack/quote`, { body: { typeId, confirmationTokenId } }),
  buy: (slug: string, body: { typeId: string; name: string; email: string; phone: string; confirmationTokenId: string }) =>
    api<PackDone>(`/api/classes/${encodeURIComponent(slug)}/pack/buy`, { body }),
  finish: (slug: string, packId: string) => api<PackDone>(`/api/classes/${encodeURIComponent(slug)}/pack/finish`, { body: { packId } }),
};

export interface PackPage {
  business: string;
  palette: BrandPalette | null;
  phone: string;
  name: string;
  classes: number;
  left: number;
  expiresOn: string | null;
  status: "active" | "closed";
  today: string;
  refundedClasses: number;
  keptClasses: number;
  cancelHours: number;
  classesPath: string | null;
  bookings: Array<{ id: string; className: string; date: string; startMinute: number; status: RosterPerson["status"] | "failed"; upcoming: boolean; canCancel: boolean }>;
  sessions: Array<{ classId: string; date: string; name: string; description: string; startMinute: number; durationMinutes: number; instructor: string; spotsLeft: number; booked: boolean }>;
}

export const packPage = {
  view: (token: string) => api<PackPage>("/api/class-pack/view", { body: { token } }),
  book: (token: string, body: { classId: string; date: string; waitlist?: boolean }) => api<{ id: string; status: "booked" | "waitlist"; left: number }>("/api/class-pack/book", { body: { token, ...body } }),
  cancel: (token: string, bookingId: string) => api<{ ok: true; left: number }>("/api/class-pack/cancel", { body: { token, bookingId } }),
};

/** A booked class as a calendar entry: the same id on the booking screen and from the emailed link, so a calendar keeps one. */
export const classEvent = (c: { classId: string; date: string; startMinute: number; durationMinutes: number; className: string }, b: { business: string; timezone: string; address: string | null; phone: string }): ClientVisitEvent => ({
  kind: "class", uid: `class-${c.classId}-${c.date}@nosasbusiness`, date: c.date, startMinute: c.startMinute, durationMinutes: c.durationMinutes, serviceName: c.className,
  timezone: b.timezone, business: b.business, address: b.address, note: `To cancel, use the link in your email${b.phone ? ` or call ${b.phone}` : ""}.`,
});
