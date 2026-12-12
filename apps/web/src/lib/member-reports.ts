import type { MemberStatus } from "@sas/core";
import { api } from "./api";

export interface MembersReport {
  today: string;
  months: Array<{ month: string; gained: number; lost: number; members: number; duesCents: number; failedPayments: number; failedCents: number }>;
  now: Record<MemberStatus, number>;
  owedCents: number;
}
export interface BusyReport { from: string; to: string; days: number; total: number; grid: number[][] }
export interface ClassStats { id: string; name: string; held: number; attended: number; averagePerClass: number; fillPercent: number; noShows: number; noShowPercent: number; lateCancels: number; waitlisted: number }
export interface ClassesReport { from: string; to: string; days: number; classes: ClassStats[]; instructors: ClassStats[] }
export interface AtRiskReport {
  today: string;
  days: number;
  savedDays: number;
  choices: number[];
  members: Array<{ accountId: string; clientId: string; name: string; planName: string; lastVisit: string | null; daysAway: number; pastDue: boolean }>;
}
export type ReportId = "members" | "busy" | "classes" | "at_risk";

const b = (id: string) => `/api/businesses/${id}/member-reports`;
export const memberReports = {
  members: (id: string) => api<MembersReport>(`${b(id)}/members`),
  busy: (id: string, days: number) => api<BusyReport>(`${b(id)}/busy?days=${days}`),
  classes: (id: string, days: number) => api<ClassesReport>(`${b(id)}/classes?days=${days}`),
  atRisk: (id: string, days?: number) => api<AtRiskReport>(`${b(id)}/at-risk${days ? `?days=${days}` : ""}`),
  saveSettings: (id: string, atRiskDays: number) => api<{ atRiskDays: number }>(`${b(id)}/settings`, { method: "PUT", body: { atRiskDays } }),
  exported: (id: string, report: ReportId, rows: number) => api<{ ok: true }>(`${b(id)}/exported`, { body: { report, rows } }),
};
