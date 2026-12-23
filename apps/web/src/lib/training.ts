import type { Measure, SetEntry, TrainingVisit, VisitExercise } from "@sas/core";
import { api, ApiError } from "./api";

/** The trainer's form after a personal training visit (owner, 2026-12-23). */
export interface TrainingVisitForm {
  id: string;
  clientId: string;
  clientName: string;
  appointmentId: string | null;
  visitDate: string;
  author: string;
  finishedAt: string | null;
  finishedBy: string | null;
  content: TrainingVisit;
  canWrite: boolean;
  additions: Array<{ author: string; text: string; createdAt: string }>;
  /** The client's last finished visit before this one. */
  last: { id: string; date: string; next: string; homework: string; pain: string; body: string } | null;
  /** Only while it's a draft. */
  draft: {
    goals: { formId: string; goals: string[]; details: string; targetDate: string } | null;
    exercises: Array<{ id: string; name: string; measure: Measure }>;
    lastTimes: Record<string, { day: string; sets: SetEntry[] }>;
    logged: VisitExercise[];
    /** Measurements are for people 18 or older: ask when there's no date of birth. */
    measures: "ok" | "ask" | "minor";
  } | null;
}
/** What the client sees of a finished visit. */
export interface ClientVisit { id: string; date: string; trainer: string; exercises: Array<{ name: string; sets: string }>; next: string; homework: string }

const at = (b: string, id = "") => `/api/businesses/${b}/training-visits${id && `/${id}`}`;
export const training = {
  url: at,
  /** Starts the visit's form, or opens the one it already has: the form's id. */
  start: async (b: string, v: { clientId: string; appointmentId?: string; date?: string }) => {
    try {
      return (await api<{ id: string }>(at(b), { body: { clientId: v.clientId, ...(v.appointmentId ? { appointmentId: v.appointmentId, visitDate: v.date } : {}) } })).id;
    } catch (err) {
      if (err instanceof ApiError && err.code === "note_exists") return err.data.noteId as string;
      throw err;
    }
  },
  get: (b: string, id: string) => api<TrainingVisitForm>(at(b, id)),
  finish: (b: string, id: string) => api<{ sets: number }>(`${at(b, id)}/finish`, { body: {} }),
  add: (b: string, id: string, text: string) => api(`${at(b, id)}/additions`, { body: { text } }),
  remove: (b: string, id: string) => api(at(b, id), { method: "DELETE" }),
};
