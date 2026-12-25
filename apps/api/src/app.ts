import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import { getBusinessKind, ACCOUNTING_BASES, HEALTH_PARTS, MENU_EXTRA_IDS, defaultMenuOff, SUBSCRIPTION_PRICES, US_STATE_CODES, giftChoiceWarning, giftLaw, GIFT_IDEA_PROMPT_MAX, POST_IDEA_PROMPT_MAX, MODULES, MODULE_IDS, ROLE_PERMISSIONS, TEMPLATES, TEMPLATE_SPECIALTY, brandPalette, getTemplate, isHexColor, isModuleId, payrollState, redactPhi } from "@sas/core";
import { requireAiLeft } from "./ai/limit.js";
import { createAiProvider, type AiProvider } from "./ai/index.js";
import { chainKeyFor, recordAudit } from "./audit.js";
import { logSafeUrl } from "./log-url.js";
import { encryptPlainNames } from "./encrypt-names.js";
import { chainStatus, checkAuditChains, checkInSnapshot, saveChainResult } from "./audit-check.js";
import { registerAccounting } from "./routes/accounting.js";
import { registerAccountingExtras } from "./routes/accounting-extras.js";
import { registerAvailability } from "./routes/availability.js";
import { registerEmail } from "./routes/email.js";
import { registerGifts } from "./routes/gifts.js";
import { registerIntake } from "./routes/intake.js";
import { defaultPortalMailer, registerPortal, type PortalMailer } from "./routes/portal.js";
import { registerPortalInvites } from "./routes/portal-invite.js";
import { registerPortalRefunds } from "./routes/portal-refund.js";
import { registerLedger } from "./routes/ledger.js";
import { registerLeftOutSales } from "./routes/left-out-sales.js";
import { registerBank } from "./routes/bank.js";
import { registerBankLink } from "./routes/bank-link.js";
import { registerBills } from "./routes/bills.js";
import { registerAssets } from "./routes/assets.js";
import { registerQbImport } from "./routes/qb-import.js";
import { registerEstimatedTax } from "./routes/estimated-tax.js";
import { registerStatementSettings } from "./routes/statements.js";
import { defaultAccountMailer, registerPasswordForgot, type AccountMailer } from "./routes/password-forgot.js";
import { registerEstimates } from "./routes/estimates.js";
import { registerInvoices } from "./routes/invoices.js";
import { registerPaymentPhotos } from "./routes/payment-photos.js";
import { registerMonthlyBilling } from "./routes/monthly-billing.js";
import { registerInvoicePay } from "./routes/invoice-pay.js";
import { registerCardRequests } from "./routes/card-requests.js";
import { registerLaterCharges } from "./later-charges.js";
import { registerSurcharge } from "./surcharge.js";
import { registerRooms } from "./routes/rooms.js";
import { registerClientVisits } from "./routes/client-visits.js";
import { registerData } from "./routes/data.js";
import { registerEmergency } from "./routes/emergency.js";
import { registerPayroll } from "./routes/payroll.js";
import { registerHr } from "./routes/hr.js";
import { registerHrOffers } from "./routes/hr-offers.js";
import { registerPayrollTaxes } from "./routes/payroll-taxes.js";
import { registerAds } from "./routes/ads.js";
import { registerMarketing } from "./routes/marketing.js";
import { registerClientPrices } from "./routes/client-prices.js";
import { registerClientCredit } from "./routes/client-credit.js";
import { registerMemberships } from "./routes/memberships.js";
import { registerMembershipBilling } from "./routes/membership-billing.js";
import { registerDoor } from "./routes/door.js";
import { registerClasses } from "./routes/classes.js";
import { createVideos, videoStoreFromConfig } from "./videos.js";
import { registerVideoTimes } from "./video-times.js";
import { registerFormChecks } from "./routes/form-checks.js";
import { registerFitness } from "./routes/fitness.js";
import { registerFitnessTeam } from "./routes/fitness-team.js";
import { registerFitnessPrograms } from "./routes/fitness-programs.js";
import { registerWorkouts } from "./routes/workouts.js";
import { registerMemberReports } from "./routes/member-reports.js";
import { registerSoftware } from "./routes/software.js";
import { kisiApi, type KisiApi } from "./kisi.js";
import { registerBalances } from "./routes/balances.js";
import { registerImports } from "./routes/imports.js";
import { registerCalendarSync } from "./routes/calendar-sync.js";
import { registerEarlyList } from "./routes/early-list.js";
import { registerRetention } from "./routes/retention.js";
import { registerAutoEmails } from "./routes/auto-emails.js";
import { registerCampaigns } from "./routes/campaigns.js";
import { registerBusinessPage } from "./routes/business-page.js";
import { registerPlanner } from "./routes/planner.js";
import { registerSocial } from "./routes/social.js";
import { registerTeam } from "./routes/team.js";
import { registerSharing } from "./routes/sharing.js";
import { rememberPublicBase } from "./intake-links.js";
import { registerNotes } from "./routes/notes.js";
import { registerTraining } from "./routes/training.js";
import { registerAddresses } from "./routes/addresses.js";
import { registerBeauty } from "./routes/beauty.js";
import { beautyOn, guessBeautyServices, guessServices } from "./beauty.js";
import { registerLevels } from "./routes/levels.js";
import { registerFamily } from "./routes/family.js";
import { registerLessons } from "./routes/lessons.js";
import { guessLessonServices, lessonsOn } from "./lessons.js";
import { portalSessions } from "./portal-session.js";
import { registerNotesToFinish } from "./notes-to-finish.js";
import { registerTimeClock } from "./routes/time-clock.js";
import { registerInsurance } from "./routes/insurance.js";
import { registerProblems } from "./routes/problems.js";
import { watchStripe } from "./service-health.js";
import { registerGettingStarted } from "./routes/getting-started.js";
import { registerSaleDrafts } from "./routes/sale-drafts.js";
import { registerPos } from "./routes/pos.js";
import { registerClientMerge } from "./routes/client-merge.js";
import { registerOnlineGifts } from "./routes/online-gifts.js";
import { agreementState } from "./hipaa-agreement.js";
import { registerHipaaAgreement } from "./routes/hipaa-agreement.js";
import { readOnlyGuard, registerSubscriptions } from "./routes/subscriptions.js";
import { registerTexting } from "./routes/texting.js";
import { registerHandTexts } from "./routes/hand-texts.js";
import { registerPracticeView } from "./practice-view.js";
import { practiceGuard, registerPractice } from "./practice.js";
import { isPlatformAdmin, planOf, platformBusinessId, syncPlan } from "./platform-billing.js";
import { stripeApi, type StripeApi } from "./stripe.js";
import { DEFAULT_SERVICES, registerScheduling } from "./routes/scheduling.js";
import {
  HttpError,
  LOCKOUT_MINUTES,
  MAX_FAILED_LOGINS,
  MAX_PIN_FAILURES,
  SESSION_COOKIE,
  REMEMBER_COOKIE,
  REMEMBER_DAYS,
  checkCode,
  clearSessionCookie,
  forgetDevices,
  isRememberedDevice,
  rememberDevice,
  createSession,
  hashPassword,
  issueCode,
  maskEmail,
  type CodeMailer,
  pinProblem,
  requireAuth,
  requireMembership,
  resolveSession,
  verifyPassword,
} from "./auth.js";
import { defaultCodeMailer } from "./code-mail.js";
import { cookieSecure, type Config } from "./config.js";
import { cryptoFromConfig, randomToken, sha256 } from "./crypto.js";
import type { Db } from "./db.js";

export interface AppDeps {
  config: Config;
  db: Db;
  ai?: AiProvider;
  /** Sends two-step sign-in codes (tests pass one that keeps them). */
  codeMailer?: CodeMailer;
  /** Sends client portal sign-in codes (tests record them instead). */
  portalMailer?: PortalMailer;
  /** Sends password reset links and "password changed" notices (tests record them). */
  accountMailer?: AccountMailer;
  /** Stripe, for gift certificates sold online (tests pass a stand-in). */
  stripe?: StripeApi;
  /** Kisi smart locks (tests pass a stand-in). */
  kisi?: KisiApi;
}

const email = z.email().max(254);
const password = z.string().min(12, "Use at least 12 characters.").max(128);
const moduleList = z.array(z.string()).max(MODULE_IDS.length).refine((ms) => ms.every(isModuleId), "Unknown module");


/** The screen for the coach: the address only, with ids and anything after ? or # taken out. */
export function coachScreen(path: string): string {
  return (path.split(/[?#]/)[0] ?? "")
    .split("/")
    .map((seg) => (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(seg) || /\d{3,}/.test(seg) ? ":id" : seg.replace(/[^a-z0-9-]/gi, "")))
    .join("/")
    .slice(0, 80) || "/";
}

export async function buildApp({ config, db, ai = createAiProvider(config), codeMailer, portalMailer, accountMailer, stripe = stripeApi(config.STRIPE_API_BASE, fetch, watchStripe(db)), kisi = kisiApi(config.KISI_API_BASE) }: AppDeps): Promise<FastifyInstance> {
  const crypto = cryptoFromConfig(config);
  // Item and package names stored before they were encrypted (migration 080).
  await encryptPlainNames(db, crypto);
  const mailer = codeMailer ?? defaultCodeMailer(db, crypto, config);
  /** Emails a code and says where it went (masked). */
  const sendCode = async (userId: string, purpose: "login" | "enable" | "confirm") => {
    const fresh = await issueCode(db, crypto, mailer, userId, purpose);
    const to = maskEmail(crypto.decrypt((await db.query("SELECT email_enc FROM users WHERE id = $1", [userId])).rows[0]!.email_enc));
    return { sentTo: to, fresh };
  };
  // A real hash to check against when the email is unknown, so response time does not reveal which accounts exist.
  const dummyHash = await hashPassword(randomToken());
  const app = Fastify({
    trustProxy: true,
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
            level: "info",
            // Never log credentials or bodies; request logs carry method, path and status only.
            redact: ["req.headers.cookie", "req.headers.authorization", "res.headers['set-cookie']"],
            // Pay and card tokens and gift codes in an address are hidden (see log-url.ts).
            serializers: {
              req: (req: { method: string; url: string; hostname?: string; ip?: string }) => ({ method: req.method, url: logSafeUrl(req.url), host: req.hostname, remoteAddress: req.ip }),
            },
          },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // React sets a few inline style attributes (brand colors); no inline scripts are allowed.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "blob:"],
        // Workout videos are fetched (signed in) and played from the page's own memory.
        mediaSrc: ["'self'", "blob:"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    hsts: { maxAge: 63072000, includeSubDomains: true, preload: true },
  });
  // The online gift certificate page and the invoice pay page are the only screens that load Stripe's card form (from Stripe's own site).
  const STRIPE_CSP = [
    "default-src 'self'",
    "script-src 'self' https://js.stripe.com https://*.js.stripe.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.stripe.com",
    "connect-src 'self' https://api.stripe.com",
    "frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  // The bank sign-in page is the only signed-in page that loads the bank partner's window (Plaid's or Stripe's).
  const BANK_CSP = [
    "default-src 'self'",
    "script-src 'self' https://cdn.plaid.com https://js.stripe.com https://*.js.stripe.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.plaid.com https://*.stripe.com",
    "connect-src 'self' https://production.plaid.com https://sandbox.plaid.com https://api.stripe.com",
    "frame-src https://cdn.plaid.com https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.method === "GET" && /^\/bank-connect\/?(\?|$)/.test(req.url)) reply.header("content-security-policy", BANK_CSP);
    if (req.method === "GET" && (/^\/(gift|join)\/[a-z0-9-]+\/?(\?|$)/.test(req.url) || /^\/(pay|card)\/[A-Za-z0-9_-]+\/?(\?|$)/.test(req.url) || /^\/member\/?(\?|$)/.test(req.url))) reply.header("content-security-policy", STRIPE_CSP);
    return payload;
  });
  await app.register(cookie);
  // Videos come as the file itself and are read as they arrive (videos.ts counts and limits them).
  app.addContentTypeParser(/^video\//, (_req, payload, done) => done(null, payload));
  const videos = createVideos({ db, crypto, store: videoStoreFromConfig(config) });
  app.addHook("onClose", () => videos.close());
  // The limit is per internet address, and everyone in a gym shares one Wi-Fi: the members' workout pages get their own,
  // larger allowance, so logging sets at a busy time never blocks them or the front desk (found 2026-12-22).
  app.addHook("onRoute", (r) => {
    if (r.url.startsWith("/api/workouts/")) r.config = { rateLimit: { max: Math.max(1500, config.RATE_LIMIT_PER_MINUTE), timeWindow: "1 minute" }, ...r.config };
  });
  await app.register(rateLimit, { max: config.RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" });

  app.decorateRequest("auth", null);
  app.decorateRequest("lockedSession", null);

  app.addHook("onRequest", async (req) => {
    // Cross-site request forgery guard: browsers cannot add this header cross-origin without CORS, which we never enable.
    // Providers' notices (/api/webhooks/...) come from their servers; they only ask for a read with our own keys.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers["x-sas-request"] !== "1" && !req.url.startsWith("/api/webhooks/")) {
      throw new HttpError(403, "missing_request_header");
    }
    const session = await resolveSession(db, config, req.cookies[SESSION_COOKIE], req.headers["x-sas-background"] === "1");
    req.auth = session.auth;
    // A locked session counts as not signed in (signed-in pages answer "session_locked");
    // public pages, such as a client's form on the front-desk device, keep working.
    req.lockedSession = session.locked;
  });

  // A business whose No SAS Business plan isn't paid is read-only (after its trial and grace days).
  app.addHook("preHandler", async (req) => readOnlyGuard(db, req));
  // The practice business never reaches the outside world.
  app.addHook("preHandler", async (req) => practiceGuard(db, req));

  app.addHook("onSend", async (_req, reply) => {
    // Responses may contain PHI: never let browsers or proxies cache them.
    reply.header("Cache-Control", "no-store");
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      // A portal PDF link opened straight in a browser (a shared link, or after the session ended): send them to
      // the portal's sign-in page instead of showing raw error text. The PDF itself stays private to the client.
      const pdf = /^\/api\/portal\/([a-z0-9-]+)\/.*\/pdf(\?|$)/.exec(req.url);
      if (pdf && req.method === "GET" && err.status === 401 && !req.headers["x-sas-request"] && (req.headers.accept ?? "").includes("text/html")) {
        return reply.redirect(`/portal/${pdf[1]}`, 303);
      }
      const extra = {
        ...("conflicts" in err ? { conflicts: (err as HttpError & { conflicts: unknown }).conflicts } : {}),
        ...("skip" in err ? { skip: (err as HttpError & { skip: unknown }).skip } : {}),
        ...("noteId" in err ? { noteId: (err as HttpError & { noteId: unknown }).noteId } : {}),
        ...("problems" in err ? { problems: (err as HttpError & { problems: unknown }).problems } : {}),
      };
      return reply.status(err.status).send({ error: err.code, message: err.message, ...extra });
    }
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: "invalid_input", message: err.issues[0]?.message ?? "Invalid input", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.status(429).send({ error: "rate_limited", message: "Too many tries. Please wait a minute and try again." });
    if (status && status < 500) return reply.status(status).send({ error: "request_error", message: (err as Error).message });
    // A short code anyone can read off the screen: the error's kind, a database error number, and
    // whether a stored field couldn't be decrypted. Never the error's own text (it could hold data).
    const e = err as { name?: unknown; code?: unknown; message?: unknown };
    const msg = typeof e.message === "string" ? e.message : "";
    const errorCode = [
      typeof e.name === "string" ? e.name.replace(/[^A-Za-z]/g, "").slice(0, 30) : "Error",
      typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) ? `db${e.code}` : "",
      /encrypted with|unable to authenticate data|unrecognized ciphertext/i.test(msg) ? "decrypt" : "",
      `${req.method}-${(req.routeOptions?.url ?? "").replace(/^\/api\/businesses\/:id\//, "").replace(/[^A-Za-z0-9:/_-]/g, "").slice(0, 60)}`,
    ].filter(Boolean).join("-");
    req.log.error({ err: { name: (err as Error).name }, errorCode }, "unhandled error");
    return reply.status(500).send({ error: "server_error", message: `Something went wrong (error code ${errorCode}).`, errorCode });
  });

  const ip = (req: FastifyRequest) => req.ip;
  const deviceOf = (req: FastifyRequest) => ({ crypto, userAgent: req.headers["user-agent"], ip: req.ip });

  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/meta", async () => ({ templates: TEMPLATES, modules: Object.values(MODULES), roles: ROLE_PERMISSIONS, earlyList: !!config.EARLY_LIST_URL }));

  // ---- Accounts -----------------------------------------------------------

  app.post("/api/auth/register", { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(120), email, password }).parse(req.body);
    const lookup = crypto.lookup(body.email);
    const exists = await db.query("SELECT 1 FROM users WHERE email_lookup = ANY($1)", [crypto.lookups(body.email)]);
    if (exists.rowCount) throw new HttpError(409, "email_taken", "An account with that email already exists.");
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO users (email_lookup, email_enc, name_enc, password_hash) VALUES ($1,$2,$3,$4) RETURNING id",
      [lookup, crypto.encrypt(body.email.trim().toLowerCase()), crypto.encrypt(body.name), await hashPassword(body.password)],
    );
    const userId = rows[0]!.id;
    await recordAudit(db, { action: "user.register", outcome: "success", actorUserId: userId, ip: ip(req) });
    const token = await createSession(db, config, userId, deviceOf(req));
    setSessionCookie(reply, token, config);
    return reply.status(201).send({ ok: true });
  });

  app.post("/api/auth/login", { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ email, password: z.string().max(128), code: z.string().max(10).optional(), remember: z.boolean().optional() }).parse(req.body);
    const { rows } = await db.query<{
      id: string; password_hash: string; mfa_enabled: boolean; locked: boolean;
    }>(
      "SELECT id, password_hash, mfa_enabled, (locked_until IS NOT NULL AND locked_until > now()) AS locked FROM users WHERE email_lookup = ANY($1)",
      [crypto.lookups(body.email)],
    );
    const user = rows[0];
    const passwordOk = await verifyPassword(user?.password_hash ?? dummyHash, body.password);
    if (!user || !passwordOk || user.locked) {
      if (user && !user.locked) {
        await db.query(
          `UPDATE users SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
           WHERE id = $1`,
          [user.id, MAX_FAILED_LOGINS, LOCKOUT_MINUTES],
        );
      }
      await recordAudit(db, { action: "user.login", outcome: "denied", actorUserId: user?.id ?? null, ip: ip(req), metadata: { reason: user?.locked ? "locked" : "bad_credentials" } });
      if (user?.locked) throw new HttpError(429, "locked", `Too many attempts. Try again in ${LOCKOUT_MINUTES} minutes.`);
      throw new HttpError(401, "invalid_credentials", "That email and password do not match.");
    }
    const remembered = user.mfa_enabled && !body.code && (await isRememberedDevice(db, user.id, req.cookies[REMEMBER_COOKIE]));
    if (user.mfa_enabled && !remembered) {
      // Right password: email a code (asking again, after a short wait, sends a new one).
      if (!body.code) {
        const { sentTo, fresh } = await sendCode(user.id, "login");
        if (fresh) await recordAudit(db, { action: "user.login_code_sent", outcome: "success", actorUserId: user.id, ip: ip(req) });
        return reply.status(401).send({ error: "mfa_code_required", sentTo, message: `We emailed a 6-digit code to ${sentTo}. It works for 10 minutes.` });
      }
      if (!(await checkCode(db, crypto, user.id, "login", body.code))) {
        await recordAudit(db, { action: "user.login", outcome: "denied", actorUserId: user.id, ip: ip(req), metadata: { reason: "bad_mfa_code" } });
        throw new HttpError(401, "invalid_mfa_code", "That code did not work. Codes work once, for 10 minutes. Choose Send a new code.");
      }
      if (body.remember) {
        setRememberCookie(reply, await rememberDevice(db, user.id, deviceOf(req)), config);
        await recordAudit(db, { action: "user.device_remembered", outcome: "success", actorUserId: user.id, ip: ip(req) });
      }
    }
    await db.query("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1", [user.id]);
    await recordAudit(db, { action: "user.login", outcome: "success", actorUserId: user.id, ip: ip(req), metadata: { mfa: user.mfa_enabled, ...(remembered ? { rememberedDevice: true } : {}) } });
    setSessionCookie(reply, await createSession(db, config, user.id, deviceOf(req)), config);
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await db.query("UPDATE sessions SET revoked_at = now() WHERE token_hash = $1", [sha256(token)]);
    const who = req.auth?.userId ?? req.lockedSession?.userId;
    if (who) await recordAudit(db, { action: "user.logout", outcome: "success", actorUserId: who, ip: ip(req) });
    clearSessionCookie(reply);
    return { ok: true };
  });

  // ---- Signed-in devices ------------------------------------------------------
  // A person sees every place they are signed in (still open or locked by PIN)
  // and can sign out any of the others, or all of them at once. Their own
  // sessions only; the device name and address are decrypted just for them.

  app.get("/api/auth/sessions", async (req) => {
    const auth = requireAuth(req);
    const { rows } = await db.query<{
      id: string; device_enc: string | null; ip_enc: string | null; created_at: Date; last_seen_at: Date; locked: boolean;
    }>(
      `SELECT s.id, s.device_enc, s.ip_enc, s.created_at, s.last_seen_at,
              (s.locked_at IS NOT NULL OR s.last_seen_at <= now() - make_interval(mins => $2)) AS locked
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND (s.id = $3 OR (s.locked_at IS NULL AND s.last_seen_at > now() - make_interval(mins => $2)) OR u.pin_hash IS NOT NULL)
        ORDER BY (s.id = $3) DESC, s.last_seen_at DESC`,
      [auth.userId, config.SESSION_IDLE_MINUTES, auth.sessionId],
    );
    await recordAudit(db, { action: "session.list", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    return {
      sessions: rows.map((r) => ({
        id: r.id,
        device: r.device_enc ? crypto.decrypt(r.device_enc) : "A device signed in before this list began",
        ip: r.ip_enc ? crypto.decrypt(r.ip_enc) : null,
        signedInAt: r.created_at.toISOString(),
        lastActiveAt: r.last_seen_at.toISOString(),
        current: r.id === auth.sessionId,
        locked: r.id === auth.sessionId ? false : r.locked,
      })),
    };
  });

  app.delete("/api/auth/sessions/:id", async (req) => {
    const auth = requireAuth(req);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    if (id === auth.sessionId) throw new HttpError(400, "current_session", "To sign out of this device, use Sign out.");
    const { rowCount } = await db.query(
      "UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
      [id, auth.userId],
    );
    // Same answer for "not yours" and "already signed out", so ids cannot be probed.
    if (!rowCount) throw new HttpError(404, "not_found", "That device is already signed out.");
    await recordAudit(db, { action: "session.revoke", outcome: "success", actorUserId: auth.userId, resourceType: "session", resourceId: id, ip: ip(req) });
    return { ok: true };
  });

  app.post("/api/auth/sessions/sign-out-others", async (req) => {
    const auth = requireAuth(req);
    const { rowCount } = await db.query(
      "UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL",
      [auth.userId, auth.sessionId],
    );
    // A lost phone should need the code again too: forget every other remembered device.
    const forgotten = await forgetDevices(db, auth.userId, req.cookies[REMEMBER_COOKIE]);
    await recordAudit(db, { action: "session.revoke_others", outcome: "success", actorUserId: auth.userId, ip: ip(req), metadata: { count: rowCount ?? 0, rememberedDevicesForgotten: forgotten } });
    return { ok: true, signedOut: rowCount ?? 0 };
  });

  /** Forgets every remembered device, this one too: the next sign-in anywhere needs an emailed code. */
  app.post("/api/auth/remembered-devices/forget", async (req, reply) => {
    const auth = requireAuth(req);
    const count = await forgetDevices(db, auth.userId);
    reply.clearCookie(REMEMBER_COOKIE, { path: "/api/auth" });
    await recordAudit(db, { action: "user.devices_forgotten", outcome: "success", actorUserId: auth.userId, ip: ip(req), metadata: { count } });
    return { ok: true, forgotten: count };
  });

  // ---- PIN lock -------------------------------------------------------------
  /** Sets or changes the person's PIN (their password confirms it is them). */
  app.put("/api/auth/pin", { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } }, async (req) => {
    const auth = requireAuth(req);
    const body = z.object({ pin: z.string().max(20), password: z.string().max(128) }).parse(req.body);
    const u = (await db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [auth.userId])).rows[0]!;
    if (!(await verifyPassword(u.password_hash, body.password))) {
      await recordAudit(db, { action: "user.pin_set", outcome: "denied", actorUserId: auth.userId, ip: ip(req), metadata: { reason: "bad_password" } });
      throw new HttpError(401, "invalid_password", "That password is not right.");
    }
    const problem = pinProblem(body.pin);
    if (problem) throw new HttpError(400, "invalid_pin", problem);
    await db.query("UPDATE users SET pin_hash = $2 WHERE id = $1", [auth.userId, await hashPassword(body.pin)]);
    await recordAudit(db, { action: "user.pin_set", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    return { ok: true };
  });

  app.delete("/api/auth/pin", async (req) => {
    const auth = requireAuth(req);
    await db.query("UPDATE users SET pin_hash = NULL WHERE id = $1", [auth.userId]);
    await recordAudit(db, { action: "user.pin_remove", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    return { ok: true };
  });

  /** Locks this session now (for example before walking away). */
  app.post("/api/auth/lock", async (req) => {
    if (req.lockedSession) return { ok: true, locked: true };
    const auth = requireAuth(req);
    const has = (await db.query<{ has: boolean }>("SELECT pin_hash IS NOT NULL AS has FROM users WHERE id = $1", [auth.userId])).rows[0]!.has;
    if (!has) throw new HttpError(400, "no_pin", "Set a PIN first (Account and security).");
    await db.query("UPDATE sessions SET locked_at = now() WHERE id = $1", [auth.sessionId]);
    await recordAudit(db, { action: "session.lock", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    return { ok: true, locked: true };
  });

  /** Unlocks this session with the PIN. Too many wrong PINs end the session: then sign in again with the password. */
  app.post("/api/auth/unlock", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const locked = req.lockedSession;
    if (!locked) {
      if (req.auth) return { ok: true };
      throw new HttpError(401, "not_signed_in");
    }
    const { pin } = z.object({ pin: z.string().max(20) }).parse(req.body);
    const u = (await db.query<{ pin_hash: string | null }>("SELECT pin_hash FROM users WHERE id = $1", [locked.userId])).rows[0];
    if (u?.pin_hash && (await verifyPassword(u.pin_hash, pin))) {
      await db.query("UPDATE sessions SET locked_at = NULL, pin_failures = 0, last_seen_at = now() WHERE id = $1", [locked.sessionId]);
      await recordAudit(db, { action: "session.unlock", outcome: "success", actorUserId: locked.userId, ip: ip(req) });
      return { ok: true };
    }
    const failures = (await db.query<{ n: number }>("UPDATE sessions SET pin_failures = pin_failures + 1 WHERE id = $1 RETURNING pin_failures AS n", [locked.sessionId])).rows[0]!.n;
    await recordAudit(db, { action: "session.unlock", outcome: "denied", actorUserId: locked.userId, ip: ip(req), metadata: { failures } });
    if (failures >= MAX_PIN_FAILURES) {
      await db.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [locked.sessionId]);
      clearSessionCookie(reply);
      throw new HttpError(401, "signed_out", "Too many wrong PINs. Sign in again with your password.");
    }
    const left = MAX_PIN_FAILURES - failures;
    throw new HttpError(401, "invalid_pin", `That PIN is not right. ${left} ${left === 1 ? "try" : "tries"} left before you need your password.`);
  });

  app.get("/api/auth/me", async (req) => {
    if (req.lockedSession) {
      // Locked: only what the lock screen needs (the person's first name).
      const u = (await db.query("SELECT name_enc FROM users WHERE id = $1", [req.lockedSession.userId])).rows[0];
      return { locked: true, firstName: crypto.decrypt(u.name_enc).split(" ")[0] ?? "" };
    }
    const auth = requireAuth(req);
    const u = (
      await db.query(
        `SELECT email_enc, name_enc, mfa_enabled, pin_hash IS NOT NULL AS has_pin,
                (SELECT count(*)::int FROM remembered_devices r WHERE r.user_id = users.id AND r.expires_at > now()) AS remembered
           FROM users WHERE id = $1`,
        [auth.userId],
      )
    ).rows[0];
    const businesses = (
      await db.query(
        `SELECT b.id, b.name, b.template_id, b.healthcare, b.modules, m.role, b.closed_at, b.delete_after
           FROM memberships m JOIN businesses b ON b.id = m.business_id
          WHERE m.user_id = $1 ORDER BY b.created_at`,
        [auth.userId],
      )
    ).rows.map((b) => ({
      id: b.id, name: b.name, templateId: b.template_id, healthcare: b.healthcare, modules: b.modules, role: b.role,
      // A closed business waiting to be deleted: only its owner can reopen it or download its data.
      ...(b.closed_at ? { closed: { closedAt: new Date(b.closed_at).toISOString(), deleteAfter: new Date(b.delete_after).toISOString() } } : {}),
    }));
    return {
      user: { id: auth.userId, name: crypto.decrypt(u.name_enc), email: crypto.decrypt(u.email_enc), mfaEnabled: u.mfa_enabled, hasPin: u.has_pin, rememberedDevices: u.remembered },
      businesses,
      /** The No SAS Business admin (the owner of the business that's never billed). */
      platformAdmin: await isPlatformAdmin(db, auth.userId),
      /** No SAS Business's own business, where its admin items show for this person (null until they're in one). */
      platformBusinessId: await platformBusinessId(db, auth.userId),
      sessionIdleMinutes: config.SESSION_IDLE_MINUTES,
    };
  });

  /** Turning two-step sign-in on: emails a code to the person's own address, to show it reaches them. */
  app.post("/api/auth/mfa/setup", { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } }, async (req) => {
    const auth = requireAuth(req);
    if (auth.mfaEnabled) throw new HttpError(409, "mfa_already_enabled");
    return await sendCode(auth.userId, "enable");
  });

  /** "Confirm it's you" (downloads, emergency access, closing): emails a code to type with the password. */
  app.post("/api/auth/mfa/code", { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: "1 minute" } } }, async (req) => {
    const auth = requireAuth(req);
    if (!auth.mfaEnabled) return { sentTo: null, fresh: false };
    return await sendCode(auth.userId, "confirm");
  });

  /** Turns off two-step sign-in for your own account (needs your password). */
  app.post("/api/auth/mfa/disable", async (req, reply) => {
    const auth = requireAuth(req);
    const { password, stopRequiringFor } = z.object({ password: z.string().max(128), stopRequiringFor: z.uuid().optional() }).parse(req.body);
    const u = (await db.query("SELECT password_hash, mfa_enabled FROM users WHERE id = $1", [auth.userId])).rows[0];
    if (!u.mfa_enabled) return { ok: true };
    if (!(await verifyPassword(u.password_hash, password))) {
      await recordAudit(db, { action: "user.mfa_disable", outcome: "denied", actorUserId: auth.userId, ip: ip(req) });
      throw new HttpError(400, "invalid_password", "That password is not right.");
    }
    // An owner can stop their business requiring it in the same step (only after the password checks out).
    if (stopRequiringFor) {
      const m = await requireMembership(db, req, stopRequiringFor, "business:manage", { allowWithoutMfa: true });
      await db.query("UPDATE businesses SET require_mfa = false WHERE id = $1", [m.businessId]);
      await recordAudit(db, { action: "business.mfa_required_off", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req) });
    }
    const required = await db.query(
      `SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id
        WHERE m.user_id = $1 AND b.healthcare AND b.require_mfa LIMIT 1`,
      [auth.userId],
    );
    if (required.rowCount) {
      throw new HttpError(409, "mfa_required_by_business", "Your business requires two-step sign-in. The owner can turn that off under More, Account and security.");
    }
    await db.query("UPDATE users SET mfa_enabled = false WHERE id = $1", [auth.userId]);
    await forgetDevices(db, auth.userId);
    reply.clearCookie(REMEMBER_COOKIE, { path: "/api/auth" });
    await recordAudit(db, { action: "user.mfa_disable", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    return { ok: true };
  });

  app.post("/api/auth/mfa/enable", async (req, reply) => {
    const auth = requireAuth(req);
    const { code, remember } = z.object({ code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code."), remember: z.boolean().optional() }).parse(req.body);
    if (!(await checkCode(db, crypto, auth.userId, "enable", code))) {
      await recordAudit(db, { action: "user.mfa_enable", outcome: "denied", actorUserId: auth.userId, ip: ip(req) });
      throw new HttpError(400, "invalid_mfa_code", "That code did not work. Codes work once, for 10 minutes. Email yourself a new one.");
    }
    await db.query("UPDATE users SET mfa_enabled = true WHERE id = $1", [auth.userId]);
    // Other sessions were signed in without the second step: end them.
    await db.query("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [auth.userId, auth.sessionId]);
    await recordAudit(db, { action: "user.mfa_enable", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    if (remember) {
      setRememberCookie(reply, await rememberDevice(db, auth.userId, deviceOf(req)), config);
      await recordAudit(db, { action: "user.device_remembered", outcome: "success", actorUserId: auth.userId, ip: ip(req) });
    }
    return { ok: true };
  });

  // ---- Businesses ---------------------------------------------------------

  app.post("/api/businesses", async (req, reply) => {
    const auth = requireAuth(req);
    const body = z
      .object({
        name: z.string().trim().min(1).max(160),
        templateId: z.string(),
        /** The individual kind picked under the type ("Pilates studio"). */
        kindId: z.string().max(40).nullable().optional(),
        modules: moduleList.optional(),
        timezone: z.string().max(64).refine(isTimeZone, "Unknown time zone.").optional(),
        /** The state it is in (its rules, such as gift certificate expiration); can be chosen later. */
        state: z.enum(US_STATE_CODES as [string, ...string[]]).nullable().optional(),
      })
      .parse(req.body);
    const template = getTemplate(body.templateId);
    if (!template) throw new HttpError(400, "invalid_input", "Choose a business type.");
    if (body.kindId && getBusinessKind(body.kindId)?.template !== template.id) throw new HttpError(400, "invalid_input", "Choose a business type.");
    const modules = body.modules ?? template.defaultModules;
    const client = await db.connect();
    let id: string;
    try {
      await client.query("BEGIN");
      id = (
        await client.query<{ id: string }>(
          "INSERT INTO businesses (name, template_id, healthcare, hipaa, modules, timezone, state, menu_off, kind_id) VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8) RETURNING id",
          [body.name, template.id, template.healthcare, modules, body.timezone ?? "UTC", body.state ?? null, defaultMenuOff(template), body.kindId ?? null],
        )
      ).rows[0]!.id;
      // A massage practice's owner is a massage therapist; its built-in services are massage services.
      const ownerSpecialty = TEMPLATE_SPECIALTY[template.id] ?? null;
      await client.query("INSERT INTO memberships (business_id, user_id, role, specialty) VALUES ($1,$2,'owner',$3)", [id, auth.userId, ownerSpecialty]);
      // The free trial starts today. The very first business on a new server is its owner's own: never billed.
      await client.query(
        `UPDATE businesses SET trial_ends_at = now() + $2 * interval '1 day',
                plan_status = CASE WHEN (SELECT COUNT(*) FROM businesses) = 1 THEN 'comped' ELSE 'none' END
          WHERE id = $1`,
        [id, SUBSCRIPTION_PRICES.trialDays],
      );
      for (const svc of DEFAULT_SERVICES[template.id] ?? []) {
        await client.query("INSERT INTO services (business_id, name, duration_minutes, price_cents, specialty) VALUES ($1,$2,$3,$4,$5)", [id, svc.name, svc.duration, svc.priceCents, ownerSpecialty]);
      }
      await guessServices(client, id, null);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "business.create", outcome: "success", actorUserId: auth.userId, businessId: id, resourceType: "business", resourceId: id, ip: ip(req), metadata: { template: template.id } });
    return reply.status(201).send({ id, healthcare: template.healthcare });
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null, { allowWithoutMfa: true });
    const b = (
      await db.query(
        "SELECT id, name, template_id, healthcare, hipaa, require_mfa, modules, display_name, brand_color, logo_mime, logo_version, timezone, state, accounting_basis, is_platform, menu_off, kind_id FROM businesses WHERE id = $1",
        [m.businessId],
      )
    ).rows[0];
    return {
      id: b.id, name: b.name, templateId: b.template_id, kindId: b.kind_id as string | null, healthcare: b.healthcare, modules: b.modules,
      /** Parts of the More menu that are turned off (More, Modules). */
      menuOff: b.menu_off as string[],
      role: m.role, permissions: ROLE_PERMISSIONS[m.role], mfaRequired: b.healthcare && b.require_mfa && !m.mfaEnabled,
      requireMfa: b.healthcare && b.require_mfa,
      timezone: b.timezone,
      /** Two-letter state, or null until chosen. */
      state: b.state as string | null,
      accountingBasis: b.accounting_basis as "cash" | "accrual",
      /** Whether HIPAA applies (the owner's answer). */
      hipaa: b.hipaa as boolean,
      agreement: await agreementState(db, b.id),
      /** No SAS Business's own business (owner, 2026-12-18). */
      platform: b.is_platform as boolean,
      /** The No SAS Business plan: read-only once unpaid, and days left (for the banner). */
      plan: await planOf(db, b.id).then((p) => ({ status: p.status, ...p.access })),
      branding: {
        displayName: b.display_name ?? b.name,
        brandColor: b.brand_color,
        palette: brandPalette(b.brand_color ?? undefined),
        logoUrl: b.logo_mime ? `/api/businesses/${b.id}/logo?v=${b.logo_version}` : null,
      },
    };
  });

  /**
   * Whether HIPAA applies to the business (owner only, 2026-12-11). Where it doesn't, waitlist entries are seen by
   * everyone who takes bookings; every other protection stays on.
   */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/hipaa", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { hipaa } = z.object({ hipaa: z.boolean() }).parse(req.body);
    // Yes brings back the health parts (intake forms, SOAP notes, statements) if they were off.
    await db.query("UPDATE businesses SET menu_off = CASE WHEN $2 AND NOT hipaa THEN ARRAY(SELECT x FROM unnest(menu_off) x WHERE x <> ALL($3::text[])) ELSE menu_off END, hipaa = $2 WHERE id = $1", [m.businessId, hipaa, HEALTH_PARTS]);
    await recordAudit(db, { action: "business.hipaa_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req), metadata: { hipaa } });
    return { hipaa };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/modules", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { modules, menuOff } = z.object({ modules: moduleList, menuOff: z.array(z.enum(MENU_EXTRA_IDS)).max(MENU_EXTRA_IDS.length).optional() }).parse(req.body);
    const hadLessons = await lessonsOn(db, m.businessId);
    const hadBeauty = await beautyOn(db, m.businessId);
    await db.query("UPDATE businesses SET modules = $2, menu_off = COALESCE($3::text[], menu_off) WHERE id = $1", [m.businessId, modules, menuOff ?? null]);
    // Lessons or beauty just turned on: services that look like them are marked, so it works right away.
    if (!hadLessons) await guessLessonServices(db, m.businessId, null);
    if (!hadBeauty) await guessBeautyServices(db, m.businessId, null);
    await recordAudit(db, { action: "business.modules_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req), metadata: { modules: modules.join(","), ...(menuOff ? { menuOff: menuOff.join(",") } : {}) } });
    return { modules };
  });

  // The activity log check: when this business's log was last checked, and Check now.
  app.get<{ Params: { id: string } }>("/api/businesses/:id/audit/check", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "audit:read");
    return chainStatus(db, m.businessId);
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/audit/check", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "audit:read");
    const key = chainKeyFor(m.businessId);
    // At most once a minute per business: the check reads the whole log.
    const recent = (await db.query("SELECT 1 FROM audit_chain_status WHERE chain_key = $1 AND checked_at > now() - interval '1 minute'", [key])).rowCount;
    if (!recent) {
      const result = await checkInSnapshot(db, (q) => checkAuditChains(q, key));
      await saveChainResult(db, key, result.broken.get(key) ?? null);
    }
    const status = await chainStatus(db, m.businessId);
    await recordAudit(db, { action: "audit.check", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: ip(req), metadata: { ok: status.ok } });
    return status;
  });

  app.get<{ Params: { id: string }; Querystring: { before?: string } }>("/api/businesses/:id/audit", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "audit:read");
    const before = z.coerce.number().int().positive().optional().parse(req.query.before);
    const { rows } = await db.query(
      `SELECT seq, occurred_at, actor_user_id, action, resource_type, resource_id, outcome
         FROM audit_events WHERE business_id = $1 AND ($2::bigint IS NULL OR seq < $2)
        ORDER BY seq DESC LIMIT 50`,
      [m.businessId, before ?? null],
    );
    await recordAudit(db, { action: "audit.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: ip(req) });
    return {
      events: rows.map((r) => ({
        seq: Number(r.seq), occurredAt: r.occurred_at, actorUserId: r.actor_user_id, action: r.action,
        resourceType: r.resource_type, resourceId: r.resource_id, outcome: r.outcome,
      })),
    };
  });

  /** Owners choose whether two-step sign-in is required in a health-care business. */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/security", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    const { requireMfa } = z.object({ requireMfa: z.boolean() }).parse(req.body);
    await db.query("UPDATE businesses SET require_mfa = $2 WHERE id = $1", [m.businessId, requireMfa]);
    await recordAudit(db, { action: requireMfa ? "business.mfa_required_on" : "business.mfa_required_off", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req) });
    return { requireMfa };
  });

  // ---- Branding -----------------------------------------------------------

  app.put<{ Params: { id: string } }>("/api/businesses/:id/branding", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = z
      .object({
        displayName: z.string().trim().min(1).max(80),
        brandColor: z.string().toLowerCase().refine(isHexColor, "Choose a color like #1d4ed8.").nullable(),
      })
      .parse(req.body);
    await db.query("UPDATE businesses SET display_name = $2, brand_color = $3 WHERE id = $1", [m.businessId, body.displayName, body.brandColor]);
    await recordAudit(db, { action: "business.branding_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req) });
    return { displayName: body.displayName, brandColor: body.brandColor, palette: brandPalette(body.brandColor ?? undefined) };
  });

  /** The state the business is in: its rules follow (gift certificate expiration). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/state", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { state } = z.object({ state: z.enum(US_STATE_CODES as [string, ...string[]], "Choose a state.") }).parse(req.body);
    await db.query("UPDATE businesses SET state = $2 WHERE id = $1", [m.businessId, state]);
    await recordAudit(db, { action: "business.state_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req), metadata: { state } });
    const y = (await db.query<{ y: number | null }>("SELECT gift_expire_years AS y FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.y;
    return { state, giftLaw: giftLaw(state), giftWarning: giftChoiceWarning(state, y) };
  });

  /** How reports count income: cash (when money comes in) or accrual (when earned). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/accounting-basis", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { basis } = z.object({ basis: z.enum(ACCOUNTING_BASES) }).parse(req.body);
    await db.query("UPDATE businesses SET accounting_basis = $2 WHERE id = $1", [m.businessId, basis]);
    await recordAudit(db, { action: "business.accounting_basis_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req), metadata: { basis } });
    return { accountingBasis: basis };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/logo", { bodyLimit: 1_000_000 }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const { dataUrl } = z.object({ dataUrl: z.string().max(950_000) }).parse(req.body);
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) throw new HttpError(400, "invalid_logo", "Use a PNG, JPG or WebP image.");
    const bytes = Buffer.from(match[2]!, "base64");
    if (bytes.length > 512_000) throw new HttpError(400, "invalid_logo", "The logo must be smaller than 500 KB.");
    if (detectImage(bytes) !== match[1]) throw new HttpError(400, "invalid_logo", "That file is not a valid PNG, JPG or WebP image.");
    const r = await db.query<{ logo_version: number }>(
      "UPDATE businesses SET logo = $2, logo_mime = $3, logo_version = logo_version + 1 WHERE id = $1 RETURNING logo_version",
      [m.businessId, bytes, match[1]],
    );
    await recordAudit(db, { action: "business.logo_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req) });
    return { logoUrl: `/api/businesses/${m.businessId}/logo?v=${r.rows[0]!.logo_version}` };
  });

  app.delete<{ Params: { id: string } }>("/api/businesses/:id/logo", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    await db.query("UPDATE businesses SET logo = NULL, logo_mime = NULL WHERE id = $1", [m.businessId]);
    await recordAudit(db, { action: "business.logo_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "business", resourceId: m.businessId, ip: ip(req) });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/logo", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, null, { allowWithoutMfa: true });
    const b = (await db.query("SELECT logo, logo_mime FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    if (!b?.logo) throw new HttpError(404, "not_found");
    return reply.header("Content-Type", b.logo_mime).header("X-Content-Type-Options", "nosniff").send(b.logo);
  });

  // Without PUBLIC_URL (development and tests): learn the address signed-in staff use the app from, so emailed
  // links point somewhere clients can open. Only for members' successful requests to their business.
  app.addHook("onResponse", async (req, reply) => {
    if (!req.auth || reply.statusCode >= 400 || config.PUBLIC_URL) return;
    const m = /^\/api\/businesses\/([0-9a-f-]{36})\//i.exec(req.url);
    if (!m) return;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : `${req.protocol}://${req.host}`;
    await rememberPublicBase(db, m[1]!, origin).catch(() => {});
  });
  await registerScheduling(app, { db, crypto, publicUrl: config.PUBLIC_URL, bookingLimit: config.BOOKING_RATE_LIMIT_PER_MINUTE, textingAvailable: config.SMS_PROVIDER !== "off", stripe });
  await registerClientMerge(app, { db, crypto });
  await registerOnlineGifts(app, { db, crypto, config, stripe });
  await registerSoftware(app, { db, crypto, stripe });
  registerHipaaAgreement(app, { db, crypto, config });
  await registerSubscriptions(app, { db, crypto, config, stripe });
  registerTexting(app, { db, crypto, config, stripe });
  registerHandTexts(app, { db, crypto });
  await registerPractice(app, { db });
  registerPracticeView(app, { db, config });
  await registerAvailability(app, { db, crypto });
  await registerPos(app, { db, crypto, stripe });
  await registerNotesToFinish(app, { db, crypto });
  await registerNotes(app, { db, crypto });
  await registerTraining(app, { db, crypto });
  await registerBeauty(app, { db, crypto });
  await registerAddresses(app, { db, crypto });
  await registerLevels(app, { db, portal: portalSessions({ db, crypto }) });
  await registerFamily(app, { db, crypto });
  await registerLessons(app, { db, crypto, stripe, portal: portalSessions({ db, crypto }) });
  await registerSaleDrafts(app, { db, crypto });
  await registerEmail(app, { db, crypto, textingAvailable: config.SMS_PROVIDER !== "off" });
  await registerGifts(app, { db, crypto });
  await registerAccounting(app, { db, crypto });
  await registerAccountingExtras(app, { db, crypto });
  await registerInvoices(app, { db, crypto, publicUrl: config.PUBLIC_URL });
  await registerMonthlyBilling(app, { db, crypto });
  await registerPaymentPhotos(app, { db, crypto });
  await registerEstimates(app, { db, crypto, stripe, publicUrl: config.PUBLIC_URL });
  await registerInvoicePay(app, { db, crypto, config, stripe });
  await registerCardRequests(app, { db, crypto, config, stripe });
  await registerLaterCharges(app, { db, crypto, config });
  await registerSurcharge(app, { db, crypto });
  await registerRooms(app, { db });
  await registerClientVisits(app, { db });
  await registerData(app, { db, crypto, config, stripe });
  await registerEmergency(app, { db, crypto, config });
  await registerPayroll(app, { db, crypto });
  await registerHr(app, { db, crypto });
  await registerHrOffers(app, { db, crypto, publicUrl: config.PUBLIC_URL });
  await registerPayrollTaxes(app, { db });
  await registerAds(app, { db, crypto });
  await registerMarketing(app, { db, crypto });
  await registerClientPrices(app, { db });
  await registerClientCredit(app, { db, crypto });
  await registerMemberships(app, { db, crypto, publicUrl: config.PUBLIC_URL });
  await registerMembershipBilling(app, { db, crypto, config, stripe, kisi });
  await registerDoor(app, { db, crypto, kisi });
  await registerClasses(app, { db, crypto, stripe, publicUrl: config.PUBLIC_URL });
  await registerMemberReports(app, { db, crypto });
  registerFitness(app, { db, crypto, videos, publicUrl: config.PUBLIC_URL });
  registerVideoTimes(app, { db });
  registerFormChecks(app, { db, crypto, videos, publicUrl: config.PUBLIC_URL });
  registerFitnessPrograms(app, { db, crypto, ai, aiLimit: config.AI_DAILY_LIMIT_PER_BUSINESS });
  registerFitnessTeam(app, { db, crypto });
  registerWorkouts(app, { db, crypto, config, videos, mailer: portalMailer ?? defaultPortalMailer(db, crypto, config) });
  await registerBalances(app, { db, crypto });
  await registerImports(app, { db, crypto });
  await registerCalendarSync(app, { db, crypto, publicUrl: config.PUBLIC_URL });
  await registerEarlyList(app, { db, crypto, url: config.EARLY_LIST_URL });
  await registerRetention(app, { db, crypto });
  await registerAutoEmails(app, { db, crypto });
  await registerCampaigns(app, { db, crypto });
  await registerBusinessPage(app, { db });
  await registerPlanner(app, { db, crypto });
  registerSocial(app, { db, crypto, metaApiBase: config.META_API_BASE, publicUrl: config.PUBLIC_URL });
  await registerTeam(app, {
    db,
    crypto,
    // The subscription follows the number of users (Stripe prorates it). A failure is caught up by the daily check.
    onTeamChange: (businessId) => void syncPlan(db, crypto, stripe, businessId).catch((err) => app.log.error({ err: { name: (err as Error).name } }, "plan user count not updated")),
  });
  await registerSharing(app, { db, crypto });
  registerPortal(app, { db, crypto, config, stripe, mailer: portalMailer, videosOn: videos.on });
  registerPortalInvites(app, { db, crypto, publicUrl: config.PUBLIC_URL });
  registerPortalRefunds(app, { db, crypto, stripe, publicUrl: config.PUBLIC_URL });
  registerStatementSettings(app, { db, crypto });
  registerLedger(app, { db, crypto });
  registerLeftOutSales(app, { db, crypto });
  registerGettingStarted(app, { db });
  registerProblems(app, { db, crypto, config });
  registerTimeClock(app, { db, crypto });
  registerInsurance(app, { db, crypto });
  registerBank(app, { db, crypto, stripe });
  registerBankLink(app, { db, crypto, stripe, plaidApiBase: config.PLAID_API_BASE, publicUrl: config.PUBLIC_URL });
  registerBills(app, { db, crypto });
  registerAssets(app, { db, crypto });
  registerQbImport(app, { db, crypto });
  registerEstimatedTax(app, { db, crypto });
  registerPasswordForgot(app, { db, crypto, config, mailer: accountMailer ?? defaultAccountMailer(db, crypto, config) });
  await registerIntake(app, { db, crypto, submitLimit: config.INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE, publicUrl: config.PUBLIC_URL });

  // ---- AI coach -----------------------------------------------------------

  app.post<{ Params: { id: string } }>("/api/businesses/:id/ai/coach", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "ai:use", { allowWithoutMfa: true });
    const body = z
      .object({
        message: z.string().trim().min(1).max(2000),
        screen: z.string().max(120).optional(),
        // The conversation so far (the app keeps it on screen only; nothing is stored).
        history: z.array(z.object({ from: z.enum(["you", "coach"]), text: z.string().max(6000) })).max(20).default([]),
      })
      .parse(req.body);
    await requireAiLeft(db, m.businessId, config.AI_DAILY_LIMIT_PER_BUSINESS, "coach");
    const b = (await db.query("SELECT name, template_id, modules FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    // Safety net: strip identifiers before anything reaches the AI provider (the earlier turns too).
    const { text, redactions } = redactPhi(body.message);
    const history = body.history.map((t) => ({ from: t.from, text: redactPhi(t.text).text }));
    const reply = await ai.coach({
      message: text,
      history,
      businessName: b.name,
      templateName: getTemplate(b.template_id)?.name ?? "Business",
      modules: b.modules,
      screen: body.screen ? coachScreen(body.screen) : undefined,
      role: m.role,
    });
    await recordAudit(db, { action: "ai.coach", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: ip(req), metadata: { provider: reply.provider, redactions } });
    return { reply: reply.text, provider: reply.provider, redactions };
  });

  // ---- Gift certificate helper ----------------------------------------------
  // Suggests designs and words from a few words about the occasion. Reads no
  // stored data; shares the business's daily AI limit with the coach.
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ai/gift-ideas", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "ai:use");
    const body = z
      .object({ prompt: z.string().trim().min(1).max(GIFT_IDEA_PROMPT_MAX), today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .parse(req.body);
    await requireAiLeft(db, m.businessId, config.AI_DAILY_LIMIT_PER_BUSINESS);
    const b = (await db.query("SELECT template_id FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    // Safety net: strip identifiers before anything reaches the AI provider.
    const { text, redactions } = redactPhi(body.prompt);
    const reply = await ai.giftIdeas({ prompt: text, today: body.today, templateName: getTemplate(b.template_id)?.name ?? "Business" });
    await recordAudit(db, { action: "ai.gift_ideas", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: ip(req), metadata: { provider: reply.provider, redactions } });
    return { ideas: reply.ideas, provider: reply.provider, redactions };
  });

  // ---- AI help with posts (owner, 2026-12-18) --------------------------------
  // 3 captions for the post planner, or 3 sets of words for a picture in the design studio,
  // from a few words. Reads only the business's name, kind, state and whether it sells gift
  // certificates; shares the business's daily AI limit with the coach and gift ideas.
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ai/post-ideas", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const m = await requireMembership(db, req, req.params.id, "marketing:write");
    const body = z
      .object({
        kind: z.enum(["caption", "design"]),
        prompt: z.string().trim().min(1).max(POST_IDEA_PROMPT_MAX),
        today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        designLabel: z.string().trim().max(60).optional(),
      })
      .parse(req.body);
    await requireAiLeft(db, m.businessId, config.AI_DAILY_LIMIT_PER_BUSINESS);
    const b = (await db.query("SELECT name, template_id, modules, state FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    // Safety net: strip identifiers before anything reaches the AI provider.
    const { text, redactions } = redactPhi(body.prompt);
    const reply = await ai.postIdeas({
      kind: body.kind,
      prompt: text,
      designLabel: body.designLabel,
      context: {
        businessName: b.name,
        templateName: getTemplate(b.template_id)?.name ?? "Business",
        stateName: b.state ? (payrollState(b.state)?.name ?? "") : "",
        sellsGifts: (b.modules as string[]).includes("pos"),
        today: body.today,
      },
    });
    await recordAudit(db, { action: "ai.post_ideas", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: ip(req), metadata: { provider: reply.provider, redactions, kind: body.kind } });
    return { captions: reply.captions, words: reply.words, provider: reply.provider, redactions };
  });

  // ---- Web app (served from the Docker image) --------------------------------------------
  if (config.WEB_DIST) {
    await app.register(fastifyStatic, { root: config.WEB_DIST, wildcard: false, cacheControl: false });
    app.setNotFoundHandler((req, reply) => {
      // Unknown /api paths are errors; every other path is a screen of the single-page app.
      if (req.method !== "GET" || req.url.startsWith("/api/")) return reply.status(404).send({ error: "not_found", message: "Not found." });
      return reply.sendFile("index.html");
    });
  }

  return app;
}

function setRememberCookie(reply: import("fastify").FastifyReply, token: string, config: Config): void {
  // Sent only to the sign-in addresses, never readable by the page.
  reply.setCookie(REMEMBER_COOKIE, token, { path: "/api/auth", httpOnly: true, sameSite: "strict", secure: cookieSecure(config), maxAge: REMEMBER_DAYS * 86400 });
}

function setSessionCookie(reply: import("fastify").FastifyReply, token: string, config: Config): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "strict",
    secure: cookieSecure(config),
  });
}

/** Identifies an image by its first bytes, so a renamed file cannot pose as an image. */
function detectImage(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
