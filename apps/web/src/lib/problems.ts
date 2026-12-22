import { guideForPath } from "@sas/core";
import { api, apiInBackground } from "./api";

export interface MyReport { id: string; screen: string; message: string; answer: string | null; state: "open" | "done"; createdAt: string }
export interface AdminReport { id: string; business: string; role: string | null; screen: string; message: string; answer: string; state: "open" | "done"; createdAt: string }
export interface ServiceStatus { down: Array<{ service: "cards" | "email"; since: string }>; notice: string | null }

export const problems = {
  send: (businessId: string, screen: string, message: string) => api("/api/problem-reports", { method: "POST", body: { businessId, screen, message } }),
  mine: (id: string) => api<{ reports: MyReport[] }>(`/api/businesses/${id}/problem-reports/mine`),
  all: () => api<{ reports: AdminReport[]; notice: { message: string; since: string } | null }>("/api/platform/problem-reports"),
  answer: (id: string, body: { answer: string; done: boolean }) => api(`/api/platform/problem-reports/${id}`, { method: "PUT", body }),
  notice: (message: string | null) => api("/api/platform/notice", { method: "PUT", body: { message } }),
  /** Checked by a timer. */
  status: (id: string) => apiInBackground<ServiceStatus>(`/api/businesses/${id}/service-status`),
};

/** A screen's path in words, like "Clients and their details", with the path when there's no guide for it. */
export const screenName = (path: string) => (path === "/" ? "Home" : (guideForPath(path)?.title ?? path));
