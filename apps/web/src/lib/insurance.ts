import { useEffect, useState } from "react";
import type { ClaimAnswer, ClaimDetails, ClaimPayer, ClaimPerson, ClaimProblem, ClaimStatus, PolicyDetails } from "@sas/core";
import { api, ApiError } from "./api";

export interface Payer extends ClaimPayer { id: string; phone: string }
export interface Code { id: string; code: string; modifiers: string[]; label: string; chargeCents: number; units: number; serviceId: string | null }
export interface ClaimItem { id: string; number: number; status: ClaimStatus; sentOn: string | null; totalCents: number; paidCents: number; second: boolean; clientId: string; clientName: string; payer: string; waitingDays: number | null }
export interface InsuranceHome { today: string; payers: Payer[]; codes: Code[]; services: Array<{ id: string; name: string }>; print: { x: number; y: number }; claims: ClaimItem[] }
export interface Policy { id: string; payerId: string; payer: string; rank: 1 | 2; details: PolicyDetails }
export interface Visit { key: string; date: string; service: string; serviceId: string | null; providerId: string; billed: boolean; note: { diagnoses: string[]; services: Array<{ code: string; modifiers: string[]; chargeCents: number; units: number }> } | null }
export interface ClientInsuranceData {
  name: string; patient: ClaimPerson; patientSaved: boolean; policies: Policy[]; visits: Visit[]; providers: Array<{ id: string; name: string }>;
  claims: Array<{ id: string; number: number; status: ClaimStatus; sentOn: string | null; totalCents: number }>; hasLast: boolean; start: ClaimDetails;
}
export interface Answer extends ClaimAnswer { id: string; date: string; method: "check" | "bank"; note: string }
export interface ClaimData {
  id: string; number: number; status: ClaimStatus; sentOn: string | null; today: string; clientId: string; clientName: string; policyId: string; payer: string; details: ClaimDetails; totalCents: number; priorPaidCents: number; problems: ClaimProblem[]; openCents: number;
  firstClaim: { id: string; number: number } | null; secondClaim: { id: string; number: number } | null; answers: Answer[];
}

const base = (b: string) => `/api/businesses/${b}/insurance`;
export const insurance = {
  home: (b: string) => api<InsuranceHome>(base(b)),
  savePrint: (b: string, body: { x: number; y: number }) => api(`${base(b)}/print`, { method: "PUT", body }),
  savePayer: (b: string, id: string | null, body: Omit<Payer, "id">) => api(`${base(b)}/payers${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body }),
  removePayer: (b: string, id: string) => api(`${base(b)}/payers/${id}`, { method: "DELETE" }),
  saveCode: (b: string, id: string | null, body: Omit<Code, "id">) => api(`${base(b)}/codes${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body }),
  removeCode: (b: string, id: string) => api(`${base(b)}/codes/${id}`, { method: "DELETE" }),
  client: (b: string, c: string) => api<ClientInsuranceData>(`${base(b)}/clients/${c}`),
  saveBilling: (b: string, c: string, body: ClaimPerson) => api(`${base(b)}/clients/${c}/billing`, { method: "PUT", body }),
  savePolicy: (b: string, c: string, id: string | null, body: { payerId: string; rank: 1 | 2; details: PolicyDetails }) => api(id ? `${base(b)}/policies/${id}` : `${base(b)}/clients/${c}/policies`, { method: id ? "PUT" : "POST", body }),
  endPolicy: (b: string, id: string) => api(`${base(b)}/policies/${id}`, { method: "DELETE" }),
  newClaim: (b: string, policyId: string, details: ClaimDetails) => api<{ id: string }>(`${base(b)}/claims`, { body: { policyId, details } }),
  claim: (b: string, id: string) => api<ClaimData>(`${base(b)}/claims/${id}`),
  saveClaim: (b: string, id: string, details: ClaimDetails) => api(`${base(b)}/claims/${id}`, { method: "PUT", body: details }),
  deleteClaim: (b: string, id: string) => api(`${base(b)}/claims/${id}`, { method: "DELETE" }),
  send: (b: string, id: string) => api(`${base(b)}/claims/${id}/send`, { method: "POST", body: {} }),
  setStatus: (b: string, id: string, to: "draft" | "closed" | "open") => api(`${base(b)}/claims/${id}/status`, { method: "POST", body: { to } }),
  answer: (b: string, id: string, body: Omit<Answer, "id">) => api<{ status: ClaimStatus; secondId: string | null }>(`${base(b)}/claims/${id}/answers`, { method: "POST", body }),
  removeAnswer: (b: string, id: string, answerId: string) => api(`${base(b)}/claims/${id}/answers/${answerId}`, { method: "DELETE" }),
  file: (b: string, id: string, file: "form.pdf" | "summary.pdf") => `${base(b)}/claims/${id}/${file}`,
};

export const errText = (e: unknown, other: string) => (e instanceof ApiError ? e.message : other);
export const dollars = (cents: number) => (cents ? (cents / 100).toFixed(2) : "");

/** Loads something when the screen opens, and again on reload(). */
export function useLoad<T>(get: (() => Promise<T>) | null, key: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let current = true;
    get?.()
      .then((r) => current && (setData(r), setError(null)))
      .catch((e) => current && setError(errText(e, "Could not load.")));
    return () => {
      current = false;
    };
    // `key` says what's loaded; `get` is a new function on every draw.
  }, [key, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}
