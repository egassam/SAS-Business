import type { BrandPalette, LateAction } from "@sas/core";
import { api } from "./api";

export interface ClassSettings {
  cancelHours: number;
  lateAction: LateAction;
  lateFeeCents: number;
  daysAhead: number;
  maxBooked: number;
  online: boolean;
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
  pay: "none" | "card" | "desk";
  priceCents: number;
  refunded: boolean;
  refundDue: boolean;
  feeCharged: boolean;
  visitUsed: boolean;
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
  saveSettings: (id: string, body: { cancelHours: number; lateAction: LateAction; lateFeeCents: number; daysAhead: number; maxBooked: number; online: boolean }) =>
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
  book: (id: string, classId: string, date: string, body: { clientId: string; waitlist?: boolean; override?: boolean; asDropin?: boolean }) =>
    api<{ id: string; status: "booked" | "waitlist"; kind: "member" | "dropin" }>(`${b(id)}/class-sessions/${classId}/${date}/bookings`, { body }),
  act: (id: string, bookingId: string, action: "cancel" | "late-cancel" | "attended" | "no-show" | "undo" | "refund", waive = false) =>
    api<{ ok: true; rule?: "fee" | "visit" | null; gaveSpot?: number }>(`${b(id)}/class-bookings/${bookingId}/${action}`, { body: { waive } }),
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
  cancelHours: number;
  cardPayments: boolean;
  publishableKey: string | null;
  feeBps: number;
  surchargeNotice: string | null;
  joinPath: string;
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
  className: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  status: RosterPerson["status"] | "failed";
  pay: "none" | "card" | "desk";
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
