import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { CREDIT_MONEY_METHODS, can, canImport, formatCents, utcToZoned } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient, visibleSql } from "../client-access.js";
import { lockCredit } from "../credit.js";
import type { FieldCrypto } from "../crypto.js";
import { syncCredit } from "../ledger.js";
import type { Db } from "../db.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");

/**
 * Account credit. Seeing a client's credit: anyone who checks out or sees the books
 * (and may see the client). Taking money ahead: anyone who checks out. Corrections,
 * paying credit back and importing balances: the owner and bookkeepers (finance:write)
 * or the owner (business:manage).
 */
export async function registerClientCredit(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  const today = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };

  app.get<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/credit", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!can(m.role, "sales:write") && !can(m.role, "finance:read")) throw new HttpError(403, "forbidden");
    await requireClient(db, m, req.params.clientId);
    const rows = (
      await db.query(
        `SELECT e.*, s.receipt_number, i.id AS invoice_id, i.number AS invoice_number
           FROM client_credit_entries e
           LEFT JOIN sales s ON s.id = e.sale_id
           LEFT JOIN invoice_payments p ON p.id = e.invoice_payment_id
           LEFT JOIN invoices i ON i.id = p.invoice_id
          WHERE e.client_id = $1 AND e.business_id = $2 ORDER BY e.created_at DESC`,
        [req.params.clientId, m.businessId],
      )
    ).rows;
    await recordAudit(db, { action: "client.credit_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip });
    return {
      balanceCents: rows.reduce((t, r) => t + r.amount_cents, 0),
      canTakeMoney: can(m.role, "sales:write"),
      canCorrect: can(m.role, "finance:write") || can(m.role, "business:manage"),
      entries: rows.map((r) => ({
        id: r.id,
        date: r.entry_date,
        kind: r.kind,
        amountCents: r.amount_cents,
        method: r.method,
        note: r.note_enc ? crypto.decrypt(r.note_enc) : "",
        saleId: r.sale_id,
        receiptNumber: r.receipt_number,
        invoiceId: r.invoice_id,
        invoiceNumber: r.invoice_number,
      })),
    };
  });

  /** Adds an entry: the client paid ahead, a correction, or credit paid back to them. */
  app.post<{ Params: { id: string; clientId: string } }>("/api/businesses/:id/clients/:clientId/credit", async (req, reply) => {
    const m = await requireMembership(db, req, req.params.id, null);
    await requireClient(db, m, req.params.clientId);
    const b = z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("received"), amountCents: z.number().int().min(1, "Enter the amount.").max(10_000_000), method: z.enum(CREDIT_MONEY_METHODS), note: z.string().trim().max(200).default("") }),
        z.object({ kind: z.literal("paid_back"), amountCents: z.number().int().min(1, "Enter the amount.").max(10_000_000), method: z.enum(CREDIT_MONEY_METHODS), note: z.string().trim().max(200).default("") }),
        z.object({ kind: z.literal("adjusted"), amountCents: z.number().int().min(-10_000_000).max(10_000_000).refine((v) => v !== 0, "Enter the amount."), note: z.string().trim().min(1, "Say why, for the record.").max(200) }),
      ])
      .parse(req.body);
    const canCorrect = can(m.role, "finance:write") || can(m.role, "business:manage");
    if (b.kind === "received" ? !can(m.role, "sales:write") : !canCorrect) throw new HttpError(403, "forbidden", "Only the owner and bookkeepers can correct credit or pay it back.");
    const d = await today(m.businessId);
    const q = await db.connect();
    let id: string;
    try {
      await q.query("BEGIN");
      const balance = await lockCredit(q, req.params.clientId);
      const amount = b.kind === "paid_back" ? -b.amountCents : b.amountCents;
      if (balance + amount < 0) throw new HttpError(400, "not_enough_credit", `That's more than the ${formatCents(balance)} on account.`);
      id = (
        await q.query<{ id: string }>(
          "INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method, note_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
          [m.businessId, req.params.clientId, d, b.kind, amount, "method" in b ? b.method : null, b.note ? crypto.encrypt(b.note) : null, m.userId],
        )
      ).rows[0]!.id;
      await syncCredit(q, m.businessId, id, m.userId);
      await q.query("COMMIT");
    } catch (err) {
      await q.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      q.release();
    }
    await recordAudit(db, { action: `client.credit_${b.kind}`, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", resourceId: req.params.clientId, ip: req.ip, metadata: { entryId: id, amountCents: b.amountCents } });
    return reply.status(201).send({ id });
  });

  /**
   * Balances brought over from another program (QuickBooks), for clients already in the
   * app. A client who already has a brought-over balance is skipped, so importing the
   * same file twice does not double anyone's credit.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/credits/import", async (req) => {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!canImport(m.role, "balances") && !can(m.role, "finance:write")) throw new HttpError(403, "forbidden", "Only the owner, admins and bookkeepers can import balances.");
    const b = z
      .object({
        asOf: date,
        entries: z.array(z.object({ clientId: z.uuid(), amountCents: z.number().int().min(1).max(10_000_000) })).min(1, "Nothing to import.").max(5000),
      })
      .parse(req.body);
    if (new Set(b.entries.map((e) => e.clientId)).size !== b.entries.length) throw new HttpError(400, "invalid_input", "Each client can be in the import once.");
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
      for (const e of b.entries) {
        await lockCredit(q, e.clientId);
        if ((await q.query("SELECT 1 FROM client_credit_entries WHERE client_id = $1 AND kind = 'opening'", [e.clientId])).rowCount) {
          skipped.push(e.clientId);
          continue;
        }
        const opened = await q.query<{ id: string }>("INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, note_enc, created_by) VALUES ($1,$2,$3,'opening',$4,$5,$6) RETURNING id", [
          m.businessId, e.clientId, b.asOf, e.amountCents, crypto.encrypt("Brought over from QuickBooks"), m.userId,
        ]);
        await syncCredit(q, m.businessId, opened.rows[0]!.id, m.userId);
        imported++;
        totalCents += e.amountCents;
      }
      await q.query("COMMIT");
    } catch (err) {
      await q.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      q.release();
    }
    await recordAudit(db, { action: "client.credit_import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client", ip: req.ip, metadata: { imported, skipped: skipped.length, totalCents } });
    return { imported, skipped, totalCents };
  });
}
