import type { SoapContent } from "@sas/core";
import { api } from "./api";

export interface Note {
  id: string;
  clientId: string;
  clientName: string;
  appointmentId: string | null;
  visitDate: string | null;
  createdAt: string;
  updatedAt: string;
  author: string;
  signedAt: string | null;
  signedBy: string | null;
  content: SoapContent;
  addenda: Array<{ author: string; text: string; createdAt: string }>;
  canWrite: boolean;
}

export interface ClientDetail {
  id: string;
  name: string;
  phone: string;
  email: string;
  emailReminders: boolean;
  /** The client agreed to text reminders. */
  textOk: boolean;
  marketingEmails: boolean;
  /** An organization: staff may book it at overlapping times, each with a different staff member. */
  multiBooking: boolean;
  /** "MM-DD", or "" when not added. */
  birthday: string;
  referredBy: { id: string; name: string } | null;
  /** Front desk view: no notes or clinical details. */
  limited?: boolean;
  /** Open through emergency access (until when), or null. */
  emergency?: { id: string; expiresAt: string } | null;
  noShows: string[];
  lateCancels: string[];
  fees: Array<{ id: string; kind: "no_show" | "late_cancel"; date: string; cents: number; status: "owed" | "paid" | "waived" | "invoiced" }>;
  notes: Array<{ id: string; date: string; signed: boolean; preview: string }>;
}

export const notes = {
  get: (b: string, id: string) => api<Note>(`/api/businesses/${b}/notes/${id}`),
  client: (b: string, id: string) => api<ClientDetail>(`/api/businesses/${b}/clients/${id}`),
};
