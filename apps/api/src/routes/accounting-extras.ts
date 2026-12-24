import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  EXPENSE_CATEGORY_IDS,
  EXPENSE_METHODS,
  can,
  describeExpenseRepeat,
  expenseRepeatDates,
  mileageCents,
  utcToZoned,
  type ExpenseFrequency,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { syncExpense } from "../ledger.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};

/**
 * Adds the expenses a business's repeating expenses fall on, up to `today`. Safe to
 * call often and from several places at once: each date is added once (unique index),
 * and `posted_through` means old dates are not looked at again.
 */
export async function postDueRepeats(db: Db, businessId: string, today: string): Promise<number> {
  const repeats = (
    await db.query<{ id: string; frequency: ExpenseFrequency; start_date: string; end_date: string | null; posted_through: string | null; category: string; amount_cents: number; method: string; vendor_enc: string | null; note_enc: string | null }>(
      `SELECT id, frequency, start_date, end_date, posted_through, category, amount_cents, method, vendor_enc, note_enc FROM expense_repeats
        WHERE business_id = $1 AND start_date <= $2 AND (posted_through IS NULL OR posted_through < $2) AND (end_date IS NULL OR posted_through IS NULL OR posted_through < end_date)`,
      [businessId, today],
    )
  ).rows;
  let added = 0;
  for (const r of repeats) {
    const from = r.posted_through ? new Date(Date.parse(`${r.posted_through}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : r.start_date;
    for (const d of expenseRepeatDates({ frequency: r.frequency, startDate: r.start_date, endDate: r.end_date }, from, today)) {
      const ins = await db.query<{ id: string }>(
        `INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, vendor_enc, note_enc, repeat_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (repeat_id, expense_date) WHERE repeat_id IS NOT NULL DO NOTHING RETURNING id`,
        [businessId, d, r.category, r.amount_cents, r.method, r.vendor_enc, r.note_enc, r.id],
      );
      if (ins.rows[0]) {
        added++;
        await syncExpense(db, null, businessId, ins.rows[0].id).catch(() => undefined);
        await recordAudit(db, { action: "expense.create", outcome: "success", businessId, resourceType: "expense", resourceId: ins.rows[0].id, metadata: { amountCents: r.amount_cents, category: r.category, repeat: true } });
      }
    }
    await db.query("UPDATE expense_repeats SET posted_through = $2 WHERE id = $1 AND (posted_through IS NULL OR posted_through < $2)", [r.id, today]);
  }
  return added;
}

/** What a file is, from its first bytes (never from its name or the browser's word). */
export function detectReceipt(b: Buffer): "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "application/pdf" | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b.subarray(4, 8).toString("latin1") === "ftyp" && ["heic", "heix", "mif1", "msf1", "hevc", "heif"].includes(b.subarray(8, 12).toString("latin1"))) return "image/heic";
  return null;
}

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };

/** Repeating expenses, receipt photos and the mileage log. Same permissions as expenses. */
export async function registerAccountingExtras(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const member = async (req: FastifyRequest, businessId: string, need: "read" | "write") => {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden");
    return m;
  };
  const today = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };
  const dec = (v: string | null) => (v ? crypto.decrypt(v) : "");
  const enc = (v: string) => (v ? crypto.encrypt(v) : null);

  // ---- Repeating expenses -------------------------------------------------------------
  const repeatBody = z.object({
    frequency: z.enum(["weekly", "monthly", "yearly"], { message: "Choose how often." }),
    startDate: date,
    category: z.enum(EXPENSE_CATEGORY_IDS as [string, ...string[]], { message: "Choose a category." }),
    amountCents: z.number().int().min(1, "Enter the amount.").max(100_000_000),
    method: z.enum(EXPENSE_METHODS, { message: "Choose how it was paid." }),
    vendor: z.string().trim().max(120).default(""),
    note: z.string().trim().max(500).default(""),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/expense-repeats", async (req) => {
    const m = await member(req, req.params.id, "read");
    const t = await today(m.businessId);
    await postDueRepeats(db, m.businessId, t);
    const rows = (await db.query("SELECT * FROM expense_repeats WHERE business_id = $1 ORDER BY created_at", [m.businessId])).rows;
    return {
      repeats: rows.map((r) => {
        const rule = { frequency: r.frequency as ExpenseFrequency, startDate: r.start_date, endDate: r.end_date };
        // The next date it falls on after today (looking up to two years ahead).
        const tomorrow = new Date(Date.parse(`${t}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
        const next = expenseRepeatDates(rule, tomorrow, `${Number(t.slice(0, 4)) + 2}${t.slice(4)}`)[0] ?? null;
        return {
          id: r.id,
          frequency: r.frequency,
          startDate: r.start_date,
          endDate: r.end_date,
          stopped: r.end_date !== null && r.end_date <= t,
          summary: describeExpenseRepeat(rule),
          nextDate: next,
          category: r.category,
          amountCents: r.amount_cents,
          method: r.method,
          vendor: dec(r.vendor_enc),
          note: dec(r.note_enc),
        };
      }),
    };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/expense-repeats", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const b = repeatBody.parse(req.body);
    const t = await today(m.businessId);
    if (b.startDate < `${Number(t.slice(0, 4)) - 2}${t.slice(4)}`) throw new HttpError(400, "invalid_input", "Start within the last two years. Add older expenses one by one.");
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO expense_repeats (business_id, frequency, start_date, category, amount_cents, method, vendor_enc, note_enc, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [m.businessId, b.frequency, b.startDate, b.category, b.amountCents, b.method, enc(b.vendor), enc(b.note), m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "expense_repeat.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_repeat", resourceId: id, ip: req.ip, metadata: { frequency: b.frequency, amountCents: b.amountCents, category: b.category } });
    await postDueRepeats(db, m.businessId, t);
    // Counted from what's there: another request may have added some of these first, and other repeating expenses may have been due.
    const added = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM expenses WHERE repeat_id = $1", [id])).rows[0]!.n;
    return reply.status(201).send({ id, added, summary: describeExpenseRepeat({ frequency: b.frequency, startDate: b.startDate }) });
  });

  /** Changes the amount or details from now on (for example a rent increase). Expenses already added stay as they were. */
  app.put<{ Params: { id: string; repeatId: string } }>("/api/businesses/:id/expense-repeats/:repeatId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.repeatId);
    const b = repeatBody.pick({ category: true, amountCents: true, method: true, vendor: true, note: true }).parse(req.body);
    const r = await db.query(
      "UPDATE expense_repeats SET category = $3, amount_cents = $4, method = $5, vendor_enc = $6, note_enc = $7, updated_at = now() WHERE id = $2 AND business_id = $1",
      [m.businessId, id, b.category, b.amountCents, b.method, enc(b.vendor), enc(b.note)],
    );
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "expense_repeat.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_repeat", resourceId: id, ip: req.ip, metadata: { amountCents: b.amountCents, category: b.category } });
    return { ok: true };
  });

  /** Stops a repeating expense: nothing is added after today. Expenses already added stay. */
  app.post<{ Params: { id: string; repeatId: string } }>("/api/businesses/:id/expense-repeats/:repeatId/stop", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.repeatId);
    const t = await today(m.businessId);
    await postDueRepeats(db, m.businessId, t);
    const r = await db.query("UPDATE expense_repeats SET end_date = $3, updated_at = now() WHERE id = $2 AND business_id = $1 AND (end_date IS NULL OR end_date > $3)", [m.businessId, id, t]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "expense_repeat.stop", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_repeat", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Receipt photos -------------------------------------------------------------------
  const ownExpense = async (businessId: string, expenseId: string) => {
    if (!(await db.query("SELECT 1 FROM expenses WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [expenseId, businessId])).rowCount) throw new HttpError(404, "not_found");
  };

  app.post<{ Params: { id: string; expenseId: string } }>("/api/businesses/:id/expenses/:expenseId/receipts", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const expenseId = uuidParam(req.params.expenseId);
    await ownExpense(m.businessId, expenseId);
    const { dataBase64 } = z.object({ dataBase64: z.string().min(16).max(11_500_000) }).parse(req.body);
    const bytes = Buffer.from(dataBase64, "base64");
    if (bytes.length > MAX_RECEIPT_BYTES) throw new HttpError(400, "invalid_file", "The file is too big. Use a photo or PDF under 8 MB.");
    const mime = detectReceipt(bytes);
    if (!mime) throw new HttpError(400, "invalid_file", "Use a photo (JPG, PNG, WebP or HEIC) or a PDF.");
    const count = Number((await db.query("SELECT count(*) AS n FROM expense_receipts WHERE expense_id = $1 AND deleted_at IS NULL", [expenseId])).rows[0].n);
    if (count >= 10) throw new HttpError(400, "too_many", "An expense can have up to 10 receipts.");
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO expense_receipts (business_id, expense_id, mime, size_bytes, file_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [m.businessId, expenseId, mime, bytes.length, crypto.sealFile(bytes), m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "expense.receipt_add", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_receipt", resourceId: id, ip: req.ip, metadata: { bytes: bytes.length } });
    return reply.status(201).send({ id, mime });
  });

  app.get<{ Params: { id: string; expenseId: string; receiptId: string } }>("/api/businesses/:id/expenses/:expenseId/receipts/:receiptId", async (req, reply) => {
    const m = await member(req, req.params.id, "read");
    const r = (
      await db.query("SELECT id, mime, file_enc FROM expense_receipts WHERE id = $1 AND expense_id = $2 AND business_id = $3 AND deleted_at IS NULL", [
        uuidParam(req.params.receiptId), uuidParam(req.params.expenseId), m.businessId,
      ])
    ).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "expense.receipt_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_receipt", resourceId: r.id, ip: req.ip });
    return reply
      .header("Content-Type", r.mime)
      .header("Content-Disposition", `inline; filename="receipt.${EXTENSION[r.mime]}"`)
      .header("X-Content-Type-Options", "nosniff")
      .send(crypto.openFile(r.file_enc));
  });

  app.delete<{ Params: { id: string; expenseId: string; receiptId: string } }>("/api/businesses/:id/expenses/:expenseId/receipts/:receiptId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.receiptId);
    const r = await db.query("UPDATE expense_receipts SET deleted_at = now() WHERE id = $1 AND expense_id = $2 AND business_id = $3 AND deleted_at IS NULL", [
      id, uuidParam(req.params.expenseId), m.businessId,
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "expense.receipt_remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense_receipt", resourceId: id, ip: req.ip });
    return { ok: true };
  });

  // ---- Mileage log ---------------------------------------------------------------------
  const tripBody = z.object({
    date,
    milesTenths: z.number().int().min(1, "Enter the miles.").max(99999, "Enter fewer than 10,000 miles."),
    purpose: z.string().trim().min(2, "Say where you went and why.").max(300),
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/mileage/settings", async (req) => {
    const m = await member(req, req.params.id, "read");
    return { rateTenthCents: (await db.query("SELECT mileage_rate_tenth_cents AS r FROM businesses WHERE id = $1", [m.businessId])).rows[0].r as number };
  });

  app.put<{ Params: { id: string } }>("/api/businesses/:id/mileage/settings", async (req) => {
    const m = await member(req, req.params.id, "write");
    const { rateTenthCents } = z.object({ rateTenthCents: z.number().int().min(1).max(5000, "Enter a rate in cents per mile, like 70.") }).parse(req.body);
    await db.query("UPDATE businesses SET mileage_rate_tenth_cents = $2 WHERE id = $1", [m.businessId, rateTenthCents]);
    await recordAudit(db, { action: "mileage.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { rateTenthCents } });
    return { ok: true };
  });

  app.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>("/api/businesses/:id/mileage", async (req) => {
    const m = await member(req, req.params.id, "read");
    const from = date.parse(req.query.from);
    const to = date.parse(req.query.to);
    const trips = await loadTrips(db, crypto, m.businessId, from, to);
    await recordAudit(db, { action: "mileage.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "mileage_trip", ip: req.ip, metadata: { from, to, count: trips.length } });
    return { trips, milesTenths: trips.reduce((s, t) => s + t.milesTenths, 0), deductionCents: trips.reduce((s, t) => s + t.deductionCents, 0) };
  });

  app.post<{ Params: { id: string } }>("/api/businesses/:id/mileage", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const b = tripBody.parse(req.body);
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO mileage_trips (business_id, trip_date, miles_tenths, rate_tenth_cents, purpose_enc, created_by)
         SELECT $1, $2, $3, mileage_rate_tenth_cents, $4, $5 FROM businesses WHERE id = $1 RETURNING id`,
        [m.businessId, b.date, b.milesTenths, crypto.encrypt(b.purpose), m.userId],
      )
    ).rows[0]!.id;
    await recordAudit(db, { action: "mileage.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "mileage_trip", resourceId: id, ip: req.ip, metadata: { milesTenths: b.milesTenths } });
    return reply.status(201).send({ id });
  });

  app.put<{ Params: { id: string; tripId: string } }>("/api/businesses/:id/mileage/:tripId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.tripId);
    const b = tripBody.parse(req.body);
    const r = await db.query("UPDATE mileage_trips SET trip_date = $3, miles_tenths = $4, purpose_enc = $5, updated_at = now() WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL", [
      m.businessId, id, b.date, b.milesTenths, crypto.encrypt(b.purpose),
    ]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "mileage.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "mileage_trip", resourceId: id, ip: req.ip, metadata: { milesTenths: b.milesTenths } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; tripId: string } }>("/api/businesses/:id/mileage/:tripId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const id = uuidParam(req.params.tripId);
    // Kept (marked removed) so the log can always be traced.
    const r = await db.query("UPDATE mileage_trips SET deleted_at = now() WHERE id = $2 AND business_id = $1 AND deleted_at IS NULL", [m.businessId, id]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "mileage.remove", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "mileage_trip", resourceId: id, ip: req.ip });
    return { ok: true };
  });
}

export interface Trip {
  id: string;
  date: string;
  milesTenths: number;
  rateTenthCents: number;
  deductionCents: number;
  purpose: string;
}

export async function loadTrips(db: Db, crypto: FieldCrypto, businessId: string, from: string, to: string): Promise<Trip[]> {
  const rows = (
    await db.query(
      "SELECT id, trip_date, miles_tenths, rate_tenth_cents, purpose_enc FROM mileage_trips WHERE business_id = $1 AND deleted_at IS NULL AND trip_date BETWEEN $2 AND $3 ORDER BY trip_date DESC, created_at DESC",
      [businessId, from, to],
    )
  ).rows;
  return rows.map((r) => ({
    id: r.id,
    date: r.trip_date,
    milesTenths: r.miles_tenths,
    rateTenthCents: r.rate_tenth_cents,
    deductionCents: mileageCents(r.miles_tenths, r.rate_tenth_cents),
    purpose: crypto.decrypt(r.purpose_enc),
  }));
}
