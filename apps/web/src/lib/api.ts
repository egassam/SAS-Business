export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public issues: Array<{ path: string; message: string }> = [],
    /** The whole error reply, for extra details such as scheduling conflicts. */
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const activityListeners = new Set<() => void>();
const lockedListeners = new Set<() => void>();

/** Called when the server says this session is locked (waiting for the PIN). */
export function onSessionLocked(listener: () => void): () => void {
  lockedListeners.add(listener);
  return () => lockedListeners.delete(listener);
}

/** Every API call resets the server's idle timer; listeners mirror that on screen. */
export function onApiActivity(listener: () => void): () => void {
  activityListeners.add(listener);
  return () => activityListeners.delete(listener);
}

/**
 * For a screen that checks by itself (a timer): the answer comes back, but it doesn't count as someone using the app, so an
 * unattended screen still locks or signs out on time (HIPAA automatic logoff). Every timer must use this.
 */
export const apiInBackground = <T>(path: string) => api<T>(path, { background: true });

/** Calls the No SAS Business API. Cookies carry the session; the header blocks cross-site forgery. */
export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal; background?: boolean; keepalive?: boolean } = {}): Promise<T> {
  if (!options.background) activityListeners.forEach((l) => l());
  const res = await fetch(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    credentials: "same-origin",
    headers: {
      "x-sas-request": "1",
      ...(options.background ? { "x-sas-background": "1" } : {}),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    // Finishes even when the page is closed meanwhile.
    ...(options.keepalive ? { keepalive: true } : {}),
  });
  const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : {};
  if (!res.ok) {
    if (res.status === 401 && data.error === "session_locked") lockedListeners.forEach((l) => l());
    throw new ApiError(res.status, data.error ?? "error", data.message ?? "Something went wrong. Please try again.", data.issues, data);
  }
  return data as T;
}

export interface BusinessSummary {
  id: string;
  name: string;
  templateId: string;
  healthcare: boolean;
  modules: string[];
  role: string;
  /** Set when the owner closed the business: it is deleted after deleteAfter, unless reopened. */
  closed?: { closedAt: string; deleteAfter: string };
}

export interface Me {
  user: { id: string; name: string; email: string; mfaEnabled: boolean; hasPin: boolean; rememberedDevices?: number };
  businesses: BusinessSummary[];
  /** The No SAS Business admin (the owner of the business that's never billed). */
  platformAdmin?: boolean;
  /** No SAS Business's own business, where its admin items show (null until it's made). */
  platformBusinessId?: string | null;
  sessionIdleMinutes: number;
}

export interface BrandPalette {
  light: { primary: string; onPrimary: string };
  dark: { primary: string; onPrimary: string };
  adjusted: boolean;
}

export interface Branding {
  displayName: string;
  brandColor: string | null;
  palette: BrandPalette;
  logoUrl: string | null;
}

export interface BusinessDetail extends BusinessSummary {
  permissions: string[];
  /** The individual kind picked at sign-up, or null. */
  kindId: string | null;
  mfaRequired: boolean;
  requireMfa: boolean;
  timezone: string;
  /** Parts of the More menu that are turned off (More, Modules). */
  menuOff: string[];
  /** Two-letter state, or null until chosen. */
  state: string | null;
  accountingBasis: "cash" | "accrual";
  /** Whether HIPAA applies (the owner's answer; starts from the business type). */
  hipaa: boolean;
  /** The HIPAA agreement with No SAS Business: to sign before the first client, to sign now (clients are in), signed, or null (nothing to sign). */
  agreement?: "first" | "now" | "signed" | null;
  /** No SAS Business's own business (owner, 2026-12-18). */
  platform?: boolean;
  branding: Branding;
  /** The No SAS Business plan: read-only once unpaid, and days left (for the banner). */
  plan?: { status: "none" | "active" | "past_due" | "canceled" | "comped" | "practice"; readOnly: boolean; daysLeft: number | null; reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null };
}

/**
 * Downloads a file (a PDF) from the API. The request is checked first, so a signed-out or failed request throws
 * an ApiError the page can show, instead of the phone opening raw error text as if it were the file.
 */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  activityListeners.forEach((l) => l());
  const res = await fetch(path, { credentials: "same-origin" });
  if (!res.ok) {
    const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : {};
    throw new ApiError(res.status, data.error ?? "error", data.message ?? "The file couldn't be downloaded. Please try again.");
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
