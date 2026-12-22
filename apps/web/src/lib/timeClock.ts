import { api } from "./api";

export type ClockAction = "in" | "out" | "paid_break" | "unpaid_break" | "end_break";
export interface MyClock { on: boolean; manages: boolean; current: { startedAt: string; break: { startedAt: string; paid: boolean } | null } | null }
export interface Shift { id: string; startedAt: string; endedAt: string | null; changed: boolean; breaks: Array<{ startedAt: string; endedAt: string | null; paid: boolean }> }
export interface PersonHours { userId: string; name: string; on: boolean; left: boolean; regular: number; overtime: number; shifts: Shift[] }
export interface ShiftInput { date: string; startMinute: number; endMinute: number; unpaidBreakMinutes: number }

const base = (id: string) => `/api/businesses/${id}/time-clock`;
export const timeClock = {
  mine: (id: string) => api<MyClock>(base(id)),
  tap: (id: string, action: ClockAction) => api<MyClock>(base(id), { method: "POST", body: { action } }),
  hours: (id: string, from: string, to: string, all: boolean) => api<{ people: PersonHours[] }>(`${base(id)}/hours?from=${from}&to=${to}${all ? "&all=true" : ""}`),
  setOn: (id: string, userId: string, on: boolean) => api(`${base(id)}/people/${userId}`, { method: "PUT", body: { on } }),
  add: (id: string, userId: string, body: ShiftInput) => api(`${base(id)}/shifts`, { method: "POST", body: { userId, ...body } }),
  change: (id: string, shiftId: string, body: ShiftInput) => api(`${base(id)}/shifts/${shiftId}`, { method: "PUT", body }),
  remove: (id: string, shiftId: string) => api(`${base(id)}/shifts/${shiftId}`, { method: "DELETE" }),
};
