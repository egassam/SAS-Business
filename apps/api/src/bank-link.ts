/**
 * Live bank connection (Replace QuickBooks part 8, owner 2026-12-17): Plaid or Stripe Financial Connections, one
 * provider account for No SAS Business (chosen on the admin page). Each business connects its own bank; new lines
 * come in each day (and when Plaid says there's news) and go through the same matching and sorting as an uploaded
 * statement. Only for businesses where HIPAA is off. Tokens, names and the bank's ids are encrypted; audits carry
 * ids and counts only.
 */
import { alreadyUploaded, bankLinkDays, plaidLine, stripeFcLine, type BankLinkProvider, type PlaidTransaction, type StatementLine, type StripeFcTransaction } from "@sas/core";
import { importLines } from "./bank.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { platformSecret } from "./platform-billing.js";
import type { StripeApi } from "./stripe.js";

type Q = { query: Db["query"] };

export class BankLinkError extends Error {
  constructor(
    message: string,
    /** The provider's own code (Plaid error_code, Stripe code). */
    readonly code: string | null = null,
    readonly loginNeeded = false,
  ) {
    super(message);
  }
}

// ---- Plaid ----------------------------------------------------------------------------------------

export interface PlaidKeys {
  env: "sandbox" | "production";
  clientId: string;
  secret: string;
}

export function plaidBase(env: "sandbox" | "production", override?: string): string {
  return override ?? (env === "production" ? "https://production.plaid.com" : "https://sandbox.plaid.com");
}

/** One call to Plaid. Plaid's error messages name no person; they are kept short for the screen. */
export async function plaidCall<T>(base: string, keys: PlaidKeys, path: string, body: Record<string, unknown>, fetchFn: typeof fetch = fetch): Promise<T> {
  const res = await fetchFn(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "plaid-version": "2020-09-14" },
    body: JSON.stringify({ client_id: keys.clientId, secret: keys.secret, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error_code?: string; error_message?: string; display_message?: string | null };
  if (!res.ok) {
    const code = json.error_code ?? null;
    const login = code === "ITEM_LOGIN_REQUIRED" || code === "PENDING_EXPIRATION" || code === "ACCESS_NOT_GRANTED";
    throw new BankLinkError((json.display_message || json.error_message || `Plaid answered ${res.status}.`).slice(0, 200), code, login);
  }
  return json;
}

// ---- Settings -------------------------------------------------------------------------------------

export interface BankLinkSettings {
  /** The provider businesses connect with, or null while it's off. */
  provider: BankLinkProvider | null;
  plaid: PlaidKeys | null;
  plaidEnv: "sandbox" | "production";
  plaidClientId: string;
  stripe: { secret: string; publishableKey: string } | null;
  /** The chosen provider has its keys. */
  ready: boolean;
}

export async function bankLinkSettings(db: Q, crypto: FieldCrypto): Promise<BankLinkSettings> {
  const r = (await db.query("SELECT bank_provider, plaid_env, plaid_client_id, plaid_secret_enc, stripe_publishable_key FROM platform_settings")).rows[0] ?? {};
  const plaid = r.plaid_client_id && r.plaid_secret_enc ? { env: r.plaid_env, clientId: r.plaid_client_id, secret: crypto.decrypt(r.plaid_secret_enc) } : null;
  const secret = await platformSecret(db, crypto);
  const stripe = secret && r.stripe_publishable_key ? { secret, publishableKey: r.stripe_publishable_key as string } : null;
  const provider = (r.bank_provider ?? null) as BankLinkProvider | null;
  return { provider, plaid, plaidEnv: r.plaid_env ?? "sandbox", plaidClientId: r.plaid_client_id ?? "", stripe, ready: provider === "plaid" ? !!plaid : provider === "stripe" ? !!stripe : false };
}

export interface BankLinkDeps {
  stripe: StripeApi;
  plaidBase?: string;
  publicUrl?: string;
  fetchFn?: typeof fetch;
}

// ---- Connecting ----------------------------------------------------------------------------------

export interface LinkStart {
  provider: BankLinkProvider;
  /** Plaid: the link token. Stripe: the session's client secret. */
  token: string;
  /** Stripe: the session id and the publishable key Stripe.js starts with. */
  sessionId?: string;
  publishableKey?: string;
}

/** The business's customer in No SAS Business's Stripe account (only our id goes to Stripe). */
async function platformCustomer(db: Q, stripe: StripeApi, secret: string, businessId: string): Promise<string> {
  const have = (await db.query("SELECT plan_customer_id FROM businesses WHERE id = $1", [businessId])).rows[0]?.plan_customer_id;
  if (have) return have;
  const c = await stripe.createCustomer(secret, { ref: businessId, idempotencyKey: `sas-bank-link-customer-${businessId}` });
  await db.query("UPDATE businesses SET plan_customer_id = COALESCE(plan_customer_id, $2) WHERE id = $1", [businessId, c.id]);
  return (await db.query("SELECT plan_customer_id FROM businesses WHERE id = $1", [businessId])).rows[0].plan_customer_id;
}

/** Starts the provider's sign-in window: new, or (Plaid) to sign in again to a connection that needs it. */
export async function startLink(db: Q, crypto: FieldCrypto, deps: BankLinkDeps, s: BankLinkSettings, p: { businessId: string; start: string; today: string; reconnect?: { access: string } }): Promise<LinkStart> {
  if (s.provider === "plaid" && s.plaid) {
    const body: Record<string, unknown> = {
      client_name: "No SAS Business",
      language: "en",
      country_codes: ["US"],
      // Our id only: no name, email or phone goes to Plaid.
      user: { client_user_id: p.businessId },
    };
    if (deps.publicUrl) body.webhook = `${deps.publicUrl.replace(/\/$/, "")}/api/webhooks/plaid`;
    // Banks with their own sign-in page (OAuth) send the person back here; Plaid needs this address registered.
    if (deps.publicUrl?.startsWith("https://")) body.redirect_uri = `${deps.publicUrl.replace(/\/$/, "")}/bank-connect`;
    if (p.reconnect) body.access_token = p.reconnect.access;
    else {
      body.products = ["transactions"];
      body.transactions = { days_requested: bankLinkDays(p.start, p.today) };
    }
    const r = await plaidCall<{ link_token: string }>(plaidBase(s.plaid.env, deps.plaidBase), s.plaid, "/link/token/create", body, deps.fetchFn);
    return { provider: "plaid", token: r.link_token };
  }
  if (s.provider === "stripe" && s.stripe) {
    const customer = await platformCustomer(db, deps.stripe, s.stripe.secret, p.businessId);
    const r = await deps.stripe.request<{ id: string; client_secret: string }>(s.stripe.secret, "POST", "/v1/financial_connections/sessions", {
      "account_holder[type]": "customer",
      "account_holder[customer]": customer,
      "permissions[0]": "transactions",
      "prefetch[0]": "transactions",
      "filters[countries][0]": "US",
    });
    return { provider: "stripe", token: r.client_secret, sessionId: r.id, publishableKey: s.stripe.publishableKey };
  }
  throw new BankLinkError("The live bank connection isn't set up yet.");
}

export interface ProviderAccount {
  id: string;
  name: string;
  mask: string | null;
  kind: "depository" | "credit" | "other";
}

/** After the sign-in window: the connection's secret and the accounts the business shared. */
export async function finishLink(
  db: Q,
  deps: BankLinkDeps,
  s: BankLinkSettings,
  p: { businessId: string; publicToken?: string; sessionId?: string },
): Promise<{ provider: BankLinkProvider; item: string; access: string | null; institution: string | null; accounts: ProviderAccount[] }> {
  if (s.provider === "plaid" && s.plaid && p.publicToken) {
    const base = plaidBase(s.plaid.env, deps.plaidBase);
    const ex = await plaidCall<{ access_token: string; item_id: string }>(base, s.plaid, "/item/public_token/exchange", { public_token: p.publicToken }, deps.fetchFn);
    const a = await plaidCall<{ accounts: Array<{ account_id: string; name: string; official_name?: string | null; mask?: string | null; type: string }> }>(base, s.plaid, "/accounts/get", { access_token: ex.access_token }, deps.fetchFn);
    return {
      provider: "plaid",
      item: ex.item_id,
      access: ex.access_token,
      institution: null,
      accounts: a.accounts.map((x) => ({ id: x.account_id, name: x.name || x.official_name || "Account", mask: x.mask ?? null, kind: x.type === "credit" ? "credit" : x.type === "depository" ? "depository" : "other" })),
    };
  }
  if (s.provider === "stripe" && s.stripe && p.sessionId) {
    const customer = (await db.query("SELECT plan_customer_id FROM businesses WHERE id = $1", [p.businessId])).rows[0]?.plan_customer_id;
    const r = await deps.stripe.request<{
      id: string;
      account_holder?: { customer?: string | null } | null;
      accounts: { data: Array<{ id: string; display_name?: string | null; last4?: string | null; category: string; institution_name?: string | null }> };
    }>(s.stripe.secret, "GET", `/v1/financial_connections/sessions/${encodeURIComponent(p.sessionId)}`);
    // A session made for another business is refused.
    if (!customer || r.account_holder?.customer !== customer) throw new BankLinkError("That bank sign-in isn't this business's. Please try again.");
    return {
      provider: "stripe",
      item: r.id,
      access: null,
      institution: r.accounts.data[0]?.institution_name ?? null,
      accounts: r.accounts.data.map((x) => ({ id: x.id, name: x.display_name || "Account", mask: x.last4 ?? null, kind: x.category === "credit" ? "credit" : x.category === "cash" ? "depository" : "other" })),
    };
  }
  throw new BankLinkError("The bank sign-in didn't finish. Please try again.");
}

/** Stops the provider reading the bank (the lines already brought in stay). */
export async function removeLink(db: Q, crypto: FieldCrypto, deps: BankLinkDeps, s: BankLinkSettings, connectionId: string): Promise<void> {
  const c = (await db.query("SELECT provider, access_enc FROM bank_connections WHERE id = $1", [connectionId])).rows[0];
  if (!c) return;
  if (c.provider === "plaid" && c.access_enc && s.plaid) {
    await plaidCall(plaidBase(s.plaid.env, deps.plaidBase), s.plaid, "/item/remove", { access_token: crypto.decrypt(c.access_enc) }, deps.fetchFn).catch(() => {});
  }
  if (c.provider === "stripe" && s.stripe) {
    for (const a of (await db.query("SELECT account_enc FROM bank_connection_accounts WHERE connection_id = $1", [connectionId])).rows) {
      await deps.stripe.request(s.stripe.secret, "POST", `/v1/financial_connections/accounts/${encodeURIComponent(crypto.decrypt(a.account_enc))}/disconnect`, {}).catch(() => {});
    }
  }
}

/** Stripe: start reading an account's transactions (once, when it's brought into the books). */
export async function subscribeStripeAccount(deps: BankLinkDeps, s: BankLinkSettings, accountId: string): Promise<void> {
  if (!s.stripe) return;
  await deps.stripe.request(s.stripe.secret, "POST", `/v1/financial_connections/accounts/${encodeURIComponent(accountId)}/subscribe`, { "features[0]": "transactions" });
}

// ---- Bringing lines in ----------------------------------------------------------------------------

/**
 * Brings one account's new lines into the books (run in a transaction): lines before the connection's start are
 * left out; lines already in from an uploaded statement are marked as such instead of added again; the rest go
 * through importLines (matching and rules as for a statement).
 */
export async function importConnected(db: Q, crypto: FieldCrypto, p: { businessId: string; connectionId: string; ledgerAccountId: string; start: string; lines: StatementLine[] }) {
  let lines = p.lines.filter((l) => l.date >= p.start);
  if (!lines.length) return { added: 0, already: 0 };
  // Lines this account already has under the provider's id (brought in, or marked as repeating an upload).
  const refs = lines.map((l) => l.ref!);
  const known = new Set(
    (await db.query<{ r: string }>("SELECT provider_ref AS r FROM bank_lines WHERE account_id = $1 AND provider_ref = ANY($2)", [p.ledgerAccountId, refs])).rows.map((r) => r.r),
  );
  lines = lines.filter((l) => !known.has(l.ref!));
  const dates = lines.map((l) => l.date).sort();
  const uploaded = (
    await db.query<{ id: string; line_date: string; amount_cents: string }>(
      `SELECT bl.id, bl.line_date, bl.amount_cents FROM bank_lines bl LEFT JOIN bank_imports i ON i.id = bl.import_id
        WHERE bl.account_id = $1 AND bl.provider_ref IS NULL AND i.connection_id IS NULL
          AND bl.line_date BETWEEN to_char($2::date - 3, 'YYYY-MM-DD') AND to_char($3::date + 3, 'YYYY-MM-DD')
        ORDER BY bl.line_date, bl.id`,
      [p.ledgerAccountId, dates[0] ?? p.start, dates[dates.length - 1] ?? p.start],
    )
  ).rows;
  const same = alreadyUploaded(
    lines,
    uploaded.map((u) => ({ date: u.line_date, amountCents: Number(u.amount_cents) })),
  );
  const fresh: StatementLine[] = [];
  let already = 0;
  for (const [i, l] of lines.entries()) {
    const u = same[i]!;
    if (u >= 0) {
      await db.query("UPDATE bank_lines SET provider_ref = $2 WHERE id = $1", [uploaded[u]!.id, l.ref]);
      already++;
    } else fresh.push(l);
  }
  if (!fresh.length) return { added: 0, already };
  const r = await importLines(db, crypto, p.businessId, p.ledgerAccountId, fresh, null);
  await db.query("UPDATE bank_imports SET connection_id = $2 WHERE id = $1", [r.importId, p.connectionId]);
  // Remember each line's provider id, so a later pull knows it.
  for (const l of fresh) {
    await db.query("UPDATE bank_lines SET provider_ref = $3 WHERE account_id = $1 AND line_key = $2 AND provider_ref IS NULL", [p.ledgerAccountId, crypto.lookup(`ref|${l.ref}`), l.ref]);
  }
  return { added: r.added, already };
}

/** The bank took a line back (Plaid removed, Stripe void): an open line goes; one already sorted stays. */
async function dropLines(db: Q, ledgerAccountId: string, refs: string[]): Promise<number> {
  if (!refs.length) return 0;
  const r = await db.query("DELETE FROM bank_lines WHERE account_id = $1 AND provider_ref = ANY($2) AND status = 'open' AND reconciliation_id IS NULL", [ledgerAccountId, refs]);
  return r.rowCount ?? 0;
}

interface ConnRow {
  id: string;
  business_id: string;
  provider: BankLinkProvider;
  access_enc: string | null;
  cursor_enc: string | null;
  start_date: string;
}

const tx = async <T>(db: Db, run: (c: Q) => Promise<T>): Promise<T> => {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const out = await run(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
};

export interface SyncResult {
  added: number;
  already: number;
  removed: number;
  /** Stripe: still waiting for the bank's newest lines. */
  waiting: boolean;
}

/** Reads one connection's new lines and brings them in. Errors are saved on the connection and thrown. */
export async function syncConnection(db: Db, crypto: FieldCrypto, deps: BankLinkDeps, s: BankLinkSettings, connectionId: string, now = Date.now()): Promise<SyncResult> {
  const c = (
    await db.query<ConnRow>(
      "SELECT id, business_id, provider, access_enc, cursor_enc, to_char(start_date, 'YYYY-MM-DD') AS start_date FROM bank_connections WHERE id = $1 AND disconnected_at IS NULL",
      [connectionId],
    )
  ).rows[0];
  if (!c) throw new BankLinkError("This connection was removed.");
  const hipaa = (await db.query("SELECT hipaa, timezone FROM businesses WHERE id = $1", [c.business_id])).rows[0];
  if (hipaa?.hipaa) throw new BankLinkError("The live bank connection is off while HIPAA applies to this business.");
  const accounts = (await db.query("SELECT id, account_enc, ledger_account_id, last_refresh_id, refresh_requested_at FROM bank_connection_accounts WHERE connection_id = $1", [c.id])).rows.map((a) => ({
    id: a.id as string,
    providerId: crypto.decrypt(a.account_enc),
    ledger: a.ledger_account_id as string | null,
    lastRefresh: a.last_refresh_id as string | null,
    refreshAsked: a.refresh_requested_at ? new Date(a.refresh_requested_at).getTime() : 0,
  }));
  const out: SyncResult = { added: 0, already: 0, removed: 0, waiting: false };
  try {
    if (c.provider === "plaid") {
      if (!s.plaid || !c.access_enc) throw new BankLinkError("Plaid isn't set up.");
      const base = plaidBase(s.plaid.env, deps.plaidBase);
      const access = crypto.decrypt(c.access_enc);
      let cursor = c.cursor_enc ? crypto.decrypt(c.cursor_enc) : undefined;
      const added: PlaidTransaction[] = [];
      const removed: string[] = [];
      for (let page = 0; page < 100; page++) {
        const r = await plaidCall<{ added: PlaidTransaction[]; modified: PlaidTransaction[]; removed: Array<{ transaction_id: string }>; next_cursor: string; has_more: boolean }>(
          base,
          s.plaid,
          "/transactions/sync",
          { access_token: access, count: 500, ...(cursor ? { cursor } : {}) },
          deps.fetchFn,
        );
        added.push(...r.added, ...r.modified);
        removed.push(...r.removed.map((x) => x.transaction_id));
        cursor = r.next_cursor;
        if (!r.has_more) break;
      }
      await tx(db, async (q) => {
        for (const a of accounts) {
          if (!a.ledger) continue;
          const lines = added.filter((t) => t.account_id === a.providerId).map(plaidLine).filter((l): l is StatementLine => !!l);
          const r = await importConnected(q, crypto, { businessId: c.business_id, connectionId: c.id, ledgerAccountId: a.ledger, start: c.start_date, lines });
          out.added += r.added;
          out.already += r.already;
          out.removed += await dropLines(q, a.ledger, removed.map((id) => `plaid:${id}`));
        }
        await q.query("UPDATE bank_connections SET cursor_enc = $2, status = 'active', last_error = NULL, last_sync_at = now(), sync_requested_at = NULL WHERE id = $1", [c.id, cursor ? crypto.encrypt(cursor) : null]);
      });
    } else {
      if (!s.stripe) throw new BankLinkError("Stripe isn't set up.");
      for (const a of accounts) {
        if (!a.ledger) continue;
        const acct = await deps.stripe.request<{ status: string; transaction_refresh?: { id: string; status: string; last_attempted_at: number } | null }>(
          s.stripe.secret,
          "GET",
          `/v1/financial_connections/accounts/${encodeURIComponent(a.providerId)}`,
        );
        if (acct.status !== "active") throw new BankLinkError("The bank stopped sharing this account. Remove the connection and connect again.", "inactive", true);
        const refresh = acct.transaction_refresh ?? null;
        if (refresh?.status === "succeeded" && refresh.id !== a.lastRefresh) {
          const txns: StripeFcTransaction[] = [];
          let after: string | null = null;
          for (let page = 0; page < 100; page++) {
            const q = new URLSearchParams({ account: a.providerId, limit: "100" });
            if (a.lastRefresh) q.set("transaction_refresh[after]", a.lastRefresh);
            if (after) q.set("starting_after", after);
            const r = await deps.stripe.request<{ data: StripeFcTransaction[]; has_more: boolean }>(s.stripe.secret, "GET", `/v1/financial_connections/transactions?${q.toString()}`);
            txns.push(...r.data);
            if (!r.has_more || !r.data.length) break;
            after = r.data[r.data.length - 1]!.id;
          }
          await tx(db, async (q) => {
            const lines = txns.map((t) => stripeFcLine(t, hipaa?.timezone ?? "UTC")).filter((l): l is StatementLine => !!l);
            const r = await importConnected(q, crypto, { businessId: c.business_id, connectionId: c.id, ledgerAccountId: a.ledger!, start: c.start_date, lines });
            out.added += r.added;
            out.already += r.already;
            out.removed += await dropLines(q, a.ledger!, txns.filter((t) => t.status === "void").map((t) => `stripe:${t.id}`));
            await q.query("UPDATE bank_connection_accounts SET last_refresh_id = $2 WHERE id = $1", [a.id, refresh.id]);
          });
        }
        // Ask the bank for news about once a day.
        const fresh = refresh && now - refresh.last_attempted_at * 1000 < 20 * 3600_000;
        if (refresh?.status === "pending") out.waiting = true;
        else if (!fresh && now - a.refreshAsked > 20 * 3600_000) {
          await deps.stripe.request(s.stripe.secret, "POST", `/v1/financial_connections/accounts/${encodeURIComponent(a.providerId)}/refresh`, { "features[0]": "transactions" }).catch(() => {});
          await db.query("UPDATE bank_connection_accounts SET refresh_requested_at = now() WHERE id = $1", [a.id]);
          out.waiting = true;
        }
      }
      await db.query("UPDATE bank_connections SET status = 'active', last_error = NULL, last_sync_at = now(), sync_requested_at = NULL WHERE id = $1", [c.id]);
    }
  } catch (err) {
    const e = err instanceof BankLinkError ? err : new BankLinkError(err instanceof Error ? err.message.slice(0, 200) : "The bank couldn't be read.");
    await db.query("UPDATE bank_connections SET status = $2, last_error = $3, last_sync_at = now(), sync_requested_at = NULL WHERE id = $1", [c.id, e.loginNeeded ? "needs_login" : "error", e.message]);
    throw e;
  }
  return out;
}

/**
 * Background: connections not read in the last 20 hours, ones Plaid said have news, and Stripe ones waiting on a
 * refresh. Businesses where HIPAA applies are skipped. One connection's problem doesn't stop the others.
 */
export async function syncAllConnections(db: Db, crypto: FieldCrypto, deps: BankLinkDeps, limit = 20): Promise<{ synced: number; failed: number }> {
  const s = await bankLinkSettings(db, crypto);
  const rows = (
    await db.query<{ id: string }>(
      `SELECT c.id FROM bank_connections c JOIN businesses b ON b.id = c.business_id
        WHERE c.disconnected_at IS NULL AND NOT b.hipaa AND c.status <> 'needs_login'
          AND (c.last_sync_at IS NULL OR c.last_sync_at < now() - interval '20 hours' OR c.sync_requested_at IS NOT NULL
               OR (c.provider = 'stripe' AND EXISTS (SELECT 1 FROM bank_connection_accounts a WHERE a.connection_id = c.id AND a.refresh_requested_at > now() - interval '6 hours')))
        ORDER BY c.last_sync_at NULLS FIRST LIMIT $1`,
      [limit],
    )
  ).rows;
  let synced = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await syncConnection(db, crypto, deps, s, r.id);
      synced++;
    } catch {
      failed++;
    }
  }
  return { synced, failed };
}
