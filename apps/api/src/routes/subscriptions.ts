import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SUBSCRIPTION_PRICES, planPrice } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { systemMailSettings } from "../code-mail.js";
import { BillingError, currentPrice, ensurePrices, finishCheckout, introPreview, isPlatformAdmin, planCounts, planOf, portalUrl, salesTaxOn, salesTaxShown, sendSubscribedEmail, startCheckout, syncPlan } from "../platform-billing.js";
import { PLATFORM_CONTACT } from "./data.js";
import { StripeError, type StripeApi } from "../stripe.js";

/**
 * Writes a read-only business may still make: its plan, downloading or closing it, emergency access,
 * and removing people (which lowers the price). Everything else that adds or changes is refused.
 */
const ALLOWED_WHEN_READ_ONLY = [
  /^\/api\/businesses\/:id\/subscription(\/|$)/,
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
      price: currentPrice(plan, counts.users, counts.locations, counts.bankAccounts),
      // The two ways to pay, for choosing when subscribing.
      choices: {
        intro: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "intro", counts.bankAccounts),
        monthly: planPrice(counts.users, counts.locations, SUBSCRIPTION_PRICES, "monthly", counts.bankAccounts),
      },
      // For a first-year price chosen now: the first payment and the commitment's end.
      introPreview: introPreview(plan.trialEndsAt),
      contact: PLATFORM_CONTACT,
      prices: SUBSCRIPTION_PRICES,
      ready,
      // Sales tax is added on top where it applies (owner, 2026-12-18).
      salesTax: await salesTaxShown(db),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/subscription/checkout", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = z
      .object({ term: z.enum(["intro", "monthly"], { error: "Choose how to pay." }), agreeCommitment: z.boolean().optional() })
      .parse(req.body ?? {});
    if (body.term === "intro" && body.agreeCommitment !== true) {
      throw new HttpError(400, "agree_commitment", "Please agree to the 1-year commitment to get the first-year price.");
    }
    const url = await startCheckout(db, crypto, stripe, { businessId: m.businessId, returnBase: base(req), term: body.term }).catch(fail);
    await recordAudit(db, { action: "subscription.checkout", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { term: body.term, agreedCommitment: body.term === "intro" } });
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
        `SELECT b.id, b.name, b.created_at, (SELECT COUNT(*)::int FROM memberships m WHERE m.business_id = b.id) AS users
           FROM businesses b WHERE b.closed_at IS NULL ORDER BY b.created_at`,
      )
    ).rows;
    const businesses = [];
    for (const r of rows) {
      const plan = await planOf(db, r.id);
      const counts = await planCounts(db, r.id);
      businesses.push({ id: r.id, name: r.name, createdAt: new Date(r.created_at).toISOString(), users: Math.max(1, r.users), monthlyCents: currentPrice(plan, r.users, 1, counts.bankAccounts).totalCents, ...plan });
    }
    await recordAudit(db, { action: "platform.admin_view", outcome: "success", actorUserId: auth.userId, ip: req.ip });
    const secret = s?.stripe_secret_enc ? crypto.decrypt(s.stripe_secret_enc) : "";
    // Asked of Stripe each time this page opens, so it's right as soon as Stripe Tax is set up.
    const salesTax = secret ? await salesTaxOn(db, stripe, secret) : false;
    return {
      stripe: { connected: !!secret, publishableKey: s?.stripe_publishable_key ?? "", live: secret.includes("_live_") },
      salesTax,
      prices: SUBSCRIPTION_PRICES,
      businesses,
    };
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
