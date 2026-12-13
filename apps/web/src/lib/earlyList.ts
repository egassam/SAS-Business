import { dayIn } from "./dates";
import { api } from "./api";

export interface EarlySignup {
  name: string;
  email: string;
  businessType: string;
  joinedAt: string;
}

/** Whether this install has the No SAS Business website's early list (EARLY_LIST_URL). */
let enabled: Promise<boolean> | null = null;
export const earlyListEnabled = () => (enabled ??= api<{ earlyList?: boolean }>("/api/meta").then((m) => !!m.earlyList, () => false));

export const earlyList = {
  get: (businessId: string) => api<{ connected: boolean; site: string; signups: EarlySignup[] }>(`/api/businesses/${businessId}/early-list`),
  makeKey: (businessId: string) => api<{ key: string }>(`/api/businesses/${businessId}/early-list/key`, { body: {} }),
  removeKey: (businessId: string) => api<{ ok: true }>(`/api/businesses/${businessId}/early-list/key`, { method: "DELETE" }),
};

/** The list as a spreadsheet (CSV). Cells that start like a formula are made plain text. */
export function signupsToCsv(rows: EarlySignup[]): string {
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return ["Name,Email,Kind of business,Joined", ...rows.map((r) => [r.name, r.email, r.businessType, dayIn(r.joinedAt)].map(cell).join(","))].join("\r\n") + "\r\n";
}
