import { api } from "./api";

/** A bank or card account the bank shared, and where its lines go in the books. */
export interface LinkedAccount {
  id: string;
  name: string;
  mask: string | null;
  kind: "depository" | "credit" | "other";
  ledgerAccountId: string | null;
}

export interface BankConnection {
  id: string;
  provider: "plaid" | "stripe";
  status: "active" | "needs_login" | "error";
  institution: string;
  startDate: string;
  lastSyncAt: string | null;
  lastError: string | null;
  accounts: LinkedAccount[];
}

export interface BankLinkView {
  blocked: "hipaa" | "not_ready" | null;
  provider: "plaid" | "stripe" | null;
  providerName: string | null;
  priceText: string;
  defaultStart: string;
  booksStart: string | null;
  months: string[];
  connections: BankConnection[];
}

export interface SyncResult {
  added: number;
  already: number;
  removed: number;
  waiting: boolean;
}

export type LinkStart =
  | { provider: "plaid"; token: string; start: string }
  | { provider: "stripe"; token: string; sessionId: string; publishableKey: string; start: string };

export interface BankLinkAdmin {
  provider: "plaid" | "stripe" | null;
  ready: boolean;
  plaid: { env: "sandbox" | "production"; clientId: string; connected: boolean };
  stripeReady: boolean;
  connections: Record<string, number>;
  priceText: string;
}

const base = (businessId: string) => `/api/businesses/${businessId}/bank/link`;

export const bankLink = {
  view: (businessId: string) => api<BankLinkView>(base(businessId)),
  start: (businessId: string, p: { month?: string | null; connectionId?: string | null }) => api<LinkStart>(`${base(businessId)}/start`, { body: p }),
  finish: (businessId: string, p: { publicToken?: string; sessionId?: string; institution?: string | null; start: string }) =>
    api<{ id: string; connections: BankConnection[] }>(`${base(businessId)}/finish`, { body: p }),
  accounts: (businessId: string, cid: string, accounts: Array<{ id: string; target: string }>) =>
    api<{ result: SyncResult | null; error: string | null; connections: BankConnection[] }>(`${base(businessId)}/${cid}/accounts`, { method: "PUT", body: { accounts } }),
  refresh: (businessId: string, cid: string) => api<{ result: SyncResult; connections: BankConnection[] }>(`${base(businessId)}/${cid}/refresh`, { method: "POST", body: {} }),
  reconnected: (businessId: string, cid: string) => api<{ error: string | null; connections: BankConnection[] }>(`${base(businessId)}/${cid}/reconnected`, { method: "POST", body: {} }),
  remove: (businessId: string, cid: string) => api<{ connections: BankConnection[] }>(`${base(businessId)}/${cid}`, { method: "DELETE" }),
  admin: () => api<BankLinkAdmin>("/api/platform/bank-link"),
  saveAdmin: (p: { provider: "plaid" | "stripe" | null; plaidEnv: "sandbox" | "production"; plaidClientId: string; plaidSecret: string }) =>
    api<{ ok: true }>("/api/platform/bank-link", { method: "PUT", body: p }),
};

/** What one read brought in, in words. */
export function syncText(r: SyncResult): string {
  const parts = [`${r.added} new ${r.added === 1 ? "line" : "lines"}`];
  if (r.already) parts.push(`${r.already} already in from a statement`);
  if (r.removed) parts.push(`${r.removed} taken back by the bank`);
  return `${parts.join(", ")}.${r.waiting ? " The bank is still sending its newest lines; they come in on the next read." : ""}`;
}

// ---- The provider's sign-in window (loaded from the provider's own site, only on the connect page) ----

interface PlaidHandler {
  open(): void;
  destroy(): void;
}
interface PlaidMeta {
  institution?: { name?: string | null } | null;
}
declare global {
  interface Window {
    Plaid?: {
      create(options: {
        token: string;
        receivedRedirectUri?: string;
        onSuccess: (publicToken: string, meta: PlaidMeta) => void;
        onExit: (err: { display_message?: string | null; error_message?: string | null } | null, meta: PlaidMeta) => void;
      }): PlaidHandler;
    };
  }
}

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        scripts.delete(src);
        reject(new Error("Couldn't load the bank sign-in. Check your connection and try again."));
      };
      document.head.appendChild(s);
    });
    scripts.set(src, p);
  }
  return p;
}

export const PLAID_LINK_SRC = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

/** Plaid's window. Resolves with the one-time token, or null if they closed it. `returned`: back from a bank's own sign-in page. */
export async function openPlaid(token: string, returned?: string): Promise<{ publicToken: string; institution: string | null } | null> {
  await loadScript(PLAID_LINK_SRC);
  const Plaid = window.Plaid;
  if (!Plaid) throw new Error("Couldn't load the bank sign-in. Please try again.");
  return new Promise((resolve, reject) => {
    const h = Plaid.create({
      token,
      ...(returned ? { receivedRedirectUri: returned } : {}),
      onSuccess: (publicToken, meta) => {
        h.destroy();
        resolve({ publicToken, institution: meta.institution?.name ?? null });
      },
      onExit: (err) => {
        h.destroy();
        if (err) reject(new Error(err.display_message || err.error_message || "The bank sign-in stopped. Please try again."));
        else resolve(null);
      },
    });
    h.open();
  });
}

interface StripeFc {
  collectFinancialConnectionsAccounts(o: { clientSecret: string }): Promise<{
    financialConnectionsSession?: { id: string; accounts: unknown[] };
    error?: { message?: string };
  }>;
}

/** Stripe's window. Resolves true once they shared at least one account, false if they closed it. */
export async function openStripe(publishableKey: string, clientSecret: string): Promise<boolean> {
  await loadScript("https://js.stripe.com/v3/");
  const make = (window as unknown as { Stripe?: (k: string) => StripeFc }).Stripe;
  if (!make) throw new Error("Couldn't load the bank sign-in. Please try again.");
  const r = await make(publishableKey).collectFinancialConnectionsAccounts({ clientSecret });
  if (r.error) throw new Error(r.error.message || "The bank sign-in stopped. Please try again.");
  return (r.financialConnectionsSession?.accounts.length ?? 0) > 0;
}
