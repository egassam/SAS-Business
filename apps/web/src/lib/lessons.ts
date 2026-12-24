import type { LessonAttendance, LessonNote, MissedChoice } from "@sas/core";
import { api } from "./api";

/** Tutoring and music lessons (owner, 2026-12-24). */
export interface LessonStudent { id: string; name: string; parentName: string | null; last: { date: string; attendance: LessonAttendance; missedChoice: MissedChoice | null } | null; makeupsOwed: number }
export interface OwedLesson { id: string; date: string }
export interface ListedLesson {
  id: string; appointmentId: string; date: string; attendance: LessonAttendance | null; missedChoice: MissedChoice | null; madeUp: boolean; madeUpOn: string | null; teacher: string;
  /** Left out for the front desk. */
  note?: LessonNote | null;
  shared?: boolean;
}
export interface StudentRecord { name: string; notes: boolean; clientPage: boolean; makeupsOwed: OwedLesson[]; lessons: ListedLesson[] }
export interface LessonDetail {
  appointmentId: string; date: string; startMinute: number; clientId: string; clientName: string; serviceName: string | null; teacher: string; repeating: boolean; today: string;
  attendance: LessonAttendance | null; missedChoice: MissedChoice | null; madeUp: boolean; priceCents: number; canMark: boolean;
  /** Null for someone who never gets the notes (the front desk). */
  note: LessonNote | null;
  hasNote: boolean;
  shared: boolean;
  last: { date: string; practice: string; covered: string } | null;
  makeup: { date: string; paid: boolean } | null;
  makeupsOwed: OwedLesson[];
}
export interface Family { parent: { id: string; name: string; open: boolean } | null; students: Array<{ id: string; name: string }> }

type At = { appointmentId: string; date: string };
const at = (b: string) => `/api/businesses/${b}`;
export const lessons = {
  path: (v: At) => `/lessons/${v.appointmentId}/${v.date}`,
  students: (b: string) => api<{ students: LessonStudent[]; lessonServices: boolean }>(`${at(b)}/lessons`),
  student: (b: string, clientId: string) => api<StudentRecord>(`${at(b)}/clients/${clientId}/lessons`),
  get: (b: string, v: At) => api<LessonDetail>(`${at(b)}/lessons/${v.appointmentId}/${v.date}`),
  mark: (b: string, v: At, attendance: LessonAttendance | null, missedChoice?: MissedChoice) =>
    api<{ feeCents: number; depositRefundFailed: boolean; lesson: LessonDetail }>(`${at(b)}/lessons/attendance`, { body: { appointmentId: v.appointmentId, date: v.date, attendance, ...(missedChoice ? { missedChoice } : {}) } }),
  save: (b: string, v: At, note: LessonNote, share: boolean) => api<LessonDetail>(`${at(b)}/lessons/note`, { method: "PUT", body: { appointmentId: v.appointmentId, date: v.date, ...note, share } }),
  makeup: (b: string, v: At, on: boolean) => api<LessonDetail>(`${at(b)}/lessons/makeup`, { body: { appointmentId: v.appointmentId, date: v.date, on } }),
  madeUp: async (b: string, lessonId: string, madeUp: boolean) => (await api<{ makeupsOwed: OwedLesson[] }>(`${at(b)}/lessons/${lessonId}/made-up`, { body: { madeUp } })).makeupsOwed,
};
export const family = {
  get: (b: string, clientId: string) => api<Family>(`${at(b)}/clients/${clientId}/family`),
  addStudent: (b: string, clientId: string, v: { name: string } | { studentId: string }) => api<Family & { id: string }>(`${at(b)}/clients/${clientId}/students`, { body: v }),
  setParent: (b: string, clientId: string, v: { name: string; phone: string; email: string } | { parentId: string }) => api<Family>(`${at(b)}/clients/${clientId}/parent`, { body: v }),
  unlink: (b: string, clientId: string) => api<Family>(`${at(b)}/clients/${clientId}/parent`, { method: "DELETE" }),
};
