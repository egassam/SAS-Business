import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import { ACCOUNT_TYPES, can, newAccountCode, normalizeTin, qbOpeningEntry, utcToZoned, type AccountType, type OpeningLine } from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { assertOpen, ensureChart, ledgerSettings, syncBill, syncInvoice, syncSource } from "../ledger.js";
import { OPENING_LINE } from "./balances.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const amount = z.number().int().min(1).max(1e10);
const uuidParam = (v: string) => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw new HttpError(404, "not_found");
  return r.data;
};
const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The one opening entry a QuickBooks import keeps: importing again replaces it, never adds a second. */
const OPENING_SOURCE = "qb_opening";
const OPENING_ID = "qb";

/**
 * Bringing a business over from QuickBooks Online (Replace QuickBooks part 6, owner's answers 2026-12-16):
 * account balances on the books start date, vendors, and what's still open (unpaid invoices and bills). Each
 * import is a batch: repeats are skipped, opening balances replaced, and the whole batch can be undone. Owner and
 * bookkeeper (finance:write); unpaid invoices also need the client list. Vendor names, emails, phones, addresses,
 * tax IDs and bill numbers are encrypted as in Bills; audits carry ids and counts only.
 */
export function registerQbImport(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): void {
  const member = async (req: Parameters<typeof requireMembership>[1], id: string, need: "finance:read" | "finance:write") => {
    const m = await requireMembership(db, req, id, null);
    if (!can(m.role, need)) throw new HttpError(403, "forbidden", "Only the owner and the bookkeeper can bring in the books from QuickBooks.");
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
  /** A batch of this business that isn't undone, locked for the rest of the transaction. */
  const batchOf = async (c: PoolClient, businessId: string, importId: string) => {
    const b = (await c.query("SELECT id, as_of, undone_at FROM qb_imports WHERE id = $1 AND business_id = $2 FOR UPDATE", [importId, businessId])).rows[0];
    if (!b) throw new HttpError(404, "not_found");
    if (b.undone_at) throw new HttpError(409, "This import was undone. Start a new one.");
    return { id: b.id as string, asOf: b.as_of as string };
  };
  /** Vendors by name (names are encrypted, so matched here). */
  const vendorsByName = async (c: PoolClient, businessId: string) => {
    const out = new Map<string, string>();
    for (const v of (await c.query("SELECT id, name_enc FROM vendors WHERE business_id = $1 AND archived_at IS NULL ORDER BY created_at", [businessId])).rows) {
      const k = norm(dec(v.name_enc));
      if (!out.has(k)) out.set(k, v.id);
    }
    return out;
  };

  /** Starts an import on a books start date. */
  app.post<{ Params: { id: string } }>("/api/businesses/:id/qb-imports", async (req, reply) => {
    const m = await member(req, req.params.id, "finance:write");
    const b = z.object({ asOf: day }).parse(req.body);
    const tz = (await db.query("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0].timezone;
    if (b.asOf > utcToZoned(Date.now(), tz).date) throw new HttpError(400, "The start date can't be in the future.");
    await ensureChart(db, m.businessId);
    await assertOpen(db, m.businessId, b.asOf);
    const id = (await db.query<{ id: string }>("INSERT INTO qb_imports (business_id, as_of, created_by) VALUES ($1, $2, $3) RETURNING id", [m.businessId, b.asOf, m.userId])).rows[0]!.id;
    await recordAudit(db, { action: "qb_import.start", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: id, ip: req.ip });
    return reply.status(201).send({ id });
  });

  /**
   * The accounts, as the person matched them (an account of theirs, or a new one), and with balances the opening
   * entry on the start date: income and expenses go into retained earnings; money clients owe and bills to pay
   * come from the unpaid invoices and bills.
   */
  app.post<{ Params: { id: string; importId: string } }>("/api/businesses/:id/qb-imports/:importId/accounts", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const importId = uuidParam(req.params.importId);
    const b = z
      .object({
        withBalances: z.boolean(),
        accounts: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(100),
              number: z.string().trim().max(10).default(""),
              /** One of the business's accounts, or null for a new one of `type`. */
              accountId: z.uuid().nullable(),
              type: z.enum(ACCOUNT_TYPES).optional(),
              cents: z.number().int().min(-1e12).max(1e12).default(0),
            }),
          )
          .min(1, "Nothing to import.")
          .max(1000),
      })
      .parse(req.body);
    const out = await tx(async (c) => {
      const batch = await batchOf(c, m.businessId, importId);
      await ensureChart(c, m.businessId);
      const all = (await c.query("SELECT id, code, name, type, key, hidden FROM ledger_accounts WHERE business_id = $1", [m.businessId])).rows;
      const byId = new Map(all.map((a) => [a.id as string, a]));
      const used = new Set(all.map((a) => a.code as string));
      const byName = new Map(all.map((a) => [`${a.type}|${norm(a.name)}`, a]));
      let added = 0;
      let matched = 0;
      const lines: OpeningLine[] = [];
      for (const a of b.accounts) {
        let acct = a.accountId ? byId.get(a.accountId) : undefined;
        if (a.accountId && !acct) throw new HttpError(400, "One of the accounts chosen isn't in your chart of accounts.");
        if (!acct) {
          if (!a.type) throw new HttpError(400, `Choose a kind of account for ${a.name}.`);
          // Added already (this import run twice, or two files naming it): use that one.
          acct = byName.get(`${a.type}|${norm(a.name)}`);
          if (!acct) {
            const code = newAccountCode(a.type as AccountType, a.number, used);
            used.add(code);
            acct = (
              await c.query("INSERT INTO ledger_accounts (business_id, code, name, type, qb_import_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, code, name, type, key, hidden", [
                m.businessId, code, a.name, a.type, batch.id,
              ])
            ).rows[0];
            byId.set(acct.id, acct);
            byName.set(`${acct.type}|${norm(acct.name)}`, acct);
            added++;
          } else matched++;
        } else matched++;
        if (acct.hidden) await c.query("UPDATE ledger_accounts SET hidden = false WHERE id = $1", [acct.id]);
        if (b.withBalances && a.cents) lines.push({ account: acct.id, type: acct.type, key: acct.key, cents: a.cents });
      }
      let opening = { foldedCents: 0, receivableCents: 0, payableCents: 0, posted: false };
      if (b.withBalances) {
        const o = qbOpeningEntry(batch.asOf, lines);
        await syncSource(c, crypto, m.businessId, OPENING_SOURCE, OPENING_ID, o.entry, m.userId);
        await c.query("UPDATE qb_imports SET opening = false WHERE business_id = $1", [m.businessId]);
        await c.query("UPDATE qb_imports SET opening = true WHERE id = $1", [batch.id]);
        const s = await ledgerSettings(c, m.businessId);
        if (!s.booksStart || s.booksStart > batch.asOf) await c.query("UPDATE ledger_settings SET books_start = $2, updated_at = now() WHERE business_id = $1", [m.businessId, batch.asOf]);
        opening = { foldedCents: o.foldedCents, receivableCents: o.receivableCents, payableCents: o.payableCents, posted: !!o.entry };
      }
      return { added, matched, ...opening };
    });
    await recordAudit(db, {
      action: "qb_import.accounts", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: importId, ip: req.ip,
      metadata: { added: out.added, matched: out.matched, opening: out.posted },
    });
    return out;
  });

  /** Vendors: a vendor already in the list (same name) is skipped. */
  app.post<{ Params: { id: string; importId: string } }>("/api/businesses/:id/qb-imports/:importId/vendors", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const importId = uuidParam(req.params.importId);
    const b = z
      .object({
        vendors: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(120),
              email: z.string().trim().max(200).default(""),
              phone: z.string().trim().max(40).default(""),
              address: z.string().trim().max(300).default(""),
              is1099: z.boolean().default(false),
              tin: z.string().trim().max(20).default(""),
            }),
          )
          .min(1, "Nothing to import.")
          .max(5000),
      })
      .parse(req.body);
    const out = await tx(async (c) => {
      const batch = await batchOf(c, m.businessId, importId);
      const have = await vendorsByName(c, m.businessId);
      let added = 0;
      let skipped = 0;
      for (const v of b.vendors) {
        if (have.has(norm(v.name))) {
          skipped++;
          continue;
        }
        const tin = v.tin ? normalizeTin(v.tin) : null;
        const id = (
          await c.query<{ id: string }>(
            "INSERT INTO vendors (business_id, name_enc, email_enc, phone_enc, address_enc, is_1099, tin_enc, tin_last4, created_by, qb_import_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id",
            [m.businessId, crypto.encrypt(v.name), enc(v.email), enc(v.phone), enc(v.address), v.is1099, tin ? crypto.encrypt(tin) : null, tin ? tin.slice(-4) : null, m.userId, batch.id],
          )
        ).rows[0]!.id;
        have.set(norm(v.name), id);
        added++;
      }
      return { added, skipped };
    });
    await recordAudit(db, { action: "qb_import.vendors", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: importId, ip: req.ip, metadata: out });
    return out;
  });

  /**
   * Unpaid bills, each owed from the start date (an expense in the old books, so not one here). A vendor not in the
   * list yet is added. The same vendor and bill number brought over before is skipped.
   */
  app.post<{ Params: { id: string; importId: string } }>("/api/businesses/:id/qb-imports/:importId/bills", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const importId = uuidParam(req.params.importId);
    const b = z
      .object({
        bills: z.array(z.object({ vendor: z.string().trim().min(1).max(120), number: z.string().trim().max(60).default(""), date: day, dueDate: day, cents: amount })).min(1, "Nothing to import.").max(5000),
      })
      .parse(req.body);
    const out = await tx(async (c) => {
      const batch = await batchOf(c, m.businessId, importId);
      const have = await vendorsByName(c, m.businessId);
      // Bills brought over before, by vendor and number.
      const seen = new Set(
        (await c.query("SELECT vendor_id, number_enc FROM bills WHERE business_id = $1 AND opening_date IS NOT NULL AND deleted_at IS NULL", [m.businessId])).rows.map((r) => `${r.vendor_id}|${norm(dec(r.number_enc))}`),
      );
      let added = 0;
      let skipped = 0;
      let vendorsAdded = 0;
      let totalCents = 0;
      for (const x of b.bills) {
        let vendorId = have.get(norm(x.vendor));
        if (!vendorId) {
          vendorId = (
            await c.query<{ id: string }>("INSERT INTO vendors (business_id, name_enc, created_by, qb_import_id) VALUES ($1, $2, $3, $4) RETURNING id", [m.businessId, crypto.encrypt(x.vendor), m.userId, batch.id])
          ).rows[0]!.id;
          have.set(norm(x.vendor), vendorId);
          vendorsAdded++;
        }
        const k = `${vendorId}|${norm(x.number)}`;
        if (x.number && seen.has(k)) {
          skipped++;
          continue;
        }
        seen.add(k);
        const id = (
          await c.query<{ id: string }>(
            "INSERT INTO bills (business_id, vendor_id, bill_date, due_date, number_enc, total_cents, created_by, qb_import_id, opening_date) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
            [m.businessId, vendorId, x.date, x.dueDate < x.date ? x.date : x.dueDate, enc(x.number), x.cents, m.userId, batch.id, batch.asOf],
          )
        ).rows[0]!.id;
        await c.query("INSERT INTO bill_lines (bill_id, position, category, amount_cents) VALUES ($1, 0, 'other', $2)", [id, x.cents]);
        await syncBill(c, crypto, m.businessId, id, m.userId);
        added++;
        totalCents += x.cents;
      }
      return { added, skipped, vendorsAdded, totalCents };
    });
    await recordAudit(db, { action: "qb_import.bills", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: importId, ip: req.ip, metadata: out });
    return out;
  });

  /**
   * Unpaid invoices, matched to clients on the person's device (as with balances): each one owed from the start
   * date, as a balance carried over from QuickBooks (income in the old books). The same client and QuickBooks
   * invoice number brought over before is skipped, and so is a client whose balance was already brought over from
   * a balance report (it would be counted twice).
   */
  app.post<{ Params: { id: string; importId: string } }>("/api/businesses/:id/qb-imports/:importId/invoices", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    if (!can(m.role, "phi:read")) throw new HttpError(403, "forbidden", "Unpaid invoices need the client list, so only the owner can bring them in.");
    const importId = uuidParam(req.params.importId);
    const b = z
      .object({
        invoices: z.array(z.object({ clientId: z.uuid(), number: z.string().trim().max(40).default(""), dueDate: day, cents: amount })).min(1, "Nothing to import.").max(5000),
      })
      .parse(req.body);
    const ids = [...new Set(b.invoices.map((i) => i.clientId))];
    const visible = new Set(
      (await db.query<{ id: string }>(`SELECT c.id FROM clients c WHERE c.business_id = $1 AND c.id = ANY($2) AND ${visibleSql("c", 3)}`, [m.businessId, ids, m.userId])).rows.map((r) => r.id),
    );
    if (visible.size !== ids.length) throw new HttpError(400, "invalid_input", "One of the clients was not found. Import the clients first.");
    const out = await tx(async (c) => {
      const batch = await batchOf(c, m.businessId, importId);
      const before = (await c.query("SELECT client_id, import_ref FROM invoices WHERE business_id = $1 AND opening AND state <> 'void' AND client_id = ANY($2)", [m.businessId, ids])).rows;
      const fromBalances = new Set(before.filter((r) => r.import_ref === null).map((r) => r.client_id as string));
      const seen = new Set(before.filter((r) => r.import_ref !== null).map((r) => `${r.client_id}|${r.import_ref}`));
      const used = (await c.query<{ n: number | null }>("SELECT MAX(number) AS n FROM invoices WHERE business_id = $1", [m.businessId])).rows[0]!.n ?? 0;
      let n = Math.max((await c.query<{ n: number }>("SELECT invoice_next_number AS n FROM businesses WHERE id = $1 FOR UPDATE", [m.businessId])).rows[0]!.n, used + 1);
      let added = 0;
      let skipped = 0;
      let totalCents = 0;
      for (const x of b.invoices) {
        const ref = x.number || `#${added + skipped + 1}-${x.cents}`;
        if (fromBalances.has(x.clientId) || seen.has(`${x.clientId}|${ref}`)) {
          skipped++;
          continue;
        }
        seen.add(`${x.clientId}|${ref}`);
        const id = (
          await c.query<{ id: string }>(
            `INSERT INTO invoices (business_id, client_id, state, number, invoice_date, terms_days, due_date, subtotal_cents, taxable_cents, tax_cents, total_cents, sent_at, opening, created_by, qb_import_id, import_ref)
             VALUES ($1,$2,'sent',$3,$4,0,$5,$6,0,0,$6,now(),true,$7,$8,$9) RETURNING id`,
            [m.businessId, x.clientId, n, batch.asOf, x.dueDate, x.cents, m.userId, batch.id, ref],
          )
        ).rows[0]!.id;
        await c.query("INSERT INTO invoice_lines (invoice_id, position, description_enc, quantity_hundredths, unit_cents, amount_cents, taxable) VALUES ($1,0,$2,100,$3,$3,false)", [
          id, crypto.encrypt(x.number ? `${OPENING_LINE} (QuickBooks invoice ${x.number})` : OPENING_LINE), x.cents,
        ]);
        await syncInvoice(c, crypto, m.businessId, id, m.userId);
        n++;
        added++;
        totalCents += x.cents;
      }
      await c.query("UPDATE businesses SET invoice_next_number = $2 WHERE id = $1", [m.businessId, n]);
      return { added, skipped, totalCents };
    });
    await recordAudit(db, { action: "qb_import.invoices", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: importId, ip: req.ip, metadata: out });
    return out;
  });

  /** What each import brought in, newest first, and whether it can still be undone. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/qb-imports", async (req) => {
    const m = await member(req, req.params.id, "finance:read");
    const rows = (
      await db.query(
        `SELECT q.id, q.as_of, q.opening, q.created_at, q.undone_at,
                (SELECT COUNT(*) FROM ledger_accounts a WHERE a.qb_import_id = q.id)::int AS accounts,
                (SELECT COUNT(*) FROM vendors v WHERE v.qb_import_id = q.id)::int AS vendors,
                (SELECT COUNT(*) FROM bills b WHERE b.qb_import_id = q.id AND b.deleted_at IS NULL)::int AS bills,
                (SELECT COUNT(*) FROM invoices i WHERE i.qb_import_id = q.id AND i.state <> 'void')::int AS invoices,
                (SELECT COUNT(*) FROM bill_payments p JOIN bills b ON b.id = p.bill_id WHERE b.qb_import_id = q.id AND p.deleted_at IS NULL)::int
                  + (SELECT COUNT(*) FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.qb_import_id = q.id AND p.removed_at IS NULL)::int AS payments
           FROM qb_imports q WHERE q.business_id = $1 ORDER BY q.created_at DESC LIMIT 20`,
        [m.businessId],
      )
    ).rows;
    return {
      imports: rows.map((r) => ({
        id: r.id, asOf: r.as_of, opening: r.opening, createdAt: r.created_at, undone: !!r.undone_at,
        accounts: r.accounts, vendors: r.vendors, bills: r.bills, invoices: r.invoices, payments: r.payments,
      })),
    };
  });

  /**
   * Undoes a whole import: its opening balances (if they're the ones in the books), its unpaid invoices (voided)
   * and bills (removed), and the vendors and accounts it added (archived or hidden, unless something else uses
   * them now). Refused once a payment has been recorded on one of its invoices or bills.
   */
  app.post<{ Params: { id: string; importId: string } }>("/api/businesses/:id/qb-imports/:importId/undo", async (req) => {
    const m = await member(req, req.params.id, "finance:write");
    const importId = uuidParam(req.params.importId);
    const out = await tx(async (c) => {
      const q = (await c.query("SELECT id, opening, undone_at FROM qb_imports WHERE id = $1 AND business_id = $2 FOR UPDATE", [importId, m.businessId])).rows[0];
      if (!q) throw new HttpError(404, "not_found");
      if (q.undone_at) throw new HttpError(409, "This import was already undone.");
      const paid =
        (await c.query("SELECT 1 FROM bill_payments p JOIN bills b ON b.id = p.bill_id WHERE b.qb_import_id = $1 AND p.deleted_at IS NULL LIMIT 1", [importId])).rowCount ||
        (await c.query("SELECT 1 FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.qb_import_id = $1 AND p.removed_at IS NULL LIMIT 1", [importId])).rowCount;
      if (paid) throw new HttpError(409, "Payments have been recorded on invoices or bills from this import. Remove those payments first, then undo.");
      const tz = (await c.query("SELECT timezone FROM businesses WHERE id = $1", [m.businessId])).rows[0].timezone;
      const today = utcToZoned(Date.now(), tz).date;
      if (q.opening) await syncSource(c, crypto, m.businessId, OPENING_SOURCE, OPENING_ID, null, m.userId);
      const invoices = (await c.query<{ id: string }>("SELECT id FROM invoices WHERE qb_import_id = $1 AND state <> 'void'", [importId])).rows;
      for (const i of invoices) {
        await c.query("UPDATE invoices SET state = 'void', voided_at = now(), voided_date = $2, updated_at = now() WHERE id = $1", [i.id, today]);
        await syncInvoice(c, crypto, m.businessId, i.id, m.userId);
      }
      const bills = (await c.query<{ id: string }>("SELECT id FROM bills WHERE qb_import_id = $1 AND deleted_at IS NULL", [importId])).rows;
      for (const b of bills) {
        await c.query("UPDATE bills SET deleted_at = now() WHERE id = $1", [b.id]);
        await syncBill(c, crypto, m.businessId, b.id, m.userId);
      }
      // Vendors it added that nothing else uses now.
      const vendors = await c.query(
        `UPDATE vendors v SET archived_at = now() WHERE v.qb_import_id = $1 AND v.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.vendor_id = v.id AND b.deleted_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.vendor_id = v.id)
           AND NOT EXISTS (SELECT 1 FROM bill_repeats r WHERE r.vendor_id = v.id AND r.stopped_at IS NULL)`,
        [importId],
      );
      // Accounts it added that hold nothing still in the books.
      const accounts = await c.query(
        `UPDATE ledger_accounts a SET hidden = true WHERE a.qb_import_id = $1 AND NOT a.hidden
           AND NOT EXISTS (SELECT 1 FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                            WHERE l.account_id = a.id AND e.reversed_by IS NULL AND e.source <> 'reversal')`,
        [importId],
      );
      await c.query("UPDATE qb_imports SET undone_at = now(), undone_by = $2, opening = false WHERE id = $1", [importId, m.userId]);
      return { invoices: invoices.length, bills: bills.length, vendors: vendors.rowCount ?? 0, accounts: accounts.rowCount ?? 0, opening: !!q.opening };
    });
    await recordAudit(db, { action: "qb_import.undo", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "qb_import", resourceId: importId, ip: req.ip, metadata: out });
    return out;
  });
}
