import { api } from "./api";

/** The practice business for testers (fake data, never billed, nothing leaves the app). */
export interface PracticeInfo {
  practice: { id: string; createdAt: string; member: boolean; people: number } | null;
}

export type ViewPage = "workouts" | "portal";

/** Who this tab is viewing as, so the client's pages can say so and lead back. This tab only; fake names only. */
export interface Viewing { name: string; back: string; signOut: string }
const VIEW_KEY = "sas-view-as";
export const viewing = {
  start: (v: Viewing) => {
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(v));
    } catch {
      // No storage: the pages still open, without the bar.
    }
  },
  now: (): Viewing | null => {
    try {
      return JSON.parse(sessionStorage.getItem(VIEW_KEY) ?? "null") as Viewing | null;
    } catch {
      return null;
    }
  },
  end: () => {
    try {
      sessionStorage.removeItem(VIEW_KEY);
    } catch {
      // Nothing was kept.
    }
  },
};

export const practice = {
  /** For the No SAS Business admin. */
  info: () => api<PracticeInfo>("/api/practice-business"),
  create: () => api<{ id: string; missed: string[] }>("/api/practice-business", { method: "POST", body: {} }),
  /** A fake client's own pages, with no emailed code. */
  viewAs: (businessId: string, clientId: string, page: ViewPage) => api<{ path: string; signOut: string }>(`/api/businesses/${businessId}/practice/view-as`, { method: "POST", body: { clientId, page } }),
  /** Training appointments and types, added to what's there. */
  training: (businessId: string) => api<{ missed: string[]; appointments: number }>(`/api/businesses/${businessId}/practice/training`, { method: "POST", body: {} }),
  /** Any owner of the practice business: a fresh one with new fake data and the same people. */
  reset: (businessId: string) => api<{ id: string; missed: string[] }>(`/api/businesses/${businessId}/practice/reset`, { method: "POST", body: {} }),
};
