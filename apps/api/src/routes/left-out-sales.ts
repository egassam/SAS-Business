import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { assertOpen, syncSale } from "../ledger.js";

type Q = Pick<Db, "query">;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const period = z.object({ from: day, to: day }).refine((p) => p.from <= p.to, "The last day is before the first day.");

/** Why a sale stays in the books, or null when it's an individual sale that can be left out. Packages, gift certificates and credit are never touched. */
const KEEP_SQL = `CASE
  WHEN EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.kind = 'package') OR EXISTS (SELECT 1 FROM client_packages x WHERE x.sale_id = s.id)
    OR EXISTS (SELECT 1 FROM package_redemptions x WHERE x.sale_id = s.id) OR EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.method = 'package')
    OR EXISTS (SELECT 1 FROM class_packs x WHERE x.sale_id = s.id OR x.kept_sale_id = s.id) OR EXISTS (SELECT 1 FROM class_bookings x WHERE x.use_sale_id = s.id) THEN 'package'
  WHEN EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.kind = 'gift') OR EXISTS (SELECT 1 FROM gift_certificates x WHERE x.sale_id = s.id)
    OR EXISTS (SELECT 1 FROM gift_redemptions x WHERE x.sale_id = s.id) OR EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.method = 'gift')
    OR EXISTS (SELECT 1 FROM online_gift_orders x WHERE x.sale_id = s.id) THEN 'gift'
  WHEN EXISTS (SELECT 1 FROM client_credit_entries x WHERE x.sale_id = s.id) OR EXISTS (SELECT 1 FROM client_rewards x WHERE x.sale_id = s.id)
    OR EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.method = 'credit') OR EXISTS (SELECT 1 FROM sale_refunds r WHERE r.sale_id = s.id AND r.method = 'credit') THEN 'credit'
  WHEN EXISTS (SELECT 1 FROM booking_deposits x WHERE x.sale_id = s.id) THEN 'deposit'
  WHEN EXISTS (SELECT 1 FROM later_charges x WHERE x.sale_id = s.id) THEN 'later'
  WHEN EXISTS (SELECT 1 FROM bank_lines bl JOIN journal_entries e ON e.id = bl.entry_id WHERE bl.reconciliation_id IS NOT NULL AND bl.business_id = s.business_id
    AND ((e.source = 'sale' AND e.source_id = s.id::text) OR (e.source = 'sale_refund' AND e.source_id LIKE s.id::text || ':%'))) THEN 'reconciled'
END`;

interface Row { id: string; receipt_number: number; sale_date: string; total_cents: number; refunded: string; methods: string | null; keep: string | null; left_out: boolean }

async function salesIn(q: Q, businessId: string, from: string, to: string): Promise<Row[]> {
  return (
    await q.query<Row>(
      `SELECT s.id, s.receipt_number, s.sale_date, s.total_cents, s.left_out_at IS NOT NULL AS left_out, ${KEEP_SQL} AS keep,
              (SELECT COALESCE(SUM(amount_cents), 0) FROM sale_refunds r WHERE r.sale_id = s.id) AS refunded,
              (SELECT string_agg(DISTINCT p.method, ',') FROM sale_payments p WHERE p.sale_id = s.id) AS methods
         FROM sales s WHERE s.business_id = $1 AND s.sale_date BETWEEN $2 AND $3 ORDER BY s.sale_date, s.receipt_number`,
      [businessId, from, to],
    )
  ).rows;
}

/** A sale left out of the books: money given back on it here would be in the books alone, so it's put back first. */
export async function assertCounted(q: Q, saleId: string): Promise<void> {
  if ((await q.query("SELECT 1 FROM sales WHERE id = $1 AND left_out_at IS NOT NULL", [saleId])).rowCount)
    throw new HttpError(409, "left_out", "This sale is left out of the books here because it's in your other books. Put it back under Books, Sales in your other books, then try again.");
}

/** Sales already in the business's other books (QuickBooks): list a period, leave its individual sales out, put them back. */
export function registerLeftOutSales(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const member = async (req: Parameters<typeof requireMembership>[1], id: string) => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, "finance:write")) throw new HttpError(403, "forbidden");
    return m;
  };

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/left-out-sales", async (req) => {
    const m = await member(req, req.params.id);
    const p = period.parse(req.query);
    const rows = await salesIn(db, m.businessId, p.from, p.to);
    await recordAudit(db, { action: "sale.left_out_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { ...p, sales: rows.length } });
    return {
      sales: rows.map((r) => ({
        id: r.id, receiptNumber: r.receipt_number, date: r.sale_date, totalCents: r.total_cents, refundedCents: Number(r.refunded),
        methods: (r.methods ?? "").split(",").filter(Boolean), keep: r.keep, leftOut: r.left_out,
      })),
    };
  });

  /** `ids` are the sales the person saw on the list: only those change, and only if they still can. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/left-out-sales", async (req) => {
    const m = await member(req, req.params.id);
    const b = z.object({ leaveOut: z.boolean(), ids: z.array(z.uuid()).min(1, "No sales to change.").max(5000) }).parse(req.body);
    const ids = [...new Set(b.ids)];
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const rows = (
        await c.query(
          `SELECT s.id, s.sale_date, s.left_out_at IS NOT NULL AS left_out, ${KEEP_SQL} AS keep,
                  ARRAY(SELECT r.refund_date FROM sale_refunds r WHERE r.sale_id = s.id) AS refund_dates
             FROM sales s WHERE s.business_id = $1 AND s.id = ANY($2) ORDER BY s.id FOR UPDATE OF s`,
          [m.businessId, ids],
        )
      ).rows;
      if (rows.length !== ids.length || rows.some((r) => r.left_out === b.leaveOut || (b.leaveOut && r.keep))) {
        throw new HttpError(409, "changed", "Some of these sales changed since you opened the list. Nothing was changed. Show the sales again and check them.");
      }
      await assertOpen(c, m.businessId, ...rows.flatMap((r) => [r.sale_date, ...r.refund_dates]));
      await c.query("UPDATE sales SET left_out_at = CASE WHEN $2 THEN now() END, left_out_by = CASE WHEN $2 THEN $3::uuid END WHERE id = ANY($1)", [ids, b.leaveOut, m.userId]);
      for (const id of ids) await syncSale(c, crypto, m.businessId, id, m.userId);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
    for (const id of ids) await recordAudit(db, { action: b.leaveOut ? "sale.leave_out" : "sale.put_back", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "sale", resourceId: id, ip: req.ip });
    return { changed: ids.length };
  });
}
