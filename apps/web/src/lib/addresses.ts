import { api } from "./api";

/** A client's job addresses (owner, 2026-12-24). */
export interface JobAddress {
  id: string;
  label: string;
  address: string;
  main: boolean;
  accessNotes: string;
  /** There are access notes, but only the owner and the staff on that job can read them. */
  notesHidden: boolean;
}
export interface AddressInput { label: string; address: string; accessNotes?: string; main?: boolean }

type List = { addresses: JobAddress[] };
const at = (b: string, c: string) => `/api/businesses/${b}/clients/${c}/addresses`;
export const addresses = {
  list: (b: string, c: string) => api<List>(at(b, c)).then((r) => r.addresses),
  add: (b: string, c: string, body: AddressInput) => api<List & { id: string }>(at(b, c), { body }),
  save: (b: string, c: string, id: string, body: AddressInput) => api<List>(`${at(b, c)}/${id}`, { method: "PUT", body }),
  remove: (b: string, c: string, id: string) => api<List>(`${at(b, c)}/${id}`, { method: "DELETE" }),
  setVisit: (b: string, appointmentId: string, addressId: string | null) => api(`/api/businesses/${b}/appointments/${appointmentId}/address`, { method: "PUT", body: { addressId } }),
};
