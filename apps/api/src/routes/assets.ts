import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { ASSET_CATEGORY_IDS, DEPRECIATION_METHOD_IDS, MACRS_CLASSES, assetValueOn, can, depreciationByYear, disposalGain, loanPayment, loanSchedule } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { addLoanPayment, assetFact, businessToday, removeLoanPayment, syncAsset, syncLoan, type AssetRow } from "../assets.js";
import { payFromAccount } from "../bills.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { assertOpen } from "../ledger.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const cents = z.number().int().min(1, "Enter the amount.").max(1e11);
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

const assetBody = z.object({
  name: z.string().trim().min(1, "Enter what it is.").max(120),
  note: z.string().trim().max(500).default(""),
  category: z.enum(ASSET_CATEGORY_IDS as [string, ...string[]], { message: "Choose a kind." }),
  inServiceDate: day,
  costCents: cents,
  salvageCents: z.number().int().min(0).max(1e11).default(0),
  method: z.enum(DEPRECIATION_METHOD_IDS as [string, ...string[]], { message: "Choose a method." }),
  lifeMonths: z.number().int().min(1, "Enter the useful life.").max(600).default(60),
  macrsClass: z.enum(MACRS_CLASSES).default("7"),
  bonusBps: z.number().int().min(0).max(10000).default(10000),
  /** The account it was paid from; null when it's already in the opening balances. */
  paidAccountId: z.uuid().nullable(),
});

const loanBody = z.object({
  name: z.string().trim().min(1, "Enter the lender or what the loan is for.").max(120),
  startDate: day,
  principalCents: cents,
  rateBps: z.number().int().min(0).max(10000),
  termMonths: z.number().int().min(1, "Enter the number of months.").max(600),
  firstPaymentDate: day,
  /** The monthly payment; worked out from the terms when left out. */
  paymentCents: z.number().int().min(1).max(1e11).nullable().default(null),
  /** The bank account the money went into; null when it paid for an asset directly or is in the opening balances. */
  receivedAccountId: z.uuid().nullable(),
});

/**
 * Fixed assets and loans (Replace QuickBooks, part 5). Same permissions as the books: finance:read to see,
 * finance:write to change. Every read and change is audited with ids and amounts only.
 */
export function registerAssets(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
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
  const label = async (id: string | null) => (id ? ((await db.query("SELECT code, name FROM ledger_accounts WHERE id = $1", [id])).rows.map((a) => `${a.code} ${a.name}`)[0] ?? "") : "");

  // ---- Assets ----------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/assets", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const today = await businessToday(db, m.businessId);
    const year = Number(today.slice(0, 4));
    const rows = (await db.query<AssetRow & { created_at: Date }>("SELECT * FROM fixed_assets WHERE business_id = $1 AND deleted_at IS NULL ORDER BY in_service_date, created_at", [m.businessId])).rows;
    const assets = [];
    for (const a of rows) {
      const f = assetFact(a);
      const v = assetValueOn(f, today, a.disposed_date);
      const byYear = depreciationByYear(f, a.disposed_date);
      assets.push({
        id: a.id,
        name: dec(a.name_enc),
        note: dec(a.note_enc),
        ...f,
        paidAccountId: a.paid_account_id,
        paidAccount: await label(a.paid_account_id),
        disposed: a.disposed_date
          ? { date: a.disposed_date, proceedsCents: Number(a.disposal_proceeds_cents), accountId: a.disposal_account_id, gainCents: disposalGain(f, a.disposed_date, Number(a.disposal_proceeds_cents)) }
          : null,
        accumulatedCents: a.disposed_date ? 0 : v.accumulatedCents,
        bookCents: a.disposed_date ? 0 : v.bookCents,
        thisYearCents: byYear.find((y) => y.year === year)?.cents ?? 0,
        byYear,
      });
    }
    const live = assets.filter((a) => !a.disposed);
    await recordAudit(db, { action: "asset.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: assets.length } });
    return {
      assets,
      costCents: live.reduce((t, a) => t + a.costCents, 0),
      accumulatedCents: live.reduce((t, a) => t + a.accumulatedCents, 0),
      bookCents: live.reduce((t, a) => t + a.bookCents, 0),
      thisYearCents: assets.reduce((t, a) => t + a.thisYearCents, 0),
    };
  });

  const checkAsset = async (c: PoolClient, businessId: string, b: z.infer<typeof assetBody>) => {
    if (b.method === "straight_line" && b.salvageCents >= b.costCents) throw new HttpError(400, "What it will be worth at the end must be less than the cost.");
    if (b.paidAccountId) {
      await payFromAccount(c, businessId, b.paidAccountId);
      await assertOpen(c, businessId, b.inServiceDate);
    }
  };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/assets", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = assetBody.parse(req.body);
    const id = await tx(async (c) => {
      await checkAsset(c, m.businessId, b);
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO fixed_assets (business_id, name_enc, note_enc, category, in_service_date, cost_cents, salvage_cents, method, life_months, macrs_class, bonus_bps, paid_account_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
          [m.businessId, crypto.encrypt(b.name), enc(b.note), b.category, b.inServiceDate, b.costCents, b.method === "straight_line" ? b.salvageCents : 0, b.method, b.lifeMonths, b.macrsClass, b.bonusBps, b.paidAccountId, m.userId],
        )
      ).rows[0]!.id;
      await syncAsset(c, crypto, m.businessId, id, m.userId);
      return id;
    });
    await recordAudit(db, { action: "asset.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "fixed_asset", resourceId: id, ip: req.ip, metadata: { costCents: b.costCents, method: b.method } });
    return reply.status(201).send({ id });
  });

  const ownAsset = async (c: PoolClient, businessId: string, assetId: string) => {
    const a = (await c.query<AssetRow>("SELECT * FROM fixed_assets WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL FOR UPDATE", [assetId, businessId])).rows[0];
    if (!a) throw new HttpError(404, "not_found");
    return a;
  };

  app.put<{ Params: { id: string; assetId: string } }>("/api/businesses/:id/assets/:assetId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const assetId = uuidParam(req.params.assetId);
    const b = assetBody.parse(req.body);
    await tx(async (c) => {
      const was = await ownAsset(c, m.businessId, assetId);
      if (was.disposed_date) throw new HttpError(409, "Undo the sale first to change this asset.");
      if (was.paid_account_id) await assertOpen(c, m.businessId, was.in_service_date);
      await checkAsset(c, m.businessId, b);
      await c.query(
        `UPDATE fixed_assets SET name_enc = $2, note_enc = $3, category = $4, in_service_date = $5, cost_cents = $6, salvage_cents = $7, method = $8, life_months = $9, macrs_class = $10,
                bonus_bps = $11, paid_account_id = $12, updated_at = now() WHERE id = $1`,
        [assetId, crypto.encrypt(b.name), enc(b.note), b.category, b.inServiceDate, b.costCents, b.method === "straight_line" ? b.salvageCents : 0, b.method, b.lifeMonths, b.macrsClass, b.bonusBps, b.paidAccountId],
      );
      await syncAsset(c, crypto, m.businessId, assetId, m.userId);
    });
    await recordAudit(db, { action: "asset.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "fixed_asset", resourceId: assetId, ip: req.ip, metadata: { costCents: b.costCents, method: b.method } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; assetId: string } }>("/api/businesses/:id/assets/:assetId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const assetId = uuidParam(req.params.assetId);
    await tx(async (c) => {
      const was = await ownAsset(c, m.businessId, assetId);
      if (was.paid_account_id) await assertOpen(c, m.businessId, was.in_service_date);
      await c.query("UPDATE fixed_assets SET deleted_at = now() WHERE id = $1", [assetId]);
      await syncAsset(c, crypto, m.businessId, assetId, m.userId);
    });
    await recordAudit(db, { action: "asset.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "fixed_asset", resourceId: assetId, ip: req.ip });
    return { ok: true };
  });

  /** Sold, traded in or thrown out: depreciation stops that month and the gain or loss is posted. */
  app.post<{ Params: { id: string; assetId: string } }>("/api/businesses/:id/assets/:assetId/dispose", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const assetId = uuidParam(req.params.assetId);
    const b = z.object({ date: day, proceedsCents: z.number().int().min(0).max(1e11), accountId: z.uuid().nullable() }).parse(req.body);
    const gain = await tx(async (c) => {
      const a = await ownAsset(c, m.businessId, assetId);
      if (a.disposed_date) throw new HttpError(409, "This asset is already sold or thrown out.");
      if (b.date < a.in_service_date) throw new HttpError(400, "It can't be sold before it was put to use.");
      if (b.proceedsCents > 0) {
        if (!b.accountId) throw new HttpError(400, "Choose the account the money went into.");
        await payFromAccount(c, m.businessId, b.accountId);
      }
      await assertOpen(c, m.businessId, b.date);
      await c.query("UPDATE fixed_assets SET disposed_date = $2, disposal_proceeds_cents = $3, disposal_account_id = $4, updated_at = now() WHERE id = $1", [assetId, b.date, b.proceedsCents, b.proceedsCents > 0 ? b.accountId : null]);
      await syncAsset(c, crypto, m.businessId, assetId, m.userId);
      return disposalGain(assetFact(a), b.date, b.proceedsCents);
    });
    await recordAudit(db, { action: "asset.dispose", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "fixed_asset", resourceId: assetId, ip: req.ip, metadata: { proceedsCents: b.proceedsCents, gainCents: gain } });
    return { gainCents: gain };
  });

  app.post<{ Params: { id: string; assetId: string } }>("/api/businesses/:id/assets/:assetId/undispose", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const assetId = uuidParam(req.params.assetId);
    await tx(async (c) => {
      const a = await ownAsset(c, m.businessId, assetId);
      if (!a.disposed_date) return;
      await assertOpen(c, m.businessId, a.disposed_date);
      await c.query("UPDATE fixed_assets SET disposed_date = NULL, disposal_proceeds_cents = 0, disposal_account_id = NULL, updated_at = now() WHERE id = $1", [assetId]);
      await syncAsset(c, crypto, m.businessId, assetId, m.userId);
    });
    await recordAudit(db, { action: "asset.undispose", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "fixed_asset", resourceId: assetId, ip: req.ip });
    return { ok: true };
  });

  // ---- Loans -----------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>("/api/businesses/:id/loans", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const today = await businessToday(db, m.businessId);
    const year = today.slice(0, 4);
    const rows = (await db.query("SELECT * FROM loans WHERE business_id = $1 AND deleted_at IS NULL ORDER BY start_date, created_at", [m.businessId])).rows;
    const loans = [];
    for (const l of rows) {
      const pays = (
        await db.query(
          `SELECT p.id, p.pay_date, p.amount_cents, p.extra, p.interest_cents, p.principal_cents, a.code, a.name, EXISTS (SELECT 1 FROM bank_lines bl WHERE bl.loan_payment_id = p.id) AS on_line
             FROM loan_payments p JOIN ledger_accounts a ON a.id = p.account_id WHERE p.loan_id = $1 AND p.deleted_at IS NULL ORDER BY p.pay_date, p.created_at, p.id`,
          [l.id],
        )
      ).rows.map((p) => ({ id: p.id, date: p.pay_date, cents: Number(p.amount_cents), extra: p.extra, interestCents: Number(p.interest_cents), principalCents: Number(p.principal_cents), account: `${p.code} ${p.name}`, onBankLine: p.on_line }));
      const terms = { principalCents: Number(l.principal_cents), rateBps: l.rate_bps, termMonths: l.term_months, firstPaymentDate: l.first_payment_date };
      const schedule = loanSchedule(terms, Number(l.payment_cents));
      const balance = terms.principalCents - pays.reduce((t, p) => t + p.principalCents, 0);
      const regular = pays.filter((p) => !p.extra).length;
      const next = balance > 0 ? (schedule[regular] ?? null) : null;
      loans.push({
        id: l.id,
        name: dec(l.name_enc),
        startDate: l.start_date,
        ...terms,
        paymentCents: Number(l.payment_cents),
        receivedAccountId: l.received_account_id,
        receivedAccount: await label(l.received_account_id),
        balanceCents: balance,
        interestThisYearCents: pays.filter((p) => p.date.startsWith(year)).reduce((t, p) => t + p.interestCents, 0),
        next: next ? { date: next.date, cents: Math.min(Number(l.payment_cents), next.paymentCents) } : null,
        payments: pays,
        schedule,
      });
    }
    await recordAudit(db, { action: "loan.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, ip: req.ip, metadata: { count: loans.length } });
    return { loans, balanceCents: loans.reduce((t, l) => t + l.balanceCents, 0), interestThisYearCents: loans.reduce((t, l) => t + l.interestThisYearCents, 0) };
  });

  const checkLoan = async (c: PoolClient, businessId: string, b: z.infer<typeof loanBody>) => {
    if (b.firstPaymentDate < b.startDate) throw new HttpError(400, "The first payment can't be before the loan starts.");
    const payment = b.paymentCents ?? loanPayment(b);
    if (b.paymentCents && loanSchedule({ ...b }, payment).at(-1)?.balanceCents !== 0) throw new HttpError(400, `A payment of ${money(payment)} doesn't cover the interest. Leave it empty to work it out.`);
    if (b.receivedAccountId) {
      const a = await payFromAccount(c, businessId, b.receivedAccountId);
      if (a.type !== "asset") throw new HttpError(400, "Choose the bank account the money went into.");
      await assertOpen(c, businessId, b.startDate);
    }
    return payment;
  };

  app.post<{ Params: { id: string } }>("/api/businesses/:id/loans", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = loanBody.parse(req.body);
    const id = await tx(async (c) => {
      const payment = await checkLoan(c, m.businessId, b);
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO loans (business_id, name_enc, start_date, principal_cents, rate_bps, term_months, first_payment_date, payment_cents, received_account_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [m.businessId, crypto.encrypt(b.name), b.startDate, b.principalCents, b.rateBps, b.termMonths, b.firstPaymentDate, payment, b.receivedAccountId, m.userId],
        )
      ).rows[0]!.id;
      await syncLoan(c, crypto, m.businessId, id, m.userId);
      return id;
    });
    await recordAudit(db, { action: "loan.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "loan", resourceId: id, ip: req.ip, metadata: { principalCents: b.principalCents, rateBps: b.rateBps, termMonths: b.termMonths } });
    return reply.status(201).send({ id });
  });

  const ownLoan = async (c: PoolClient, businessId: string, loanId: string) => {
    const l = (await c.query("SELECT * FROM loans WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL FOR UPDATE", [loanId, businessId])).rows[0];
    if (!l) throw new HttpError(404, "not_found");
    return l;
  };

  app.put<{ Params: { id: string; loanId: string } }>("/api/businesses/:id/loans/:loanId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const loanId = uuidParam(req.params.loanId);
    const b = loanBody.parse(req.body);
    await tx(async (c) => {
      const was = await ownLoan(c, m.businessId, loanId);
      if (was.received_account_id) await assertOpen(c, m.businessId, was.start_date);
      const payment = await checkLoan(c, m.businessId, b);
      await c.query(
        "UPDATE loans SET name_enc = $2, start_date = $3, principal_cents = $4, rate_bps = $5, term_months = $6, first_payment_date = $7, payment_cents = $8, received_account_id = $9, updated_at = now() WHERE id = $1",
        [loanId, crypto.encrypt(b.name), b.startDate, b.principalCents, b.rateBps, b.termMonths, b.firstPaymentDate, payment, b.receivedAccountId],
      );
      await syncLoan(c, crypto, m.businessId, loanId, m.userId);
    });
    await recordAudit(db, { action: "loan.update", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "loan", resourceId: loanId, ip: req.ip, metadata: { principalCents: b.principalCents, rateBps: b.rateBps } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; loanId: string } }>("/api/businesses/:id/loans/:loanId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const loanId = uuidParam(req.params.loanId);
    await tx(async (c) => {
      const was = await ownLoan(c, m.businessId, loanId);
      if ((await c.query("SELECT 1 FROM loan_payments WHERE loan_id = $1 AND deleted_at IS NULL", [loanId])).rowCount) throw new HttpError(409, "Remove the payments on this loan first.");
      if (was.received_account_id) await assertOpen(c, m.businessId, was.start_date);
      await c.query("UPDATE loans SET deleted_at = now() WHERE id = $1", [loanId]);
      await syncLoan(c, crypto, m.businessId, loanId, m.userId);
    });
    await recordAudit(db, { action: "loan.delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "loan", resourceId: loanId, ip: req.ip });
    return { ok: true };
  });

  app.post<{ Params: { id: string; loanId: string } }>("/api/businesses/:id/loans/:loanId/payments", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const loanId = uuidParam(req.params.loanId);
    const b = z.object({ date: day, amountCents: cents, accountId: z.uuid({ message: "Choose the account it was paid from." }), extra: z.boolean().default(false) }).parse(req.body);
    const id = await tx((c) => addLoanPayment(c, crypto, m.businessId, loanId, { date: b.date, cents: b.amountCents, accountId: b.accountId, extra: b.extra }, m.userId));
    const split = (await db.query("SELECT interest_cents, principal_cents FROM loan_payments WHERE id = $1", [id])).rows[0];
    await recordAudit(db, { action: "loan.payment_create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "loan", resourceId: loanId, ip: req.ip, metadata: { paymentId: id, amountCents: b.amountCents } });
    return reply.status(201).send({ id, interestCents: Number(split.interest_cents), principalCents: Number(split.principal_cents) });
  });

  app.delete<{ Params: { id: string; loanId: string; paymentId: string } }>("/api/businesses/:id/loans/:loanId/payments/:paymentId", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const paymentId = uuidParam(req.params.paymentId);
    if ((await db.query("SELECT 1 FROM bank_lines WHERE loan_payment_id = $1", [paymentId])).rowCount) throw new HttpError(409, "This payment came from a bank line. Undo it on the Bank screen.");
    await tx((c) => removeLoanPayment(c, crypto, m.businessId, paymentId, m.userId));
    await recordAudit(db, { action: "loan.payment_delete", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "loan_payment", resourceId: paymentId, ip: req.ip });
    return { ok: true };
  });
}
