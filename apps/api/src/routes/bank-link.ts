import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { BANK_LINK_PROVIDER_LABELS, SUBSCRIPTION_PRICES, bankLinkAccountType, bankLinkMonths, bankLinkStart, can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import {
  BankLinkError,
  bankLinkSettings,
  finishLink,
  plaidBase,
  plaidCall,
  removeLink,
  startLink,
  subscribeStripeAccount,
  syncConnection,
  type BankLinkDeps,
} from "../bank-link.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { ensureChart, ledgerSettings } from "../ledger.js";
import { isPlatformAdmin, syncPlan } from "../platform-billing.js";
import type { StripeApi } from "../stripe.js";

const fmt = (c: number) => `$${(c / 100).toFixed(0)}`;
/** Included in every plan (owner, 2026-12-20); only accounts past the included ones cost more. */
export const BANK_LINK_PRICE_TEXT = `Included in your No SAS Business plan for up to ${SUBSCRIPTION_PRICES.bankLinkAccounts} connected accounts; ${fmt(SUBSCRIPTION_PRICES.bankLinkExtraCents)} a month for each one after that. Uploading statements is free too.`;

const uuid = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

/**
 * Live bank connection (Replace QuickBooks part 8). Seeing connections needs finance:read; connecting, choosing
 * accounts, refreshing and removing need finance:write. Only for businesses where HIPAA is off.
 */
export function registerBankLink(app: FastifyInstance, { db, crypto, stripe, plaidApiBase, publicUrl }: { db: Db; crypto: FieldCrypto; stripe: StripeApi; plaidApiBase?: string; publicUrl?: string }): void {
  const deps: BankLinkDeps = { stripe, plaidBase: plaidApiBase, publicUrl };
  const member = async (req: Parameters<typeof requireMembership>[1], id: string, need: "finance:read" | "finance:write") => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, need)) throw new HttpError(403, "forbidden");
    return m;
  };
  const todayOf = async (businessId: string) =>
    (await db.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS d FROM businesses WHERE id = $1", [businessId])).rows[0]!.d;
  const refuse = (err: unknown): never => {
    if (err instanceof BankLinkError) throw new HttpError(400, "bank_link", err.message);
    throw err;
  };
  /** May this business connect now? null, or the reason it can't. */
  const blocked = async (businessId: string) => {
    const b = (await db.query("SELECT hipaa FROM businesses WHERE id = $1", [businessId])).rows[0];
    if (b?.hipaa) return "hipaa" as const;
    const s = await bankLinkSettings(db, crypto);
    if (!s.ready) return "not_ready" as const;
    return null;
  };
  const connection = async (businessId: string, id: string) => {
    const c = (await db.query("SELECT * FROM bank_connections WHERE id = $1 AND business_id = $2 AND disconnected_at IS NULL", [uuid(id), businessId])).rows[0];
    if (!c) throw new HttpError(404, "not_found");
    return c;
  };
  const updatePlan = (businessId: string) => syncPlan(db, crypto, stripe, businessId).catch(() => {});

  async function view(businessId: string) {
    const rows = (
      await db.query(
        `SELECT id, provider, status, institution_enc, to_char(start_date, 'YYYY-MM-DD') AS start_date, last_sync_at, last_error, created_at
           FROM bank_connections WHERE business_id = $1 AND disconnected_at IS NULL ORDER BY created_at`,
        [businessId],
      )
    ).rows;
    const out = [];
    for (const c of rows) {
      const accounts = (
        await db.query("SELECT id, name_enc, mask_enc, kind, ledger_account_id FROM bank_connection_accounts WHERE connection_id = $1 ORDER BY created_at, id", [c.id])
      ).rows.map((a) => ({ id: a.id as string, name: crypto.decrypt(a.name_enc), mask: a.mask_enc ? crypto.decrypt(a.mask_enc) : null, kind: a.kind as string, ledgerAccountId: (a.ledger_account_id as string | null) ?? null }));
      out.push({
        id: c.id as string,
        provider: c.provider as string,
        status: c.status as string,
        institution: c.institution_enc ? crypto.decrypt(c.institution_enc) : "Your bank",
        startDate: c.start_date as string,
        lastSyncAt: c.last_sync_at ? new Date(c.last_sync_at).toISOString() : null,
        lastError: (c.last_error as string | null) ?? null,
        accounts,
      });
    }
    return out;
  }

  /** The connections, and whether this business can connect (and why not). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/bank/link", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const s = await bankLinkSettings(db, crypto);
    const today = await todayOf(m.businessId);
    const { booksStart } = await ledgerSettings(db, m.businessId);
    const connections = await view(m.businessId);
    await recordAudit(db, { action: "bank_link.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { connections: connections.length } });
    return {
      blocked: await blocked(m.businessId),
      provider: s.provider,
      providerName: s.provider ? BANK_LINK_PROVIDER_LABELS[s.provider] : null,
      priceText: BANK_LINK_PRICE_TEXT,
      defaultStart: bankLinkStart(today, booksStart),
      booksStart,
      months: bankLinkMonths(today),
      connections,
    };
  });

  /** Opens the provider's sign-in window: a new connection, or (Plaid) signing in again. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/bank/link/start", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).nullable().default(null), connectionId: z.uuid().nullable().default(null) }).parse(req.body);
    const why = await blocked(m.businessId);
    if (why === "hipaa") throw new HttpError(409, "hipaa", "The live bank connection is only for businesses where HIPAA doesn't apply. Upload statements instead.");
    if (why) throw new HttpError(409, "not_ready", "The live bank connection isn't set up yet. Upload statements for now.");
    const s = await bankLinkSettings(db, crypto);
    const today = await todayOf(m.businessId);
    const start = bankLinkStart(today, (await ledgerSettings(db, m.businessId)).booksStart, b.month);
    let reconnect: { access: string } | undefined;
    if (b.connectionId) {
      const c = await connection(m.businessId, b.connectionId);
      if (c.provider !== "plaid" || !c.access_enc) throw new HttpError(400, "bank_link", "Remove this connection and connect the bank again.");
      reconnect = { access: crypto.decrypt(c.access_enc) };
    }
    const r = await startLink(db, crypto, deps, s, { businessId: m.businessId, start, today, reconnect }).catch(refuse);
    await recordAudit(db, { action: "bank_link.start", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { provider: r.provider, reconnect: !!reconnect } });
    return { ...r, start };
  });

  /** After the sign-in window: saves the connection and lists its accounts to choose from. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/bank/link/finish", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({
        publicToken: z.string().min(1).max(500).optional(),
        sessionId: z.string().min(1).max(200).optional(),
        institution: z.string().trim().max(120).nullable().default(null),
        start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(req.body);
    if (await blocked(m.businessId)) throw new HttpError(409, "blocked", "The live bank connection can't be used for this business.");
    const s = await bankLinkSettings(db, crypto);
    const today = await todayOf(m.businessId);
    if (b.start > today) throw new HttpError(400, "bank_link", "Choose a start date that isn't in the future.");
    const r = await finishLink(db, deps, s, { businessId: m.businessId, publicToken: b.publicToken, sessionId: b.sessionId }).catch(refuse);
    const institution = (r.institution ?? b.institution ?? "").trim() || "Your bank";
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO bank_connections (business_id, provider, institution_enc, item_lookup, item_enc, access_enc, start_date, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [m.businessId, r.provider, crypto.encrypt(institution), crypto.lookup(r.item), crypto.encrypt(r.item), r.access ? crypto.encrypt(r.access) : null, b.start, m.userId],
      )
    ).rows[0]!.id;
    for (const a of r.accounts) {
      await db.query(
        "INSERT INTO bank_connection_accounts (connection_id, business_id, account_lookup, account_enc, name_enc, mask_enc, kind) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
        [id, m.businessId, crypto.lookup(a.id), crypto.encrypt(a.id), crypto.encrypt(a.name.slice(0, 120)), a.mask ? crypto.encrypt(a.mask.slice(0, 8)) : null, a.kind],
      );
    }
    await recordAudit(db, { action: "bank_link.connect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "bank_connection", resourceId: id, metadata: { provider: r.provider, accounts: r.accounts.length } });
    return { id, connections: await view(m.businessId) };
  });

  /**
   * Which books account each connected account's lines go to: one of the bank and card accounts, a new one, or
   * none. Then the first pull. A newly chosen account starts the pull over (lines already in are skipped).
   */
  app.put<{ Params: { id: string; cid: string } }>("/api/businesses/:id/bank/link/:cid/accounts", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const c = await connection(m.businessId, req.params.cid);
    const b = z.object({ accounts: z.array(z.object({ id: z.uuid(), target: z.union([z.literal("new"), z.literal("none"), z.uuid()]) })).max(50) }).parse(req.body);
    const s = await bankLinkSettings(db, crypto);
    await ensureChart(db, m.businessId);
    const institution = c.institution_enc ? crypto.decrypt(c.institution_enc) : "Bank";
    let changed = false;
    let linked = 0;
    for (const x of b.accounts) {
      const a = (await db.query("SELECT id, account_enc, name_enc, mask_enc, kind, ledger_account_id FROM bank_connection_accounts WHERE id = $1 AND connection_id = $2", [x.id, c.id])).rows[0];
      if (!a) throw new HttpError(404, "not_found");
      let target: string | null = null;
      if (x.target === "new") {
        const type = bankLinkAccountType(a.kind);
        const from = type === "asset" ? 1010 : 2010;
        const used = new Set((await db.query<{ code: string }>("SELECT code FROM ledger_accounts WHERE business_id = $1", [m.businessId])).rows.map((r) => r.code));
        let code = from;
        while (used.has(String(code)) && code < from + 980) code += 10;
        const mask = a.mask_enc ? ` (${crypto.decrypt(a.mask_enc)})` : "";
        const name = `${institution} ${crypto.decrypt(a.name_enc)}${mask}`.slice(0, 120);
        target = (await db.query<{ id: string }>("INSERT INTO ledger_accounts (business_id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING id", [m.businessId, String(code), name, type])).rows[0]!.id;
      } else if (x.target !== "none") {
        const ok = await db.query(
          `SELECT 1 FROM ledger_accounts WHERE id = $1 AND business_id = $2 AND type IN ('asset','liability') AND NOT contra AND NOT hidden
             AND (key IS NULL OR key IN ('checking','savings','cash','credit_card','loans'))`,
          [x.target, m.businessId],
        );
        if (!ok.rowCount) throw new HttpError(400, "bank_link", "Choose one of your bank or card accounts.");
        const taken = await db.query(
          `SELECT 1 FROM bank_connection_accounts a JOIN bank_connections c ON c.id = a.connection_id WHERE a.ledger_account_id = $1 AND a.id <> $2 AND c.disconnected_at IS NULL`,
          [x.target, a.id],
        );
        if (taken.rowCount) throw new HttpError(409, "bank_link", "That account already gets its lines from another connected account.");
        target = x.target;
      }
      if (target !== a.ledger_account_id) {
        changed = true;
        // A connected account of a removed connection may still point here; let it go.
        if (target) await db.query("UPDATE bank_connection_accounts SET ledger_account_id = NULL WHERE ledger_account_id = $1 AND id <> $2", [target, a.id]);
        await db.query("UPDATE bank_connection_accounts SET ledger_account_id = $2 WHERE id = $1", [a.id, target]);
        if (target && c.provider === "stripe") await subscribeStripeAccount(deps, s, crypto.decrypt(a.account_enc)).catch(refuse);
      }
      if (target) linked++;
    }
    // Plaid: read everything again so newly chosen accounts get their past lines (repeats are skipped).
    if (changed && c.provider === "plaid") await db.query("UPDATE bank_connections SET cursor_enc = NULL WHERE id = $1", [c.id]);
    await recordAudit(db, { action: "bank_link.accounts", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "bank_connection", resourceId: c.id, metadata: { linked } });
    let result = null;
    let error: string | null = null;
    if (linked) {
      try {
        result = await syncConnection(db, crypto, deps, s, c.id);
      } catch (err) {
        error = err instanceof Error ? err.message : "The bank couldn't be read.";
      }
    }
    await updatePlan(m.businessId);
    return { result, error, connections: await view(m.businessId) };
  });

  /** Reads new lines now. */
  app.post<{ Params: { id: string; cid: string } }>("/api/businesses/:id/bank/link/:cid/refresh", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const c = await connection(m.businessId, req.params.cid);
    const s = await bankLinkSettings(db, crypto);
    const r = await syncConnection(db, crypto, deps, s, c.id).catch(refuse);
    await recordAudit(db, { action: "bank_link.refresh", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "bank_connection", resourceId: c.id, metadata: { added: r.added, already: r.already, removed: r.removed } });
    return { result: r, connections: await view(m.businessId) };
  });

  /** Plaid: signed in again after the bank asked. */
  app.post<{ Params: { id: string; cid: string } }>("/api/businesses/:id/bank/link/:cid/reconnected", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const c = await connection(m.businessId, req.params.cid);
    await db.query("UPDATE bank_connections SET status = 'active', last_error = NULL, sync_requested_at = now() WHERE id = $1", [c.id]);
    await recordAudit(db, { action: "bank_link.reconnect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "bank_connection", resourceId: c.id });
    let error: string | null = null;
    await syncConnection(db, crypto, deps, await bankLinkSettings(db, crypto), c.id).catch((err) => (error = err instanceof Error ? err.message : "The bank couldn't be read."));
    return { error, connections: await view(m.businessId) };
  });

  /** Stops reading the bank. Lines already brought in stay; any charge for accounts past the included ones drops. */
  app.delete<{ Params: { id: string; cid: string } }>("/api/businesses/:id/bank/link/:cid", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const c = await connection(m.businessId, req.params.cid);
    await removeLink(db, crypto, deps, await bankLinkSettings(db, crypto), c.id);
    await db.query("UPDATE bank_connections SET disconnected_at = now(), access_enc = NULL, cursor_enc = NULL WHERE id = $1", [c.id]);
    await db.query("UPDATE bank_connection_accounts SET ledger_account_id = NULL WHERE connection_id = $1", [c.id]);
    await recordAudit(db, { action: "bank_link.disconnect", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, resourceType: "bank_connection", resourceId: c.id });
    await updatePlan(m.businessId);
    return { connections: await view(m.businessId) };
  });

  /**
   * Plaid's notice that an item has news. Unsigned, so it only asks for a read: the next background run reads the
   * bank with our own keys. Always answers 200 (nothing about the item is told back).
   */
  app.post("/api/webhooks/plaid", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const b = z.object({ webhook_type: z.string().max(50).optional(), webhook_code: z.string().max(80).optional(), item_id: z.string().max(200).optional() }).safeParse(req.body);
    if (b.success && b.data.item_id && ["TRANSACTIONS", "ITEM"].includes(b.data.webhook_type ?? "")) {
      await db.query("UPDATE bank_connections SET sync_requested_at = now() WHERE item_lookup = $1 AND disconnected_at IS NULL AND provider = 'plaid'", [crypto.lookup(b.data.item_id)]);
    }
    return { ok: true };
  });

  // ---- No SAS Business admin: which provider, and Plaid's keys ----
  async function admin(req: FastifyRequest) {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  }

  app.get("/api/platform/bank-link", async (req) => {
    await admin(req);
    const s = await bankLinkSettings(db, crypto);
    const counts = (await db.query("SELECT provider, COUNT(*)::int AS n FROM bank_connections WHERE disconnected_at IS NULL GROUP BY provider")).rows;
    return {
      provider: s.provider,
      ready: s.ready,
      plaid: { env: s.plaidEnv, clientId: s.plaidClientId, connected: !!s.plaid },
      stripeReady: !!s.stripe,
      connections: Object.fromEntries(counts.map((r) => [r.provider, r.n])),
      priceText: BANK_LINK_PRICE_TEXT,
    };
  });

  app.put("/api/platform/bank-link", async (req) => {
    const auth = await admin(req);
    const b = z
      .object({
        provider: z.enum(["plaid", "stripe"]).nullable(),
        plaidEnv: z.enum(["sandbox", "production"]).default("sandbox"),
        plaidClientId: z.string().trim().max(100).default(""),
        /** Empty keeps the saved secret. */
        plaidSecret: z.string().trim().max(200).default(""),
      })
      .parse(req.body);
    const s = await bankLinkSettings(db, crypto);
    const clientId = b.plaidClientId || s.plaidClientId;
    const secret = b.plaidSecret || s.plaid?.secret || "";
    if (b.plaidSecret || (b.plaidClientId && b.plaidClientId !== s.plaidClientId) || b.plaidEnv !== s.plaidEnv) {
      if (!clientId || !secret) throw new HttpError(400, "invalid_input", "Enter Plaid's client ID and secret.");
      try {
        await plaidCall(plaidBase(b.plaidEnv, plaidApiBase), { env: b.plaidEnv, clientId, secret }, "/institutions/get", { count: 1, offset: 0, country_codes: ["US"] });
      } catch (err) {
        if (err instanceof BankLinkError) throw new HttpError(400, "plaid_refused", `Plaid didn't accept these keys: ${err.message}`);
        throw new HttpError(400, "plaid_refused", "Plaid couldn't be reached. Please try again.");
      }
    }
    if (b.provider === "plaid" && !(clientId && secret)) throw new HttpError(400, "invalid_input", "Enter Plaid's client ID and secret first.");
    if (b.provider === "stripe" && !s.stripe) throw new HttpError(400, "invalid_input", "Connect No SAS Business's Stripe account above first.");
    await db.query("UPDATE platform_settings SET bank_provider = $1, plaid_env = $2, plaid_client_id = NULLIF($3, ''), plaid_secret_enc = $4, updated_at = now()", [
      b.provider,
      b.plaidEnv,
      clientId,
      secret ? crypto.encrypt(secret) : null,
    ]);
    await recordAudit(db, { action: "platform.bank_link_settings", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { provider: b.provider, plaidEnv: b.plaidEnv } });
    return { ok: true };
  });
}
