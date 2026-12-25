import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { can, ruleFor, ruleTextFrom, type SortAction } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import {
  bankAccount,
  bookCandidates,
  importLines,
  loadRules,
  matchLine,
  openTransfers,
  applyRules,
  reconcile,
  reconcileView,
  reconciledThrough,
  refreshLines,
  sortLine,
  syncPayoutsSafely,
  undoLine,
  undoReconcile,
} from "../bank.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { ensureChart } from "../ledger.js";
import type { StripeApi } from "../stripe.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const cents = z.number().int().min(-1e11).max(1e11);

const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("expense"), category: z.string().min(1).max(40) }),
  z.object({ kind: z.literal("income"), accountId: z.uuid() }),
  z.object({ kind: z.literal("transfer"), accountId: z.uuid() }),
  z.object({ kind: z.literal("owner"), owner: z.number().int().min(0).max(49) }),
  z.object({ kind: z.literal("bill"), billId: z.uuid() }),
  z.object({ kind: z.literal("loan"), loanId: z.uuid() }),
  z.object({ kind: z.literal("card_deposit"), feeCents: z.number().int().min(0).max(1e9).default(0) }),
  z.object({ kind: z.literal("ignore") }),
]);

/**
 * Bank and card accounts (Replace QuickBooks, part 3): statement lines, matching and sorting them, rules,
 * reconciling (owner and bookkeeper), and Stripe payouts. Descriptions are encrypted; audits carry ids and counts.
 */
export function registerBank(app: FastifyInstance, { db, crypto, stripe }: { db: Db; crypto: FieldCrypto; stripe: StripeApi }): void {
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

  /** The accounts that can have statements, with what's left to sort, and how Stripe payouts are read. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/bank", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    await ensureChart(db, m.businessId);
    const accounts = (
      await db.query(
        `SELECT a.id, a.code, a.name, a.type, a.key,
                (SELECT count(*)::int FROM bank_lines bl WHERE bl.account_id = a.id AND bl.status = 'open') AS open_count,
                (SELECT count(*)::int FROM bank_lines bl WHERE bl.account_id = a.id) AS line_count,
                (SELECT max(statement_date) FROM bank_reconciliations r WHERE r.account_id = a.id AND r.undone_at IS NULL) AS reconciled_through,
                (SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)::bigint FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = a.id AND e.basis IN ('both', 'cash')) AS books_cents
           FROM ledger_accounts a
          WHERE a.business_id = $1 AND a.type IN ('asset', 'liability') AND NOT a.contra AND NOT a.hidden
            AND (a.key IS NULL OR a.key IN ('checking', 'savings', 'cash', 'credit_card', 'loans'))
          ORDER BY a.code`,
        [m.businessId],
      )
    ).rows.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, key: a.key, openCount: a.open_count, lineCount: a.line_count, reconciledThrough: a.reconciled_through, booksCents: Number(a.books_cents) }));
    const s = (
      await db.query(
        "SELECT b.stripe_secret_enc IS NOT NULL AS connected, s.payouts_read_at, s.payouts_error, s.payout_account_id FROM businesses b LEFT JOIN ledger_settings s ON s.business_id = b.id WHERE b.id = $1",
        [m.businessId],
      )
    ).rows[0];
    const rules = Number((await db.query("SELECT count(*) FROM bank_rules WHERE business_id = $1", [m.businessId])).rows[0].count);
    return {
      accounts,
      rules,
      payouts: { connected: !!s?.connected, readAt: s?.payouts_read_at ?? null, error: s?.payouts_error ?? null, accountId: s?.payout_account_id ?? accounts.find((a) => a.key === "checking")?.id ?? null },
    };
  });

  /** An account's lines (open ones by default), with the rule that would sort each open one. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/bank/lines", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ accountId: z.uuid(), show: z.enum(["open", "all"]).default("open"), from: day.optional(), to: day.optional() }).parse(req.query);
    await bankAccount(db, m.businessId, q.accountId);
    await tx((c) => refreshLines(c, q.accountId));
    const rules = await loadRules(db, crypto, m.businessId);
    // The other side of each open line that looks like a transfer between the business's own accounts.
    const names = new Map((await db.query("SELECT id, name FROM ledger_accounts WHERE business_id = $1", [m.businessId])).rows.map((a) => [a.id as string, a.name as string]));
    const transfers = new Map((await openTransfers(db, crypto, m.businessId)).flatMap((t) => [[t.out.id, t.in] as const, [t.in.id, t.out] as const]));
    const rows = (
      await db.query(
        `SELECT bl.id, bl.line_date, bl.amount_cents, bl.description_enc, bl.status, bl.sort_kind, bl.entry_id, bl.expense_id, bl.reconciliation_id, bl.rule_id, bl.how,
                -- The other account of a transfer: from the line's own entry, or the entry it matched.
                (SELECT o.account_id FROM journal_entries t JOIN journal_lines o ON o.entry_id = t.id AND o.account_id <> bl.account_id
                  WHERE t.business_id = bl.business_id AND t.source = 'bank_line' AND t.reversed_by IS NULL
                    AND ((bl.sort_kind = 'transfer' AND t.source_id = bl.id::text) OR (bl.status = 'matched' AND t.id = bl.entry_id)) LIMIT 1) AS other_account,
                e.entry_date AS entry_date, e.source AS entry_source, x.category AS expense_category
           FROM bank_lines bl LEFT JOIN journal_entries e ON e.id = bl.entry_id LEFT JOIN expenses x ON x.id = bl.expense_id
          WHERE bl.account_id = $1 AND ($2 = 'all' OR bl.status = 'open') AND ($3::text IS NULL OR bl.line_date >= $3) AND ($4::text IS NULL OR bl.line_date <= $4)
          ORDER BY bl.line_date DESC, bl.created_at DESC LIMIT 2000`,
        [q.accountId, q.show, q.from ?? null, q.to ?? null],
      )
    ).rows.map((r) => {
      const description = crypto.decrypt(r.description_enc);
      const amountCents = Number(r.amount_cents);
      const rule = r.status === "open" ? ruleFor({ description, amountCents }, rules) : null;
      return {
        id: r.id,
        date: r.line_date,
        amountCents,
        description,
        status: r.status,
        sortKind: r.sort_kind,
        category: r.expense_category ?? null,
        matched: r.entry_id ? { entryId: r.entry_id, date: r.entry_date, source: r.entry_source } : null,
        reconciled: !!r.reconciliation_id,
        byRule: !!r.rule_id,
        /** Why: "match" (same amount in the books), "transfer", "rule" or "hand"; null on lines from before this was kept. */
        how: r.how as "match" | "transfer" | "rule" | "hand" | null,
        ruleWords: r.rule_id ? (rules.find((x) => x.id === r.rule_id)?.text ?? null) : null,
        otherAccount: r.other_account ? (names.get(r.other_account) ?? null) : null,
        suggestedTransfer: ((t) => (t ? { accountId: t.accountId, account: names.get(t.accountId) ?? "", date: t.date } : null))(transfers.get(r.id)),
        suggestedRule: rule ? { id: rule.id, action: rule.action } : null,
        ruleText: ruleTextFrom(description),
      };
    });
    await recordAudit(db, { action: "bank.lines_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: q.accountId, rows: rows.length } });
    return { lines: rows };
  });

  /** Entries in the books a line could match: same direction, near its date, same amounts first. */
  app.get<{ Params: { id: string; lineId: string } }>("/api/businesses/:id/bank/lines/:lineId/candidates", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const lineId = z.uuid().parse(req.params.lineId);
    const l = (await db.query("SELECT account_id, line_date, amount_cents FROM bank_lines WHERE id = $1 AND business_id = $2", [lineId, m.businessId])).rows[0];
    if (!l) throw new HttpError(404, "not_found");
    const add = (n: number) => new Date(Date.parse(`${l.line_date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const amount = Number(l.amount_cents);
    const list = (await bookCandidates(db, m.businessId, l.account_id, add(-30), add(30)))
      .filter((b) => Math.sign(b.netCents) === Math.sign(amount))
      .sort((a, b) => Number(a.netCents !== amount) - Number(b.netCents !== amount) || Math.abs(Date.parse(a.date) - Date.parse(l.line_date)) - Math.abs(Date.parse(b.date) - Date.parse(l.line_date)))
      .slice(0, 20);
    return { candidates: list.map((b) => ({ entryId: b.entryId, date: b.date, cents: b.netCents, source: b.source, sameAmount: b.netCents === amount })) };
  });

  /** Lines from a statement file (read in the browser): duplicates skipped, then matched, then rules. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/bank/import", { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z
      .object({
        accountId: z.uuid(),
        lines: z.array(z.object({ date: day, amountCents: cents.refine((v) => v !== 0), description: z.string().max(500), ref: z.string().max(200).nullable().default(null) })).min(1, "The file has no lines.").max(5000, "That's more than 5,000 lines. Split the file."),
      })
      .parse(req.body);
    const out = await tx((c) => importLines(c, crypto, m.businessId, b.accountId, b.lines, m.userId));
    await recordAudit(db, { action: "bank.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: b.accountId, importId: out.importId, added: out.added, duplicates: out.duplicates, matched: out.matched, sorted: out.sorted } });
    return out;
  });

  /** Sort one line, and optionally save a rule for lines like it ("always do this for <vendor>"). */
  app.post<{ Params: { id: string; lineId: string } }>("/api/businesses/:id/bank/lines/:lineId/sort", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const lineId = z.uuid().parse(req.params.lineId);
    const b = z.object({ action, rule: z.object({ text: z.string().trim().min(2, "Enter the words to look for.").max(100), direction: z.enum(["in", "out", "any"]) }).nullable().default(null) }).parse(req.body);
    const out = await tx(async (c) => {
      const accountId = (await c.query("SELECT account_id FROM bank_lines WHERE id = $1 AND business_id = $2", [lineId, m.businessId])).rows[0]?.account_id;
      if (!accountId) throw new HttpError(404, "not_found");
      let ruleId: string | null = null;
      if (b.rule && b.action.kind === "bill") throw new HttpError(400, "A rule can't pay bills: each bill is different.");
      if (b.rule && b.action.kind === "loan") throw new HttpError(400, "A rule can't make loan payments: choose the loan each time.");
      if (b.rule) {
        ruleId = (
          await c.query<{ id: string }>("INSERT INTO bank_rules (business_id, text_enc, direction, action, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
            m.businessId,
            crypto.encrypt(b.rule.text.toLowerCase()),
            b.rule.direction,
            JSON.stringify(b.action),
            m.userId,
          ])
        ).rows[0]!.id;
      }
      await sortLine(c, crypto, m.businessId, lineId, b.action as SortAction, m.userId, ruleId);
      const alsoSorted = ruleId ? await applyRules(c, crypto, m.businessId, accountId, m.userId, ruleId) : 0;
      return { ruleId, alsoSorted };
    });
    await recordAudit(db, { action: "bank.line_sort", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { lineId, kind: b.action.kind, ruleId: out.ruleId, alsoSorted: out.alsoSorted } });
    return out;
  });

  app.post<{ Params: { id: string; lineId: string } }>("/api/businesses/:id/bank/lines/:lineId/match", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const lineId = z.uuid().parse(req.params.lineId);
    const b = z.object({ entryId: z.uuid() }).parse(req.body);
    await tx((c) => matchLine(c, m.businessId, lineId, b.entryId));
    await recordAudit(db, { action: "bank.line_match", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { lineId, entryId: b.entryId } });
    return { ok: true };
  });

  app.post<{ Params: { id: string; lineId: string } }>("/api/businesses/:id/bank/lines/:lineId/undo", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const lineId = z.uuid().parse(req.params.lineId);
    await tx((c) => undoLine(c, crypto, m.businessId, lineId, m.userId));
    await recordAudit(db, { action: "bank.line_undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { lineId } });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/api/businesses/:id/bank/rules", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    return { rules: await loadRules(db, crypto, m.businessId) };
  });

  app.delete<{ Params: { id: string; ruleId: string } }>("/api/businesses/:id/bank/rules/:ruleId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const ruleId = z.uuid().parse(req.params.ruleId);
    const r = await db.query("DELETE FROM bank_rules WHERE id = $1 AND business_id = $2", [ruleId, m.businessId]);
    if (!r.rowCount) throw new HttpError(404, "not_found");
    await recordAudit(db, { action: "bank.rule_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { ruleId } });
    return { ok: true };
  });

  /** Where reconciling a statement stands: cleared, difference, lines left, items not yet on a statement. */
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/bank/reconcile", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ accountId: z.uuid(), date: day, endingCents: z.coerce.number().int().min(-1e11).max(1e11) }).parse(req.query);
    await bankAccount(db, m.businessId, q.accountId);
    const view = await tx((c) => reconcileView(c, crypto, m.businessId, q.accountId, q.date, q.endingCents));
    await recordAudit(db, { action: "bank.reconcile_check", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: q.accountId, hints: view.hints.length } });
    return view;
  });

  /** Reconcile (owner, bookkeeper): locks the lines up to the statement date. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/bank/reconcile", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ accountId: z.uuid(), date: day, endingCents: cents }).parse(req.body);
    await bankAccount(db, m.businessId, b.accountId);
    const id = await tx(async (c) => {
      // One reconciliation at a time per account.
      await c.query("SELECT id FROM ledger_accounts WHERE id = $1 FOR UPDATE", [b.accountId]);
      return reconcile(c, crypto, m.businessId, b.accountId, b.date, b.endingCents, m.userId);
    });
    await recordAudit(db, { action: "bank.reconcile", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: b.accountId, reconciliationId: id } });
    return { id };
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/businesses/:id/bank/reconciliations", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const q = z.object({ accountId: z.uuid() }).parse(req.query);
    const through = await reconciledThrough(db, q.accountId);
    const rows = (
      await db.query(
        "SELECT id, statement_date, ending_cents, line_count, created_at, undone_at FROM bank_reconciliations WHERE account_id = $1 AND business_id = $2 ORDER BY statement_date DESC, created_at DESC LIMIT 200",
        [q.accountId, m.businessId],
      )
    ).rows.map((r) => ({ id: r.id, date: r.statement_date, endingCents: Number(r.ending_cents), lineCount: r.line_count, createdAt: r.created_at, undone: !!r.undone_at, canUndo: !r.undone_at && r.statement_date === through }));
    return { reconciliations: rows };
  });

  /** The printable report for one reconciliation: its totals, the lines it cleared, and what wasn't on a statement yet. */
  app.get<{ Params: { id: string; rid: string } }>("/api/businesses/:id/bank/reconciliations/:rid", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const rid = z.uuid().parse(req.params.rid);
    const r = (
      await db.query(
        "SELECT r.*, a.code, a.name, a.type FROM bank_reconciliations r JOIN ledger_accounts a ON a.id = r.account_id WHERE r.id = $1 AND r.business_id = $2",
        [rid, m.businessId],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, "not_found");
    const lines = (await db.query("SELECT line_date, amount_cents, description_enc, sort_kind, status FROM bank_lines WHERE reconciliation_id = $1 ORDER BY line_date, created_at", [rid])).rows.map((l) => ({
      date: l.line_date,
      amountCents: Number(l.amount_cents),
      description: crypto.decrypt(l.description_enc),
      how: l.status === "matched" ? "matched" : l.sort_kind,
    }));
    await recordAudit(db, { action: "bank.reconciliation_view", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { reconciliationId: rid } });
    return {
      id: r.id,
      account: { id: r.account_id, code: r.code, name: r.name, type: r.type },
      date: r.statement_date,
      endingCents: Number(r.ending_cents),
      clearedCents: Number(r.cleared_cents),
      booksCents: Number(r.books_cents),
      uncleared: r.uncleared,
      lines,
      createdAt: r.created_at,
      undone: !!r.undone_at,
    };
  });

  app.post<{ Params: { id: string; rid: string } }>("/api/businesses/:id/bank/reconciliations/:rid/undo", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const rid = z.uuid().parse(req.params.rid);
    await tx((c) => undoReconcile(c, m.businessId, rid, m.userId));
    await recordAudit(db, { action: "bank.reconcile_undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { reconciliationId: rid } });
    return { ok: true };
  });

  /** Which bank account Stripe pays into (owner, bookkeeper). */
  app.put<{ Params: { id: string } }>("/api/businesses/:id/bank/payouts", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ accountId: z.uuid() }).parse(req.body);
    const a = await bankAccount(db, m.businessId, b.accountId);
    if (a.type !== "asset") throw new HttpError(400, "Choose the bank account Stripe pays into.");
    await ensureChart(db, m.businessId);
    await db.query("UPDATE ledger_settings SET payout_account_id = $2, updated_at = now() WHERE business_id = $1", [m.businessId, b.accountId]);
    await recordAudit(db, { action: "bank.payout_account", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { accountId: b.accountId } });
    return { ok: true };
  });

  /** Read Stripe payouts now. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/bank/payouts/sync", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const out = await syncPayoutsSafely(db, crypto, stripe, m.businessId);
    await recordAudit(db, { action: "bank.payouts_read", outcome: out.ok ? "success" : "failure", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: out.ok ? { payouts: out.payouts, posted: out.posted } : {} });
    if (!out.ok) throw new HttpError(409, out.message);
    return out;
  });
}
