import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { OWNER_TODOS, defaultMenuOff, SUBSCRIPTION_PRICES, getTemplate, planPrice } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { systemMailSettings } from "../code-mail.js";
import { BillingError, currentPrice, ensurePrices, finishCheckout, firstPayment, isPlatformAdmin, planCounts, planOf, switchTerm, platformBusinessId, portalUrl, salesTaxOn, salesTaxShown, sendSubscribedEmail, startCheckout, syncPlan } from "../platform-billing.js";
import { PLATFORM_CONTACT } from "./data.js";
import { StripeError, type StripeApi } from "../stripe.js";

/**
 * Writes a read-only business may still make: its plan, downloading or closing it, emergency access,
 * signing the HIPAA agreement, and removing people (which lowers the price). Everything else that adds or changes is refused.
 */
const ALLOWED_WHEN_READ_ONLY = [
  /^\/api\/businesses\/:id\/hipaa-agreement\/sign$/,
  /^\/api\/businesses\/:id\/subscription(\/|$)/,
  /^\/api\/businesses\/:id\/texting\/cancel$/,
  /^\/api\/businesses\/:id\/(export|close|reopen)$/,
  /^\/api\/businesses\/:id\/emergency-access/,
  /^\/api\/businesses\/:id\/team\/invites\/:inviteId\/(cancel|remove-unfinished)$/,
];

export const READ_ONLY_MESSAGE =
  "This business is read-only: its No SAS Business plan isn't paid. You can still see and download everything. An owner or admin can subscribe in More, then Your plan.";

/** Refuses adding and changing for a business whose plan isn't paid (owner, 2026-12-09: "Read-only"). */
export async function readOnlyGuard(db: Db, req: FastifyRequest): Promise<void> {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const url = req.routeOptions?.url ?? "";
  if (!url.startsWith("/api/businesses/:id/")) return;
  if (req.method === "DELETE" && /^\/api\/businesses\/:id\/team\/members\/:userId$/.test(url)) return;
  if (ALLOWED_WHEN_READ_ONLY.some((r) => r.test(url))) return;
  const id = z.uuid().safeParse((req.params as { id?: string }).id);
  if (!id.success) return;
  const exists = (await db.query("SELECT 1 FROM businesses WHERE id = $1", [id.data])).rowCount;
  if (!exists) return;
  if ((await planOf(db, id.data)).access.readOnly) throw new HttpError(402, "read_only", READ_ONLY_MESSAGE);
}

export async function registerSubscriptions(app: FastifyInstance, { db, crypto, config, stripe }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }): Promise<void> {
  const textingLive = config.SMS_PROVIDER === "aws";
  const base = (req: FastifyRequest) => config.PUBLIC_URL ?? `${req.protocol}://${req.host}`;
  const fail = (err: unknown): never => {
    if (err instanceof BillingError) throw new HttpError(400, err.code, err.message);
    if (err instanceof StripeError) throw new HttpError(502, "stripe_refused", `Stripe didn't answer as expected: ${err.message}`);
    throw err;
  };

  /** The plan: where it stands, what it costs for this many users and locations, and the prices. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/subscription", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const ready = (await db.query("SELECT stripe_secret_enc IS NOT NULL AS ready FROM platform_settings")).rows[0]?.ready ?? false;
    const plan = await planOf(db, m.businessId);
    const counts = await planCounts(db, m.businessId);
    return {
      ...plan,
      ...counts,
      price: currentPrice(plan, counts.users, counts.locations, counts.bankAccounts, counts.texting),
      // The two ways to pay, for choosing when subscribing.
      choices: {
        monthly: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "monthly", counts.bankAccounts, counts.texting),
        yearly: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "yearly", counts.bankAccounts, counts.texting),
      },
      // Accountants on the team, who join free (shown on Your plan).
      freeAccountants: (await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM memberships WHERE business_id = $1 AND role = 'accountant'", [m.businessId])).rows[0]!.n,
      // When the first payment would be, for a plan chosen now.
      firstPaymentOn: firstPayment(plan.trialEndsAt),
      contact: PLATFORM_CONTACT,
      prices: SUBSCRIPTION_PRICES,
      ready,
      // Sales tax is added on top where it applies (owner, 2026-12-18).
      salesTax: await salesTaxShown(db),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/checkout", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = z.object({ term: z.enum(["monthly", "yearly"], { error: "Choose how to pay." }) }).parse(req.body ?? {});
    const url = await startCheckout(db, crypto, stripe, { businessId: m.businessId, returnBase: base(req), term: body.term }).catch(fail);
    await recordAudit(db, { action: "subscription.checkout", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { term: body.term } });
    return { url };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/finish", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { sessionId } = z.object({ sessionId: z.string().regex(/^cs_[A-Za-z0-9_]+$/).max(200) }).parse(req.body);
    const ok = await finishCheckout(db, crypto, stripe, m.businessId, sessionId).catch(fail);
    await recordAudit(db, { action: "subscription.start", outcome: ok ? "success" : "failure", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    if (!ok) throw new HttpError(400, "not_finished", "Stripe doesn't show this subscription as finished. If you paid, wait a minute and open Your plan again.");
    // What they agreed to, by email (a failure to send doesn't undo the plan).
    const emailed = await sendSubscribedEmail(db, crypto, systemMailSettings(config), m.businessId, base(req), PLATFORM_CONTACT).catch(() => 0);
    return { ok: true, emailed: emailed > 0 };
  });

  /** Reads the plan again from Stripe (after changing the card or canceling on Stripe's page). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/refresh", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    await syncPlan(db, crypto, stripe, m.businessId).catch(fail);
    return { ok: true };
  });

  /** Switches a running plan between month to month and the year up front. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/term", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { term } = z.object({ term: z.enum(["monthly", "yearly"], { error: "Choose how to pay." }) }).parse(req.body ?? {});
    const before = await planOf(db, m.businessId);
    const when = await switchTerm(db, crypto, stripe, m.businessId, term).catch(fail);
    await recordAudit(db, { action: "subscription.switch_term", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { term, when } });
    // Paid a new way now: what they agreed to, by email.
    const emailed = when === "now" && before.term !== term ? await sendSubscribedEmail(db, crypto, systemMailSettings(config), m.businessId, base(req), PLATFORM_CONTACT).catch(() => 0) : 0;
    return { when, emailed: emailed > 0 };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/portal", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const url = await portalUrl(db, crypto, stripe, m.businessId, `${base(req)}/plan?back=1`).catch(fail);
    await recordAudit(db, { action: "subscription.portal", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return { url };
  });

  // ---- No SAS Business admin (the owner's account only) ----
  async function admin(req: FastifyRequest) {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  }

  app.get("/api/platform/admin", async (req) => {
    const auth = await admin(req);
    const s = (await db.query("SELECT stripe_publishable_key, stripe_secret_enc FROM platform_settings")).rows[0];
    const rows = (
      await db.query(
        "SELECT b.id, b.name, b.created_at, b.is_platform FROM businesses b WHERE b.closed_at IS NULL ORDER BY b.created_at",
      )
    ).rows;
    const businesses = [];
    for (const r of rows) {
      const plan = await planOf(db, r.id);
      const counts = await planCounts(db, r.id);
      const price = currentPrice(plan, counts.users, counts.locations, counts.bankAccounts, counts.texting);
      businesses.push({ id: r.id, name: r.name, platform: r.is_platform as boolean, createdAt: new Date(r.created_at).toISOString(), users: counts.users, monthlyCents: price.monthlyCents, planName: price.plan, ...plan });
    }
    await recordAudit(db, { action: "platform.admin_view", outcome: "success", actorUserId: auth.userId, ip: req.ip });
    // A saved key that can't be read (for example after a data key change went wrong) shows as not connected, so it can be entered again.
    let secret = "";
    try {
      secret = s?.stripe_secret_enc ? crypto.decrypt(s.stripe_secret_enc) : "";
    } catch {
      secret = "";
    }
    // Asked of Stripe each time this page opens, so it's right as soon as Stripe Tax is set up.
    const salesTax = secret ? await salesTaxOn(db, stripe, secret) : false;
    const pid = await platformBusinessId(db, auth.userId);
    // Made, but this admin isn't in it.
    const elsewhere = !pid && !!(await db.query("SELECT 1 FROM businesses WHERE is_platform AND closed_at IS NULL")).rowCount;
    return {
      contact: PLATFORM_CONTACT,
      stripe: { connected: !!secret, publishableKey: s?.stripe_publishable_key ?? "", live: secret.includes("_live_") },
      salesTax,
      /** No SAS Business's own business (null until it's made). */
      platformBusiness: pid ? { id: pid, member: true } : elsewhere ? { id: "", member: false } : null,
      prices: SUBSCRIPTION_PRICES,
      businesses,
    };
  });

  // Your to-do: the owner's steps outside the app. What the app can check ticks itself; the rest by hand.
  const todos = async () => {
    const s = (await db.query("SELECT stripe_secret_enc, stripe_tax_on, bank_provider, plaid_env, plaid_secret_enc FROM platform_settings")).rows[0];
    let live = false;
    try {
      live = !!s?.stripe_secret_enc && crypto.decrypt(s.stripe_secret_enc).includes("_live_");
    } catch {
      live = false;
    }
    const auto: Record<string, boolean> = {
      stripe_live: live,
      stripe_tax: live && !!s?.stripe_tax_on,
      texting: textingLive,
      bank_partner: s?.bank_provider === "stripe" ? live : s?.bank_provider === "plaid" && s.plaid_env === "production" && !!s.plaid_secret_enc,
    };
    const marked = new Set((await db.query<{ id: string }>("SELECT id FROM platform_todos")).rows.map((r) => r.id));
    return { todos: OWNER_TODOS.map((t) => ({ id: t.id, done: t.auto ? !!auto[t.id] : marked.has(t.id) })) };
  };

  app.get("/api/platform/todos", async (req) => {
    await admin(req);
    return todos();
  });

  app.put<{ Params: { todoId: string } }>("/api/platform/todos/:todoId", async (req) => {
    const auth = await admin(req);
    const t = OWNER_TODOS.find((x) => x.id === req.params.todoId);
    if (!t) throw new HttpError(404, "not_found");
    if (t.auto) throw new HttpError(400, "invalid_input", "This one ticks itself off when it's done.");
    const { done } = z.object({ done: z.boolean() }).parse(req.body);
    if (done) await db.query("INSERT INTO platform_todos (id, done_by) VALUES ($1,$2) ON CONFLICT (id) DO NOTHING", [t.id, auth.userId]);
    else await db.query("DELETE FROM platform_todos WHERE id = $1", [t.id]);
    await recordAudit(db, { action: "platform.todo_update", outcome: "success", actorUserId: auth.userId, resourceType: "platform_todo", resourceId: t.id, ip: req.ip, metadata: { done } });
    return todos();
  });

  /**
   * Makes No SAS Business's own business (owner, 2026-12-18: "I need to get my two different businesses separated"):
   * a Software company, never billed, with the admin as its only owner. The early list's website key moves there,
   * and the software subscriptions tool leaves the owner's other never-billed business. Starts with no data.
   */
  app.post("/api/platform/business", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req, reply) => {
    const auth = await admin(req);
    if ((await db.query("SELECT 1 FROM businesses WHERE is_platform AND closed_at IS NULL")).rowCount) throw new HttpError(409, "platform_exists", "No SAS Business's own business is already made. Open it from the business list at the top.");
    const template = getTemplate("software")!;
    const own = (
      await db.query<{ id: string; timezone: string; state: string | null; early_list_key_enc: string | null }>(
        `SELECT b.id, b.timezone, b.state, b.early_list_key_enc FROM businesses b JOIN memberships m ON m.business_id = b.id
          WHERE m.user_id = $1 AND m.role = 'owner' AND b.plan_status = 'comped' AND NOT b.is_platform ORDER BY b.created_at LIMIT 1`,
        [auth.userId],
      )
    ).rows[0];
    const client = await db.connect();
    let id: string;
    try {
      await client.query("BEGIN");
      id = (
        await client.query<{ id: string }>(
          `INSERT INTO businesses (name, template_id, healthcare, hipaa, modules, timezone, state, plan_status, trial_ends_at, is_platform, early_list_key_enc, menu_off)
           VALUES ('No SAS Business', $1, false, false, $2, $3, $4, 'comped', now(), true, $5, $6) RETURNING id`,
          [template.id, template.defaultModules, own?.timezone ?? "America/Chicago", own?.state ?? null, own?.early_list_key_enc ?? null, defaultMenuOff(template)],
        )
      ).rows[0]!.id;
      await client.query("INSERT INTO memberships (business_id, user_id, role) VALUES ($1,$2,'owner')", [id, auth.userId]);
      if (own) {
        await client.query("UPDATE businesses SET early_list_key_enc = NULL, modules = array_remove(modules, 'software') WHERE id = $1", [own.id]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "platform.business_create", outcome: "success", actorUserId: auth.userId, businessId: id, resourceType: "business", resourceId: id, ip: req.ip, metadata: { from: own?.id ?? null } });
    return reply.status(201).send({ id });
  });

  app.put("/api/platform/stripe", async (req) => {
    const auth = await admin(req);
    const k = z
      .object({
        publishableKey: z.string().trim().regex(/^pk_(test|live)_[A-Za-z0-9]+$/, "That doesn't look like a publishable key (it starts with pk_)."),
        secretKey: z.string().trim().regex(/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/, "That doesn't look like a secret key (it starts with sk_ or rk_)."),
      })
      .parse(req.body);
    if (k.publishableKey.includes("_live_") !== k.secretKey.includes("_live_")) throw new HttpError(400, "invalid_input", "Use two test keys or two live keys, not one of each.");
    try {
      await stripe.checkKey(k.secretKey);
      await ensurePrices(stripe, k.secretKey);
      await salesTaxOn(db, stripe, k.secretKey);
    } catch (err) {
      if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe didn't accept the key: ${err.message}`);
      throw err;
    }
    await db.query("UPDATE platform_settings SET stripe_publishable_key = $1, stripe_secret_enc = $2, updated_at = now()", [k.publishableKey, crypto.encrypt(k.secretKey)]);
    await recordAudit(db, { action: "platform.stripe_connect", outcome: "success", actorUserId: auth.userId, ip: req.ip, metadata: { live: k.secretKey.includes("_live_") } });
    return { ok: true };
  });

  app.delete("/api/platform/stripe", async (req) => {
    const auth = await admin(req);
    await db.query("UPDATE platform_settings SET stripe_publishable_key = NULL, stripe_secret_enc = NULL, updated_at = now()");
    await recordAudit(db, { action: "platform.stripe_disconnect", outcome: "success", actorUserId: auth.userId, ip: req.ip });
    return { ok: true };
  });
}
