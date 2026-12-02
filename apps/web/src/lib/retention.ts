import type { RetentionNumbers, RetentionStatus } from "@sas/core";
import { api } from "./api";

export interface BringBackClient extends RetentionStatus {
  clientId: string;
  name: string;
  phone: string | null;
  email: string | null;
}

export interface NextVisit extends RetentionStatus {
  suggestedDate: string;
  serviceId: string | null;
  staffUserId: string | null;
}

export const retention = {
  list: (businessId: string) =>
    api<{ today: string; clients: BringBackClient[]; notSuggested: Array<{ clientId: string; name: string }>; numbers: RetentionNumbers }>(`/api/businesses/${businessId}/retention`),
  client: (businessId: string, clientId: string) => api<NextVisit>(`/api/businesses/${businessId}/retention/${clientId}`),
  summary: (businessId: string) => api<{ due: number; late: number }>(`/api/businesses/${businessId}/retention/summary`),
  set: (businessId: string, clientId: string, action: "skip" | "off" | "on") => api(`/api/businesses/${businessId}/retention/${clientId}`, { body: { action } }),
};

/** "every 4 weeks", "every 10 days", "every 3 months". */
export function howOften(days: number): string {
  if (days >= 56 && days % 30 <= 5) return `every ${Math.round(days / 30)} months`;
  if (days % 7 === 0) return days === 7 ? "every week" : `every ${days / 7} weeks`;
  return `every ${days} days`;
}

/** "Due in 3 days", "Due today", "7 days past their usual time". */
export function lateText(daysLate: number): string {
  if (daysLate < -1) return `Due in ${-daysLate} days`;
  if (daysLate === -1) return "Due tomorrow";
  if (daysLate === 0) return "Due today";
  return `${daysLate} ${daysLate === 1 ? "day" : "days"} past their usual time`;
}

/** The new-appointment form, filled in for someone's next visit. */
export function bookLink(v: { clientId: string; date?: string; serviceId?: string | null; staffUserId?: string | null }): string {
  const q = new URLSearchParams({ client: v.clientId });
  if (v.date) q.set("date", v.date);
  if (v.serviceId) q.set("service", v.serviceId);
  if (v.staffUserId) q.set("staff", v.staffUserId);
  return `/schedule/new?${q}`;
}
