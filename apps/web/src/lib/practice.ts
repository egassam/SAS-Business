import { api } from "./api";

/** The practice business for testers (fake data, never billed, nothing leaves the app). */
export interface PracticeInfo {
  practice: { id: string; createdAt: string; member: boolean; people: number } | null;
}

export const practice = {
  /** For the No SAS Business admin. */
  info: () => api<PracticeInfo>("/api/practice-business"),
  create: () => api<{ id: string; missed: string[] }>("/api/practice-business", { method: "POST", body: {} }),
  /** Training appointments and types, added to what's there. */
  training: (businessId: string) => api<{ missed: string[]; appointments: number }>(`/api/businesses/${businessId}/practice/training`, { method: "POST", body: {} }),
  /** Any owner of the practice business: a fresh one with new fake data and the same people. */
  reset: (businessId: string) => api<{ id: string; missed: string[] }>(`/api/businesses/${businessId}/practice/reset`, { method: "POST", body: {} }),
};
