import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, canImport, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import { syncInvoice } from "../ledger.js";
import type { Db } from "../db.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");

/** The description on a balance brought over from QuickBooks. */
export const OPENING_LINE = "Balance carried over from QuickBooks";

/**
 * What each client has on account and what they owe: account credit, unpaid invoices
 * (sent, not void, less payments), unpaid no-show or late-cancel fees and cards to charge later. For anyone
 * who checks out or sees the books, and only for clients they may see. Amounts and
 * client ids only.
 */
export async function registerBalances(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  app.get<{ Params: { id: string }; Querystring: { clientId?: string } }>("/api/businesses/:id/client-balances", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!can(m.role, "sales:write") && !can(m.role, "finance:read")) throw new HttpError(403, "forbidden");
    const one = req.query.clientId;
    if (one !== undefined && !z.uuid().safeParse(one).success) throw new HttpError(404, "not_found");
    const rows = (
      await db.query<{ id: string; credit: number; invoices: number; open_invoices: number; fees: number; open_fees: number; later: number; open_later: number }>(
        `SELECT c.id,
                COALESCE((SELECT SUM(e.amount_cents) FROM client_credit_entries e WHERE e.client_id = c.id), 0)::int AS credit,
                COALESCE((SELECT SUM(GREATEST(0, i.total_cents - COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0)))
                            FROM invoices i WHERE i.client_id = c.id AND i.state = 'sent'), 0)::int AS invoices,
                (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id AND i.state = 'sent'
                   AND i.total_cents > COALESCE((SELECT SUM(p.amount_cents) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.removed_at IS NULL), 0))::int AS open_invoices,
                COALESCE((SELECT SUM(o.fee_cents) FROM visit_outcomes o WHERE o.client_id = c.id AND o.fee_status = 'owed'), 0)::int AS fees,
                (SELECT COUNT(*) FROM visit_outcomes o WHERE o.client_id = c.id AND o.fee_status = 'owed')::int AS open_fees,
                COALESCE((SELECT SUM(l.amount_cents) FROM later_charges l WHERE l.client_id = c.id AND l.status = 'open'), 0)::int AS later,
                (SELECT COUNT(*) FROM later_charges l WHERE l.client_id = c.id AND l.status = 'open')::int AS open_later
           FROM clients c
          WHERE c.business_id = $1 AND ${visibleSql("c", 2)} ${one ? "AND c.id = $3" : ""}`,
        one ? [m.businessId, m.userId, one] : [m.businessId, m.userId],
      )
    ).rows;
    if (one && !rows.length) throw new HttpError(404, "not_found");
    const balances = rows
      .map((r) => ({
        clientId: r.id,
        creditCents: r.credit,
        invoicesOwedCents: r.invoices,
        openInvoices: r.open_invoices,
        feesOwedCents: r.fees,
        openFees: r.open_fees,
        /** Cards to charge later (owner, 2026-12-20). */
        laterOwedCents: r.later,
        openLater: r.open_later,
        owedCents: r.invoices + r.fees + r.later,
      }))
      .filter((b) => one || b.creditCents !== 0 || b.owedCents !== 0);
    await recordAudit(db, {
      action: "client.balances_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: one ?? undefined, ip: req.ip,
      metadata: one ? undefined : { count: balances.length },
    });
    return { balances };
  });

  /**
   * Brings over what clients owe in QuickBooks: one invoice each, marked as sent and
   * as a carried-over balance (not income here). A client who already has an open
   * carried-over balance is skipped, so importing the same file twice doesn't double it.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/balances/import-owed", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!canImport(m.role, "balances") && !can(m.role, "finance:write")) throw new HttpError(403, "forbidden", "Only the owner, admins and bookkeepers can import balances.");
    const b = z
      .object({
        asOf: date,
        entries: z.array(z.object({ clientId: z.uuid(), amountCents: z.number().int().min(1).max(10_000_000) })).min(1, "Nothing to import.").max(5000),
      })
      .parse(req.body);
    if (new Set(b.entries.map((e) => e.clientId)).size !== b.entries.length) throw new HttpError(400, "invalid_input", "Each client can be in the import once.");
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0]!.timezone;
    if (b.asOf > utcToZoned(Date.now(), tz).date) throw new HttpError(400, "invalid_input", "The balance date can't be in the future.");
    const visible = new Set(
      (await db.query<{ id: string }>(`SELECT c.id FROM clients c WHERE c.business_id = $1 AND c.id = ANY($2) AND ${visibleSql("c", 3)}`, [m.businessId, b.entries.map((e) => e.clientId), m.userId])).rows.map(
        (r) => r.id,
      ),
    );
    if (visible.size !== b.entries.length) throw new HttpError(400, "invalid_input", "One of the clients was not found. Import the clients first.");
    const q = await db.connect();
    const skipped: string[] = [];
    let imported = 0;
    let totalCents = 0;
    try {
      await q.query("BEGIN");
      // Numbers go up by one with no gaps, as when an invoice is sent; the business row is locked.
      const used = (await q.query<{ n: number | null }>("SELECT MAX(number) AS n FROM invoices WHERE business_id = $1", [m.businessId])).rows[0]!.n ?? 0;
      let n = Math.max((await q.query<{ n: number }>("SELECT invoice_next_number AS n FROM businesses WHERE id = $1 FOR UPDATE", [m.businessId])).rows[0]!.n, used + 1);
      for (const e of b.entries) {
        if ((await q.query("SELECT 1 FROM invoices WHERE client_id = $1 AND opening AND state <> 'void'", [e.clientId])).rowCount) {
          skipped.push(e.clientId);
          continue;
        }
        const id = (
          await q.query<{ id: string }>(
            `INSERT INTO invoices (business_id, client_id, state, number, invoice_date, terms_days, due_date, subtotal_cents, taxable_cents, tax_cents, total_cents, sent_at, opening, created_by)
             VALUES ($1,$2,'sent',$3,$4,0,$4,$5,0,0,$5,now(),true,$6) RETURNING id`,
            [m.businessId, e.clientId, n, b.asOf, e.amountCents, m.userId],
          )
        ).rows[0]!.id;
        await q.query("INSERT INTO invoice_lines (invoice_id, position, description_enc, quantity_hundredths, unit_cents, amount_cents, taxable) VALUES ($1,0,$2,100,$3,$3,false)", [
          id, crypto.encrypt(OPENING_LINE), e.amountCents,
        ]);
        await syncInvoice(q, crypto, m.businessId, id, m.userId);
        n++;
        imported++;
        totalCents += e.amountCents;
      }
      await q.query("UPDATE businesses SET invoice_next_number = $2 WHERE id = $1", [m.businessId, n]);
      await q.query("COMMIT");
    } catch (err) {
      await q.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      q.release();
    }
    await recordAudit(db, { action: "client.owed_import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip, metadata: { imported, skipped: skipped.length, totalCents } });
    return { imported, skipped, totalCents };
  });
}
