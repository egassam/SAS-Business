import { api } from "./api";

import type { Recurrence } from "@sas/core";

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
  noShow?: boolean;
  formsNeeded?: boolean;
  /** Another provider's visit: time only, no client details. */
  busy?: boolean;
  /** The no-show's fee, when one was charged. */
  noShowFee?: { id: string; feeCents: number; feeStatus: "owed" | "paid" | "waived" } | null;
  servicePriceCents?: number;
  serviceTaxable?: boolean;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  email: string;
}

export interface Service {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number;
  taxable: boolean;
  /** Who does it (a specialty), or null for anyone. */
  specialty?: string | null;
}

export interface StaffMember {
  id: string;
  name: string;
  role: string;
  specialty?: string | null;
}

export interface ConflictInfo {
  date: string;
  time: string;
  with: "staff" | "client";
}

export const scheduling = {
  visits: (b: string, from: string, to: string) => api<{ visits: Visit[]; timeOff?: Array<{ id: string; userId: string; startDate: string; endDate: string; label: string }> }>(`/api/businesses/${b}/appointments?from=${from}&to=${to}`),
  clients: (b: string) => api<{ clients: Client[] }>(`/api/businesses/${b}/clients`),
  services: (b: string) => api<{ services: Service[]; teamSpecialties?: string[] }>(`/api/businesses/${b}/services`),
  staff: (b: string) => api<{ staff: StaffMember[] }>(`/api/businesses/${b}/staff`),
};
