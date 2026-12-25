import type { FastifyInstance, FastifyRequest } from "fastify";
import { portalRefundable } from "./portal-refund.js";
import { z } from "zod";
import {
  CANCEL_POLICY_NOTE_MAX,
  SPECIALTY_IDS,
  PAYMENT_METHODS,
  LATER_REASONS,
  can,
  checkPayments,
  computeTotals,
  isCashtag,
  isVenmoUsername,
  cashAppPayLink,
  venmoPayLink,
  occurrenceDays,
  toDay,
  utcToZoned,
  validateSale,
  formatCents,
  nextSessionValue,
  newGiftCode,
  giftCodeForLookup,
  giftExpired,
  giftExpiresOn,
  giftExpireYears,
  giftLongDate,
  GIFT_DESIGN_IDS,
  GIFT_GOOD_FOR_MAX,
  GIFT_HEADLINE_MAX,
  type GiftDesign,
  MONEY_IN_METHODS,
  MONEY_METHODS,
  type PaymentMethod,
  type Recurrence,
  type SaleLine,
  SERVICE_PLACES } from "@sas/core";
import QRCode from "qrcode";
import { randomBytes, randomUUID } from "node:crypto";
import { returnCredit, useCredit } from "../credit.js";
import { recordAudit } from "../audit.js";
import { syncPackage, syncSale } from "../ledger.js";
import { assertCounted } from "./left-out-sales.js";
import { inTransaction } from "./scheduling.js";
import { onlineOrderProblem } from "./online-gifts.js";
import { cardSurchargeLines, useCardRequest } from "./card-requests.js";
import { addLaterCharge, hasOpenLaterCharge, laterChargeProblem, laterWrittenOff } from "../later-charges.js";
import type { StripeApi } from "../stripe.js";
import { StripeError } from "../stripe.js";
import { grantRewards, type GrantedReward } from "../rewards.js";
import { sendGiftEmail } from "../gifts.js";
import { outstandingGiftsCents } from "./gifts.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import { salePhotos } from "./payment-photos.js";
import { storedName } from "../encrypt-names.js";
import type { Db } from "../db.js";
import { HIDDEN_CLIENT, canSeeClient, requireClient, visibleClientIds } from "../client-access.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const cents = z.number().int().min(0).max(100_000_000);
const method = z.enum(PAYMENT_METHODS);

export async function registerPos(app: FastifyInstance, { db, crypto, stripe }: { db: Db; crypto: FieldCrypto; stripe: StripeApi }): Promise<void> {
  /** Selling needs sales:write; reports also open to bookkeepers (finance:read). */
  async function member(req: FastifyRequest, businessId: string, need: "sell" | "report" | "manage") {
    const m = await requireMembership(db, req, businessId, null);
    const ok =
      need === "manage" ? can(m.role, "business:manage") : need === "sell" ? can(m.role, "sales:write") : can(m.role, "sales:write") || can(m.role, "finance:read");
    if (!ok) throw new HttpError(403, "forbidden");
    return m;
  }

  async function businessToday(businessId: string): Promise<string> {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  }

  // ---- Settings -----------------------------------------------------------------
  app.get<{ Params: { id: string } }>("/api/businesses/:id/pos/settings", async (req) => {
    const m = await member(req, req.params.id, "report");
    const b = (
      await db.query(
        "SELECT tax_rate_bps, venmo_username, cashtag, no_show_fee_cents, late_cancel_fee_cents, late_cancel_hours, late_cancel_full_price, no_show_full_price, cancel_policy_note, ach_payments, cashapp_payments, stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AS stripe FROM businesses WHERE id = $1",
        [m.businessId],
      )
    ).rows[0];
    return {
      taxRateBps: b.tax_rate_bps,
      venmoUsername: b.venmo_username ?? "",
      cashtag: b.cashtag ?? "",
      noShowFeeCents: b.no_show_fee_cents,
      lateCancelFeeCents: b.late_cancel_fee_cents,
      lateCancelHours: b.late_cancel_hours,
      /** A late cancellation costs the full price of the appointment. */
      lateCancelFullPrice: b.late_cancel_full_price as boolean,
      /** A no-show costs the full price of the appointment. */
      noShowFullPrice: b.no_show_full_price as boolean,
      /** The owner's own words added to the cancellation policy. */
      cancelPolicyNote: b.cancel_policy_note ?? "",
      /** Card payments by QR code at checkout need Stripe connected. */
      stripeConnected: b.stripe as boolean,
      /** Clients may pay online from a bank account (ACH) or with Cash App Pay, besides cards (owner, 2026-12-22). */
      achPayments: b.ach_payments as boolean,
      cashAppPayments: b.cashapp_payments as boolean,
    };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/pos/settings", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = z
      .object({
        taxRateBps: z.number().int().min(0).max(3000),
        venmoUsername: z
          .string()
          .trim()
          .transform((v) => v.replace(/^@/, ""))
          .refine((v) => v === "" || isVenmoUsername(v), "Venmo usernames are 5 to 30 letters, numbers, dashes or underscores."),
        cashtag: z
          .string()
          .trim()
          .transform((v) => v.replace(/^\$/, ""))
          .refine((v) => v === "" || isCashtag(v), "A $cashtag starts with a letter and has up to 20 letters or numbers."),
        noShowFeeCents: z.number().int().min(0).max(100000, "Keep fees under $1,000.").optional(),
        lateCancelFeeCents: z.number().int().min(0).max(100000, "Keep fees under $1,000.").optional(),
        lateCancelHours: z.number().int().min(1).max(168).optional(),
        lateCancelFullPrice: z.boolean().optional(),
        noShowFullPrice: z.boolean().optional(),
        /** The owner's own words for the cancellation policy ("" removes them); left out keeps them. */
        cancelPolicyNote: z.string().trim().max(CANCEL_POLICY_NOTE_MAX, `Keep the policy note under ${CANCEL_POLICY_NOTE_MAX} characters.`).optional(),
        achPayments: z.boolean().optional(),
        cashAppPayments: z.boolean().optional(),
      })
      .parse(req.body);
    if (b.achPayments !== undefined) await db.query("UPDATE businesses SET ach_payments = $2 WHERE id = $1", [m.businessId, b.achPayments]);
    if (b.cashAppPayments !== undefined) await db.query("UPDATE businesses SET cashapp_payments = $2 WHERE id = $1", [m.businessId, b.cashAppPayments]);
    if (b.lateCancelFullPrice !== undefined) await db.query("UPDATE businesses SET late_cancel_full_price = $2 WHERE id = $1", [m.businessId, b.lateCancelFullPrice]);
    if (b.noShowFullPrice !== undefined) await db.query("UPDATE businesses SET no_show_full_price = $2 WHERE id = $1", [m.businessId, b.noShowFullPrice]);
    if (b.cancelPolicyNote !== undefined) await db.query("UPDATE businesses SET cancel_policy_note = $2 WHERE id = $1", [m.businessId, b.cancelPolicyNote || null]);
    await db.query(
      `UPDATE businesses SET tax_rate_bps = $2, venmo_username = $3, cashtag = $4,
         no_show_fee_cents = COALESCE($5, no_show_fee_cents), late_cancel_fee_cents = COALESCE($6, late_cancel_fee_cents), late_cancel_hours = COALESCE($7, late_cancel_hours)
       WHERE id = $1`,
      [m.businessId, b.taxRateBps, b.venmoUsername || null, b.cashtag || null, b.noShowFeeCents ?? null, b.lateCancelFeeCents ?? null, b.lateCancelHours ?? null],
    );
    await recordAudit(db, {
      action: "pos.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip,
      ...(b.achPayments !== undefined || b.cashAppPayments !== undefined ? { metadata: { achPayments: b.achPayments ?? null, cashAppPayments: b.cashAppPayments ?? null } } : {}),
    });
    return b;
  });

  /** A scan-to-pay QR code for Venmo or Cash App with the amount filled in (and no note). */
  app.get<{ Params: { id: string }; Querystring: { method?: string; cents?: string } }>("/api/businesses/:id/pos/pay-qr", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const q = z.object({ method: z.enum(["venmo", "cashapp"]), cents: z.coerce.number().int().min(1).max(100_000_000) }).parse(req.query);
    const b = (await db.query("SELECT venmo_username, cashtag FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    const handle = q.method === "venmo" ? b.venmo_username : b.cashtag;
    if (!handle) throw new HttpError(404, "not_set_up", `Add your ${q.method === "venmo" ? "Venmo username" : "Cash App $cashtag"} under More, Payments and products.`);
    const url = q.method === "venmo" ? venmoPayLink(handle, q.cents) : cashAppPayLink(handle, q.cents);
    return { url, svg: await QRCode.toString(url, { type: "svg", margin: 4 }) };
  });

  // ---- Products and service prices --------------------------------------------------
  const productBody = z.object({ name: z.string().trim().min(1, "Enter a name.").max(120), priceCents: cents, taxable: z.boolean().default(true) });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/products", async (req) => {
    const m = await member(req, req.params.id, "report");
    const { rows } = await db.query("SELECT id, name, price_cents, taxable FROM products WHERE business_id = $1 AND active ORDER BY name", [m.businessId]);
    return { products: rows.map((r) => ({ id: r.id, name: r.name, priceCents: r.price_cents, taxable: r.taxable })) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/products", async (req, reply) => {
    const m = await member(req, req.params.id, "manage");
    const b = productBody.parse(req.body);
    const { rows } = await db.query<{ id: string }>("INSERT INTO products (business_id, name, price_cents, taxable) VALUES ($1,$2,$3,$4) RETURNING id", [
      m.businessId, b.name, b.priceCents, b.taxable,
    ]);
    await recordAudit(db, { action: "product.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "product", resourceId: rows[0]!.id, ip: req.ip });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  app.put<{ Params: { id: string; productId: string } }>("/api/businesses/:id/products/:productId", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = productBody.extend({ active: z.boolean().default(true) }).parse(req.body);
    const r = await db.query("UPDATE products SET name = $3, price_cents = $4, taxable = $5, active = $6 WHERE id = $2 AND business_id = $1", [
      m.businessId, z.uuid().parse(req.params.productId), b.name, b.priceCents, b.taxable, b.active,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    return { ok: true };
  });

  app.put<{ Params: { id: string; serviceId: string } }>("/api/businesses/:id/services/:serviceId", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = z
      .object({
        name: z.string().trim().min(1).max(120),
        durationMinutes: z.number().int().min(5).max(720),
        priceCents: cents,
        taxable: z.boolean(),
        active: z.boolean().default(true),
        /** Who does it: a specialty, or null for anyone. Left out: unchanged. */
        specialty: z.enum(SPECIALTY_IDS as [string, ...string[]]).nullable().optional(),
        /** Personal training (its visits get the training forms). Left out: unchanged. */
        training: z.boolean().optional(),
        /** A lesson (attendance and a lesson note). Left out: unchanged. */
        lesson: z.boolean().optional(),
        /** Lashes, brows, waxing or tanning (asks for the beauty form), and whether it needs a patch test. Left out: unchanged. */
        beauty: z.boolean().optional(),
        patchTest: z.boolean().optional(),
        /** Where it happens. Left out: unchanged. Visits already booked keep theirs. */
        place: z.enum(SERVICE_PLACES).optional(),
      })
      .parse(req.body);
    const r = await db.query(
      `UPDATE services SET name = $3, duration_minutes = $4, price_cents = $5, taxable = $6, active = $7,
         specialty = CASE WHEN $8::boolean THEN $9 ELSE specialty END, training = COALESCE($10, training), lesson = COALESCE($11, lesson),
         beauty = COALESCE($12, beauty), patch_test = COALESCE($13, patch_test), place = COALESCE($14, place) WHERE id = $2 AND business_id = $1`,
      [m.businessId, z.uuid().parse(req.params.serviceId), b.name, b.durationMinutes, b.priceCents, b.taxable, b.active, b.specialty !== undefined, b.specialty ?? null, b.training ?? null, b.lesson ?? null, b.beauty ?? null, b.patchTest ?? null, b.place ?? null],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "service.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: req.params.serviceId, ip: req.ip });
    return { ok: true };
  });

  // ---- No-show and late-cancel fees ---------------------------------------------------------
  /** A client's fees still owed (dates and amounts only), for checkout and the client page. */
  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/fees", async (req) => {
    const m = await member(req, req.params.id, "report");
    const clientId = z.uuid().safeParse(req.params.clientId);
    if (!clientId.success) throw new HttpError(404, "not_found");
    await requireClient(db, m, clientId.data);
    const rows = (
      await db.query<{ id: string; kind: string; visit_date: string; fee_cents: number }>(
        "SELECT id, kind, visit_date, fee_cents FROM visit_outcomes WHERE business_id = $1 AND client_id = $2 AND fee_status = 'owed' ORDER BY visit_date",
        [m.businessId, clientId.data],
      )
    ).rows;
    await recordAudit(db, { action: "fee.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId.data, ip: req.ip, metadata: { count: rows.length } });
    return { fees: rows.map((r) => ({ id: r.id, kind: r.kind, date: r.visit_date, cents: r.fee_cents })) };
  });

  /** Lets a fee go (for example a first-time miss or an emergency). Recorded, never deleted. */
  app.post<{ Params: { id: string; outcomeId: string } }>("/api/businesses/:id/fees/:outcomeId/waive", async (req) => {
    const m = await member(req, req.params.id, "sell");
    const id = z.uuid().safeParse(req.params.outcomeId);
    if (!id.success) throw new HttpError(404, "not_found");
    const owner = (await db.query<{ client_id: string }>("SELECT client_id FROM visit_outcomes WHERE id = $1 AND business_id = $2", [id.data, m.businessId])).rows[0];
    await requireClient(db, m, owner?.client_id);
    const r = await db.query("UPDATE visit_outcomes SET fee_status = 'waived', fee_closed_by = $3, fee_closed_at = now() WHERE id = $1 AND business_id = $2 AND fee_status = 'owed' RETURNING id", [
      id.data, m.businessId, m.userId,
    ]);
    if (!r.rowCount) throw new HttpError(409, "fee_not_owed", "That fee is not owed.");
    await recordAudit(db, { action: "fee.waive", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "visit_outcome", resourceId: id.data, ip: req.ip });
    return { ok: true };
  });

  // ---- Sales ---------------------------------------------------------------------------
  const saleBody = z.object({
    clientId: z.uuid().nullable().optional(),
    appointmentId: z.uuid().nullable().optional(),
    visitDate: date.nullable().optional(),
    lines: z
      .array(
        z.object({
          kind: z.enum(["service", "product", "custom", "package", "gift", "fee", "membership"]),
          name: z.string().trim().min(1).max(120),
          unitCents: cents,
          quantity: z.number().int(),
          taxable: z.boolean(),
          discountCents: cents.optional(),
          serviceId: z.uuid().nullable().optional(),
          productId: z.uuid().nullable().optional(),
          packageTypeId: z.uuid().nullable().optional(),
          /** For kind "fee": the no-show or late cancellation it pays. */
          visitOutcomeId: z.uuid().nullable().optional(),
          /** For kind "membership": the membership dues or fee it pays. */
          membershipChargeId: z.uuid().nullable().optional(),
          /** For kind "gift": who it is for, the message, the design and how to deliver it. */
          gift: z
            .object({
              recipientName: z.string().trim().min(1, "Enter who the gift certificate is for.").max(80),
              recipientEmail: z.union([z.literal(""), z.email().max(254)]).optional(),
              fromName: z.string().trim().min(1, "Enter who it is from.").max(80),
              message: z.string().trim().max(300).optional(),
              design: z.enum(GIFT_DESIGN_IDS as [GiftDesign, ...GiftDesign[]]).default("classic"),
              /** The words at the top, like "Happy Holidays". */
              headline: z.string().trim().max(GIFT_HEADLINE_MAX, `Keep the words at the top to ${GIFT_HEADLINE_MAX} characters.`).optional(),
              /** What it's meant for, like "a 60-minute massage" (the value is still the amount). */
              goodFor: z.string().trim().max(GIFT_GOOD_FOR_MAX, `Keep "Good for" to ${GIFT_GOOD_FOR_MAX} characters.`).optional(),
              deliver: z.enum(["print", "email"]),
              /** When to email it (an exact moment); leave out to email right away. */
              deliverAt: z.iso.datetime({ offset: true }).optional(),
            })
            .optional(),
        }),
      )
      .max(100),
    orderDiscountCents: cents.optional(),
    tipCents: cents.optional(),
    payments: z
      .array(
        z.object({
          method,
          amountCents: cents,
          tenderedCents: cents.optional(),
          reference: z.string().trim().max(60).optional(),
          /** For method "package": which of the client's packages pays one session. */
          clientPackageId: z.uuid().optional(),
          /** For method "gift": the certificate's code. */
          giftCode: z.string().max(40).optional(),
          /** For method "card_online": the QR code payment the client made on their phone. */
          cardRequestId: z.uuid().optional(),
          /** For method "later": why the card can't be charged now. */
          laterReason: z.enum(LATER_REASONS).optional(),
        }),
      )
      .max(10),
    /** Check out a visit that already has a sale (for example a second purchase). */
    allowAnother: z.boolean().optional(),
    /** The sale in progress this finishes (2026-12-20): thrown away with the sale, so it can't be finished twice. */
    draftId: z.uuid().optional(),
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/sales", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = saleBody.parse(req.body);
    // Card payments through Stripe come only from a QR code the client paid on their phone, never typed in.
    if (b.payments.some((p) => (p.method === "card_online") !== !!p.cardRequestId)) throw new HttpError(400, "invalid_input", "Choose how the client paid.");
    const cardIds = b.payments.flatMap((p) => (p.cardRequestId ? [p.cardRequestId] : []));
    if (new Set(cardIds).size !== cardIds.length) throw new HttpError(400, "invalid_input", "Use each card payment once.");
    const taxRateBps = (await db.query<{ tax_rate_bps: number }>("SELECT tax_rate_bps FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.tax_rate_bps;
    // Packages and gift certificates are prepaid; no-show and late-cancel fees are not sales of anything taxable.
    for (const l of b.lines) if (l.kind === "package" || l.kind === "gift" || l.kind === "fee") l.taxable = false;
    // A client who paid by QR with a credit card paid the surcharge too: it goes on the sale as its own line.
    const surchargeLines = await cardSurchargeLines(db, m.businessId, cardIds);
    const input = { lines: [...(b.lines as SaleLine[]), ...surchargeLines], orderDiscountCents: b.orderDiscountCents ?? 0, tipCents: b.tipCents ?? 0, taxRateBps };
    const problem = validateSale(input);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const totals = computeTotals(input);
    const pay = checkPayments(totals.totalCents, b.payments.map((p) => ({ ...p, method: p.method as PaymentMethod })));
    if (pay.problem) throw new HttpError(400, "payment_mismatch", pay.problem);

    // Anything linked must belong to this business; a visit must really be on that date.
    if (b.clientId && !(await canSeeClient(db, m.businessId, m.userId, b.clientId))) {
      throw new HttpError(400, "invalid_input", "Choose a client from this business.");
    }
    let clientId = b.clientId ?? null;
    if (b.appointmentId) {
      if (!b.visitDate) throw new HttpError(400, "invalid_input", "Say which visit is being checked out.");
      const a = (
        await db.query<{ client_id: string; start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[] }>(
          "SELECT client_id, start_date, start_minute, duration_minutes, recurrence, skip_dates FROM appointments WHERE id = $1 AND business_id = $2 AND cancelled_at IS NULL",
          [b.appointmentId, m.businessId],
        )
      ).rows[0];
      const d = toDay(b.visitDate);
      if (!a || !occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, d, d + 1).length) {
        throw new HttpError(400, "invalid_input", "There is no such visit.");
      }
      // Another provider's visit is not checked out by someone who cannot see its client.
      await requireClient(db, m, a.client_id);
      clientId = clientId ?? a.client_id;
    }
    // Card, charge later: for a client who can get the pay link, once, with the reason.
    const laterProblem = await laterChargeProblem(db, { businessId: m.businessId, clientId, payments: b.payments });
    if (laterProblem) throw new HttpError(400, "invalid_input", laterProblem);
    const packageLines = b.lines.filter((l) => l.kind === "package");
    const packagePayments = b.payments.filter((p) => p.method === "package");
    if ((packageLines.length || packagePayments.length) && !clientId) throw new HttpError(400, "invalid_input", "Choose the client for packages.");
    if (packageLines.length && (b.orderDiscountCents ?? 0) > 0) {
      throw new HttpError(400, "invalid_input", "Put discounts on the package itself, not on the whole sale, so its value is exact.");
    }
    const types = new Map<string, { name: string; sessions: number; service_ids: string[] }>();
    for (const l of packageLines) {
      const t = l.packageTypeId ? (await db.query("SELECT name, sessions, service_ids FROM package_types WHERE id = $1 AND business_id = $2", [l.packageTypeId, m.businessId])).rows[0] : null;
      if (!t) throw new HttpError(400, "invalid_input", "Unknown package.");
      types.set(l.packageTypeId!, t);
    }
    if (packagePayments.some((p) => !p.clientPackageId)) throw new HttpError(400, "invalid_input", "Choose which package pays.");
    const creditCents = b.payments.filter((p) => p.method === "credit").reduce((t, p) => t + p.amountCents, 0);
    if (creditCents && !clientId) throw new HttpError(400, "invalid_input", "Choose the client whose account credit pays.");
    const giftLines = b.lines.filter((l) => l.kind === "gift");
    const giftPayments = b.payments.filter((p) => p.method === "gift");
    for (const l of giftLines) {
      if (!l.gift) throw new HttpError(400, "invalid_input", "Fill in the gift certificate's details.");
      if (l.quantity !== 1) throw new HttpError(400, "invalid_input", "Sell one gift certificate per line.");
      if (l.unitCents < 100) throw new HttpError(400, "invalid_input", "Gift certificates start at $1.00.");
      if ((l.discountCents ?? 0) > 0) throw new HttpError(400, "invalid_input", "Gift certificates cannot be discounted.");
      if (l.gift.deliver === "email" && !l.gift.recipientEmail) throw new HttpError(400, "invalid_input", "Enter the recipient's email, or choose to print it.");
      if (l.gift.deliverAt && Date.parse(l.gift.deliverAt) > Date.now() + 366 * 86_400_000) throw new HttpError(400, "invalid_input", "Choose a delivery date within a year.");
    }
    if (giftLines.length && (b.orderDiscountCents ?? 0) > 0) throw new HttpError(400, "invalid_input", "Gift certificates cannot be discounted.");
    if (giftLines.length && giftPayments.length) throw new HttpError(400, "invalid_input", "A gift certificate cannot be used to buy another gift certificate.");
    const giftCodes = giftPayments.map((p) => {
      const code = giftCodeForLookup(p.giftCode ?? "");
      if (!code) throw new HttpError(400, "invalid_input", "Check the gift certificate code.");
      return code;
    });
    // Fees pay a recorded no-show or late cancellation of this client, once, in full (a discount is allowed).
    const feeLines = b.lines.filter((l) => l.kind === "fee");
    for (const l of feeLines) {
      if (!l.visitOutcomeId) throw new HttpError(400, "invalid_input", "Choose which missed visit the fee is for.");
      if (!clientId) throw new HttpError(400, "invalid_input", "Choose the client for a fee.");
      if (l.quantity !== 1) throw new HttpError(400, "invalid_input", "Add each fee once.");
    }
    if (new Set(feeLines.map((l) => l.visitOutcomeId)).size !== feeLines.length) throw new HttpError(400, "invalid_input", "Add each fee once.");
    // Membership dues and fees pay a charge of a membership this client pays for, once, in full (a discount is allowed).
    const duesLines = b.lines.filter((l) => l.kind === "membership");
    for (const l of duesLines) {
      if (!l.membershipChargeId) throw new HttpError(400, "invalid_input", "Choose which membership payment this is.");
      if (!clientId) throw new HttpError(400, "invalid_input", "Choose the member who is paying.");
      if (l.quantity !== 1) throw new HttpError(400, "invalid_input", "Add each membership payment once.");
    }
    if (new Set(duesLines.map((l) => l.membershipChargeId)).size !== duesLines.length) throw new HttpError(400, "invalid_input", "Add each membership payment once.");
    for (const l of b.lines) {
      if (l.serviceId && !(await db.query("SELECT 1 FROM services WHERE id = $1 AND business_id = $2", [l.serviceId, m.businessId])).rowCount) {
        throw new HttpError(400, "invalid_input", "Unknown service.");
      }
      if (l.productId && !(await db.query("SELECT 1 FROM products WHERE id = $1 AND business_id = $2", [l.productId, m.businessId])).rowCount) {
        throw new HttpError(400, "invalid_input", "Unknown product.");
      }
    }

    const saleDate = await businessToday(m.businessId);
    const client = await db.connect();
    let saleId: string;
    let receiptNumber: number;
    const giftIds: string[] = [];
    let rewards: GrantedReward[] = [];
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${m.businessId}`]);
      if (b.appointmentId && !b.allowAnother) {
        const existing = await client.query("SELECT receipt_number FROM sales WHERE appointment_id = $1 AND visit_date = $2", [b.appointmentId, b.visitDate]);
        if (existing.rowCount) {
          throw new HttpError(409, "already_checked_out", `This visit was already checked out (receipt #${existing.rows[0].receipt_number}).`);
        }
      }
      if (b.draftId) {
        const done = await client.query("SELECT receipt_number FROM sales WHERE draft_id = $1", [b.draftId]);
        if (done.rowCount) throw new HttpError(409, "already_finished", `This sale was already finished (receipt #${done.rows[0].receipt_number}).`);
      }
      receiptNumber = (await client.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [m.businessId])).rows[0]!.n;
      saleId = (
        await client.query<{ id: string }>(
          `INSERT INTO sales (business_id, receipt_number, client_id, appointment_id, visit_date, sale_date, subtotal_cents, discount_cents,
             order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by, draft_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
          [m.businessId, receiptNumber, clientId, b.appointmentId ?? null, b.appointmentId ? b.visitDate : null, saleDate, totals.subtotalCents, totals.discountCents,
            input.orderDiscountCents, taxRateBps, totals.taxCents, totals.tipCents, totals.totalCents, pay.changeCents, m.userId, b.draftId ?? null],
        )
      ).rows[0]!.id;
      for (const [i, l] of b.lines.entries()) {
        if (l.kind === "fee") {
          // Lock the fee so two checkouts can never both pay it.
          const o = (
            await client.query<{ client_id: string; fee_cents: number; fee_status: string }>(
              "SELECT client_id, fee_cents, fee_status FROM visit_outcomes WHERE id = $1 AND business_id = $2 FOR UPDATE",
              [l.visitOutcomeId, m.businessId],
            )
          ).rows[0];
          if (!o || o.client_id !== clientId) throw new HttpError(400, "invalid_input", "That fee is not this client's.");
          if (o.fee_status !== "owed") throw new HttpError(409, "fee_not_owed", o.fee_status === "paid" ? "That fee was already paid." : "That fee is no longer owed.");
          if (l.unitCents !== o.fee_cents) throw new HttpError(400, "invalid_input", "The fee's amount does not match what is owed. Use a discount to charge less.");
          await client.query("UPDATE visit_outcomes SET fee_status = 'paid', fee_sale_id = $2, fee_closed_by = $3, fee_closed_at = now() WHERE id = $1", [l.visitOutcomeId, saleId, m.userId]);
        }
        if (l.kind === "membership") {
          // Lock the charge so two checkouts can never both pay it.
          const ch = (
            await client.query<{ client_id: string; cents: number; status: string; taxable: boolean }>(
              `SELECT a.client_id, ch.cents, ch.status, ch.taxable FROM membership_charges ch JOIN member_accounts a ON a.id = ch.account_id
                WHERE ch.id = $1 AND ch.business_id = $2 FOR UPDATE OF ch`,
              [l.membershipChargeId, m.businessId],
            )
          ).rows[0];
          if (!ch || ch.client_id !== clientId) throw new HttpError(400, "invalid_input", "That membership payment is not this client's.");
          if (ch.status !== "due") throw new HttpError(409, "charge_not_due", ch.status === "paid" ? "That membership payment was already made." : "That membership payment is no longer due.");
          if (l.unitCents !== ch.cents) throw new HttpError(400, "invalid_input", "The amount does not match what is due. Use a discount to charge less.");
          if (l.taxable !== ch.taxable) throw new HttpError(400, "invalid_input", "Reload checkout: the membership's sales tax setting changed.");
          await client.query("UPDATE membership_charges SET status = 'paid', sale_id = $2, closed_by = $3, closed_at = now() WHERE id = $1", [l.membershipChargeId, saleId, m.userId]);
        }
        await client.query(
          `INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable, discount_cents, service_id, product_id, visit_outcome_id, membership_charge_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [saleId, i, l.kind, crypto.encrypt(l.name), l.unitCents, l.quantity, l.taxable, l.discountCents ?? 0, l.serviceId ?? null, l.productId ?? null, l.kind === "fee" ? l.visitOutcomeId : null,
            l.kind === "membership" ? l.membershipChargeId : null],
        );
      }
      for (const [i, l] of surchargeLines.entries()) {
        await client.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,$2,'surcharge',$3,$4,1,false)", [
          saleId, b.lines.length + i, crypto.encrypt(l.name), l.unitCents,
        ]);
      }
      for (const p of b.payments) {
        if (p.cardRequestId) await useCardRequest(client, { businessId: m.businessId, requestId: p.cardRequestId, saleId, amountCents: p.amountCents });
        await client.query("INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, reference_enc, client_package_id, card_request_id) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
          saleId, p.method, p.amountCents, p.tenderedCents ?? null, p.reference ? crypto.encrypt(p.reference) : null, p.clientPackageId ?? null, p.cardRequestId ?? null,
        ]);
      }
      const later = b.payments.find((p) => p.method === "later");
      if (later) await addLaterCharge(client, { businessId: m.businessId, saleId, clientId: clientId!, amountCents: later.amountCents, reason: later.laterReason!, userId: m.userId });
      // Account credit used: spent from the client's balance (refused if they don't have enough).
      if (creditCents) await useCredit(client, { businessId: m.businessId, clientId: clientId!, amountCents: creditCents, date: saleDate, userId: m.userId, saleId });
      // The visit's online deposit (on account credit) was used for it.
      if (creditCents && b.appointmentId) {
        await client.query(
          "UPDATE booking_deposits SET status = 'applied', sale_id = $3, settled_cents = amount_cents, settled_at = now() WHERE appointment_id = $1 AND visit_date = $2 AND status = 'paid'",
          [b.appointmentId, b.visitDate, saleId],
        );
      }
      // Packages sold: each becomes the client's prepaid balance (a liability).
      for (const l of packageLines) {
        const t = types.get(l.packageTypeId!)!;
        const net = l.unitCents * l.quantity - (l.discountCents ?? 0);
        for (let q = 0; q < l.quantity; q++) {
          const price = q === l.quantity - 1 ? net - Math.floor(net / l.quantity) * (l.quantity - 1) : Math.floor(net / l.quantity);
          await client.query(
            `INSERT INTO client_packages (business_id, client_id, package_type_id, name_enc, sessions_total, price_cents, service_ids, source, sale_id, created_by, created_date)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'sale',$8,$9,$10)`,
            [m.businessId, clientId, l.packageTypeId, crypto.encrypt(l.name), t.sessions, price, t.service_ids, saleId, m.userId, saleDate],
          );
        }
      }
      // Gift certificates sold: each is a balance owed to whoever holds it, until its last day if the owner chose one.
      const expireYears = giftLines.length
        ? await client.query<{ state: string | null; y: number | null }>("SELECT state, gift_expire_years AS y FROM businesses WHERE id = $1", [m.businessId]).then((r) => giftExpireYears(r.rows[0]!.state, r.rows[0]!.y))
        : null;
      for (const l of giftLines) {
        const g = l.gift!;
        let code = "";
        for (let attempt = 0; attempt < 5; attempt++) {
          code = newGiftCode((n) => randomBytes(n));
          if (!(await client.query("SELECT 1 FROM gift_certificates WHERE code_lookup = ANY($1)", [crypto.lookups(code)])).rowCount) break;
        }
        const id = (
          await client.query<{ id: string }>(
            `INSERT INTO gift_certificates (business_id, code_lookup, code_enc, initial_cents, sale_id, recipient_name_enc, recipient_email_enc, from_name_enc, message_enc,
               design, deliver_method, deliver_at, created_by, created_date, headline_enc, good_for_enc, expires_on)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
            [m.businessId, crypto.lookup(code), crypto.encrypt(code), l.unitCents, saleId, crypto.encrypt(g.recipientName), g.recipientEmail ? crypto.encrypt(g.recipientEmail) : null,
              crypto.encrypt(g.fromName), g.message ? crypto.encrypt(g.message) : null, g.design, g.deliver, g.deliver === "email" ? (g.deliverAt ?? new Date().toISOString()) : null,
              m.userId, saleDate, g.headline ? crypto.encrypt(g.headline) : null, g.goodFor ? crypto.encrypt(g.goodFor) : null, giftExpiresOn(saleDate, expireYears)],
          )
        ).rows[0]!.id;
        giftIds.push(id);
      }
      // Gift certificates used as payment: the amount leaves the liability and becomes earned revenue.
      for (const [i, p] of giftPayments.entries()) {
        const g = (
          await client.query(
            `SELECT g.id, g.initial_cents, g.voided_at, g.expires_on, COALESCE((SELECT SUM(amount_cents) FROM gift_redemptions r WHERE r.gift_id = g.id), 0)::int AS used
               FROM gift_certificates g WHERE g.code_lookup = ANY($1) AND g.business_id = $2 FOR UPDATE`,
            [crypto.lookups(giftCodes[i]!), m.businessId],
          )
        ).rows[0];
        if (!g) throw new HttpError(400, "gift_not_found", "No gift certificate has that code.");
        if (g.voided_at) throw new HttpError(400, "gift_void", "That gift certificate is void.");
        if (giftExpired(g.expires_on, saleDate)) throw new HttpError(400, "gift_expired", `That gift certificate expired on ${giftLongDate(g.expires_on)}.`);
        const balance = g.initial_cents - g.used;
        if (p.amountCents > balance) throw new HttpError(400, "gift_balance", `That gift certificate has ${formatCents(balance)} left.`);
        await client.query("UPDATE sale_payments SET gift_certificate_id = $2 WHERE id = (SELECT id FROM sale_payments WHERE sale_id = $1 AND method = 'gift' AND gift_certificate_id IS NULL ORDER BY seq LIMIT 1)", [saleId, g.id]);
        await client.query("INSERT INTO gift_redemptions (gift_id, sale_id, amount_cents, redeemed_date, created_by) VALUES ($1,$2,$3,$4,$5)", [g.id, saleId, p.amountCents, saleDate, m.userId]);
      }
      // Sessions used as payment: each moves exactly one session's value from the liability to earned revenue.
      for (const p of packagePayments) {
        const pk = (
          await client.query(
            `SELECT cp.id, cp.client_id, cp.sessions_total, cp.price_cents, cp.service_ids, cp.closed_at, cp.rate_cents,
                    COALESCE(SUM(r.sessions), 0)::int AS used, COALESCE(SUM(r.value_cents), 0)::int AS used_value
               FROM client_packages cp LEFT JOIN package_redemptions r ON r.client_package_id = cp.id
              WHERE cp.id = $1 AND cp.business_id = $2 GROUP BY cp.id`,
            [p.clientPackageId, m.businessId],
          )
        ).rows[0];
        if (!pk || pk.client_id !== clientId) throw new HttpError(400, "invalid_input", "That package belongs to another client.");
        await client.query("SELECT 1 FROM client_packages WHERE id = $1 FOR UPDATE", [pk.id]);
        if (pk.closed_at || pk.used >= pk.sessions_total) throw new HttpError(400, "package_empty", "That package has no sessions left.");
        if (pk.service_ids.length && !b.lines.some((l) => l.kind === "service" && l.serviceId && pk.service_ids.includes(l.serviceId))) {
          throw new HttpError(400, "invalid_input", "That package cannot be used for this service.");
        }
        const value = nextSessionValue(pk.price_cents, pk.sessions_total, pk.used, pk.used_value, pk.rate_cents);
        if (p.amountCents !== value) throw new HttpError(400, "invalid_input", `One session of that package is worth ${formatCents(value)}.`);
        await client.query("INSERT INTO package_redemptions (client_package_id, sale_id, sessions, value_cents, redeemed_date, created_by) VALUES ($1,$2,1,$3,$4,$5)", [
          pk.id, saleId, value, saleDate, m.userId,
        ]);
      }
      rewards = await grantRewards(client, crypto, {
        businessId: m.businessId, clientId: clientId ?? null, saleId, date: saleDate, userId: m.userId,
        isVisit: !!b.appointmentId || b.lines.some((l) => l.kind === "service"),
      });
      await syncSale(client, crypto, m.businessId, saleId, m.userId);
      if (b.draftId) await client.query("DELETE FROM sale_drafts WHERE id = $1 AND business_id = $2", [b.draftId, m.businessId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    for (const r of rewards) {
      await recordAudit(db, {
        action: "client.reward", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: r.clientId, ip: req.ip,
        metadata: { kind: r.kind, cents: r.cents },
      });
    }
    await recordAudit(db, {
      action: "sale.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip,
      metadata: { receipt: receiptNumber, totalCents: totals.totalCents },
    });
    // Gift certificates to email right away (scheduled ones are sent by the background job).
    for (const id of giftIds) {
      const due = (await db.query("SELECT 1 FROM gift_certificates WHERE id = $1 AND deliver_method = 'email' AND deliver_at <= now()", [id])).rowCount;
      if (due) await sendGiftEmail(db, crypto, id, { onlyIfNotDelivered: true });
    }
    return reply.status(201).send({ id: saleId, receiptNumber, ...totals, changeCents: pay.changeCents, giftIds });
  });

  /** One sale, for the receipt. */
  app.get<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId", async (req) => {
    const m = await member(req, req.params.id, "report");
    const saleId = z.uuid().safeParse(req.params.saleId);
    if (!saleId.success) throw new HttpError(404, "not_found");
    const s = (
      await db.query(
        `SELECT s.*, c.name_enc AS client_name_enc FROM sales s LEFT JOIN clients c ON c.id = s.client_id WHERE s.id = $1 AND s.business_id = $2`,
        [saleId.data, m.businessId],
      )
    ).rows[0];
    if (!s) throw new HttpError(404, "not_found");
    const lines = (await db.query("SELECT kind, name_enc, unit_cents, quantity, taxable, discount_cents FROM sale_lines WHERE sale_id = $1 ORDER BY position", [s.id])).rows;
    const gifts = (await db.query("SELECT id, initial_cents, recipient_name_enc FROM gift_certificates WHERE sale_id = $1 ORDER BY created_at", [s.id])).rows;
    const payments = (
      await db.query(
        `SELECT p.method, p.amount_cents, p.tendered_cents, p.reference_enc, cp.name_enc AS package_name_enc, g.code_enc AS gift_code_enc
           FROM sale_payments p LEFT JOIN client_packages cp ON cp.id = p.client_package_id LEFT JOIN gift_certificates g ON g.id = p.gift_certificate_id
          WHERE p.sale_id = $1 ORDER BY p.seq`,
        [s.id],
      )
    ).rows;
    const refunds = (await db.query("SELECT id, method, amount_cents, reason_enc, refund_date, stripe_refund_id FROM sale_refunds WHERE sale_id = $1 ORDER BY created_at", [s.id])).rows;
    const cardLeft = await cardRefundable(db, s.id);
    const later = (await db.query("SELECT id, status, reason, paid_method, paid_date, fee_cents, written_off_on FROM later_charges WHERE sale_id = $1", [s.id])).rows[0];
    const portalLeft = await portalRefundable(db, m.businessId, s.id);
    const order = (await db.query("SELECT status, payment_intent_id, sale_id, gift_id, refunded_at FROM online_gift_orders WHERE sale_id = $1", [s.id])).rows[0];
    const orderProblem = order ? await onlineOrderProblem(db, order) : null;
    const rewards = (
      await db.query<{ kind: "loyalty" | "referral"; client_id: string; cents: number }>(
        "SELECT r.kind, r.client_id, e.amount_cents AS cents FROM client_rewards r JOIN client_credit_entries e ON e.id = r.credit_entry_id WHERE r.sale_id = $1 ORDER BY r.created_at",
        [s.id],
      )
    ).rows;
    const showNames = can(m.role, "phi:read");
    await recordAudit(db, { action: "sale.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: s.id, ip: req.ip });
    const refundedCents = refunds.reduce((t, r) => t + r.amount_cents, 0);
    const seesClient = s.client_id ? await canSeeClient(db, m.businessId, m.userId, s.client_id) : false;
    const seesPhotos = showNames && (!s.client_id || seesClient);
    return {
      id: s.id,
      /** Pictures of the payment, for the business only; null for someone who may not see this client. */
      photos: seesPhotos ? await salePhotos(db, s.id) : null,
      receiptNumber: s.receipt_number,
      saleDate: s.sale_date,
      /** Not in the books or reports here: it's in the business's other books. */
      leftOut: s.left_out_at !== null,
      createdAt: s.created_at,
      clientName: s.client_name_enc && showNames ? (seesClient ? crypto.decrypt(s.client_name_enc) : HIDDEN_CLIENT) : null,
      /** Only for someone who may see the client (to book their next visit). */
      clientId: s.client_id && showNames && seesClient ? (s.client_id as string) : null,
      visitDate: s.visit_date,
      subtotalCents: s.subtotal_cents,
      discountCents: s.discount_cents,
      taxRateBps: s.tax_rate_bps,
      taxCents: s.tax_cents,
      tipCents: s.tip_cents,
      totalCents: s.total_cents,
      changeCents: s.change_cents,
      refundedCents,
      lines: lines.map((l) => ({ kind: l.kind, name: storedName(crypto, l), unitCents: l.unit_cents, quantity: l.quantity, taxable: l.taxable, discountCents: l.discount_cents })),
      payments: payments.map((p) => ({
        method: p.method, amountCents: p.amount_cents, tenderedCents: p.tendered_cents,
        reference: p.reference_enc ? crypto.decrypt(p.reference_enc) : "", packageName: p.package_name_enc ? storedName(crypto, { name_enc: p.package_name_enc }) : null,
        giftLast4: p.gift_code_enc ? crypto.decrypt(p.gift_code_enc).slice(-4) : null,
      })),
      refunds: refunds.map((r) => ({
        id: r.id as string, method: r.method, amountCents: r.amount_cents, reason: r.reason_enc ? crypto.decrypt(r.reason_enc) : "", date: r.refund_date,
        /** Only written down by hand (no money moved through the app), so an owner can undo it if it was a mistake. */
        canUndo: handRefund(r),
      })),
      /** Rewards this visit earned: for this client (loyalty), or for whoever referred them (no name). */
      rewards: rewards.map((r) => ({ kind: r.kind, cents: r.cents, forThisClient: r.client_id === s.client_id })),
      giftCertificates: gifts.map((g) => ({ id: g.id, amountCents: g.initial_cents, recipient: crypto.decrypt(g.recipient_name_enc) })),
      /** A gift certificate bought online: refunded in one step through Stripe, or why it can't be. */
      /** Paid by QR code card payment: what can still go back to the card through Stripe (owners and admins). */
      cardRefundableCents: cardLeft.reduce((t, c) => t + c.left, 0),
      /** Paid in the client portal: the fee that can still be refunded, and the surcharge on it (owners and admins). */
      portalPayment: portalLeft
        ? { leftFeeCents: portalLeft.leftFees, leftTotalCents: portalLeft.leftTotal, feeCents: portalLeft.payment.amount_cents, surchargeCents: portalLeft.payment.fee_cents }
        : null,
      /** Card, charge later: still to charge, or how and when it was paid. */
      laterCharge: later ? { id: later.id, writtenOffOn: later.written_off_on, status: later.status, reason: later.reason, paidMethod: later.paid_method, paidDate: later.paid_date, feeCents: later.fee_cents } : null,
      onlineOrder: order ? { refunded: !!order.refunded_at, canRefund: !orderProblem, problem: order.refunded_at ? null : orderProblem } : null,
    };
  });

  /** Refunds part or all of a sale. Sales themselves are never changed or deleted. */
  app.post<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId/refund", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = z.object({ method: method.refine((x) => x !== "later", "Choose how the money was given back."), amountCents: cents.refine((c) => c > 0, "Enter an amount."), reason: z.string().trim().max(200).optional() }).parse(req.body);
    const saleId = z.uuid().parse(req.params.saleId);
    await assertCounted(db, saleId);
    if (await laterWrittenOff(db, saleId)) throw new HttpError(409, "later_written_off", "This sale's card was never paid and is written off, so there's nothing to refund. If it was paid after all, put it back first.");
    if (await hasOpenLaterCharge(db, saleId)) throw new HttpError(409, "later_open", "This sale's card is still to charge. Mark it paid first, then refund.");
    // A card paid by QR code goes back to the card through Stripe (owners and admins).
    if (b.method === "card_online" && (await cardRefundable(db, saleId)).length) return refundCard(req, m, saleId, b, reply);
    // A gift certificate bought online goes back through Stripe with "Refund this order".
    if (b.method === "card_online") throw new HttpError(400, "invalid_input", "A card paid online is refunded with Refund this order, which sends the money back through Stripe.");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const s = (await client.query("SELECT total_cents FROM sales WHERE id = $1 AND business_id = $2 FOR UPDATE", [saleId, m.businessId])).rows[0];
      if (!s) throw new HttpError(404, "not_found");
      const done = (await client.query<{ t: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM sale_refunds WHERE sale_id = $1", [saleId])).rows[0]!.t;
      const left = s.total_cents - Number(done);
      if (b.amountCents > left) throw new HttpError(400, "invalid_input", `At most ${(left / 100).toFixed(2)} can still be refunded.`);
      // A gift certificate bought online is refunded through Stripe, never written down as another method.
      const order = (await client.query("SELECT status, payment_intent_id, sale_id, gift_id, refunded_at FROM online_gift_orders WHERE sale_id = $1", [saleId])).rows[0];
      if (order && !(await onlineOrderProblem(client, order))) {
        throw new HttpError(400, "invalid_input", "This was paid online by card. Use Refund this order, which sends the money back to the card through Stripe.");
      }
      if (b.method === "gift") {
        // Put the amount back on the certificate(s) this sale used.
        const used = (
          await client.query<{ gift_id: string; net: number }>(
            "SELECT gift_id, SUM(amount_cents)::int AS net FROM gift_redemptions WHERE sale_id = $1 GROUP BY gift_id HAVING SUM(amount_cents) > 0 ORDER BY MIN(created_at)",
            [saleId],
          )
        ).rows;
        // An expired certificate can't take money back: its balance was already counted as kept.
        const today = await businessToday(m.businessId);
        const ended = (await client.query<{ expires_on: string }>("SELECT expires_on FROM gift_certificates WHERE id = ANY($1) AND expires_on < $2", [used.map((u) => u.gift_id), today])).rows[0];
        if (ended) throw new HttpError(400, "gift_expired", `The gift certificate used on this sale expired on ${giftLongDate(ended.expires_on)}. Give the money back another way.`);
        const total = used.reduce((t, u) => t + u.net, 0);
        if (b.amountCents > total) throw new HttpError(400, "invalid_input", `At most ${formatCents(total)} can go back to gift certificates.`);
        let left = b.amountCents;
        for (const u of used) {
          const back = Math.min(left, u.net);
          if (back > 0) {
            await client.query("INSERT INTO gift_redemptions (gift_id, sale_id, amount_cents, redeemed_date, created_by) VALUES ($1,$2,$3,$4,$5)", [
              u.gift_id, saleId, -back, await businessToday(m.businessId), m.userId,
            ]);
          }
          left -= back;
        }
      }
      if (b.method === "credit") {
        // Put the money back on the client's account instead of handing it back.
        const c = (await client.query<{ client_id: string | null }>("SELECT client_id FROM sales WHERE id = $1", [saleId])).rows[0]!;
        if (!c.client_id) throw new HttpError(400, "invalid_input", "This sale has no client, so there's no account to put credit on.");
        await returnCredit(client, { businessId: m.businessId, clientId: c.client_id, amountCents: b.amountCents, date: await businessToday(m.businessId), userId: m.userId, saleId });
      }
      if (b.method === "package") {
        // Put a session back on the package it came from.
        const r = (
          await client.query(
            `SELECT r.client_package_id, r.value_cents FROM package_redemptions r
              WHERE r.sale_id = $1 AND r.sessions = 1 AND r.value_cents = $2
                AND (SELECT COUNT(*) FROM package_redemptions x WHERE x.sale_id = $1 AND x.client_package_id = r.client_package_id AND x.sessions = -1)
                    < (SELECT COUNT(*) FROM package_redemptions y WHERE y.sale_id = $1 AND y.client_package_id = r.client_package_id AND y.sessions = 1)
              LIMIT 1`,
            [saleId, b.amountCents],
          )
        ).rows[0];
        if (!r) throw new HttpError(400, "invalid_input", "Refund a package session for exactly the value it paid.");
        await client.query("INSERT INTO package_redemptions (client_package_id, sale_id, sessions, value_cents, redeemed_date, created_by) VALUES ($1,$2,-1,$3,$4,$5)", [
          r.client_package_id, saleId, -r.value_cents, await businessToday(m.businessId), m.userId,
        ]);
      }
      await client.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, reason_enc, refund_date, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [
        saleId, b.method, b.amountCents, b.reason ? crypto.encrypt(b.reason) : null, await businessToday(m.businessId), m.userId,
      ]);
      await voidGiftsOfRefundedSale(client, saleId, await businessToday(m.businessId));
      await syncSale(client, crypto, m.businessId, saleId, m.userId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "sale.refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip, metadata: { amountCents: b.amountCents, method: b.method } });
    return reply.status(201).send({ ok: true });
  });

  /** A refund that was only written down (cash, check and the like): no money moved through the app or Stripe. */
  function handRefund(r: { method: string; stripe_refund_id: string | null }): boolean {
    return !r.stripe_refund_id && (MONEY_METHODS as readonly string[]).includes(r.method);
  }

  /**
   * Once a sale is refunded in full, the gift certificates it sold are voided with it: the money went back
   * through the sale's refunds, so the void gives nothing back again and none of it counts as earned.
   */
  async function voidGiftsOfRefundedSale(c: { query: Db["query"] }, saleId: string, today: string): Promise<void> {
    const s = (await c.query<{ total_cents: number; done: number }>(
      "SELECT total_cents, (SELECT COALESCE(SUM(amount_cents), 0) FROM sale_refunds WHERE sale_id = $1)::int AS done FROM sales WHERE id = $1",
      [saleId],
    )).rows[0]!;
    if (s.done < s.total_cents) return;
    await c.query(
      "UPDATE gift_certificates SET voided_at = now(), voided_date = $2, void_refund_cents = 0, void_method = NULL, voided_by_order_refund = true WHERE sale_id = $1 AND voided_at IS NULL",
      [saleId, today],
    );
    // Packages sold on the sale close too (owner, 2026-12-15: a refunded package was "still in her account").
    // What was left on them went back through the sale's refunds: nothing more is paid back, nothing is kept.
    await c.query(
      `UPDATE client_packages cp SET closed_at = now(), closed_date = $2, kept_cents = 0, closed_by_sale_refund = true,
              refunded_cents = GREATEST(cp.price_cents - COALESCE((SELECT SUM(r.value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0), 0)
        WHERE cp.sale_id = $1 AND cp.closed_at IS NULL`,
      [saleId, today],
    );
  }

  /**
   * Undoes a refund that was written down by mistake (owners and admins). Only hand-recorded refunds:
   * one Stripe made, or one that put value back on a certificate, package or account, can't be undone here.
   * The row is kept in sale_refunds_undone. Certificates voided only because the sale was fully refunded come back.
   */
  app.post<{ Params: { id: string; saleId: string; refundId: string } }>("/api/businesses/:id/sales/:saleId/refunds/:refundId/undo", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "business:manage");
    const saleId = z.uuid().safeParse(req.params.saleId);
    const refundId = z.uuid().safeParse(req.params.refundId);
    if (!saleId.success || !refundId.success) throw new HttpError(404, "not_found");
    await assertCounted(db, saleId.data);
    const client = await db.connect();
    let r: { method: string; amount_cents: number };
    try {
      await client.query("BEGIN");
      const s = (await client.query("SELECT total_cents FROM sales WHERE id = $1 AND business_id = $2 FOR UPDATE", [saleId.data, m.businessId])).rows[0];
      if (!s) throw new HttpError(404, "not_found");
      r = (await client.query("SELECT * FROM sale_refunds WHERE id = $1 AND sale_id = $2", [refundId.data, saleId.data])).rows[0];
      if (!r) throw new HttpError(404, "not_found");
      if (!handRefund(r as never)) throw new HttpError(400, "invalid_input", "Only a refund that was written down by hand (cash, check, Venmo, Cash App, card on another machine or other) can be undone.");
      await client.query(
        `INSERT INTO sale_refunds_undone (id, sale_id, method, amount_cents, reason_enc, refund_date, created_by, created_at, undone_by)
         SELECT id, sale_id, method, amount_cents, reason_enc, refund_date, created_by, created_at, $2 FROM sale_refunds WHERE id = $1`,
        [refundId.data, m.userId],
      );
      await client.query("DELETE FROM sale_refunds WHERE id = $1", [refundId.data]);
      await client.query(
        `UPDATE gift_certificates SET voided_at = NULL, voided_date = NULL, voided_by_order_refund = false
          WHERE sale_id = $1 AND voided_by_order_refund
            AND NOT EXISTS (SELECT 1 FROM online_gift_orders o WHERE o.gift_id = gift_certificates.id AND o.refunded_at IS NOT NULL)`,
        [saleId.data],
      );
      // Packages closed only because the sale was refunded in full open again.
      await client.query(
        "UPDATE client_packages SET closed_at = NULL, closed_date = NULL, refunded_cents = 0, kept_cents = 0, closed_by_sale_refund = false WHERE sale_id = $1 AND closed_by_sale_refund",
        [saleId.data],
      );
      await syncSale(client, crypto, m.businessId, saleId.data, m.userId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "sale.refund_undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId.data, ip: req.ip, metadata: { amountCents: r.amount_cents, method: r.method } });
    return { ok: true };
  });

  /** Each QR code card payment on a sale, with what can still be refunded on it. */
  async function cardRefundable(q: { query: Db["query"] }, saleId: string): Promise<Array<{ id: string; paymentIntentId: string; left: number }>> {
    const rows = (
      await q.query(
        `SELECT r.id, r.payment_intent_id, r.amount_cents - COALESCE((SELECT SUM(f.amount_cents) FROM sale_refunds f WHERE f.card_request_id = r.id), 0)::int AS left
           FROM sale_payments p JOIN card_requests r ON r.id = p.card_request_id WHERE p.sale_id = $1
         UNION ALL
         SELECT r.id, r.payment_intent_id, r.amount_cents - COALESCE((SELECT SUM(f.amount_cents) FROM sale_refunds f WHERE f.card_request_id = r.id), 0)::int
           FROM later_charges l JOIN card_requests r ON r.id = l.card_request_id WHERE l.sale_id = $1 AND l.paid_method = 'card_online'`,
        [saleId],
      )
    ).rows;
    return rows.map((r) => ({ id: r.id, paymentIntentId: r.payment_intent_id, left: r.left }));
  }

  /** Gives card money back through Stripe, spread over the sale's card payments, each refund recorded once. */
  async function refundCard(
    req: FastifyRequest,
    m: Awaited<ReturnType<typeof member>>,
    saleId: string,
    b: { amountCents: number; reason?: string },
    reply: { status(code: number): { send(body: unknown): unknown } },
  ) {
    if (!can(m.role, "business:manage")) throw new HttpError(403, "forbidden", "Only owners and admins can send money back to a card.");
    const secret = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1", [m.businessId])).rows[0].stripe_secret_enc;
    if (!secret) throw new HttpError(400, "stripe_not_connected", "Connect Stripe first (More, then Sell gift certificates online).");
    const today = await businessToday(m.businessId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const s = (await client.query("SELECT total_cents FROM sales WHERE id = $1 AND business_id = $2 FOR UPDATE", [saleId, m.businessId])).rows[0];
      if (!s) throw new HttpError(404, "not_found");
      const done = (await client.query<{ t: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM sale_refunds WHERE sale_id = $1", [saleId])).rows[0]!.t;
      if (b.amountCents > s.total_cents - Number(done)) throw new HttpError(400, "invalid_input", `At most ${formatCents(s.total_cents - Number(done))} can still be refunded.`);
      // One card at a time, so a refund Stripe made is never left unrecorded by a later one failing.
      const card = (await cardRefundable(client, saleId)).find((c) => c.left > 0);
      if (!card) throw new HttpError(400, "invalid_input", "Nothing paid by card is left to refund.");
      if (b.amountCents > card.left) throw new HttpError(400, "invalid_input", `At most ${formatCents(card.left)} can go back to this card at a time.`);
      {
        const back = b.amountCents;
        const refundRowId = randomUUID();
        let refund: { id: string; status: string };
        try {
          refund = await stripe.refund(crypto.decrypt(secret), { paymentIntentId: card.paymentIntentId, orderId: saleId, amountCents: back, idempotencyKey: `sale-refund-${refundRowId}` });
        } catch (err) {
          if (err instanceof StripeError) throw new HttpError(400, "stripe_refused", `Stripe didn't refund it: ${err.message}`);
          throw err;
        }
        if (refund.status === "failed" || refund.status === "canceled") throw new HttpError(400, "stripe_refused", "Stripe couldn't refund this card. Check the payment in your Stripe account.");
        await client.query(
          "INSERT INTO sale_refunds (id, sale_id, method, amount_cents, reason_enc, refund_date, created_by, stripe_refund_id, card_request_id) VALUES ($1,$2,'card_online',$3,$4,$5,$6,$7,$8)",
          [refundRowId, saleId, back, b.reason ? crypto.encrypt(b.reason) : null, today, m.userId, refund.id, card.id],
        );
      }
      await voidGiftsOfRefundedSale(client, saleId, today);
      await syncSale(client, crypto, m.businessId, saleId, m.userId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "sale.refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip, metadata: { amountCents: b.amountCents, method: "card_online" } });
    return reply.status(201).send({ ok: true });
  }

  /**
   * Sales between two dates with an end-of-day style summary: what came in by
   * each method, minus refunds given back that way.
   */
  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/sales", async (req) => {
    const m = await member(req, req.params.id, "report");
    const from = date.parse(req.query.from);
    const to = date.parse(req.query.to);
    if (toDay(to) < toDay(from) || toDay(to) - toDay(from) > 366) throw new HttpError(400, "invalid_input", "Choose up to one year at a time.");
    const sales = (
      await db.query(
        `SELECT s.id, s.receipt_number, s.sale_date, s.total_cents, s.tax_cents, s.tip_cents, s.created_at, s.client_id, s.left_out_at IS NOT NULL AS left_out, c.name_enc AS client_name_enc,
                (SELECT COALESCE(SUM(amount_cents), 0) FROM sale_refunds r WHERE r.sale_id = s.id) AS refunded,
                (SELECT string_agg(DISTINCT p.method, ',') FROM sale_payments p WHERE p.sale_id = s.id) AS methods
           FROM sales s LEFT JOIN clients c ON c.id = s.client_id
          WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3
          ORDER BY s.created_at DESC`,
        [m.businessId, from, to],
      )
    ).rows;
    // Sales left out (they're in the business's other books) are listed, and not in the totals.
    const counted = sales.filter((s) => !s.left_out);
    const byMethod = Object.fromEntries(PAYMENT_METHODS.map((k) => [k, 0])) as Record<PaymentMethod, number>;
    const payments = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT p.method, SUM(p.amount_cents) AS amount FROM sale_payments p JOIN sales s ON s.id = p.sale_id
        WHERE s.business_id = $1 AND s.left_out_at IS NULL AND s.sale_date BETWEEN $2 AND $3 GROUP BY p.method`,
      [m.businessId, from, to],
    );
    for (const p of payments.rows) byMethod[p.method] += Number(p.amount);
    const refunds = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT r.method, SUM(r.amount_cents) AS amount FROM sale_refunds r JOIN sales s ON s.id = r.sale_id
        WHERE s.business_id = $1 AND s.left_out_at IS NULL AND r.refund_date BETWEEN $2 AND $3 GROUP BY r.method`,
      [m.businessId, from, to],
    );
    let refundedCents = 0;
    for (const r of refunds.rows) {
      byMethod[r.method] -= Number(r.amount);
      refundedCents += Number(r.amount);
    }
    // Money paid back for unused package sessions.
    const pkgRefunds = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT f.method, SUM(f.amount_cents) AS amount FROM package_refunds f JOIN client_packages cp ON cp.id = f.client_package_id
        WHERE cp.business_id = $1 AND f.refund_date BETWEEN $2 AND $3 GROUP BY f.method`,
      [m.businessId, from, to],
    );
    for (const r of pkgRefunds.rows) {
      byMethod[r.method] -= Number(r.amount);
      refundedCents += Number(r.amount);
    }
    const packagesSold = await db.query<{ t: string }>(
      `SELECT COALESCE(SUM(l.unit_cents * l.quantity - l.discount_cents), 0) AS t FROM sale_lines l JOIN sales s ON s.id = l.sale_id
        WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3 AND l.kind = 'package'`,
      [m.businessId, from, to],
    );
    const sessionsUsed = await db.query<{ t: string }>(
      `SELECT COALESCE(SUM(r.value_cents), 0) AS t FROM package_redemptions r JOIN client_packages cp ON cp.id = r.client_package_id
        WHERE cp.business_id = $1 AND r.redeemed_date BETWEEN $2 AND $3`,
      [m.businessId, from, to],
    );
    const prepaidOwedCents = await outstandingPackagesCents(m.businessId);
    const giftSold = await db.query<{ t: string }>(
      `SELECT COALESCE(SUM(l.unit_cents * l.quantity), 0) AS t FROM sale_lines l JOIN sales s ON s.id = l.sale_id
        WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3 AND l.kind = 'gift'`,
      [m.businessId, from, to],
    );
    const giftUsed = await db.query<{ t: string }>(
      `SELECT COALESCE(SUM(r.amount_cents), 0) AS t FROM gift_redemptions r JOIN gift_certificates g ON g.id = r.gift_id
        WHERE g.business_id = $1 AND r.redeemed_date BETWEEN $2 AND $3`,
      [m.businessId, from, to],
    );
    const giftVoids = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT void_method AS method, SUM(void_refund_cents) AS amount FROM gift_certificates
        WHERE business_id = $1 AND voided_date BETWEEN $2 AND $3 AND void_refund_cents > 0 GROUP BY void_method`,
      [m.businessId, from, to],
    );
    for (const r of giftVoids.rows) {
      byMethod[r.method] -= Number(r.amount);
      refundedCents += Number(r.amount);
    }
    const giftOutstandingCents = await outstandingGiftsCents(db, m.businessId);
    const showNames = can(m.role, "phi:read");
    const visibleSales = showNames ? await visibleClientIds(db, m.businessId, m.userId) : new Set<string>();
    await recordAudit(db, { action: "sale.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", ip: req.ip, metadata: { from, to } });
    return {
      sales: sales.map((s) => ({
        id: s.id,
        receiptNumber: s.receipt_number,
        saleDate: s.sale_date,
        createdAt: s.created_at,
        totalCents: s.total_cents,
        refundedCents: Number(s.refunded),
        leftOut: s.left_out as boolean,
        methods: (s.methods ?? "").split(",").filter(Boolean),
        clientName: s.client_name_enc && showNames ? (visibleSales.has(s.client_id) ? crypto.decrypt(s.client_name_enc) : HIDDEN_CLIENT) : null,
      })),
      summary: {
        count: counted.length,
        totalCents: counted.reduce((t, s) => t + s.total_cents, 0),
        taxCents: counted.reduce((t, s) => t + s.tax_cents, 0),
        tipCents: counted.reduce((t, s) => t + s.tip_cents, 0),
        refundedCents,
        // Money actually taken in (package sessions are paid from money received earlier).
        netCents: MONEY_IN_METHODS.reduce((t, k) => t + byMethod[k], 0),
        byMethod,
        packagesSoldCents: Number(packagesSold.rows[0]!.t),
        packageSessionsUsedCents: Number(sessionsUsed.rows[0]!.t),
        prepaidOwedCents,
        giftSoldCents: Number(giftSold.rows[0]!.t),
        giftUsedCents: Number(giftUsed.rows[0]!.t),
        giftOutstandingCents,
      },
    };
  });

  // ---- Packages ------------------------------------------------------------------

  /** What the business owes clients in unused package sessions right now (the liability). */
  async function outstandingPackagesCents(businessId: string): Promise<number> {
    const r = await db.query<{ t: string }>(
      `SELECT COALESCE(SUM(cp.price_cents - COALESCE((SELECT SUM(value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)), 0) AS t
         FROM client_packages cp WHERE cp.business_id = $1 AND cp.closed_at IS NULL`,
      [businessId],
    );
    return Number(r.rows[0]!.t);
  }

  async function packagesOf(businessId: string, clientId?: string) {
    const rows = (
      await db.query(
        `SELECT cp.*, c.name_enc AS client_name_enc,
                COALESCE((SELECT SUM(sessions) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)::int AS used,
                COALESCE((SELECT SUM(value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)::int AS used_value,
                COALESCE((SELECT json_agg(json_build_object('date', k.corrected_date, 'sessionsBefore', k.sessions_left_before, 'sessionsAfter', k.sessions_left_after,
                                                            'valueBefore', k.value_left_before, 'valueAfter', k.value_left_after) ORDER BY k.created_at)
                            FROM package_corrections k WHERE k.client_package_id = cp.id), '[]') AS corrections
           FROM client_packages cp JOIN clients c ON c.id = cp.client_id
          WHERE cp.business_id = $1 AND ($2::uuid IS NULL OR cp.client_id = $2)
          ORDER BY cp.closed_at IS NOT NULL, cp.created_at DESC`,
        [businessId, clientId ?? null],
      )
    ).rows;
    return rows.map((p) => ({
      id: p.id,
      clientId: p.client_id,
      clientName: crypto.decrypt(p.client_name_enc),
      name: storedName(crypto, p),
      sessionsTotal: p.sessions_total,
      sessionsLeft: p.sessions_total - p.used,
      priceCents: p.price_cents,
      valueLeftCents: p.closed_at ? 0 : p.price_cents - p.used_value,
      nextSessionCents: p.closed_at ? 0 : nextSessionValue(p.price_cents, p.sessions_total, p.used, p.used_value, p.rate_cents),
      serviceIds: p.service_ids,
      source: p.source,
      createdDate: p.created_date,
      closed: p.closed_at !== null,
      refundedCents: p.refunded_cents,
      corrections: p.corrections as Array<{ date: string; sessionsBefore: number; sessionsAfter: number; valueBefore: number; valueAfter: number }>,
    }));
  }

  const typeBody = z.object({
    name: z.string().trim().min(1, "Enter a name.").max(80),
    sessions: z.number().int().min(1).max(100),
    priceCents: cents,
    serviceIds: z.array(z.uuid()).max(50).default([]),
    active: z.boolean().default(true),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/package-types", async (req) => {
    const m = await member(req, req.params.id, "report");
    const { rows } = await db.query("SELECT id, name, sessions, price_cents, service_ids FROM package_types WHERE business_id = $1 AND active ORDER BY sessions", [m.businessId]);
    return { packageTypes: rows.map((r) => ({ id: r.id, name: r.name, sessions: r.sessions, priceCents: r.price_cents, serviceIds: r.service_ids })) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/package-types", async (req, reply) => {
    const m = await member(req, req.params.id, "manage");
    const b = typeBody.parse(req.body);
    const { rows } = await db.query<{ id: string }>("INSERT INTO package_types (business_id, name, sessions, price_cents, service_ids) VALUES ($1,$2,$3,$4,$5) RETURNING id", [
      m.businessId, b.name, b.sessions, b.priceCents, b.serviceIds,
    ]);
    await recordAudit(db, { action: "package_type.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "package_type", resourceId: rows[0]!.id, ip: req.ip });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  app.put<{ Params: { id: string; typeId: string } }>("/api/businesses/:id/package-types/:typeId", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const b = typeBody.parse(req.body);
    // Packages already sold keep the terms they were sold with.
    const r = await db.query("UPDATE package_types SET name = $3, sessions = $4, price_cents = $5, service_ids = $6, active = $7 WHERE id = $2 AND business_id = $1", [
      m.businessId, z.uuid().parse(req.params.typeId), b.name, b.sessions, b.priceCents, b.serviceIds, b.active,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: b.active ? "package_type.update" : "package_type.retire", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "package_type", resourceId: req.params.typeId, ip: req.ip });
    return { ok: true };
  });

  /**
   * Corrects a client's open package: its name, the sessions left, the services it
   * covers and, for a package entered as bought before No SAS Business, the value left.
   * A package sold here keeps the value the client paid (refunds change money).
   * Sessions already used are never changed; the correction is recorded.
   */
  app.put<{ Params: { id: string; packageId: string } }>("/api/businesses/:id/client-packages/:packageId", async (req) => {
    const m = await member(req, req.params.id, "manage");
    const id = z.uuid().parse(req.params.packageId);
    const b = z
      .object({
        name: z.string().trim().min(1, "Enter a name.").max(80),
        sessionsLeft: z.number().int().min(1, "To close a package, refund its unused sessions.").max(1000),
        valueLeftCents: cents,
        serviceIds: z.array(z.uuid()).max(50),
      })
      .parse(req.body);
    const serviceIds = [...new Set(b.serviceIds)];
    if (serviceIds.length) {
      const ok = await db.query("SELECT count(*)::int AS n FROM services WHERE business_id = $1 AND id = ANY($2)", [m.businessId, serviceIds]);
      if (ok.rows[0]!.n !== serviceIds.length) throw new HttpError(400, "invalid_input", "Choose services of this business.");
    }
    const client = await db.connect();
    let change: Record<string, number | boolean>;
    try {
      await client.query("BEGIN");
      const p = (
        await client.query(
          `SELECT cp.*, COALESCE((SELECT SUM(sessions) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)::int AS used,
                  COALESCE((SELECT SUM(value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)::int AS used_value
             FROM client_packages cp WHERE cp.id = $1 AND cp.business_id = $2 FOR UPDATE`,
          [id, m.businessId],
        )
      ).rows[0];
      if (!p) throw new HttpError(404, "not_found");
      if (p.closed_at) throw new HttpError(409, "closed", "This package is closed and can't be changed.");
      const sessionsBefore = p.sessions_total - p.used;
      const valueBefore = p.price_cents - p.used_value;
      if (p.source === "sale" && b.valueLeftCents !== valueBefore) {
        throw new HttpError(400, "invalid_input", `This package was bought here, so its value stays ${formatCents(valueBefore)}, what the client paid. To give money back, refund unused sessions.`);
      }
      if (p.used + b.sessionsLeft > 1000) throw new HttpError(400, "invalid_input", "That is too many sessions.");
      const amountsChanged = b.sessionsLeft !== sessionsBefore || b.valueLeftCents !== valueBefore;
      const nameChanged = b.name !== storedName(crypto, p);
      const servicesChanged = [...serviceIds].sort().join() !== [...p.service_ids].sort().join();
      if (!amountsChanged && !nameChanged && !servicesChanged) throw new HttpError(400, "unchanged", "Nothing was changed.");
      await client.query(
        `UPDATE client_packages SET name_enc = $2, sessions_total = $3, price_cents = $4, service_ids = $5,
                rate_cents = CASE WHEN $6 THEN $7::int ELSE rate_cents END WHERE id = $1`,
        [id, crypto.encrypt(b.name), p.used + b.sessionsLeft, p.used_value + b.valueLeftCents, serviceIds, amountsChanged, Math.floor(b.valueLeftCents / b.sessionsLeft)],
      );
      await client.query(
        `INSERT INTO package_corrections (client_package_id, sessions_left_before, sessions_left_after, value_left_before, value_left_after, name_changed, services_changed, corrected_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, sessionsBefore, b.sessionsLeft, valueBefore, b.valueLeftCents, nameChanged, servicesChanged, await businessToday(m.businessId), m.userId],
      );
      await syncPackage(client, crypto, m.businessId, id, m.userId);
      await client.query("COMMIT");
      change = { sessionsLeftBefore: sessionsBefore, sessionsLeftAfter: b.sessionsLeft, valueLeftBefore: valueBefore, valueLeftAfter: b.valueLeftCents, nameChanged, servicesChanged };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "package.correct", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client_package", resourceId: id, ip: req.ip, metadata: change });
    return { ok: true };
  });

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/packages", async (req) => {
    const m = await member(req, req.params.id, "report");
    if (!can(m.role, "phi:read")) throw new HttpError(403, "forbidden");
    const clientId = z.uuid().parse(req.params.clientId);
    await requireClient(db, m, clientId);
    const packages = await packagesOf(m.businessId, clientId);
    await recordAudit(db, { action: "package.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: clientId, ip: req.ip, metadata: { count: packages.length } });
    return { packages };
  });

  /** Adds a package a client bought before No SAS Business (sessions left and what they are worth). */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/packages", async (req, reply) => {
    const m = await member(req, req.params.id, "manage");
    const clientId = z.uuid().parse(req.params.clientId);
    const b = z
      .object({ name: z.string().trim().min(1).max(80), sessionsLeft: z.number().int().min(1).max(1000), valueLeftCents: cents, packageTypeId: z.uuid().optional() })
      .parse(req.body);
    await requireClient(db, m, clientId);
    const serviceIds = b.packageTypeId
      ? ((await db.query("SELECT service_ids FROM package_types WHERE id = $1 AND business_id = $2", [b.packageTypeId, m.businessId])).rows[0]?.service_ids ?? [])
      : [];
    const day = await businessToday(m.businessId);
    const rows = await inTransaction(db, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO client_packages (business_id, client_id, package_type_id, name_enc, sessions_total, price_cents, service_ids, source, created_by, created_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'opening',$8,$9) RETURNING id`,
        [m.businessId, clientId, b.packageTypeId ?? null, crypto.encrypt(b.name), b.sessionsLeft, b.valueLeftCents, serviceIds, m.userId, day],
      );
      await syncPackage(c, crypto, m.businessId, r.rows[0]!.id, m.userId);
      return r.rows;
    });
    await recordAudit(db, { action: "package.opening_balance", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client_package", resourceId: rows[0]!.id, ip: req.ip, metadata: { valueCents: b.valueLeftCents } });
    return reply.status(201).send({ id: rows[0]!.id });
  });

  /**
   * Closes a package by paying back unused sessions. Any value not paid back
   * (for example a cancellation fee) becomes earned revenue.
   */
  app.post<{ Params: { id: string; packageId: string } }>("/api/businesses/:id/client-packages/:packageId/refund", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = z.object({ method: z.enum(MONEY_METHODS), amountCents: cents }).parse(req.body);
    const id = z.uuid().parse(req.params.packageId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const p = (
        await client.query(
          `SELECT cp.id, cp.price_cents, cp.closed_at, COALESCE((SELECT SUM(value_cents) FROM package_redemptions r WHERE r.client_package_id = cp.id), 0)::int AS used_value
             FROM client_packages cp WHERE cp.id = $1 AND cp.business_id = $2 FOR UPDATE`,
          [id, m.businessId],
        )
      ).rows[0];
      if (!p) throw new HttpError(404, "not_found");
      if (p.closed_at) throw new HttpError(409, "closed", "This package is already closed.");
      const left = p.price_cents - p.used_value;
      if (b.amountCents > left) throw new HttpError(400, "invalid_input", `At most ${formatCents(left)} is left on this package.`);
      const today = await businessToday(m.businessId);
      await client.query("INSERT INTO package_refunds (client_package_id, method, amount_cents, refund_date, created_by) VALUES ($1,$2,$3,$4,$5)", [id, b.method, b.amountCents, today, m.userId]);
      await client.query("UPDATE client_packages SET closed_at = now(), closed_date = $2, refunded_cents = $3, kept_cents = $4 WHERE id = $1", [id, today, b.amountCents, left - b.amountCents]);
      await syncPackage(client, crypto, m.businessId, id, m.userId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "package.refund", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client_package", resourceId: id, ip: req.ip, metadata: { amountCents: b.amountCents, method: b.method } });
    return reply.status(201).send({ ok: true });
  });

  /** Every open package and the total owed: the liability report. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/packages/outstanding", async (req) => {
    const m = await member(req, req.params.id, "report");
    const all = (await packagesOf(m.businessId)).filter((p) => !p.closed);
    const names = can(m.role, "phi:read");
    const visible = names ? await visibleClientIds(db, m.businessId, m.userId) : new Set<string>();
    await recordAudit(db, { action: "package.report", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
    return {
      totalCents: all.reduce((t, p) => t + p.valueLeftCents, 0),
      sessionsLeft: all.reduce((t, p) => t + p.sessionsLeft, 0),
      packages: all.map((p) => (visible.has(p.clientId) ? p : { ...p, clientId: "", clientName: names ? HIDDEN_CLIENT : "Client" })),
    };
  });
}
