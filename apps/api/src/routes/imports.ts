import { guessLessonServices } from "../lessons.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  EXPENSE_CATEGORY_IDS,
  EXPENSE_METHODS,
  canImport,
  giftCodeForLookup,
  giftExpireYears,
  giftExpiresOn,
  utcToZoned,
  type ImportKind,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireClient } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { inTransaction } from "./scheduling.js";
import { syncExpense, syncGift, syncPackage } from "../ledger.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
const cents = z.number().int().min(0).max(10_000_000);
const key = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * One-button import (owner, 2026-12-10): services, products, packages clients still have, gift
 * certificates not used up, and expenses. Clients, balances and appointments use their own import
 * routes. Things already in the app are skipped, never overwritten; only missing details are filled
 * in (a service or product price of $0). The owner and admins import; bookkeepers import expenses.
 */
export async function registerImports(app: FastifyInstance, { db, crypto }: { db: Db; crypto: FieldCrypto }): Promise<void> {
  async function importer(req: FastifyRequest<{ Params: { id: string } }>, kind: ImportKind) {
    const m = await requireMembership(db, req, req.params.id, null);
    if (!canImport(m.role, kind)) throw new HttpError(403, "forbidden", kind === "expenses" ? "Only the owner, admins and bookkeepers can import expenses." : "Only the owner and admins can import.");
    return m;
  }
  const today = async (businessId: string) => {
    const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
    return utcToZoned(Date.now(), tz).date;
  };

  // ---- Services ------------------------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/import/services", { bodyLimit: 2_000_000 }, async (req) => {
    const m = await importer(req, "services");
    const { services } = z
      .object({
        services: z
          .array(z.object({ name: z.string().trim().min(1).max(120), durationMinutes: z.number().int().min(5).max(720), priceCents: cents }))
          .min(1, "Nothing to import.")
          .max(2000),
      })
      .parse(req.body);
    const added: string[] = [];
    let created = 0, filled = 0, skipped = 0;
    await inTransaction(db, async (c) => {
      const existing = new Map((await c.query<{ id: string; name: string; price_cents: number }>("SELECT id, name, price_cents FROM services WHERE business_id = $1 AND active", [m.businessId])).rows.map((r) => [key(r.name), r]));
      for (const s of services) {
        const have = existing.get(key(s.name));
        if (have) {
          // Already here: only a missing price is filled in.
          if (have.price_cents === 0 && s.priceCents > 0) {
            await c.query("UPDATE services SET price_cents = $2 WHERE id = $1", [have.id, s.priceCents]);
            filled++;
          } else skipped++;
          continue;
        }
        const id = (await c.query<{ id: string }>("INSERT INTO services (business_id, name, duration_minutes, price_cents) VALUES ($1,$2,$3,$4) RETURNING id", [m.businessId, s.name, s.durationMinutes, s.priceCents])).rows[0]!.id;
        existing.set(key(s.name), { id, name: s.name, price_cents: s.priceCents });
        added.push(id);
        created++;
      }
      await guessLessonServices(c, m.businessId, added);
    });
    await recordAudit(db, { action: "service.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "service", ip: req.ip, metadata: { created, filled, skipped } });
    return { created, filled, skipped };
  });

  // ---- Products ------------------------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/import/products", { bodyLimit: 2_000_000 }, async (req) => {
    const m = await importer(req, "products");
    const { products } = z
      .object({ products: z.array(z.object({ name: z.string().trim().min(1).max(120), priceCents: cents })).min(1, "Nothing to import.").max(5000) })
      .parse(req.body);
    let created = 0, filled = 0, skipped = 0;
    await inTransaction(db, async (c) => {
      const existing = new Map((await c.query<{ id: string; name: string; price_cents: number }>("SELECT id, name, price_cents FROM products WHERE business_id = $1 AND active", [m.businessId])).rows.map((r) => [key(r.name), r]));
      for (const p of products) {
        const have = existing.get(key(p.name));
        if (have) {
          if (have.price_cents === 0 && p.priceCents > 0) {
            await c.query("UPDATE products SET price_cents = $2 WHERE id = $1", [have.id, p.priceCents]);
            filled++;
          } else skipped++;
          continue;
        }
        const id = (await c.query<{ id: string }>("INSERT INTO products (business_id, name, price_cents) VALUES ($1,$2,$3) RETURNING id", [m.businessId, p.name, p.priceCents])).rows[0]!.id;
        existing.set(key(p.name), { id, name: p.name, price_cents: p.priceCents });
        created++;
      }
    });
    await recordAudit(db, { action: "product.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "product", ip: req.ip, metadata: { created, filled, skipped } });
    return { created, filled, skipped };
  });

  // ---- Packages clients still have --------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/import/packages", { bodyLimit: 2_000_000 }, async (req) => {
    const m = await importer(req, "packages");
    const { packages } = z
      .object({
        packages: z
          .array(z.object({ clientId: z.uuid(), name: z.string().trim().min(1).max(80), sessionsLeft: z.number().int().min(1).max(1000), valueLeftCents: cents }))
          .min(1, "Nothing to import.")
          .max(5000),
      })
      .parse(req.body);
    for (const id of new Set(packages.map((p) => p.clientId))) await requireClient(db, m, id);
    const day = await today(m.businessId);
    const types = new Map((await db.query<{ id: string; name: string; service_ids: string[] }>("SELECT id, name, service_ids FROM package_types WHERE business_id = $1 AND active", [m.businessId])).rows.map((r) => [key(r.name), r]));
    let created = 0, skipped = 0;
    await inTransaction(db, async (c) => {
      // The same package brought over before (same client and name) is skipped, so a file imported twice does no harm.
      const before = (await c.query<{ client_id: string; name_enc: string }>("SELECT client_id, name_enc FROM client_packages WHERE business_id = $1 AND source = 'opening' AND client_id = ANY($2)", [m.businessId, [...new Set(packages.map((p) => p.clientId))]])).rows;
      const seen = new Set(before.map((r) => `${r.client_id}|${key(crypto.decrypt(r.name_enc))}`));
      for (const p of packages) {
        const k = `${p.clientId}|${key(p.name)}`;
        if (seen.has(k)) {
          skipped++;
          continue;
        }
        seen.add(k);
        const type = types.get(key(p.name));
        const pkg = await c.query<{ id: string }>(
          `INSERT INTO client_packages (business_id, client_id, package_type_id, name_enc, sessions_total, price_cents, service_ids, source, created_by, created_date)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'opening',$8,$9) RETURNING id`,
          [m.businessId, p.clientId, type?.id ?? null, crypto.encrypt(p.name), p.sessionsLeft, p.valueLeftCents, type?.service_ids ?? [], m.userId, day],
        );
        await syncPackage(c, crypto, m.businessId, pkg.rows[0]!.id, m.userId);
        created++;
      }
    });
    await recordAudit(db, { action: "package.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "client_package", ip: req.ip, metadata: { created, skipped } });
    return { created, skipped };
  });

  // ---- Gift certificates not used up ----------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/import/gifts", { bodyLimit: 2_000_000 }, async (req) => {
    const m = await importer(req, "gifts");
    const { gifts } = z
      .object({
        gifts: z
          .array(
            z.object({
              code: z.string().trim().min(1).max(60),
              balanceCents: z.number().int().min(1).max(10_000_000),
              recipient: z.string().trim().min(1).max(120),
              from: z.string().trim().max(120).default(""),
              email: z.union([z.literal(""), z.email().max(254)]).default(""),
              purchasedOn: date.nullable().default(null),
              expiresOn: date.nullable().default(null),
            }),
          )
          .min(1, "Nothing to import.")
          .max(5000),
      })
      .parse(req.body);
    const day = await today(m.businessId);
    const b = (await db.query<{ state: string | null; y: number | null }>("SELECT state, gift_expire_years AS y FROM businesses WHERE id = $1", [m.businessId])).rows[0]!;
    const years = giftExpireYears(b.state, b.y);
    let created = 0, skipped = 0;
    const unreadable: string[] = [];
    await inTransaction(db, async (c) => {
      for (const g of gifts) {
        const code = giftCodeForLookup(g.code);
        if (!code) {
          unreadable.push(g.code);
          continue;
        }
        // A code this business already has is skipped (another business may use the same code).
        if ((await c.query("SELECT 1 FROM gift_certificates WHERE code_lookup = ANY($1) AND business_id = $2", [crypto.lookups(code), m.businessId])).rowCount) {
          skipped++;
          continue;
        }
        const sold = g.purchasedOn && g.purchasedOn <= day ? g.purchasedOn : day;
        // Its own expiry from the file, else the business's rule from the day it was bought.
        const expires = g.expiresOn ?? giftExpiresOn(sold, years);
        const gift = await c.query<{ id: string }>(
          `INSERT INTO gift_certificates (business_id, code_lookup, code_enc, initial_cents, recipient_name_enc, recipient_email_enc, from_name_enc,
             design, deliver_method, created_by, created_date, expires_on, opening)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'classic','print',$8,$9,$10,true) RETURNING id`,
          [m.businessId, crypto.lookup(code), crypto.encrypt(code), g.balanceCents, crypto.encrypt(g.recipient), g.email ? crypto.encrypt(g.email) : null, crypto.encrypt(g.from), m.userId, sold, expires],
        );
        await syncGift(c, crypto, m.businessId, gift.rows[0]!.id, m.userId);
        created++;
      }
    });
    await recordAudit(db, { action: "gift.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "gift", ip: req.ip, metadata: { created, skipped, unreadable: unreadable.length } });
    return { created, skipped, unreadable };
  });

  // ---- Expenses --------------------------------------------------------------------------------
  app.post<{ Params: { id: string } }>("/api/businesses/:id/import/expenses", { bodyLimit: 5_000_000 }, async (req) => {
    const m = await importer(req, "expenses");
    const { expenses } = z
      .object({
        expenses: z
          .array(
            z.object({
              date,
              amountCents: z.number().int().min(1).max(100_000_000),
              vendor: z.string().trim().max(120).default(""),
              category: z.enum(EXPENSE_CATEGORY_IDS as [string, ...string[]]),
              method: z.enum(EXPENSE_METHODS),
              note: z.string().trim().max(500).default(""),
            }),
          )
          .min(1, "Nothing to import.")
          .max(10000),
      })
      .parse(req.body);
    const dates = expenses.map((e) => e.date).sort();
    let created = 0, skipped = 0;
    await inTransaction(db, async (c) => {
      // The same expense already here (same day, amount and payee) is skipped: a bank file imported twice does no harm.
      const have = (
        await c.query<{ expense_date: string; amount_cents: number; vendor_enc: string | null }>(
          "SELECT expense_date, amount_cents, vendor_enc FROM expenses WHERE business_id = $1 AND deleted_at IS NULL AND expense_date BETWEEN $2 AND $3",
          [m.businessId, dates[0], dates[dates.length - 1]],
        )
      ).rows;
      const seen = new Map<string, number>();
      for (const r of have) {
        const k = `${r.expense_date}|${r.amount_cents}|${key(r.vendor_enc ? crypto.decrypt(r.vendor_enc) : "")}`;
        seen.set(k, (seen.get(k) ?? 0) + 1);
      }
      for (const e of expenses) {
        const k = `${e.date}|${e.amountCents}|${key(e.vendor)}`;
        // Two identical lines in the file are two expenses (two coffees); each one already here cancels one.
        const left = seen.get(k) ?? 0;
        if (left > 0) {
          seen.set(k, left - 1);
          skipped++;
          continue;
        }
        const x = await c.query<{ id: string }>(
          `INSERT INTO expenses (business_id, expense_date, category, amount_cents, method, vendor_enc, note_enc, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [m.businessId, e.date, e.category, e.amountCents, e.method, e.vendor ? crypto.encrypt(e.vendor) : null, e.note ? crypto.encrypt(e.note) : null, m.userId],
        );
        await syncExpense(c, crypto, m.businessId, x.rows[0]!.id, m.userId);
        created++;
      }
    });
    await recordAudit(db, { action: "expense.import", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "expense", ip: req.ip, metadata: { created, skipped } });
    return { created, skipped };
  });
}
