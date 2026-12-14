import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ENTITY_TYPES, can, type JournalEntry } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { ensureChart, ledgerSettings, saveEntry, trialBalance } from "../ledger.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");

/** The books (Replace QuickBooks, part 1): chart of accounts, manual entries, trial balance. No screens yet. */
export function registerLedger(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const member = async (req: Parameters<typeof requireMembership>[1], id: string, need: "finance:read" | "finance:write" | "business:manage") => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, need)) throw new HttpError(403, "forbidden");
    return m;
  };

  app.get<{ Params: { id: string } }>("/api/businesses/:id/ledger/accounts", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    await ensureChart(db, m.businessId);
    const accounts = (await db.query("SELECT id, code, name, type, contra, key, hidden FROM ledger_accounts WHERE business_id = $1 ORDER BY code", [m.businessId])).rows;
    return { settings: await ledgerSettings(db, m.businessId), accounts };
  });

  /** Business type and closing the books: owner only. */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/ledger/settings", async (req) => {
    const m = await member(req, req.params.id, "business:manage");
    if (m.role !== "owner") throw new HttpError(403, "Only the owner can change this.");
    const b = z.object({ entityType: z.enum(ENTITY_TYPES), booksStart: day.nullable(), closedThrough: day.nullable() }).parse(req.body);
    await ensureChart(db, m.businessId);
    const used = Number((await db.query("SELECT count(*) FROM journal_entries WHERE business_id = $1", [m.businessId])).rows[0].count);
    const before = await ledgerSettings(db, m.businessId);
    if (used > 0 && b.entityType !== before.entityType) throw new HttpError(409, "The business type can't change once the books have entries.");
    await db.query("UPDATE ledger_settings SET entity_type = $2, books_start = $3, closed_through = $4, updated_at = now() WHERE business_id = $1", [m.businessId, b.entityType, b.booksStart, b.closedThrough]);
    if (b.entityType !== before.entityType) {
      // Swap the default equity accounts for the new type (no entries yet, so nothing uses them).
      await db.query("DELETE FROM ledger_accounts WHERE business_id = $1 AND type = 'equity' AND key IS NOT NULL", [m.businessId]);
      await ensureChart(db, m.businessId);
    }
    await recordAudit(db, { action: "ledger.settings_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { entityType: b.entityType, closedThrough: b.closedThrough } });
    return { ok: true };
  });

  /** A manual journal entry (owner, bookkeeper). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ledger/entries", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({
        date: day,
        memo: z.string().trim().max(500).default(""),
        lines: z.array(z.object({ accountId: z.uuid(), debitCents: z.number().int().min(0).max(1e12), creditCents: z.number().int().min(0).max(1e12) })).min(2).max(100),
      })
      .parse(req.body);
    if (b.lines.some((l) => (l.debitCents > 0) === (l.creditCents > 0))) throw new HttpError(400, "Each line needs either a debit or a credit.");
    await ensureChart(db, m.businessId);
    const e: JournalEntry = { date: b.date, basis: "both", lines: b.lines.map((l) => ({ account: l.accountId, debit: l.debitCents, credit: l.creditCents })) };
    const client = await db.connect();
    let id: string | null;
    try {
      await client.query("BEGIN");
      id = await saveEntry(client, crypto, m.businessId, e, { source: "manual", memo: b.memo || undefined, userId: m.userId });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "ledger.entry_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { entryId: id, lines: b.lines.length } });
    return { id };
  });

  app.get<{ Params: { id: string }; Querystring: { through?: string; basis?: string } }>("/api/businesses/:id/ledger/trial-balance", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ through: day, basis: z.enum(["cash", "accrual"]).default("cash") }).parse(req.query);
    const rows = await trialBalance(db, m.businessId, q.through, q.basis);
    return { rows, debitCents: rows.reduce((a, r) => a + r.debitCents, 0), creditCents: rows.reduce((a, r) => a + r.creditCents, 0) };
  });
}
