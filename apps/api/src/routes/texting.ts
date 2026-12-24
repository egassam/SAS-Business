import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SUBSCRIPTION_PRICES as P, applicationProblem, textingPriceText, type TextingApplication } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireAuth, requireMembership } from "../auth.js";
import { systemMailSettings } from "../code-mail.js";
import type { Config } from "../config.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { sendMail } from "../email.js";
import { BillingError, isPlatformAdmin, planOf, syncPlan } from "../platform-billing.js";
import { StripeError, type StripeApi } from "../stripe.js";
import { addonOf, emailOwners, finishSetupPayment, refundSetup, startSetupPayment, textMonth, textsSent, type AddonRow } from "../texting.js";
import { PLATFORM_CONTACT } from "./data.js";

const field = z.string().trim().max(120);
const Application = z.object({
  legalName: field, businessType: z.enum(["sole", "company", "nonprofit"]), ein: field, website: field, address1: field, address2: field, city: field,
  state: field, zip: field, firstName: field, lastName: field, email: field, phone: field,
});
const overLimit = z.enum(["pay", "stop"], { error: "Choose what happens when the month's texts are used up." });
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

/** Texting as a paid add-on: a business's own screen, and No SAS Business's list of who asked. See ../texting.ts. */
export function registerTexting(app: FastifyInstance, { db, crypto, config, stripe }: { db: Db; crypto: FieldCrypto; config: Config; stripe: StripeApi }): void {
  const base = (req: FastifyRequest) => config.PUBLIC_URL ?? `${req.protocol}://${req.host}`;
  const system = () => systemMailSettings(config);
  const fail = (err: unknown): never => {
    if (err instanceof BillingError) throw new HttpError(400, err.code, err.message);
    if (err instanceof StripeError) throw new HttpError(502, "stripe_refused", `Stripe didn't answer as expected: ${err.message}`);
    throw err;
  };
  const details = (a: AddonRow | null): TextingApplication | null => (a?.details_enc ? (JSON.parse(crypto.decrypt(a.details_enc)) as TextingApplication) : null);
  const readOne = async (id: string) =>
    (await db.query("SELECT COALESCE(display_name, name) AS name, timezone, text_number_id, text_reminders, booking_enabled, plan_status FROM businesses WHERE id = $1", [id])).rows[0] as {
      name: string; timezone: string; text_number_id: string | null; text_reminders: boolean; booking_enabled: boolean; plan_status: string;
    };

  /** A new request: No SAS Business hears of it by email (the business's name only). */
  async function tellPlatform(businessId: string, what: string) {
    const mail = system();
    if (!mail) return;
    const b = await readOne(businessId);
    const text = `${b.name} ${what}. Open No SAS Business admin, Texting for businesses.`;
    await sendMail(mail, PLATFORM_CONTACT, "Texting request", text, `<p>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).catch(() => {});
  }

  async function view(businessId: string) {
    const a = await addonOf(db, businessId);
    const b = await readOne(businessId);
    const plan = await planOf(db, businessId);
    const free = b.plan_status === "comped";
    return {
      status: a?.status ?? null,
      /** Never billed, so texting has no charge either. */
      free,
      practice: b.plan_status === "practice",
      /** Texting is added to a running plan, so the business subscribes first. */
      needsPlan: !free && !(plan.subscribed && ["active", "past_due"].includes(plan.status)),
      yearly: plan.term === "yearly",
      onTrial: Date.parse(plan.trialEndsAt) > Date.now(),
      /** The carriers look at the box on the booking page. */
      needsBooking: !b.booking_enabled,
      remindersOn: b.text_reminders,
      details: details(a),
      note: a?.note_enc ? crypto.decrypt(a.note_enc) : null,
      overLimit: a?.over_limit ?? null,
      setupPaid: !!a?.setup_paid_at,
      setupRefunded: !!a?.setup_refunded_at,
      sent: !!a?.submitted_at,
      /** Turned off, but its number is still kept, so it can go back on without a new application. */
      canResume: a?.status === "canceled" && !!b.text_number_id,
      used: a?.approved_at ? await textsSent(db, businessId, textMonth(b.timezone, Date.now())) : 0,
      included: P.textingIncluded,
      price: textingPriceText(),
    };
  }

  type Params = { Params: { id: string } };
  app.get<Params>("/api/businesses/:id/texting", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage", { allowWithoutMfa: true });
    // Paid, but Stripe's page was closed before coming back.
    if (await finishSetupPayment(db, crypto, stripe, m.businessId)) await paid(req, m);
    return view(m.businessId);
  });

  async function paid(req: FastifyRequest, m: { businessId: string; userId: string }) {
    await recordAudit(db, { action: "texting.setup_paid", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    await tellPlatform(m.businessId, "paid to set up texting");
  }

  /** Asks for texting, or fixes the application while it's being got ready. Returns Stripe's page when there's something to pay. */
  app.post<Params>("/api/businesses/:id/texting", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = z.object({ details: Application, overLimit, agree: z.literal(true, { error: "Tick that you agree to the price." }) }).parse(req.body);
    const b = await readOne(m.businessId);
    const v = await view(m.businessId);
    if (v.practice) throw new HttpError(400, "practice", "The practice business can't send texts.");
    if (v.needsPlan) throw new HttpError(400, "needs_plan", "Subscribe first (More, Your plan). Texting is added to your plan.");
    if (v.needsBooking) throw new HttpError(400, "needs_booking", "Turn on online booking first: the phone carriers check that clients can agree to texts on your booking page.");
    const problem = applicationProblem(body.details);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const a = await addonOf(db, m.businessId);
    if (a && ["submitted", "on"].includes(a.status)) throw new HttpError(409, "already_sent", "Your application is already in. Reload to see where it stands.");
    if (v.canResume) throw new HttpError(409, "can_resume", "You still have your texting number. Turn texting back on instead.");
    const enc = crypto.encrypt(JSON.stringify(body.details));
    const answered = !!a && ["requested", "needs_info"].includes(a.status);
    if (answered) {
      await db.query("UPDATE texting_addons SET details_enc = $2, over_limit = $3, status = 'requested', updated_at = now() WHERE business_id = $1", [m.businessId, enc, body.overLimit]);
      if (a.status === "needs_info") await tellPlatform(m.businessId, "answered about its texting application");
    } else {
      // New, waiting to be paid, or starting over after being turned down or giving the number up.
      const status = b.plan_status === "comped" ? "requested" : "unpaid";
      await db.query(
        `INSERT INTO texting_addons (business_id, status, details_enc, over_limit, requested_at) VALUES ($1,$2,$3,$4, CASE WHEN $2::text = 'requested' THEN now() END)
         ON CONFLICT (business_id) DO UPDATE SET status = $2, details_enc = $3, over_limit = $4, note_enc = NULL,
           setup_session_id = CASE WHEN texting_addons.status = 'unpaid' THEN texting_addons.setup_session_id END,
           setup_payment_intent = NULL, setup_paid_at = NULL, setup_refunded_at = NULL,
           requested_at = CASE WHEN $2::text = 'requested' THEN now() END, submitted_at = NULL, approved_at = NULL, canceled_at = NULL, updated_at = now()`,
        [m.businessId, status, enc, body.overLimit],
      );
      if (status === "requested") await tellPlatform(m.businessId, "asked for texting");
    }
    await recordAudit(db, { action: "texting.request", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { overLimit: body.overLimit, answered } });
    let url: string | null = null;
    if ((await addonOf(db, m.businessId))!.status === "unpaid") {
      url = await startSetupPayment(db, crypto, stripe, m.businessId, base(req)).catch(fail);
      if (!url) await paid(req, m);
    }
    return { url, ...(await view(m.businessId)) };
  });

  app.put<Params>("/api/businesses/:id/texting/over-limit", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const body = z.object({ overLimit }).parse(req.body);
    const r = await db.query("UPDATE texting_addons SET over_limit = $2, updated_at = now() WHERE business_id = $1", [m.businessId, body.overLimit]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "texting.over_limit", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: body });
    return view(m.businessId);
  });

  /** Turns texting off. Before the application is sent, the setup charge goes back; a running month is credited on the next bill. */
  app.post<Params>("/api/businesses/:id/texting/cancel", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    // A payment made a moment ago counts, so it's given back rather than forgotten.
    await finishSetupPayment(db, crypto, stripe, m.businessId);
    const a = await addonOf(db, m.businessId);
    if (!a || ["canceled", "turned_down"].includes(a.status)) throw new HttpError(404, "not_found", "Texting isn't on.");
    if (a.status === "unpaid") {
      const secretLeft = a.setup_session_id;
      await db.query("DELETE FROM texting_addons WHERE business_id = $1", [m.businessId]);
      if (secretLeft) await expireSession(secretLeft);
    } else {
      const refunded = a.submitted_at ? false : await refundSetup(db, crypto, stripe, a).catch(fail);
      await db.query("UPDATE texting_addons SET status = 'canceled', canceled_at = now(), updated_at = now() WHERE business_id = $1", [m.businessId]);
      // Off right away; if Stripe is away, the daily check takes it off the plan.
      if (a.status === "on") await syncPlan(db, crypto, stripe, m.businessId).catch(() => {});
      await tellPlatform(m.businessId, `turned texting off${refunded ? " before its application was sent" : ""}`);
    }
    await recordAudit(db, { action: "texting.cancel", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { from: a.status } });
    return view(m.businessId);
  });

  /** An unpaid Stripe page is closed, so it can't be paid after the request is gone. */
  async function expireSession(id: string) {
    const enc = (await db.query("SELECT stripe_secret_enc FROM platform_settings")).rows[0]?.stripe_secret_enc;
    if (enc) await stripe.request(crypto.decrypt(enc), "POST", `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`, {}).catch(() => {});
  }

  app.post<Params>("/api/businesses/:id/texting/resume", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const v = await view(m.businessId);
    if (!v.canResume) throw new HttpError(409, "no_number", "Your texting number was given up. Ask for texting again.");
    if (v.needsPlan) throw new HttpError(400, "needs_plan", "Subscribe first (More, Your plan). Texting is added to your plan.");
    await db.query("UPDATE texting_addons SET status = CASE WHEN approved_at IS NULL THEN 'submitted' ELSE 'on' END, canceled_at = NULL, updated_at = now() WHERE business_id = $1", [m.businessId]);
    await syncPlan(db, crypto, stripe, m.businessId).catch(() => {});
    await recordAudit(db, { action: "texting.resume", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return view(m.businessId);
  });

  // ---- No SAS Business admin ----
  async function admin(req: FastifyRequest) {
    const auth = requireAuth(req);
    if (!(await isPlatformAdmin(db, auth.userId))) throw new HttpError(403, "forbidden");
    return auth;
  }
  async function list() {
    const rows = (
      await db.query<AddonRow & { name: string; text_number_id: string | null; booking_slug: string | null; closed_at: Date | null }>(
        `SELECT t.*, COALESCE(b.display_name, b.name) AS name, b.text_number_id, b.booking_slug, b.closed_at FROM texting_addons t JOIN businesses b ON b.id = t.business_id
          WHERE t.status <> 'unpaid' ORDER BY t.requested_at DESC NULLS LAST`,
      )
    ).rows;
    return {
      /** The server's own switch: until it's on, nothing is texted for anyone. */
      serverOn: config.SMS_PROVIDER !== "off",
      businesses: await Promise.all(
        rows.map(async (a) => {
          const plan = await planOf(db, a.business_id);
          return {
            id: a.business_id, name: a.name, status: a.status, numberId: a.text_number_id, bookingSlug: a.booking_slug, details: details(a),
            note: a.note_enc ? crypto.decrypt(a.note_enc) : null, setupPaid: !!a.setup_paid_at, setupRefunded: !!a.setup_refunded_at,
            requestedAt: iso(a.requested_at), submittedAt: iso(a.submitted_at), approvedAt: iso(a.approved_at),
            /** Closed, or its plan ended: its number can be given up. */
            ended: !!a.closed_at || plan.status === "canceled",
          };
        }),
      ),
    };
  }

  app.get("/api/platform/texting", async (req) => {
    const auth = await admin(req);
    await recordAudit(db, { action: "platform.texting_view", outcome: "success", actorUserId: auth.userId, ip: req.ip });
    return list();
  });

  const Step = z.discriminatedUnion("step", [
    z.object({ step: z.literal("submitted"), numberId: z.string().trim().regex(/^phone-[0-9a-f]{32}$/, "Paste the number's id from AWS, like phone-1234…") }),
    z.object({ step: z.literal("ask"), note: z.string().trim().min(5, "Say what's needed.").max(1000) }),
    z.object({ step: z.literal("approved") }),
    z.object({ step: z.literal("turned_down"), note: z.string().trim().min(5, "Say why, in plain words.").max(1000) }),
    z.object({ step: z.literal("number_gone") }),
  ]);

  app.post<{ Params: { businessId: string } }>("/api/platform/texting/:businessId", async (req) => {
    const auth = await admin(req);
    const id = z.uuid().parse(req.params.businessId);
    const body = Step.parse(req.body);
    const a = await addonOf(db, id);
    if (!a) throw new HttpError(404, "not_found");
    const from = (...ok: AddonRow["status"][]) => {
      if (!ok.includes(a.status)) throw new HttpError(409, "changed", "This request has moved on. Reload to see where it stands.");
    };
    const b = await readOne(id);
    const where = "See it in No SAS Business: More, Texting.";
    const ask = `Questions: ${PLATFORM_CONTACT}`;
    let subject = "";
    let lines: string[] = [];
    switch (body.step) {
      case "submitted": {
        from("requested", "submitted", "needs_info");
        const taken = await db.query("SELECT 1 FROM businesses WHERE text_number_id = $1 AND id <> $2", [body.numberId, id]);
        if (taken.rowCount) throw new HttpError(409, "number_taken", "Another business has that number. Each business needs its own.");
        // The box shows on the booking page from now on, where the carriers look for it.
        await db.query("UPDATE businesses SET text_number_id = $2, text_reminders = true WHERE id = $1", [id, body.numberId]);
        await db.query("UPDATE texting_addons SET status = 'submitted', submitted_at = now(), note_enc = NULL, updated_at = now() WHERE business_id = $1", [id]);
        subject = "Your texting application is in";
        lines = [
          `We sent ${b.name}'s application to the phone carriers. It can take from a few days to a few weeks.`,
          "Your booking page now has a box where clients can agree to reminder texts. Please keep online booking on, and tell us before you change your website, address or phone number.",
          "Nothing is texted, and the monthly charge doesn't start, until your number is approved.", where, ask,
        ];
        break;
      }
      case "ask":
        from("requested", "submitted", "needs_info");
        await db.query("UPDATE texting_addons SET status = 'needs_info', note_enc = $2, updated_at = now() WHERE business_id = $1", [id, crypto.encrypt(body.note)]);
        subject = "We need something for your texting application";
        lines = [`${b.name}'s texting application needs an answer from you before it can go on. There's no extra charge.`, "Open No SAS Business: More, Texting.", ask];
        break;
      case "approved":
        from("submitted");
        if (!b.text_number_id) throw new HttpError(409, "no_number", "Add the number's id first.");
        await db.query("UPDATE texting_addons SET status = 'on', approved_at = now(), note_enc = NULL, updated_at = now() WHERE business_id = $1", [id]);
        subject = "Your texting number is approved";
        lines = [
          `${b.name} can now text reminders to clients who agreed to them.`,
          b.plan_status === "comped" ? "" : `Texting is now on your plan: $${(P.textingCents / 100).toFixed(2)} a month with ${P.textingIncluded} texts. The next bill includes the part of this month that's left. On a yearly plan it's charged for the rest of the year. During a free trial, it starts when the trial ends.`,
          where, ask,
        ].filter(Boolean);
        break;
      case "turned_down":
        from("requested", "submitted", "needs_info");
        // The money first: if Stripe can't refund, nothing is said to be done.
        await refundSetup(db, crypto, stripe, a).catch(fail);
        await db.query("UPDATE texting_addons SET status = 'turned_down', note_enc = $2, updated_at = now() WHERE business_id = $1", [id, crypto.encrypt(body.note)]);
        await db.query("UPDATE businesses SET text_number_id = NULL WHERE id = $1", [id]);
        subject = "Your texting application wasn't approved";
        lines = [`The phone carriers won't approve texting for ${b.name}.`, ...(a.setup_paid_at ? [`We refunded your $${(P.textingSetupCents / 100).toFixed(2)} setup charge. It can take 5 to 10 days to show on your card.`] : []), "Reminder emails still go out.", where, ask];
        break;
      case "number_gone":
        // Given back on AWS after the business turned texting off, closed, or stopped paying.
        if (!["canceled"].includes(a.status) && !(await list()).businesses.find((x) => x.id === id)?.ended) throw new HttpError(409, "in_use", "This business still uses its number.");
        await db.query("UPDATE businesses SET text_number_id = NULL WHERE id = $1", [id]);
        await db.query("UPDATE texting_addons SET status = 'canceled', canceled_at = COALESCE(canceled_at, now()), updated_at = now() WHERE business_id = $1", [id]);
        break;
    }
    await recordAudit(db, { action: "platform.texting_step", outcome: "success", actorUserId: auth.userId, businessId: id, ip: req.ip, metadata: { step: body.step } });
    // On the plan from now; if Stripe is away, the daily check adds it.
    if (body.step === "approved") await syncPlan(db, crypto, stripe, id).catch(() => {});
    const emailed = subject ? await emailOwners(db, crypto, system(), id, subject, lines) : 0;
    return { emailed: emailed > 0, ...(await list()) };
  });
}
