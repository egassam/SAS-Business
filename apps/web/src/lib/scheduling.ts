import { api } from "./api";

import type { LessonAttendance, MissedChoice, PatchTestStatus, Recurrence, ServicePlace } from "@sas/core";

export interface Visit {
  appointmentId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  staffUserId: string;
  clientId: string;
  clientName: string;
  serviceName: string | null;
  repeating: boolean;
  recurrence: Recurrence | null;
  serviceId: string | null;
  summary: string;
  duringTimeOff?: boolean;
  saleId?: string | null;
  note?: { id: string; signed: boolean } | null;
  /** Personal training: the trainer's visit form instead of a SOAP note. */
  training?: boolean;
  visitForm?: { id: string; finished: boolean } | null;
  /** A lesson: attendance, a lesson note and make-ups (owner, 2026-12-24). */
  lesson?: boolean;
  /** Lashes, brows, waxing or tanning. */
  beauty?: boolean;
  /** A patch test that's missing, old or went badly: a warning only. */
  patchTest?: Exclude<PatchTestStatus, "ok"> | null;
  lessonMark?: { attendance: LessonAttendance | null; missedChoice: MissedChoice | null; note: boolean } | null;
  /** The missed lesson this visit makes up; `paid`: it was already paid for, so this costs nothing. */
  makeup?: { date: string; paid: boolean } | null;
  noShow?: boolean;
  formsNeeded?: boolean;
  /** Another provider's visit: time only, no client details. */
  busy?: boolean;
  /** The online booking deposit: on account (paid), used at checkout (applied), kept or refunded (cents: what was kept or refunded). */
  deposit?: { cents: number; status: "paid" | "applied" | "kept" | "refunded" } | null;
  /** The no-show's fee, when one was charged. */
  noShowFee?: { id: string; feeCents: number; feeStatus: "owed" | "paid" | "waived" | "invoiced" } | null;
  /** A client billed monthly: waiting for the month's invoice, on one, or paid there. */
  billing?: { status: "monthly" | "invoiced" | "paid"; invoiceId: string | null } | null;
  servicePriceCents?: number;
  serviceTaxable?: boolean;
  /** The room it's in (null: none, or booked before the business added rooms). */
  roomId?: string | null;
  roomName?: string | null;
  /** Where the job is (businesses that use job addresses). */
  address?: { id: string; label: string; address: string } | null;
  /** At the client's address, at the business, or by phone or video. */
  place?: ServicePlace;
  /** Only for the owner and the staff on the job. */
  accessNotes?: string | null;
  /** A busy time from someone's own calendar (calendar sync): its title only for its own person. */
  personal?: { title: string | null };
  /** Time set aside to answer form-check videos: yours, or someone else's. */
  videoTime?: "mine" | "theirs";
  /** Workouts are on and the person signed in sees this client's. */
  workouts?: boolean;
}

/** One of a client's visits, for the client's visit list. */
export interface ClientVisit {
  appointmentId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  staffUserId: string;
  serviceName: string | null;
  status: "booked" | "past" | "checked_out" | "no_show" | "late_cancel" | "cancelled" | "skipped";
  repeats: string;
}
export interface ClientVisits {
  today: string;
  upcoming: ClientVisit[];
  past: ClientVisit[];
  more: boolean;
}

export interface BusyTime {
  id: string;
  userId: string;
  date: string;
  startMinute: number;
  durationMinutes: number;
  title: string | null;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  email: string;
  /** A student whose parent is the contact. */
  parentName?: string;
}

export interface Service {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number;
  taxable: boolean;
  /** Who does it (a specialty), or null for anyone. */
  specialty?: string | null;
  /** Personal training: its visits get the training forms. */
  training?: boolean;
  /** A lesson: its visits get attendance and a lesson note. */
  lesson?: boolean;
  /** Lashes, brows, waxing or tanning: its visits ask for the beauty form; and whether it needs a patch test. */
  beauty?: boolean;
  patchTest?: boolean;
  /** Where it happens (businesses that use job addresses); only "client" asks for an address. */
  place?: ServicePlace;
  /** Whether it needs a room, and which rooms it can use (empty: any room). */
  usesRoom?: boolean;
  roomIds?: string[];
  /** A deposit for online booking: a dollar amount (cents) or a percent of the price. */
  deposit?: { kind: "amount" | "percent"; value: number } | null;
}

export interface Room {
  id: string;
  name: string;
  /** Closed rooms take no new visits. */
  active: boolean;
}

export interface StaffMember {
  id: string;
  name: string;
  role: string;
  specialty?: string | null;
}

/** The lengths to choose from, always including the visit's or service's own (50 minutes, for example). */
export const lengthChoices = (...own: number[]) => [...new Set([15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240, ...own])].sort((a, b) => a - b);

export interface ConflictInfo {
  date: string;
  time: string;
  with: "staff" | "client";
}

export const scheduling = {
  visits: (b: string, from: string, to: string) => api<{ visits: Visit[]; timeOff?: Array<{ id: string; userId: string; startDate: string; endDate: string; label: string }>; busyTimes?: BusyTime[]; videoTimes?: Array<Omit<BusyTime, "title">> }>(`/api/businesses/${b}/appointments?from=${from}&to=${to}`),
  clients: (b: string) => api<{ clients: Client[] }>(`/api/businesses/${b}/clients`),
  clientVisits: (b: string, clientId: string) => api<ClientVisits>(`/api/businesses/${b}/clients/${clientId}/visits`),
  services: (b: string) => api<{ services: Service[]; teamSpecialties?: string[] }>(`/api/businesses/${b}/services`),
  staff: (b: string) => api<{ staff: StaffMember[] }>(`/api/businesses/${b}/staff`),
};

export const rooms = {
  list: (b: string) => api<{ rooms: Room[] }>(`/api/businesses/${b}/rooms`),
  add: (b: string, name: string) => api<{ id: string }>(`/api/businesses/${b}/rooms`, { body: { name } }),
  update: (b: string, roomId: string, body: { name: string; active: boolean }) => api(`/api/businesses/${b}/rooms/${roomId}`, { method: "PUT", body }),
  serviceRooms: (b: string, serviceId: string, body: { usesRoom: boolean; roomIds: string[] }) => api(`/api/businesses/${b}/services/${serviceId}/rooms`, { method: "PUT", body }),
  /** roomId null: the first free room the service can use. */
  setVisitRoom: (b: string, appointmentId: string, roomId: string | null) =>
    api<{ roomId: string | null; roomName: string | null }>(`/api/businesses/${b}/appointments/${appointmentId}/room`, { method: "PUT", body: { roomId } }),
};

/** For a repeating booking that would double-book: the dates it could skip to book the rest. */
export interface SkipPlan {
  possible: boolean;
  dates: string[];
  /** Never-ending series it keeps clashing with (skipping can't fix those). */
  forever: Array<{ date: string; with: "staff" | "client" }>;
  tooMany: boolean;
}

/** "Dec 15, 2026, Jan 5, 2027 and 3 more": a short list of skipped dates for a message. */
export function skippedSummary(dates: string[], shown = 5, fmt: (d: string) => string = (d) => d): string {
  const head = dates.slice(0, shown).map(fmt);
  const rest = dates.length - head.length;
  if (rest > 0) return `${head.join(", ")} and ${rest} more`;
  return head.length > 1 ? `${head.slice(0, -1).join(", ")} and ${head.at(-1)}` : head.join("");
}
