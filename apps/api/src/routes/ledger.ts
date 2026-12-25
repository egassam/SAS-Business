import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ENTITY_TYPES, can, defaultTaxLine, hasOwnerList, isTaxLine, sharesOk, taxFormFor, type JournalEntry } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { assertOpen, balanceSheetOn, businessOwners, ensureChart, ledgerSettings, netsBefore, reverseEntry, saveEntry, syncOpenings, syncOwnerMoney, syncSource, syncYearClose, taxLinesFor, trialBalance } from "../ledger.js";
import type { PoolClient } from "pg";
import { booksCheck } from "./accounting.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");

/** The one entry the Opening balances screen keeps. */
const TYPED_OPENING = "typed";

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
    const settings = await ledgerSettings(db, m.businessId);
    const form = taxFormFor(settings.entityType);
    const accounts = (await db.query("SELECT id, code, name, type, contra, key, hidden, tax_line FROM ledger_accounts WHERE business_id = $1 ORDER BY code", [m.businessId])).rows.map(({ tax_line, ...a }) => ({
      ...a,
      // The account's line on the business's return: the one chosen, or the app's.
      taxLine: tax_line ?? defaultTaxLine(form, a),
      taxLineChosen: !!tax_line,
    }));
    const st = (await db.query("SELECT backfilled_at, checked_on, check_ok FROM ledger_settings WHERE business_id = $1", [m.businessId])).rows[0];
    return {
      settings,
      taxForm: form,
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
    const opened = (await db.query("SELECT opening_date FROM ledger_settings WHERE business_id = $1", [m.businessId])).rows[0]?.opening_date;
    if (opened && b.booksStart !== before.booksStart) throw new HttpError(409, "Your opening balances are for the day the books start. Change the date under Opening balances instead.");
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
    const b = z.object({ code: code.optional(), name: name.optional(), hidden: z.boolean().optional(), taxLine: z.string().max(10).nullable().optional() }).parse(req.body);
    if (b.taxLine) {
      const form = taxFormFor((await ledgerSettings(db, m.businessId)).entityType);
      if (!isTaxLine(form, b.taxLine)) throw new HttpError(400, "Choose a line from the list.");
    }
    const a = (await db.query("SELECT key, code FROM ledger_accounts WHERE id = $1 AND business_id = $2", [z.uuid().parse(req.params.accountId), m.businessId])).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    if (a.key && ((b.code !== undefined && b.code !== a.code) || b.hidden)) throw new HttpError(409, "The app uses this account, so it can only be renamed.");
    await db
      .query(
        `UPDATE ledger_accounts SET code = COALESCE($3, code), name = COALESCE($4, name), hidden = COALESCE($5, hidden),
                tax_line = CASE WHEN $6 THEN $7 ELSE tax_line END WHERE id = $1 AND business_id = $2`,
        [req.params.accountId, m.businessId, b.code ?? null, b.name ?? null, b.hidden ?? null, b.taxLine !== undefined, b.taxLine ?? null],
      )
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
    const e = (await db.query("SELECT source, source_id FROM journal_entries WHERE id = $1 AND business_id = $2", [entryId, m.businessId])).rows[0];
    if (!e) throw new HttpError(404, "not_found");
    if (e.source !== "manual" && e.source !== "opening") throw new HttpError(409, "The app made this entry. Change the sale, expense or other record instead.");
    const client = await db.connect();
    let id: string;
    try {
      await client.query("BEGIN");
      id = await reverseEntry(client, m.businessId, entryId, m.userId);
      if (e.source === "opening" && e.source_id === TYPED_OPENING) {
        await client.query("DELETE FROM opening_balances WHERE business_id = $1", [m.businessId]);
        await client.query("UPDATE ledger_settings SET opening_date = NULL WHERE business_id = $1", [m.businessId]);
        await syncOpenings(client, m.businessId);
      }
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

  /** The opening balances typed so far, and what the app itself had in each account before the start date. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/opening", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ date: day }).parse(req.query);
    await ensureChart(db, m.businessId);
    const accounts = (await db.query("SELECT id, key, contra, type, hidden FROM ledger_accounts WHERE business_id = $1 AND type IN ('asset', 'liability', 'equity') AND key IS DISTINCT FROM 'opening_equity' ORDER BY code", [m.businessId])).rows;
    const nets = await netsBefore(db, m.businessId, q.date, "cash", accounts.map((a) => a.id));
    const date = (await db.query("SELECT opening_date FROM ledger_settings WHERE business_id = $1", [m.businessId])).rows[0]?.opening_date ?? null;
    const lines = (await db.query("SELECT o.account_id, o.cents FROM opening_balances o JOIN ledger_accounts a ON a.id = o.account_id WHERE o.business_id = $1 ORDER BY a.code", [m.businessId])).rows;
    await recordAudit(db, { action: "ledger.opening_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { lines: lines.length } });
    return {
      saved: date ? { date, lines: lines.map((l) => ({ accountId: l.account_id, cents: Number(l.cents) })) } : null,
      before: accounts
        .filter((a) => nets.has(a.id))
        .map((a) => ({
          accountId: a.id,
          cents: (a.type === "asset") !== a.contra ? nets.get(a.id)! : -nets.get(a.id)!,
          // Money people can look up on a statement: asked for by name. The app keeps the rest (packages, gifts, invoices) itself.
          ask: !a.hidden && !a.contra && a.type !== "equity" && (a.key === null || ["checking", "savings", "cash", "card_clearing", "credit_card"].includes(a.key)),
        })),
    };
  });

  /**
   * Opening balances: what each account held on the books start (money in the bank, card balances, equipment,
   * loans). One entry against Opening balance equity, which the owner then moves into their own equity. Saving
   * replaces what was saved before, and what the app had in those accounts before that day (see syncOpenings).
   * Amounts are what's held: a positive number is a debit for assets and expenses, a credit for the rest.
   */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ledger/opening", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({ date: day, lines: z.array(z.object({ accountId: z.uuid(), cents: z.number().int().min(-1e12).max(1e12) })).min(1, "Enter at least one amount.").max(100) })
      .parse(req.body);
    await ensureChart(db, m.businessId);
    const accts = new Map(
      (await db.query<{ id: string; type: string; contra: boolean; key: string | null; name: string }>("SELECT id, type, contra, key, name FROM ledger_accounts WHERE business_id = $1", [m.businessId])).rows.map((a) => [a.id, a]),
    );
    const lines: JournalEntry["lines"] = [];
    let net = 0;
    for (const l of b.lines) {
      const a = accts.get(l.accountId);
      if (!a) throw new HttpError(400, "Unknown account.");
      if (a.key === "opening_equity") throw new HttpError(400, "Opening balance equity is filled in for you.");
      if (!["asset", "liability", "equity"].includes(a.type)) throw new HttpError(400, "Opening balances are for what the business owns and owes, not income or expenses.");
      if (b.lines.filter((x) => x.accountId === l.accountId).length > 1) throw new HttpError(400, `${a.name} is here twice. Enter each account once.`);
      if (l.cents === 0) continue;
      const debitSide = (a.type === "asset") !== a.contra;
      const d = debitSide ? l.cents : -l.cents;
      lines.push({ account: l.accountId, debit: Math.max(d, 0), credit: Math.max(-d, 0) });
      net += d;
    }
    if (net !== 0) lines.push({ account: "opening_equity", debit: Math.max(-net, 0), credit: Math.max(net, 0) });
    const client = await db.connect();
    let id: string | null;
    try {
      await client.query("BEGIN");
      const old = (await client.query("SELECT opening_date, books_start FROM ledger_settings WHERE business_id = $1 FOR UPDATE", [m.businessId])).rows[0];
      const had = new Map((await client.query("SELECT account_id, cents FROM opening_balances WHERE business_id = $1", [m.businessId])).rows.map((r) => [r.account_id as string, Number(r.cents)]));
      const now = new Map(b.lines.map((l) => [l.accountId, l.cents]));
      const moved = [...new Set([...had.keys(), ...now.keys()])].filter((a) => old.opening_date !== b.date || had.get(a) !== now.get(a));
      const locked = (await client.query("SELECT account_id FROM bank_reconciliations WHERE account_id = ANY($1::uuid[]) AND undone_at IS NULL AND statement_date >= $2 LIMIT 1", [moved, old.opening_date && old.opening_date < b.date ? old.opening_date : b.date])).rows[0];
      if (locked) throw new HttpError(409, `${accts.get(locked.account_id)!.name} is already reconciled. Undo its reconciliation under Bank and cards to change its opening balance.`);
      const qb = (
        await client.query("SELECT l.account_id, e.entry_date FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id WHERE e.business_id = $1 AND e.source = 'qb_opening' AND e.reversed_by IS NULL", [m.businessId])
      ).rows;
      const twice = qb.find((r) => r.entry_date >= b.date && now.has(r.account_id));
      if (twice) throw new HttpError(409, `${accts.get(twice.account_id)!.name} already has an opening balance from your QuickBooks import on that day or later. Choose a later date, or leave this account out.`);
      // Saved before this screen replaced its own entry: undone too.
      for (const e of (await client.query("SELECT id FROM journal_entries WHERE business_id = $1 AND source = 'opening' AND source_id IS NULL AND reversed_by IS NULL", [m.businessId])).rows) await reverseEntry(client, m.businessId, e.id, m.userId);
      await client.query("DELETE FROM opening_balances WHERE business_id = $1", [m.businessId]);
      for (const l of b.lines) await client.query("INSERT INTO opening_balances (business_id, account_id, cents) VALUES ($1, $2, $3)", [m.businessId, l.accountId, l.cents]);
      // The books start with these, unless a QuickBooks import starts them later.
      await client.query("UPDATE ledger_settings SET opening_date = $2, books_start = $3, updated_at = now() WHERE business_id = $1", [m.businessId, b.date, qb.some((r) => r.entry_date >= b.date) ? (old.books_start ?? b.date) : b.date]);
      await syncSource(client, crypto, m.businessId, "opening", TYPED_OPENING, lines.length ? { date: b.date, basis: "both", lines } : null, m.userId);
      await syncOpenings(client, m.businessId);
      id = (await client.query("SELECT id FROM journal_entries WHERE business_id = $1 AND source = 'opening' AND source_id = $2 AND reversed_by IS NULL", [m.businessId, TYPED_OPENING])).rows[0]?.id ?? null;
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

  /** Partners or shareholders and their shares (names encrypted). */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/ledger/owners", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const owners = await businessOwners(db, crypto, m.businessId);
    await recordAudit(db, { action: "ledger.owners_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { owners: owners.length } });
    return { entityType: (await ledgerSettings(db, m.businessId)).entityType, owners };
  });

  /**
   * Owner only. Partnerships get a capital and a draws account for each partner, named for them; each finished
   * year's profit is split into capital by these shares. Someone with owner money or entries can't be removed.
   */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/ledger/owners", async (req) => {
    const m = await member(req, req.params.id, "business:manage");
    if (m.role !== "owner") throw new HttpError(403, "Only the owner can change this.");
    const b = z.object({ owners: z.array(z.object({ name: z.string().trim().min(1, "Enter each name.").max(80), shareBps: z.number().int().min(0).max(10000) })).min(1).max(20) }).parse(req.body);
    const { entityType } = await ledgerSettings(db, m.businessId);
    if (!hasOwnerList(entityType)) throw new HttpError(409, "Only partnerships and corporations list owners.");
    if (entityType === "partnership" && b.owners.length < 2) throw new HttpError(400, "A partnership has at least two partners.");
    if (!sharesOk(b.owners.map((o) => o.shareBps))) throw new HttpError(400, "The shares must add up to 100%.");
    await tx(async (c) => {
      await ensureChart(c, m.businessId);
      const before = Number((await c.query("SELECT count(*) FROM business_owners WHERE business_id = $1", [m.businessId])).rows[0].count);
      for (let i = b.owners.length; i < Math.max(before, entityType === "partnership" ? 2 : 0); i++) {
        const used =
          Number((await c.query("SELECT count(*) FROM owner_money WHERE business_id = $1 AND owner_idx = $2 AND deleted_at IS NULL", [m.businessId, i])).rows[0].count) +
          Number(
            (
              await c.query(
                "SELECT count(*) FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.entry_id WHERE a.business_id = $1 AND a.key = ANY($2) AND e.source <> 'year_close'",
                [m.businessId, [`capital_${i}`, `draws_${i}`]],
              )
            ).rows[0].count,
          );
        if (used) throw new HttpError(409, `Owner ${i + 1} has money in the books, so they can't be removed. Set their share to 0% instead.`);
      }
      await c.query("DELETE FROM business_owners WHERE business_id = $1", [m.businessId]);
      for (const [i, o] of b.owners.entries()) await c.query("INSERT INTO business_owners (business_id, idx, name_enc, share_bps) VALUES ($1, $2, $3, $4)", [m.businessId, i, crypto.encrypt(o.name), o.shareBps]);
      if (entityType === "partnership") {
        await ensureChart(c, m.businessId, b.owners.map((o) => o.name));
        for (const [i, o] of b.owners.entries()) {
          await c.query("UPDATE ledger_accounts SET name = $3, hidden = false WHERE business_id = $1 AND key = $2", [m.businessId, `capital_${i}`, `Capital: ${o.name}`.slice(0, 100)]);
          await c.query("UPDATE ledger_accounts SET name = $3, hidden = false WHERE business_id = $1 AND key = $2", [m.businessId, `draws_${i}`, `Draws: ${o.name}`.slice(0, 100)]);
        }
        // Accounts of partners no longer listed: year-end closes for them are reposted first, then unused accounts go.
        await syncYearClose(c, m.businessId, m.userId);
        await c.query(
          `DELETE FROM ledger_accounts a WHERE a.business_id = $1 AND a.owner_index >= $2 AND (a.key LIKE 'capital_%' OR a.key LIKE 'draws_%')
             AND NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id)`,
          [m.businessId, b.owners.length],
        );
        await c.query("UPDATE ledger_accounts SET hidden = true WHERE business_id = $1 AND owner_index >= $2 AND (key LIKE 'capital_%' OR key LIKE 'draws_%')", [m.businessId, b.owners.length]);
      }
    });
    await recordAudit(db, { action: "ledger.owners_update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { owners: b.owners.length } });
    return { ok: true };
  });

  /** Owner money in and out for a period (newest first). Memos are decrypted, so reading is audited. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/owner-money", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ from: day, to: day }).parse(req.query);
    const owners = await businessOwners(db, crypto, m.businessId);
    const rows = (
      await db.query(
        `SELECT o.id, o.owner_idx, o.kind, o.money_date, o.amount_cents, o.memo_enc, a.code, a.name FROM owner_money o JOIN ledger_accounts a ON a.id = o.account_id
          WHERE o.business_id = $1 AND o.deleted_at IS NULL AND o.money_date BETWEEN $2 AND $3 ORDER BY o.money_date DESC, o.created_at DESC LIMIT 1000`,
        [m.businessId, q.from, q.to],
      )
    ).rows.map((r) => ({
      id: r.id,
      owner: r.owner_idx,
      ownerName: owners.find((o) => o.idx === r.owner_idx)?.name ?? null,
      kind: r.kind,
      date: r.money_date,
      amountCents: Number(r.amount_cents),
      account: `${r.code} ${r.name}`,
      memo: r.memo_enc ? crypto.decrypt(r.memo_enc) : null,
    }));
    const total = (kind: string) => rows.filter((r) => r.kind === kind).reduce((t, r) => t + r.amountCents, 0);
    await recordAudit(db, { action: "ledger.owner_money_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { rows: rows.length } });
    return { rows, inCents: total("in"), outCents: total("out") };
  });

  /** Money the owner put in, or took out for themselves (owner, bookkeeper). */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/ledger/owner-money", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({
        date: day,
        kind: z.enum(["in", "out"]),
        amountCents: z.number().int().min(1, "Enter the amount.").max(1e11),
        owner: z.number().int().min(0).max(49).default(0),
        accountId: z.uuid(),
        memo: z.string().trim().max(500).default(""),
      })
      .parse(req.body);
    const { entityType } = await ledgerSettings(db, m.businessId);
    await assertOpen(db, m.businessId, b.date);
    const acct = (await db.query("SELECT type, contra FROM ledger_accounts WHERE id = $1 AND business_id = $2", [b.accountId, m.businessId])).rows[0];
    if (!acct || acct.type !== "asset" || acct.contra) throw new HttpError(400, "Choose where the money went in or came out: a bank account or the cash drawer.");
    if (entityType === "partnership") {
      const n = Number((await db.query("SELECT count(*) FROM business_owners WHERE business_id = $1", [m.businessId])).rows[0].count);
      if (b.owner >= Math.max(n, 2)) throw new HttpError(400, "Choose the partner.");
    } else if (b.owner !== 0 && b.owner >= Number((await db.query("SELECT count(*) FROM business_owners WHERE business_id = $1", [m.businessId])).rows[0].count)) {
      throw new HttpError(400, "Choose the owner.");
    }
    const id = await tx(async (c) => {
      const id = (
        await c.query<{ id: string }>(
          "INSERT INTO owner_money (business_id, owner_idx, kind, money_date, amount_cents, account_id, memo_enc, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
          [m.businessId, b.owner, b.kind, b.date, b.amountCents, b.accountId, b.memo ? crypto.encrypt(b.memo) : null, m.userId],
        )
      ).rows[0]!.id;
      await syncOwnerMoney(c, crypto, m.businessId, id, m.userId);
      return id;
    });
    await recordAudit(db, { action: "ledger.owner_money_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { ownerMoneyId: id, kind: b.kind } });
    return { id };
  });

  app.delete<{ Params: { id: string; moneyId: string } }>("/api/businesses/:id/ledger/owner-money/:moneyId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const moneyId = z.uuid().parse(req.params.moneyId);
    const row = (await db.query("SELECT money_date FROM owner_money WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [moneyId, m.businessId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    await assertOpen(db, m.businessId, row.money_date);
    await tx(async (c) => {
      await c.query("UPDATE owner_money SET deleted_at = now() WHERE id = $1", [moneyId]);
      await syncOwnerMoney(c, crypto, m.businessId, moneyId, m.userId);
    });
    await recordAudit(db, { action: "ledger.owner_money_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { ownerMoneyId: moneyId } });
    return { ok: true };
  });

  /** Balance sheet on a date, with an optional second date to compare. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/balance-sheet", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ date: day, compare: day.optional(), basis: z.enum(["cash", "accrual"]).default("cash") }).parse(req.query);
    // Partnerships: make sure finished years are split into the partners' capital first.
    await tx((c) => syncYearClose(c, m.businessId, m.userId)).catch(() => {});
    return { date: q.date, basis: q.basis, sheet: await balanceSheetOn(db, m.businessId, q.date, q.basis), compare: q.compare ? { date: q.compare, sheet: await balanceSheetOn(db, m.businessId, q.compare, q.basis) } : null };
  });

  /** Profit and loss by tax line, for the business's return. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/ledger/tax-lines", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ from: day, to: day, basis: z.enum(["cash", "accrual"]).default("cash") }).parse(req.query);
    if (q.from > q.to) throw new HttpError(400, "The start date must be before the end date.");
    return { from: q.from, to: q.to, basis: q.basis, ...(await taxLinesFor(db, m.businessId, q.from, q.to, q.basis)) };
  });
}
