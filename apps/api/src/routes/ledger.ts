import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ENTITY_TYPES, can, type JournalEntry } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { ensureChart, ledgerSettings, reverseEntry, saveEntry, trialBalance } from "../ledger.js";
import { booksCheck } from "./accounting.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");

/** The books (Replace QuickBooks, part 1): chart of accounts, manual entries, opening balances, journal, general ledger, trial balance, the check. */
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
    const st = (await db.query("SELECT backfilled_at, checked_on, check_ok FROM ledger_settings WHERE business_id = $1", [m.businessId])).rows[0];
    return {
      settings: await ledgerSettings(db, m.businessId),
      accounts,
      status: { filledIn: !!st?.backfilled_at, checkedOn: st?.checked_on ?? null, checkOk: st?.check_ok ?? null },
    };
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

  const TYPES = ["asset", "liability", "equity", "income", "expense", "other_income", "other_expense"] as const;
  const code = z.string().trim().regex(/^\d{1,10}$/, "Use numbers only, up to 10.");
  const name = z.string().trim().min(1, "Enter a name.").max(100);
  const clash = (err: unknown) => {
    if ((err as { code?: string }).code === "23505") throw new HttpError(409, "That number is already used.");
    throw err;
  };

  /** A new account (owner, bookkeeper). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ledger/accounts", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ code, name, type: z.enum(TYPES) }).parse(req.body);
    await ensureChart(db, m.businessId);
    const id = (
      await db.query<{ id: string }>("INSERT INTO ledger_accounts (business_id, code, name, type) VALUES ($1, $2, $3, $4) RETURNING id", [m.businessId, b.code, b.name, b.type]).catch(clash)
    ).rows[0]!.id;
    await recordAudit(db, { action: "ledger.account_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: id } });
    return { id };
  });

  /** Rename, renumber or hide an account. The app's own accounts can only be renamed. */
  app.patch<{ Params: { id: string; accountId: string } }>("/api/businesses/:id/ledger/accounts/:accountId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ code: code.optional(), name: name.optional(), hidden: z.boolean().optional() }).parse(req.body);
    const a = (await db.query("SELECT key, code FROM ledger_accounts WHERE id = $1 AND business_id = $2", [z.uuid().parse(req.params.accountId), m.businessId])).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    if (a.key && ((b.code !== undefined && b.code !== a.code) || b.hidden)) throw new HttpError(409, "The app uses this account, so it can only be renamed.");
    await db
      .query("UPDATE ledger_accounts SET code = COALESCE($3, code), name = COALESCE($4, name), hidden = COALESCE($5, hidden) WHERE id = $1 AND business_id = $2", [
        req.params.accountId,
        m.businessId,
        b.code ?? null,
        b.name ?? null,
        b.hidden ?? null,
      ])
      .catch(clash);
    await recordAudit(db, { action: "ledger.account_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: req.params.accountId } });
    return { ok: true };
  });

  /**
   * The journal for a period (every entry with its lines, newest first), or with accountId the general ledger: that
   * account's lines in date order with a running balance from what it held before the period. Typed memos are
   * decrypted, so reading is audited.
   */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/entries", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ from: day, to: day, basis: z.enum(["cash", "accrual"]).default("cash"), accountId: z.uuid().optional() }).parse(req.query);
    if (q.from > q.to) throw new HttpError(400, "The start date must be before the end date.");
    const memo = (enc: string | null) => {
      if (!enc) return null;
      try {
        return crypto.decrypt(enc);
      } catch {
        return null;
      }
    };
    if (q.accountId) {
      const acct = (await db.query("SELECT id, code, name, type, contra FROM ledger_accounts WHERE id = $1 AND business_id = $2", [q.accountId, m.businessId])).rows[0];
      if (!acct) throw new HttpError(404, "not_found");
      const before = (
        await db.query<{ n: string }>(
          `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)::bigint AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
            WHERE l.account_id = $1 AND e.entry_date < $2 AND e.basis IN ('both', $3)`,
          [q.accountId, q.from, q.basis],
        )
      ).rows[0]!.n;
      const lines = (
        await db.query(
          `SELECT e.id, e.entry_date, e.source, e.source_id, e.memo_enc, l.debit_cents, l.credit_cents FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
            WHERE l.account_id = $1 AND e.entry_date BETWEEN $2 AND $3 AND e.basis IN ('both', $4) ORDER BY e.entry_date, e.created_at, l.id LIMIT 5000`,
          [q.accountId, q.from, q.to, q.basis],
        )
      ).rows;
      let bal = Number(before);
      const rows = lines.map((r) => {
        bal += Number(r.debit_cents) - Number(r.credit_cents);
        return { entryId: r.id, date: r.entry_date, source: r.source, memo: memo(r.memo_enc), debitCents: Number(r.debit_cents), creditCents: Number(r.credit_cents), balanceCents: bal };
      });
      await recordAudit(db, { action: "ledger.ledger_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: q.accountId, lines: rows.length } });
      return { account: acct, openingCents: Number(before), rows };
    }
    const entries = (
      await db.query(
        `SELECT id, entry_date, basis, source, source_id, memo_enc, reversed_by, created_at FROM journal_entries
          WHERE business_id = $1 AND entry_date BETWEEN $2 AND $3 AND basis IN ('both', $4) ORDER BY entry_date DESC, created_at DESC LIMIT 500`,
        [m.businessId, q.from, q.to, q.basis],
      )
    ).rows;
    const lines = entries.length
      ? (
          await db.query(
            `SELECT l.entry_id, a.code, a.name, l.debit_cents, l.credit_cents FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.entry_id = ANY($1) ORDER BY l.debit_cents DESC, a.code`,
            [entries.map((e) => e.id)],
          )
        ).rows
      : [];
    const rows = entries.map((e) => ({
      id: e.id,
      date: e.entry_date,
      basis: e.basis,
      source: e.source,
      manual: e.source === "manual" || e.source === "opening",
      reversed: !!e.reversed_by,
      memo: memo(e.memo_enc),
      lines: lines.filter((l) => l.entry_id === e.id).map((l) => ({ code: l.code, name: l.name, debitCents: Number(l.debit_cents), creditCents: Number(l.credit_cents) })),
    }));
    await recordAudit(db, { action: "ledger.journal_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { entries: rows.length } });
    return { rows, more: entries.length === 500 };
  });

  /** Undo a typed entry (a manual entry or opening balances) with an opposite one on the same date. Entries the app made are fixed by changing the record. */
  app.post<{ Params: { id: string; entryId: string } }>("/api/businesses/:id/ledger/entries/:entryId/reverse", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const entryId = z.uuid().parse(req.params.entryId);
    const e = (await db.query("SELECT source FROM journal_entries WHERE id = $1 AND business_id = $2", [entryId, m.businessId])).rows[0];
    if (!e) throw new HttpError(404, "not_found");
    if (e.source !== "manual" && e.source !== "opening") throw new HttpError(409, "The app made this entry. Change the sale, expense or other record instead.");
    const client = await db.connect();
    let id: string;
    try {
      await client.query("BEGIN");
      id = await reverseEntry(client, m.businessId, entryId, m.userId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "ledger.entry_reverse", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { entryId, reversalId: id } });
    return { id };
  });

  /**
   * Opening balances: what each account held on the books start (money in the bank, card balances, equipment,
   * loans). One entry against Opening balance equity, which the owner then moves into their own equity.
   * Amounts are what's held: a positive number is a debit for assets and expenses, a credit for the rest.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ledger/opening", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({ date: day, lines: z.array(z.object({ accountId: z.uuid(), cents: z.number().int().min(-1e12).max(1e12) })).min(1).max(100) })
      .parse(req.body);
    await ensureChart(db, m.businessId);
    const accts = new Map(
      (await db.query<{ id: string; type: string; contra: boolean; key: string | null }>("SELECT id, type, contra, key FROM ledger_accounts WHERE business_id = $1", [m.businessId])).rows.map((a) => [a.id, a]),
    );
    const lines: JournalEntry["lines"] = [];
    let net = 0;
    for (const l of b.lines) {
      const a = accts.get(l.accountId);
      if (!a) throw new HttpError(400, "Unknown account.");
      if (a.key === "opening_equity") throw new HttpError(400, "Opening balance equity is filled in for you.");
      if (l.cents === 0) continue;
      const debitSide = (a.type === "asset" || a.type === "expense" || a.type === "other_expense") !== a.contra;
      const d = debitSide ? l.cents : -l.cents;
      lines.push({ account: l.accountId, debit: Math.max(d, 0), credit: Math.max(-d, 0) });
      net += d;
    }
    if (!lines.length) throw new HttpError(400, "Enter at least one amount.");
    if (net !== 0) lines.push({ account: "opening_equity", debit: Math.max(-net, 0), credit: Math.max(net, 0) });
    const client = await db.connect();
    let id: string | null;
    try {
      await client.query("BEGIN");
      id = await saveEntry(client, crypto, m.businessId, { date: b.date, basis: "both", lines }, { source: "opening", userId: m.userId });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAudit(db, { action: "ledger.opening_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { entryId: id, lines: lines.length } });
    return { id };
  });

  /** The books against Profit and loss for a period, on the business's basis. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/check", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ from: day, to: day }).parse(req.query);
    if (q.from > q.to) throw new HttpError(400, "The start date must be before the end date.");
    return booksCheck(db, crypto, m.businessId, q.from, q.to);
  });
}
