import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { EXPENSE_CATEGORY_IDS, billAgingReport, billState, can, form1099Threshold, normalizeTin, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { addBillPayment, postDueBillRepeats, removeBillPayment } from "../bills.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { assertOpen, syncBill } from "../ledger.js";
import { detectReceipt } from "./accounting-extras.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const cents = z.number().int().min(1, "Enter the amount.").max(1e10);
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };

const vendorBody = z.object({
  name: z.string().trim().min(1, "Enter the vendor's name.").max(120),
  email: z.string().trim().max(200).default(""),
  phone: z.string().trim().max(40).default(""),
  address: z.string().trim().max(300).default(""),
  is1099: z.boolean().default(false),
  /** A new tax ID; leave out (or null) to keep the one saved; "" removes it. */
  tin: z.string().trim().max(20).nullable().optional(),
});

const billBody = z.object({
  vendorId: z.uuid({ message: "Choose a vendor." }),
  date: day,
  dueDate: day,
  number: z.string().trim().max(60).default(""),
  memo: z.string().trim().max(500).default(""),
  lines: z
    .array(z.object({ category: z.enum(EXPENSE_CATEGORY_IDS as [string, ...string[]], { message: "Choose a category." }), cents }))
    .min(1, "Add at least one line.")
    .max(20),
  repeat: z.enum(["weekly", "monthly", "yearly"]).nullable().default(null),
});

/**
 * Bills and vendors (Replace QuickBooks, part 4): vendors with 1099 details, bills with lines, part payments,
 * files, repeating bills, the unpaid-bills-by-age report and 1099 totals. Same permissions as the books.
 */
export function registerBills(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const member = async (req: Parameters<typeof requireMembership>[1], id: string, need: "finance:read" | "finance:write") => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, need)) throw new HttpError(403, "forbidden");
    return m;
  };
  const tx = async <T>(run: (c: PoolClient) => Promise<T>): Promise<T> => {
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
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  const enc = (v: string) => (v ? crypto.encrypt(v) : null);
  const today = async (businessId: string) => utcToZoned(Date.now(), (await db.query("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0].timezone).date;
  const ownVendor = async (c: { query: Db["query"] }, businessId: string, vendorId: string) => {
    if (!(await c.query("SELECT 1 FROM vendors WHERE id = $1 AND business_id = $2 AND archived_at IS NULL", [vendorId, businessId])).rowCount) throw new HttpError(400, "Choose a vendor from your list.");
  };

  // ---- Vendors ---------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/vendors", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const vendors = (await db.query("SELECT id, name_enc, email_enc, phone_enc, address_enc, is_1099, tin_last4, archived_at FROM vendors WHERE business_id = $1", [m.businessId])).rows
      .map((v) => ({ id: v.id, name: dec(v.name_enc), email: dec(v.email_enc), phone: dec(v.phone_enc), address: dec(v.address_enc), is1099: v.is_1099, tinLast4: v.tin_last4, archived: !!v.archived_at }))
      .sort((a, b) => a.name.localeCompare(b.name));
    await recordAudit(db, { action: "vendor.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: vendors.length } });
    return { vendors };
  });

  const tinFields = (tin: string | null | undefined) => {
    if (tin === undefined || tin === null) return null;
    if (tin === "") return { enc: null, last4: null };
    const t = normalizeTin(tin);
    if (!t) throw new HttpError(400, "Enter the tax ID as 9 digits, like 12-3456789 or 123-45-6789.");
    return { enc: crypto.encrypt(t), last4: t.slice(-4) };
  };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/vendors", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = vendorBody.parse(req.body);
    const t = tinFields(b.tin);
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO vendors (business_id, name_enc, email_enc, phone_enc, address_enc, is_1099, tin_enc, tin_last4, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
        [m.businessId, crypto.encrypt(b.name), enc(b.email), enc(b.phone), enc(b.address), b.is1099, t?.enc ?? null, t?.last4 ?? null, m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "vendor.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "vendor", resourceId: id, ip: req.ip, metadata: { is1099: b.is1099, tin: !!t?.enc } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; vendorId: string } }>("/api/businesses/:id/vendors/:vendorId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const vendorId = uuidParam(req.params.vendorId);
    const b = vendorBody.parse(req.body);
    const t = tinFields(b.tin);
    const r = await db.query(
      `UPDATE vendors SET name_enc = $3, email_enc = $4, phone_enc = $5, address_enc = $6, is_1099 = $7, updated_at = now(),
              tin_enc = CASE WHEN $8::boolean THEN $9 ELSE tin_enc END, tin_last4 = CASE WHEN $8::boolean THEN $10 ELSE tin_last4 END
        WHERE id = $2 AND business_id = $1`,
      [m.businessId, vendorId, crypto.encrypt(b.name), enc(b.email), enc(b.phone), enc(b.address), b.is1099, !!t, t?.enc ?? null, t?.last4 ?? null],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "vendor.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "vendor", resourceId: vendorId, ip: req.ip, metadata: { is1099: b.is1099, tinChanged: !!t } });
    return { ok: true };
  });

  /** Archive (hidden from choices, kept for past bills) or bring back. */
  app.post<{ Params: { id: string; vendorId: string } }>("/api/businesses/:id/vendors/:vendorId/archive", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const vendorId = uuidParam(req.params.vendorId);
    const { archived } = z.object({ archived: z.boolean() }).parse(req.body);
    const r = await db.query("UPDATE vendors SET archived_at = CASE WHEN $3 THEN now() ELSE NULL END, updated_at = now() WHERE id = $2 AND business_id = $1", [m.businessId, vendorId, archived]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: archived ? "vendor.archive" : "vendor.unarchive", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "vendor", resourceId: vendorId, ip: req.ip });
    return { ok: true };
  });

  /** The full tax ID, for filing a 1099: the owner only, each look audited. */
  app.get<{ Params: { id: string; vendorId: string } }>("/api/businesses/:id/vendors/:vendorId/tin", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    if (m.role !== "owner") throw new HttpError(403, "Only the owner can see full tax IDs.");
    const vendorId = uuidParam(req.params.vendorId);
    const v = (await db.query("SELECT tin_enc FROM vendors WHERE id = $1 AND business_id = $2", [vendorId, m.businessId])).rows[0];
    if (!v) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "vendor.tin_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "vendor", resourceId: vendorId, ip: req.ip });
    const t = v.tin_enc ? crypto.decrypt(v.tin_enc) : null;
    return { tin: t ? `${t.slice(0, 3)}-${t.slice(3, 5)}-${t.slice(5)}` : null, ein: t ? `${t.slice(0, 2)}-${t.slice(2)}` : null };
  });

  /** Paid to each 1099 vendor in a year, by bill payments and expenses not paid by card (cards are reported by the card company). */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/vendors/1099", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).parse(req.query);
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const rows = (
      await db.query(
        `SELECT v.id, v.name_enc, v.tin_last4,
                COALESCE((SELECT SUM(p.amount_cents) FROM bill_payments p JOIN bills b ON b.id = p.bill_id JOIN ledger_accounts a ON a.id = p.account_id
                           WHERE b.vendor_id = v.id AND b.deleted_at IS NULL AND p.deleted_at IS NULL AND p.pay_date BETWEEN $2 AND $3 AND a.type <> 'liability'), 0)::bigint AS bills,
                COALESCE((SELECT SUM(p.amount_cents) FROM bill_payments p JOIN bills b ON b.id = p.bill_id JOIN ledger_accounts a ON a.id = p.account_id
                           WHERE b.vendor_id = v.id AND b.deleted_at IS NULL AND p.deleted_at IS NULL AND p.pay_date BETWEEN $2 AND $3 AND a.type = 'liability'), 0)::bigint AS by_card,
                COALESCE((SELECT SUM(e.amount_cents) FROM expenses e LEFT JOIN ledger_accounts a ON a.id = e.ledger_account_id
                           WHERE e.vendor_id = v.id AND e.deleted_at IS NULL AND e.expense_date BETWEEN $2 AND $3 AND e.method <> 'card' AND (a.type IS NULL OR a.type <> 'liability')), 0)::bigint AS expenses,
                COALESCE((SELECT SUM(e.amount_cents) FROM expenses e LEFT JOIN ledger_accounts a ON a.id = e.ledger_account_id
                           WHERE e.vendor_id = v.id AND e.deleted_at IS NULL AND e.expense_date BETWEEN $2 AND $3 AND (e.method = 'card' OR a.type = 'liability')), 0)::bigint AS expenses_card
           FROM vendors v WHERE v.business_id = $1 AND v.is_1099`,
        [m.businessId, from, to],
      )
    ).rows;
    const threshold = form1099Threshold(year);
    const vendors = rows
      .map((r) => {
        const total = Number(r.bills) + Number(r.expenses);
        return { id: r.id, name: dec(r.name_enc), tinLast4: r.tin_last4, totalCents: total, byCardCents: Number(r.by_card) + Number(r.expenses_card), needs1099: total >= threshold, missingTin: !r.tin_last4 };
      })
      .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name));
    await recordAudit(db, { action: "vendor.1099_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { year, vendors: vendors.length } });
    return { year, thresholdCents: threshold, vendors };
  });

  // ---- Bills -----------------------------------------------------------------------------------

  async function loadBills(businessId: string, where: string, params: unknown[]) {
    const rows = (
      await db.query(
        `SELECT b.id, b.vendor_id, v.name_enc, b.bill_date, b.due_date, b.number_enc, b.memo_enc, b.total_cents, b.repeat_id,
                COALESCE((SELECT SUM(p.amount_cents) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL), 0)::bigint AS paid
           FROM bills b JOIN vendors v ON v.id = b.vendor_id
          WHERE b.business_id = $1 AND b.deleted_at IS NULL AND ${where}
          ORDER BY b.due_date, b.created_at LIMIT 1000`,
        [businessId, ...params],
      )
    ).rows;
    const ids = rows.map((r) => r.id);
    const lines = new Map<string, Array<{ category: string; cents: number }>>();
    const pays = new Map<string, Array<{ id: string; date: string; cents: number; account: string; onBankLine: boolean }>>();
    const files = new Map<string, Array<{ id: string; mime: string }>>();
    if (ids.length) {
      for (const l of (await db.query("SELECT bill_id, category, amount_cents FROM bill_lines WHERE bill_id = ANY($1) ORDER BY position", [ids])).rows)
        lines.set(l.bill_id, [...(lines.get(l.bill_id) ?? []), { category: l.category, cents: Number(l.amount_cents) }]);
      for (const p of (
        await db.query(
          `SELECT p.id, p.bill_id, p.pay_date, p.amount_cents, a.code, a.name, EXISTS (SELECT 1 FROM bank_lines bl WHERE bl.bill_payment_id = p.id) AS on_line
             FROM bill_payments p JOIN ledger_accounts a ON a.id = p.account_id WHERE p.bill_id = ANY($1) AND p.deleted_at IS NULL ORDER BY p.pay_date, p.created_at`,
          [ids],
        )
      ).rows)
        pays.set(p.bill_id, [...(pays.get(p.bill_id) ?? []), { id: p.id, date: p.pay_date, cents: Number(p.amount_cents), account: `${p.code} ${p.name}`, onBankLine: p.on_line }]);
      for (const f of (await db.query("SELECT id, bill_id, mime FROM bill_files WHERE bill_id = ANY($1) AND deleted_at IS NULL ORDER BY created_at", [ids])).rows)
        files.set(f.bill_id, [...(files.get(f.bill_id) ?? []), { id: f.id, mime: f.mime }]);
    }
    const t = await today(businessId);
    return rows.map((r) => {
      const balance = Number(r.total_cents) - Number(r.paid);
      return {
        id: r.id,
        vendorId: r.vendor_id,
        vendor: dec(r.name_enc),
        date: r.bill_date,
        dueDate: r.due_date,
        number: dec(r.number_enc),
        memo: dec(r.memo_enc),
        totalCents: Number(r.total_cents),
        paidCents: Number(r.paid),
        balanceCents: balance,
        state: billState({ dueDate: r.due_date, balanceCents: balance }, t),
        repeating: !!r.repeat_id,
        lines: lines.get(r.id) ?? [],
        payments: pays.get(r.id) ?? [],
        files: files.get(r.id) ?? [],
      };
    });
  }

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/bills", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ show: z.enum(["unpaid", "all"]).default("unpaid"), from: day.optional(), to: day.optional() }).parse(req.query);
    await postDueBillRepeats(db, crypto, m.businessId).catch(() => 0);
    const bills =
      q.show === "unpaid"
        ? await loadBills(m.businessId, "b.total_cents > (SELECT COALESCE(SUM(p.amount_cents), 0) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL)", [])
        : await loadBills(m.businessId, "($2::text IS NULL OR b.bill_date >= $2) AND ($3::text IS NULL OR b.bill_date <= $3)", [q.from ?? null, q.to ?? null]);
    const unpaid = q.show === "unpaid" ? bills : bills.filter((b) => b.balanceCents > 0);
    const total = (s: string) => unpaid.filter((b) => b.state === s).reduce((t, b) => t + b.balanceCents, 0);
    await recordAudit(db, { action: "bill.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: bills.length } });
    return { bills, unpaidCents: unpaid.reduce((t, b) => t + b.balanceCents, 0), overdueCents: total("overdue"), dueSoonCents: total("due_soon") };
  });

  /** For the home card: how many bills are due soon or late (no names). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/bills/summary", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    await postDueBillRepeats(db, crypto, m.businessId).catch(() => 0);
    const t = await today(m.businessId);
    const rows = (
      await db.query(
        `SELECT b.due_date, b.total_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL) AS left_cents
           FROM bills b WHERE b.business_id = $1 AND b.deleted_at IS NULL`,
        [m.businessId],
      )
    ).rows.map((r) => ({ state: billState({ dueDate: r.due_date, balanceCents: Number(r.left_cents) }, t), cents: Number(r.left_cents) }));
    const of = (s: string) => ({ count: rows.filter((r) => r.state === s).length, cents: rows.filter((r) => r.state === s).reduce((a, r) => a + r.cents, 0) });
    return { overdue: of("overdue"), dueSoon: of("due_soon") };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/bills", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = billBody.parse(req.body);
    if (b.dueDate < b.date) throw new HttpError(400, "The due date can't be before the bill date.");
    const total = b.lines.reduce((t, l) => t + l.cents, 0);
    const id = await tx(async (c) => {
      await ownVendor(c, m.businessId, b.vendorId);
      await assertOpen(c, m.businessId, b.date);
      let repeatId: string | null = null;
      if (b.repeat) {
        const dueDays = Math.round((Date.parse(b.dueDate) - Date.parse(b.date)) / 86400000);
        repeatId = (
          await c.query<{ id: string }>(
            "INSERT INTO bill_repeats (business_id, vendor_id, frequency, start_date, posted_through, due_days, lines, memo_enc, created_by) VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8) RETURNING id",
            [m.businessId, b.vendorId, b.repeat, b.date, Math.min(dueDays, 365), JSON.stringify(b.lines), enc(b.memo), m.userId],
          )
        ).rows[0]!.id;
      }
      const id = (
        await c.query<{ id: string }>(
          "INSERT INTO bills (business_id, vendor_id, bill_date, due_date, number_enc, memo_enc, total_cents, repeat_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
          [m.businessId, b.vendorId, b.date, b.dueDate, enc(b.number), enc(b.memo), total, repeatId, m.userId],
        )
      ).rows[0]!.id;
      for (const [i, l] of b.lines.entries()) await c.query("INSERT INTO bill_lines (bill_id, position, category, amount_cents) VALUES ($1, $2, $3, $4)", [id, i, l.category, l.cents]);
      await syncBill(c, crypto, m.businessId, id, m.userId);
      return id;
    });
    await recordAudit(db, { action: "bill.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill", resourceId: id, ip: req.ip, metadata: { totalCents: total, lines: b.lines.length, repeat: b.repeat } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; billId: string } }>("/api/businesses/:id/bills/:billId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const billId = uuidParam(req.params.billId);
    const b = billBody.omit({ repeat: true }).parse(req.body);
    if (b.dueDate < b.date) throw new HttpError(400, "The due date can't be before the bill date.");
    const total = b.lines.reduce((t, l) => t + l.cents, 0);
    await tx(async (c) => {
      const was = (await c.query("SELECT bill_date FROM bills WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL FOR UPDATE", [billId, m.businessId])).rows[0];
      if (!was) throw new HttpError(404, "not_found");
      await ownVendor(c, m.businessId, b.vendorId);
      await assertOpen(c, m.businessId, was.bill_date, b.date);
      const paid = Number((await c.query("SELECT COALESCE(SUM(amount_cents), 0)::bigint AS s FROM bill_payments WHERE bill_id = $1 AND deleted_at IS NULL", [billId])).rows[0].s);
      if (total < paid) throw new HttpError(400, "The bill can't be less than what's already been paid on it.");
      await c.query("UPDATE bills SET vendor_id = $2, bill_date = $3, due_date = $4, number_enc = $5, memo_enc = $6, total_cents = $7, reminded_soon_at = NULL, reminded_late_at = NULL, updated_at = now() WHERE id = $1", [
        billId, b.vendorId, b.date, b.dueDate, enc(b.number), enc(b.memo), total,
      ]);
      await c.query("DELETE FROM bill_lines WHERE bill_id = $1", [billId]);
      for (const [i, l] of b.lines.entries()) await c.query("INSERT INTO bill_lines (bill_id, position, category, amount_cents) VALUES ($1, $2, $3, $4)", [billId, i, l.category, l.cents]);
      await syncBill(c, crypto, m.businessId, billId, m.userId);
    });
    await recordAudit(db, { action: "bill.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill", resourceId: billId, ip: req.ip, metadata: { totalCents: total } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; billId: string } }>("/api/businesses/:id/bills/:billId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const billId = uuidParam(req.params.billId);
    await tx(async (c) => {
      const was = (await c.query("SELECT bill_date FROM bills WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [billId, m.businessId])).rows[0];
      if (!was) throw new HttpError(404, "not_found");
      if ((await c.query("SELECT 1 FROM bill_payments WHERE bill_id = $1 AND deleted_at IS NULL", [billId])).rowCount) throw new HttpError(409, "Remove the payments on this bill first.");
      await assertOpen(c, m.businessId, was.bill_date);
      await c.query("UPDATE bills SET deleted_at = now() WHERE id = $1", [billId]);
      await syncBill(c, crypto, m.businessId, billId, m.userId);
    });
    await recordAudit(db, { action: "bill.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill", resourceId: billId, ip: req.ip });
    return { ok: true };
  });

  app.post<{ Params: { id: string; billId: string } }>("/api/businesses/:id/bills/:billId/payments", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const billId = uuidParam(req.params.billId);
    const b = z.object({ date: day, amountCents: cents, accountId: z.uuid({ message: "Choose the account it was paid from." }) }).parse(req.body);
    const id = await tx((c) => addBillPayment(c, crypto, m.businessId, billId, { date: b.date, cents: b.amountCents, accountId: b.accountId }, m.userId));
    await recordAudit(db, { action: "bill.payment_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill", resourceId: billId, ip: req.ip, metadata: { paymentId: id, amountCents: b.amountCents } });
    return reply.status(201).send({ id });
  });

  app.delete<{ Params: { id: string; billId: string; paymentId: string } }>("/api/businesses/:id/bills/:billId/payments/:paymentId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const paymentId = uuidParam(req.params.paymentId);
    if ((await db.query("SELECT 1 FROM bank_lines WHERE bill_payment_id = $1", [paymentId])).rowCount) throw new HttpError(409, "This payment came from a bank line. Undo it on the Bank screen.");
    await tx((c) => removeBillPayment(c, crypto, m.businessId, paymentId, m.userId));
    await recordAudit(db, { action: "bill.payment_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill_payment", resourceId: paymentId, ip: req.ip });
    return { ok: true };
  });

  // ---- Bill files ------------------------------------------------------------------------------

  const ownBill = async (businessId: string, billId: string) => {
    if (!(await db.query("SELECT 1 FROM bills WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [billId, businessId])).rowCount) throw new HttpError(404, "not_found");
  };

  app.post<{ Params: { id: string; billId: string } }>("/api/businesses/:id/bills/:billId/files", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const billId = uuidParam(req.params.billId);
    await ownBill(m.businessId, billId);
    const { dataBase64 } = z.object({ dataBase64: z.string().min(16).max(11_500_000) }).parse(req.body);
    const bytes = Buffer.from(dataBase64, "base64");
    if (bytes.length > MAX_FILE_BYTES) throw new HttpError(400, "invalid_file", "The file is too big. Use a photo or PDF under 8 MB.");
    const mime = detectReceipt(bytes);
    if (!mime) throw new HttpError(400, "invalid_file", "Use a photo (JPG, PNG, WebP or HEIC) or a PDF.");
    if (Number((await db.query("SELECT count(*) AS n FROM bill_files WHERE bill_id = $1 AND deleted_at IS NULL", [billId])).rows[0].n) >= 10) throw new HttpError(400, "too_many", "A bill can have up to 10 files.");
    const id = (
      await db.query<{ id: string }>("INSERT INTO bill_files (business_id, bill_id, mime, size_bytes, file_enc, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [
        m.businessId, billId, mime, bytes.length, crypto.sealFile(bytes), m.userId,
      ])
    ).rows[0]!.id;
    await recordAudit(db, { action: "bill.file_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill_file", resourceId: id, ip: req.ip, metadata: { bytes: bytes.length } });
    return reply.status(201).send({ id, mime });
  });

  app.get<{ Params: { id: string; billId: string; fileId: string } }>("/api/businesses/:id/bills/:billId/files/:fileId", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:read");
    const f = (await db.query("SELECT id, mime, file_enc FROM bill_files WHERE id = $1 AND bill_id = $2 AND business_id = $3 AND deleted_at IS NULL", [uuidParam(req.params.fileId), uuidParam(req.params.billId), m.businessId])).rows[0];
    if (!f) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "bill.file_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill_file", resourceId: f.id, ip: req.ip });
    return reply.header("Content-Type", f.mime).header("Content-Disposition", `inline; filename="bill.${EXTENSION[f.mime]}"`).header("X-Content-Type-Options", "nosniff").send(crypto.openFile(f.file_enc));
  });

  app.delete<{ Params: { id: string; billId: string; fileId: string } }>("/api/businesses/:id/bills/:billId/files/:fileId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const fileId = uuidParam(req.params.fileId);
    const r = await db.query("UPDATE bill_files SET deleted_at = now() WHERE id = $1 AND bill_id = $2 AND business_id = $3 AND deleted_at IS NULL", [fileId, uuidParam(req.params.billId), m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "bill.file_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill_file", resourceId: fileId, ip: req.ip });
    return { ok: true };
  });

  // ---- Repeating bills and the aging report ----------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/bill-repeats", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const repeats = (
      await db.query("SELECT r.id, r.frequency, r.start_date, r.due_days, r.lines, v.name_enc FROM bill_repeats r JOIN vendors v ON v.id = r.vendor_id WHERE r.business_id = $1 AND r.stopped_at IS NULL ORDER BY r.created_at", [m.businessId])
    ).rows.map((r) => ({ id: r.id, frequency: r.frequency, startDate: r.start_date, dueDays: r.due_days, vendor: dec(r.name_enc), totalCents: (r.lines as Array<{ cents: number }>).reduce((t, l) => t + l.cents, 0) }));
    return { repeats };
  });

  app.post<{ Params: { id: string; repeatId: string } }>("/api/businesses/:id/bill-repeats/:repeatId/stop", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const repeatId = uuidParam(req.params.repeatId);
    const r = await db.query("UPDATE bill_repeats SET stopped_at = now() WHERE id = $1 AND business_id = $2 AND stopped_at IS NULL", [repeatId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "bill.repeat_stop", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "bill_repeat", resourceId: repeatId, ip: req.ip });
    return { ok: true };
  });

  /** Unpaid bills by how late they are, per vendor, as of a date (payments after that date don't count). */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/bills/aging", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ asOf: day }).parse(req.query);
    const rows = (
      await db.query(
        `SELECT b.vendor_id, v.name_enc, b.due_date,
                b.total_cents - COALESCE((SELECT SUM(p.amount_cents) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL AND p.pay_date <= $2), 0) AS left_cents
           FROM bills b JOIN vendors v ON v.id = b.vendor_id WHERE b.business_id = $1 AND b.deleted_at IS NULL AND b.bill_date <= $2`,
        [m.businessId, q.asOf],
      )
    ).rows.map((r) => ({ vendorId: r.vendor_id, vendor: dec(r.name_enc), dueDate: r.due_date, balanceCents: Number(r.left_cents) }));
    await recordAudit(db, { action: "bill.aging_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { asOf: q.asOf } });
    return { asOf: q.asOf, ...billAgingReport(rows, q.asOf) };
  });
}
