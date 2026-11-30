import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  PAYMENT_METHODS,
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
  type PaymentMethod,
  type Recurrence,
  type SaleLine,
} from "@sas/core";
import QRCode from "qrcode";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const cents = z.number().int().min(0).max(100_000_000);
const method = z.enum(PAYMENT_METHODS);

export async function registerPos(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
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
    const b = (await db.query("SELECT tax_rate_bps, venmo_username, cashtag FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return { taxRateBps: b.tax_rate_bps, venmoUsername: b.venmo_username ?? "", cashtag: b.cashtag ?? "" };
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
      })
      .parse(req.body);
    await db.query("UPDATE businesses SET tax_rate_bps = $2, venmo_username = $3, cashtag = $4 WHERE id = $1", [
      m.businessId, b.taxRateBps, b.venmoUsername || null, b.cashtag || null,
    ]);
    await recordAudit(db, { action: "pos.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip });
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
    return { url, svg: await QRCode.toString(url, { type: "svg", margin: 1 }) };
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
      })
      .parse(req.body);
    const r = await db.query(
      "UPDATE services SET name = $3, duration_minutes = $4, price_cents = $5, taxable = $6, active = $7 WHERE id = $2 AND business_id = $1",
      [m.businessId, z.uuid().parse(req.params.serviceId), b.name, b.durationMinutes, b.priceCents, b.taxable, b.active],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "service.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", resourceId: req.params.serviceId, ip: req.ip });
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
          kind: z.enum(["service", "product", "custom"]),
          name: z.string().trim().min(1).max(120),
          unitCents: cents,
          quantity: z.number().int(),
          taxable: z.boolean(),
          discountCents: cents.optional(),
          serviceId: z.uuid().nullable().optional(),
          productId: z.uuid().nullable().optional(),
        }),
      )
      .max(100),
    orderDiscountCents: cents.optional(),
    tipCents: cents.optional(),
    payments: z
      .array(z.object({ method, amountCents: cents, tenderedCents: cents.optional(), reference: z.string().trim().max(60).optional() }))
      .max(10),
    /** Check out a visit that already has a sale (for example a second purchase). */
    allowAnother: z.boolean().optional(),
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/sales", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = saleBody.parse(req.body);
    const taxRateBps = (await db.query<{ tax_rate_bps: number }>("SELECT tax_rate_bps FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.tax_rate_bps;
    const input = { lines: b.lines as SaleLine[], orderDiscountCents: b.orderDiscountCents ?? 0, tipCents: b.tipCents ?? 0, taxRateBps };
    const problem = validateSale(input);
    if (problem) throw new HttpError(400, "invalid_input", problem);
    const totals = computeTotals(input);
    const pay = checkPayments(totals.totalCents, b.payments.map((p) => ({ ...p, method: p.method as PaymentMethod })));
    if (pay.problem) throw new HttpError(400, "payment_mismatch", pay.problem);

    // Anything linked must belong to this business; a visit must really be on that date.
    if (b.clientId && !(await db.query("SELECT 1 FROM clients WHERE id = $1 AND business_id = $2", [b.clientId, m.businessId])).rowCount) {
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
      clientId = clientId ?? a.client_id;
    }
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
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${m.businessId}`]);
      if (b.appointmentId && !b.allowAnother) {
        const existing = await client.query("SELECT receipt_number FROM sales WHERE appointment_id = $1 AND visit_date = $2", [b.appointmentId, b.visitDate]);
        if (existing.rowCount) {
          throw new HttpError(409, "already_checked_out", `This visit was already checked out (receipt #${existing.rows[0].receipt_number}).`);
        }
      }
      receiptNumber = (await client.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [m.businessId])).rows[0]!.n;
      saleId = (
        await client.query<{ id: string }>(
          `INSERT INTO sales (business_id, receipt_number, client_id, appointment_id, visit_date, sale_date, subtotal_cents, discount_cents,
             order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [m.businessId, receiptNumber, clientId, b.appointmentId ?? null, b.appointmentId ? b.visitDate : null, saleDate, totals.subtotalCents, totals.discountCents,
            input.orderDiscountCents, taxRateBps, totals.taxCents, totals.tipCents, totals.totalCents, pay.changeCents, m.userId],
        )
      ).rows[0]!.id;
      for (const [i, l] of b.lines.entries()) {
        await client.query(
          `INSERT INTO sale_lines (sale_id, position, kind, name, unit_cents, quantity, taxable, discount_cents, service_id, product_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [saleId, i, l.kind, l.name, l.unitCents, l.quantity, l.taxable, l.discountCents ?? 0, l.serviceId ?? null, l.productId ?? null],
        );
      }
      for (const p of b.payments) {
        await client.query("INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, reference_enc) VALUES ($1,$2,$3,$4,$5)", [
          saleId, p.method, p.amountCents, p.tenderedCents ?? null, p.reference ? crypto.encrypt(p.reference) : null,
        ]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, {
      action: "sale.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: saleId, ip: req.ip,
      metadata: { receipt: receiptNumber, totalCents: totals.totalCents },
    });
    return reply.status(201).send({ id: saleId, receiptNumber, ...totals, changeCents: pay.changeCents });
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
    const lines = (await db.query("SELECT kind, name, unit_cents, quantity, taxable, discount_cents FROM sale_lines WHERE sale_id = $1 ORDER BY position", [s.id])).rows;
    const payments = (await db.query("SELECT method, amount_cents, tendered_cents, reference_enc FROM sale_payments WHERE sale_id = $1", [s.id])).rows;
    const refunds = (await db.query("SELECT method, amount_cents, reason_enc, refund_date FROM sale_refunds WHERE sale_id = $1 ORDER BY created_at", [s.id])).rows;
    const showNames = can(m.role, "phi:read");
    await recordAudit(db, { action: "sale.view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: s.id, ip: req.ip });
    const refundedCents = refunds.reduce((t, r) => t + r.amount_cents, 0);
    return {
      id: s.id,
      receiptNumber: s.receipt_number,
      saleDate: s.sale_date,
      createdAt: s.created_at,
      clientName: s.client_name_enc && showNames ? crypto.decrypt(s.client_name_enc) : null,
      visitDate: s.visit_date,
      subtotalCents: s.subtotal_cents,
      discountCents: s.discount_cents,
      taxRateBps: s.tax_rate_bps,
      taxCents: s.tax_cents,
      tipCents: s.tip_cents,
      totalCents: s.total_cents,
      changeCents: s.change_cents,
      refundedCents,
      lines: lines.map((l) => ({ kind: l.kind, name: l.name, unitCents: l.unit_cents, quantity: l.quantity, taxable: l.taxable, discountCents: l.discount_cents })),
      payments: payments.map((p) => ({ method: p.method, amountCents: p.amount_cents, tenderedCents: p.tendered_cents, reference: p.reference_enc ? crypto.decrypt(p.reference_enc) : "" })),
      refunds: refunds.map((r) => ({ method: r.method, amountCents: r.amount_cents, reason: r.reason_enc ? crypto.decrypt(r.reason_enc) : "", date: r.refund_date })),
    };
  });

  /** Refunds part or all of a sale. Sales themselves are never changed or deleted. */
  app.post<{ Params: { id: string; saleId: string } }>("/api/businesses/:id/sales/:saleId/refund", async (req, reply) => {
    const m = await member(req, req.params.id, "sell");
    const b = z.object({ method, amountCents: cents.refine((c) => c > 0, "Enter an amount."), reason: z.string().trim().max(200).optional() }).parse(req.body);
    const saleId = z.uuid().parse(req.params.saleId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const s = (await client.query("SELECT total_cents FROM sales WHERE id = $1 AND business_id = $2 FOR UPDATE", [saleId, m.businessId])).rows[0];
      if (!s) throw new HttpError(404, "not_found");
      const done = (await client.query<{ t: string }>("SELECT COALESCE(SUM(amount_cents), 0) AS t FROM sale_refunds WHERE sale_id = $1", [saleId])).rows[0]!.t;
      const left = s.total_cents - Number(done);
      if (b.amountCents > left) throw new HttpError(400, "invalid_input", `At most ${(left / 100).toFixed(2)} can still be refunded.`);
      await client.query("INSERT INTO sale_refunds (sale_id, method, amount_cents, reason_enc, refund_date, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [
        saleId, b.method, b.amountCents, b.reason ? crypto.encrypt(b.reason) : null, await businessToday(m.businessId), m.userId,
      ]);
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
        `SELECT s.id, s.receipt_number, s.sale_date, s.total_cents, s.tax_cents, s.tip_cents, s.created_at, c.name_enc AS client_name_enc,
                (SELECT COALESCE(SUM(amount_cents), 0) FROM sale_refunds r WHERE r.sale_id = s.id) AS refunded,
                (SELECT string_agg(DISTINCT p.method, ',') FROM sale_payments p WHERE p.sale_id = s.id) AS methods
           FROM sales s LEFT JOIN clients c ON c.id = s.client_id
          WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3
          ORDER BY s.created_at DESC`,
        [m.businessId, from, to],
      )
    ).rows;
    const byMethod = Object.fromEntries(PAYMENT_METHODS.map((k) => [k, 0])) as Record<PaymentMethod, number>;
    const payments = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT p.method, SUM(p.amount_cents) AS amount FROM sale_payments p JOIN sales s ON s.id = p.sale_id
        WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3 GROUP BY p.method`,
      [m.businessId, from, to],
    );
    for (const p of payments.rows) byMethod[p.method] += Number(p.amount);
    const refunds = await db.query<{ method: PaymentMethod; amount: string }>(
      `SELECT r.method, SUM(r.amount_cents) AS amount FROM sale_refunds r JOIN sales s ON s.id = r.sale_id
        WHERE s.business_id = $1 AND r.refund_date BETWEEN $2 AND $3 GROUP BY r.method`,
      [m.businessId, from, to],
    );
    let refundedCents = 0;
    for (const r of refunds.rows) {
      byMethod[r.method] -= Number(r.amount);
      refundedCents += Number(r.amount);
    }
    const showNames = can(m.role, "phi:read");
    await recordAudit(db, { action: "sale.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", ip: req.ip, metadata: { from, to } });
    return {
      sales: sales.map((s) => ({
        id: s.id,
        receiptNumber: s.receipt_number,
        saleDate: s.sale_date,
        createdAt: s.created_at,
        totalCents: s.total_cents,
        refundedCents: Number(s.refunded),
        methods: (s.methods ?? "").split(",").filter(Boolean),
        clientName: s.client_name_enc && showNames ? crypto.decrypt(s.client_name_enc) : null,
      })),
      summary: {
        count: sales.length,
        totalCents: sales.reduce((t, s) => t + s.total_cents, 0),
        taxCents: sales.reduce((t, s) => t + s.tax_cents, 0),
        tipCents: sales.reduce((t, s) => t + s.tip_cents, 0),
        refundedCents,
        netCents: sales.reduce((t, s) => t + s.total_cents, 0) - refundedCents,
        byMethod,
      },
    };
  });
}
