import { api } from "./api";

export interface WaitlistEntry {
  id: string;
  clientId: string | null;
  clientVisible: boolean;
  name: string;
  hasEmail: boolean;
  email: string | null;
  phone: string | null;
  serviceId: string;
  serviceName: string;
  staffUserId: string | null;
  staffName: string | null;
  fromDate: string;
  toDate: string;
  times: string[];
  source: "online" | "staff";
  offers: number;
}

export interface WaitlistSettings {
  enabled: boolean;
  cutoffHours: number;
  bookingEnabled: boolean;
  canManage: boolean;
}

export interface Openings {
  date: string;
  bookingOff: boolean;
  bookingPath: string | null;
  services: Array<{ id: string; name: string; durationMinutes: number; times: number[] }>;
}

const b = (id: string) => `/api/businesses/${id}`;
export const waitlist = {
  settings: (id: string) => api<WaitlistSettings>(`${b(id)}/waitlist/settings`),
  saveSettings: (id: string, body: { enabled: boolean; cutoffHours: number }) => api(`${b(id)}/waitlist/settings`, { method: "PUT", body }),
  list: (id: string) => api<{ entries: WaitlistEntry[] }>(`${b(id)}/waitlist`),
  add: (id: string, body: { clientId: string; serviceId: string; staffUserId: string | null; fromDate: string; toDate: string; times: string[] }) =>
    api<{ id: string }>(`${b(id)}/waitlist`, { body }),
  remove: (id: string, entryId: string) => api(`${b(id)}/waitlist/${entryId}/remove`, { body: {} }),
  openings: (id: string, date: string) => api<Openings>(`${b(id)}/openings?date=${date}`),
};
