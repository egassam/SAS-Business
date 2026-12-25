import type { HrKind, HrOfferDetails, HrOfferState, HrOfferStatus, HrPayRates, HrSignature } from "@sas/core";
import { api, type BrandPalette } from "./api";
import { openPosted } from "./hr";

export interface HrOfferSummary {
  id: string;
  kind: HrKind;
  name: string;
  jobTitle: string;
  startDate: string;
  replyBy: string;
  status: HrOfferStatus;
  state: HrOfferState;
  sentAt: string;
  answeredAt: string | null;
}

type Signed = HrSignature & { signedOn: string };

export interface HrOfferDetail extends HrOfferSummary {
  today: string;
  email: string;
  workState: string;
  pay: HrPayRates;
  details: HrOfferDetails;
  rows: Array<[string, string]>;
  letter: string;
  file: { name: string; sizeBytes: number } | null;
  messages: Array<{ id: string; fromThem: boolean; text: string; at: string }>;
  signature: Signed | null;
  packetId: string | null;
}

export interface OfferBody extends HrPayRates {
  name: string;
  email: string;
  jobTitle: string;
  startDate: string;
  workState: string;
  replyBy: string;
  details: HrOfferDetails;
  /** Left out: keep the one there. null: take it off. */
  file?: { name: string; dataBase64: string } | null;
  message?: string;
  emailTo?: { base: string };
}

export interface OfferSent {
  id: string;
  token: string;
  emailed: boolean;
}

export interface OfferLinkInfo {
  business: string;
  palette: BrandPalette | null;
  logoDataUrl: string | null;
  phone: string;
  kind: HrKind;
  name: string;
  today: string;
  replyBy: string;
  status: HrOfferStatus;
  expired: boolean;
  questionOpen: boolean;
  note: string;
  rows: Array<[string, string]>;
  letter: string;
  fileName: string | null;
  messages: Array<{ fromThem: boolean; text: string; at: string }>;
  signature: Signed | null;
}

const b = (id: string) => `/api/businesses/${id}/hr/offers`;

export const hrOffers = {
  list: (id: string) => api<{ today: string; offers: HrOfferSummary[] }>(b(id)),
  get: (id: string, offerId: string) => api<HrOfferDetail>(`${b(id)}/${offerId}`),
  create: (id: string, body: OfferBody & { kind: HrKind }) => api<OfferSent>(b(id), { body }),
  change: (id: string, offerId: string, body: OfferBody) => api<OfferSent>(`${b(id)}/${offerId}`, { method: "PUT", body }),
  send: (id: string, offerId: string, body: { message?: string; replyBy?: string; emailTo?: { base: string } }) => api<OfferSent>(`${b(id)}/${offerId}/send`, { body }),
  withdraw: (id: string, offerId: string, tell: boolean) => api<{ emailed: boolean }>(`${b(id)}/${offerId}/withdraw`, { body: { tell } }),
  remove: (id: string, offerId: string) => api(`${b(id)}/${offerId}`, { method: "DELETE" }),
  fileUrl: (id: string, offerId: string) => `${b(id)}/${offerId}/file`,
};

/** The page the offer opens on (no sign-in; the token is the key). */
export const offerLink = {
  open: (token: string) => api<OfferLinkInfo>("/api/offer/open", { body: { token } }),
  openFile: (token: string) => openPosted("/api/offer/file", { token }),
  accept: (token: string, agree: boolean, signature: HrSignature) => api<{ signature: Signed }>("/api/offer/accept", { body: { token, agree, signature } }),
  decline: (token: string, reason: string) => api("/api/offer/decline", { body: { token, reason } }),
  ask: (token: string, message: string) => api("/api/offer/ask", { body: { token, message } }),
};

export const offerLinkUrl = (token: string) => `${window.location.origin}/offer#${token}`;
