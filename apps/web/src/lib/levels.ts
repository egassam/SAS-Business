import { api } from "./api";

export interface Level { id: string; name: string }
export interface LevelReached { id: string; levelId: string; name: string; reachedOn: string }

const at = (b: string) => `/api/businesses/${b}`;
export const levels = {
  list: async (b: string) => (await api<{ levels: Level[] }>(`${at(b)}/levels`)).levels,
  add: (b: string, name: string) => api(`${at(b)}/levels`, { body: { name } }),
  start: (b: string, starter: string) => api(`${at(b)}/levels`, { body: { starter } }),
  rename: (b: string, id: string, name: string) => api(`${at(b)}/levels/${id}`, { method: "PUT", body: { name } }),
  order: (b: string, ids: string[]) => api(`${at(b)}/levels-order`, { method: "PUT", body: { ids } }),
  remove: (b: string, id: string) => api(`${at(b)}/levels/${id}`, { method: "DELETE" }),
  history: async (b: string, clientId: string) => (await api<{ history: LevelReached[] }>(`${at(b)}/clients/${clientId}/levels`)).history,
  set: async (b: string, clientId: string, levelId: string, reachedOn: string) => (await api<{ history: LevelReached[] }>(`${at(b)}/clients/${clientId}/levels`, { body: { levelId, reachedOn } })).history,
  unset: async (b: string, clientId: string, entryId: string) => (await api<{ history: LevelReached[] }>(`${at(b)}/clients/${clientId}/levels/${entryId}`, { method: "DELETE" })).history,
};
