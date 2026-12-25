import type { HrAnswers, HrDocKind, HrI9Section2, HrKind, HrStatus, HrFileKind, HrSignature } from "@sas/core";
import { api, ApiError, type BrandPalette } from "./api";

export interface HrPacketSummary {
  id: string;
  kind: HrKind;
  name: string;
  jobTitle: string;
  startDate: string;
  workState: string;
  status: HrStatus;
  linkExpired: boolean;
  expiresAt: string;
  submittedAt: string | null;
  i9Done: boolean;
  i9Due: string | null;
  i9Late: boolean;
  newHireReportedOn: string | null;
  newHireReportDue: string | null;
  payrollPersonId: string | null;
  toDo: string[];
}

export interface HrExpiring {
  id: string;
  packetId: string;
  name: string;
  kind: HrFileKind;
  label: string;
  expiresOn: string;
  state: "expired" | "soon";
}

export interface HrFile {
  id: string;
  kind: HrFileKind;
  label: string;
  expiresOn: string | null;
  state: "expired" | "soon" | null;
  mime: string;
  sizeBytes: number;
  fromHire: boolean;
  addedAt: string;
}

export interface HrPacketDetail extends HrPacketSummary {
  today: string;
  email: string;
  pay: { hourlyCents: number; salaryCents: number; perServiceCents: number; commissionBps: number };
  askLicense: boolean;
  askInsurance: boolean;
  documents: Array<{ id: string; title: string; text: string | null; docId: string | null; agreed: boolean }>;
  answers: HrAnswers | null;
  taxIdMasked: string;
  routingMasked: string;
  accountMasked: string;
  signature: (HrSignature & { signedOn: string }) | null;
  i9Section2: HrI9Section2 | null;
  i9Section2At: string | null;
  approvedAt: string | null;
  vendorId: string | null;
  /** The offer it started from. */
  offerId: string | null;
  files: HrFile[];
  employer: { legalName: string; taxId: string; taxIdKind: "ein" | "ssn"; address: string } | null;
}

export interface HrDocument {
  id: string;
  kind: HrDocKind;
  appliesTo: HrKind | "both";
  title: string;
  body: string | null;
  isFile: boolean;
  sizeBytes: number | null;
  changed: boolean;
  updatedAt: string;
}

export interface NewPacket {
  kind: HrKind;
  name: string;
  email: string;
  jobTitle: string;
  startDate: string;
  workState: string;
  hourlyCents: number;
  salaryCents: number;
  perServiceCents: number;
  commissionBps: number;
  askLicense: boolean;
  askInsurance: boolean;
  documentIds: string[];
  offerId?: string;
  emailTo?: { base: string };
}

export interface HrLinkInfo {
  business: string;
  palette: BrandPalette | null;
  logoDataUrl: string | null;
  phone: string;
  kind: HrKind;
  name: string;
  email: string;
  jobTitle: string;
  startDate: string;
  workState: string;
  askLicense: boolean;
  askInsurance: boolean;
  documents: Array<{ id: string; title: string; text: string | null; isFile: boolean }>;
  answers: HrAnswers | null;
  /** Filled in so far on this page, not sent yet. */
  draft: Record<string, unknown> | null;
  hasTaxId: boolean;
  hasAccount: boolean;
  files: Array<{ id: string; kind: HrFileKind; label: string; expiresOn: string | null }>;
  today: string;
}

const b = (id: string) => `/api/businesses/${id}/hr`;

/** Opens a file the app sends back (a PDF or photo) in a new tab, from a POST (the new hire's link). */
export async function openPosted(path: string, body: object) {
  const res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "x-sas-request": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new ApiError(res.status, "error", "That file could not be opened.");
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const hr = {
  overview: (id: string) => api<{ today: string; packets: HrPacketSummary[]; expiring: HrExpiring[] }>(b(id)),
  documents: (id: string) => api<{ documents: HrDocument[] }>(`${b(id)}/documents`),
  addDocument: (id: string, body: { title: string; appliesTo: string; body?: string; dataBase64?: string }) => api<{ id: string }>(`${b(id)}/documents`, { body }),
  saveDocument: (id: string, docId: string, body: { title: string; appliesTo: string; body?: string }) => api(`${b(id)}/documents/${docId}`, { method: "PUT", body }),
  resetDocument: (id: string, docId: string) => api<{ body: string }>(`${b(id)}/documents/${docId}/reset`, { body: {} }),
  archiveDocument: (id: string, docId: string) => api(`${b(id)}/documents/${docId}/archive`, { body: {} }),
  documentUrl: (id: string, docId: string) => `${b(id)}/documents/${docId}/file`,
  create: (id: string, body: NewPacket) => api<{ id: string; token: string; emailed: boolean }>(`${b(id)}/packets`, { body }),
  packet: (id: string, packetId: string) => api<HrPacketDetail>(`${b(id)}/packets/${packetId}`),
  reveal: (id: string, packetId: string, what: "taxId" | "bank") => api<{ taxId?: string; routing?: string; account?: string }>(`${b(id)}/packets/${packetId}/reveal`, { body: { what } }),
  resend: (id: string, packetId: string, emailTo?: { base: string }) => api<{ token: string; emailed: boolean }>(`${b(id)}/packets/${packetId}/resend`, { body: emailTo ? { emailTo } : {} }),
  cancel: (id: string, packetId: string) => api(`${b(id)}/packets/${packetId}/cancel`, { body: {} }),
  saveI9: (id: string, packetId: string, body: HrI9Section2) => api(`${b(id)}/packets/${packetId}/i9`, { method: "PUT", body }),
  newHireReport: (id: string, packetId: string, reportedOn: string | null) => api(`${b(id)}/packets/${packetId}/new-hire-report`, { method: "PUT", body: { reportedOn } }),
  approve: (id: string, packetId: string, body: { userId: string | null; alsoVendor: boolean }) => api<{ payrollPersonId: string; vendorId: string | null }>(`${b(id)}/packets/${packetId}/approve`, { body }),
  addFile: (id: string, packetId: string, body: { kind: HrFileKind; label: string; expiresOn: string | null; dataBase64: string }) => api<{ id: string }>(`${b(id)}/packets/${packetId}/files`, { body }),
  saveFile: (id: string, packetId: string, fileId: string, body: { label: string; expiresOn: string | null }) => api(`${b(id)}/packets/${packetId}/files/${fileId}`, { method: "PUT", body }),
  removeFile: (id: string, packetId: string, fileId: string) => api(`${b(id)}/packets/${packetId}/files/${fileId}`, { method: "DELETE" }),
  fileUrl: (id: string, packetId: string, fileId: string) => `${b(id)}/packets/${packetId}/files/${fileId}`,
};

/** The new hire's page (no sign-in; the token is the key). */
export const hrLink = {
  open: (token: string) => api<HrLinkInfo>("/api/hr/open", { body: { token } }),
  openDocument: (token: string, id: string) => openPosted("/api/hr/document", { token, id }),
  addFile: (token: string, body: { kind: "license" | "insurance"; label: string; expiresOn: string | null; dataBase64: string }) => api<{ id: string }>("/api/hr/files", { body: { token, ...body } }),
  removeFile: (token: string, fileId: string) => api("/api/hr/files/remove", { body: { token, fileId } }),
  saveDraft: (token: string, draft: object, signal?: AbortSignal) => api("/api/hr/draft", { body: { token, draft }, signal, keepalive: document.visibilityState === "hidden" }),
  submit: (body: object) => api<{ ok: true }>("/api/hr/submit", { body }),
};

/** The link the new hire opens. */
export const hrLinkUrl = (token: string) => `${window.location.origin}/hr-packet#${token}`;
