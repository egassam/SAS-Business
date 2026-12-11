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

/** Calls the No SAS Business API. Cookies carry the session; the header blocks cross-site forgery. */
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  activityListeners.forEach((l) => l());
  const res = await fetch(path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    credentials: "same-origin",
    headers: {
      "x-sas-request": "1",
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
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
  mfaRequired: boolean;
  requireMfa: boolean;
  timezone: string;
  /** Two-letter state, or null until chosen. */
  state: string | null;
  accountingBasis: "cash" | "accrual";
  /** Whether HIPAA applies (the owner's answer; starts from the business type). */
  hipaa: boolean;
  branding: Branding;
  /** The No SAS Business plan: read-only once unpaid, and days left (for the banner). */
  plan?: { status: "none" | "active" | "past_due" | "canceled" | "comped"; readOnly: boolean; daysLeft: number | null; reason: "trial" | "trial_over" | "payment_failed" | "canceled" | null };
}
