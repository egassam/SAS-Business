import type { PoolClient } from "pg";
import { randomBytes } from "node:crypto";
import { addDays, minutesUntil, surchargeLabel, utcToZoned } from "@sas/core";
import { recordAudit } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { classPackEmail, classReminderEmail, mailSettings, sendClientMail } from "./email.js";
import { publicBase } from "./intake-links.js";
import { syncSale } from "./ledger.js";
import { memberLink } from "./routes/membership-billing.js";
import type { StripeApi, StripeIntent } from "./stripe.js";

/**
 * Class packs and class reminders (owner, 2026-12-17).
 *
 * - A pack is for one person (its client). Classes left = the pack's classes, less bookings that hold one (booked,
 *   waiting, attended, a late cancel or no-show not waived), less classes refunded or kept.
 * - Books: buying a pack is a sale of a "package" line (owed to the client). Each class used is a sale on the
 *   class's date paid from the pack (income; the amount owed goes down), made once the date comes and taken
 *   back if the booking is cancelled before the cutoff or waived. Refunding unused classes is a refund on the
 *   purchase sale. Classes not used by the expiry date are kept: a sale paid from the pack on that date.
 * - Each class's value is its share of the price, rounded so all of a pack's classes add up to the price.
 *
 * Client names and emails are encrypted; every change is audited with ids only. Emails leave out the class's
 * and the pack's names where HIPAA applies. Stripe gets amounts and our ids only.
 */

type Q = Pick<PoolClient, "query">;

export interface PackRow {
  id: string; business_id: string; type_id: string | null; client_id: string; name: string; classes: number; price_cents: number; fee_bps: number; fee_cents: number;
  bought_on: string; expires_on: string | null; status: "paying" | "active" | "closed" | "failed"; pay: "card" | "desk"; payment_intent_id: string | null; sale_id: string | null;
  refunded_classes: number; refund_cents: number; kept_classes: number; kept_sale_id: string | null; closed_on: string | null; low_emailed_at: Date | null; expiry_emailed_at: Date | null;
  created_at: Date;
}

/** Booking statuses that hold one of a pack's classes (unless waived). */
export const PACK_HOLDS = ["paying", "booked", "waitlist", "attended", "late_cancel", "no_show"];
/** Booking statuses that use a class once the class's date comes. */
const PACK_USES = ["booked", "attended", "late_cancel", "no_show"];

const todayIn = async (q: Q, businessId: string) =>
  utcToZoned(Date.now(), (await q.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone);

/** Classes left in a pack (what can still be booked). */
export async function packLeft(q: Q, packId: string): Promise<number> {
  const r = (
    await q.query<{ classes: number; refunded_classes: number; kept_classes: number; held: number }>(
      `SELECT p.classes, p.refunded_classes, p.kept_classes,
              (SELECT COUNT(*) FROM class_bookings cb WHERE cb.pack_id = p.id AND NOT cb.pack_waived AND cb.status = ANY($2)
                 AND NOT (cb.status = 'paying' AND cb.created_at <= now() - interval '30 minutes'))::int AS held
         FROM class_packs p WHERE p.id = $1`,
      [packId, PACK_HOLDS],
    )
  ).rows[0];
  return r ? Math.max(0, r.classes - r.held - r.refunded_classes - r.kept_classes) : 0;
}

/** Money still owed on a pack: the price less classes used, refunds and what was kept. */
export async function packOwedCents(q: Q, packId: string): Promise<number> {
  const r = (
    await q.query<{ price_cents: number; refund_cents: number; used: number; kept: number; status: string }>(
      `SELECT p.price_cents, p.refund_cents, p.status,
              COALESCE((SELECT SUM(s.total_cents) FROM class_bookings cb JOIN sales s ON s.id = cb.use_sale_id WHERE cb.pack_id = p.id), 0)::int AS used,
              COALESCE((SELECT total_cents FROM sales WHERE id = p.kept_sale_id), 0)::int AS kept
         FROM class_packs p WHERE p.id = $1`,
      [packId],
    )
  ).rows[0];
  if (!r || (r.status !== "active" && r.status !== "closed")) return 0;
  return Math.max(0, r.price_cents - r.used - r.refund_cents - r.kept);
}

/** Adds a sale (with its lines and payments) and puts it in the books. Lines of kind "surcharge" are left out of the subtotal. */
export async function addSale(
  c: Q,
  crypto: FieldCrypto,
  businessId: string,
  o: { clientId: string; date: string; lines: Array<{ kind: "package" | "custom" | "surcharge"; name: string; cents: number }>; payments: Array<{ method: string; cents: number; reference?: string }>; userId: string | null },
): Promise<string> {
  const owner = o.userId ?? (await c.query<{ user_id: string }>("SELECT user_id FROM memberships WHERE business_id = $1 AND role = 'owner' ORDER BY created_at LIMIT 1", [businessId])).rows[0]!.user_id;
  const total = o.lines.reduce((t, l) => t + l.cents, 0);
  const subtotal = o.lines.filter((l) => l.kind !== "surcharge").reduce((t, l) => t + l.cents, 0);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`sales:${businessId}`]);
  const receipt = (await c.query<{ n: number }>("SELECT COALESCE(MAX(receipt_number), 0) + 1 AS n FROM sales WHERE business_id = $1", [businessId])).rows[0]!.n;
  const saleId = (
    await c.query<{ id: string }>(
      `INSERT INTO sales (business_id, receipt_number, client_id, sale_date, subtotal_cents, discount_cents, order_discount_cents, tax_rate_bps, tax_cents, tip_cents, total_cents, change_cents, created_by)
       VALUES ($1,$2,$3,$4,$5,0,0,0,0,0,$6,0,$7) RETURNING id`,
      [businessId, receipt, o.clientId, o.date, subtotal, total, owner],
    )
  ).rows[0]!.id;
  for (const [i, l] of o.lines.entries()) {
    await c.query("INSERT INTO sale_lines (sale_id, position, kind, name_enc, unit_cents, quantity, taxable) VALUES ($1,$2,$3,$4,$5,1,false)", [saleId, i, l.kind, crypto.encrypt(l.name), l.cents]);
  }
  for (const p of o.payments) {
    await c.query("INSERT INTO sale_payments (sale_id, method, amount_cents, reference_enc) VALUES ($1,$2,$3,$4)", [saleId, p.method, p.cents, p.reference ? crypto.encrypt(p.reference) : null]);
  }
  await syncSale(c, crypto, businessId, saleId, o.userId);
  return saleId;
}

/** Takes a sale out (its lines, payments and refunds go with it) and its entries out of the books. */
export async function removeSale(c: Q, crypto: FieldCrypto, businessId: string, saleId: string, userId: string | null): Promise<void> {
  await c.query("DELETE FROM sales WHERE id = $1 AND business_id = $2", [saleId, businessId]);
  await syncSale(c, crypto, businessId, saleId, userId);
}

/**
 * Brings one pack booking's class use in line: a sale on the class's date once the date has come (booked,
 * attended, late cancel or no-show, not waived); none otherwise.
 */
export async function syncPackUse(c: Q, crypto: FieldCrypto, bookingId: string, userId: string | null = null): Promise<void> {
  const b = (
    await c.query<{ id: string; business_id: string; client_id: string; pack_id: string | null; status: string; pack_waived: boolean; use_sale_id: string | null; class_date: string }>(
      "SELECT cb.id, cb.business_id, cb.client_id, cb.pack_id, cb.status, cb.pack_waived, cb.use_sale_id, s.class_date FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id WHERE cb.id = $1 FOR UPDATE OF cb",
      [bookingId],
    )
  ).rows[0];
  if (!b) return;
  const today = (await todayIn(c, b.business_id)).date;
  const want = !!b.pack_id && !b.pack_waived && PACK_USES.includes(b.status) && b.class_date <= today;
  if (want && !b.use_sale_id) {
    const p = (await c.query<PackRow>("SELECT * FROM class_packs WHERE id = $1 FOR UPDATE", [b.pack_id])).rows[0];
    if (!p || p.price_cents <= 0) return;
    const before = (await c.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM class_bookings WHERE pack_id = $1 AND use_sale_id IS NOT NULL", [p.id])).rows[0]!.n;
    const share = (n: number) => Math.round((p.price_cents * Math.min(n, p.classes)) / p.classes);
    // Never more than what is still owed on the pack.
    const cents = Math.min(share(before + 1) - share(before), await packOwedCents(c, p.id));
    if (cents <= 0) return;
    const saleId = await addSale(c, crypto, b.business_id, {
      clientId: b.client_id, date: b.class_date, userId,
      lines: [{ kind: "custom", name: "Group class (class pack)", cents }], payments: [{ method: "package", cents }],
    });
    await c.query("UPDATE class_bookings SET use_sale_id = $2 WHERE id = $1", [b.id, saleId]);
  } else if (!want && b.use_sale_id) {
    await c.query("UPDATE class_bookings SET use_sale_id = NULL WHERE id = $1", [b.id]);
    await removeSale(c, crypto, b.business_id, b.use_sale_id, userId);
  }
}

async function inTx<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/** Every pack booking whose class use isn't in the books as it should be (each in its own transaction). */
export async function syncAllPackUses(db: Db, crypto: FieldCrypto): Promise<number> {
  const rows = (
    await db.query<{ id: string }>(
      `SELECT cb.id FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id JOIN class_packs p ON p.id = cb.pack_id JOIN businesses b ON b.id = cb.business_id
        WHERE p.price_cents > 0 AND (
          (cb.use_sale_id IS NULL AND NOT cb.pack_waived AND cb.status = ANY($1) AND s.class_date <= to_char(now() AT TIME ZONE b.timezone, 'YYYY-MM-DD'))
          OR (cb.use_sale_id IS NOT NULL AND (cb.pack_waived OR NOT cb.status = ANY($1)))
        ) LIMIT 500`,
      [PACK_USES],
    )
  ).rows;
  let n = 0;
  for (const r of rows) {
    try {
      await inTx(db, (c) => syncPackUse(c, crypto, r.id));
      n++;
    } catch {
      // Tried again on the next run.
    }
  }
  return n;
}

/**
 * Packs whose last day has passed: classes not used are kept (income on the expiry date, a sale paid from the
 * pack), and the pack closes. Bookings still waiting on a waitlist from the pack are let go.
 */
export async function expirePacks(db: Db, crypto: FieldCrypto): Promise<number> {
  const rows = (
    await db.query<{ id: string }>(
      `SELECT p.id FROM class_packs p JOIN businesses b ON b.id = p.business_id
        WHERE p.status = 'active' AND p.expires_on IS NOT NULL AND p.expires_on < to_char(now() AT TIME ZONE b.timezone, 'YYYY-MM-DD') LIMIT 200`,
    )
  ).rows;
  let n = 0;
  for (const r of rows) {
    try {
      const done = await inTx(db, async (c) => {
        const p = (await c.query<PackRow>("SELECT * FROM class_packs WHERE id = $1 FOR UPDATE", [r.id])).rows[0]!;
        if (p.status !== "active") return null;
        await c.query("UPDATE class_bookings SET status = 'cancelled', changed_at = now() WHERE pack_id = $1 AND status IN ('waitlist','paying')", [p.id]);
        const bookings = (await c.query<{ id: string }>("SELECT id FROM class_bookings WHERE pack_id = $1", [p.id])).rows;
        for (const b of bookings) await syncPackUse(c, crypto, b.id);
        const used = (await c.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM class_bookings WHERE pack_id = $1 AND NOT pack_waived AND status = ANY($2)", [p.id, PACK_USES])).rows[0]!.n;
        const keptClasses = Math.max(0, p.classes - used - p.refunded_classes);
        const keptCents = await packOwedCents(c, p.id);
        let keptSale: string | null = null;
        if (keptCents > 0) {
          keptSale = await addSale(c, crypto, p.business_id, {
            clientId: p.client_id, date: p.expires_on!, userId: null,
            lines: [{ kind: "custom", name: "Class pack expired (unused classes)", cents: keptCents }], payments: [{ method: "package", cents: keptCents }],
          });
        }
        await c.query("UPDATE class_packs SET status = 'closed', kept_classes = $2, kept_sale_id = $3, closed_on = $4 WHERE id = $1", [p.id, keptClasses, keptSale, p.expires_on]);
        return { businessId: p.business_id, keptClasses, keptCents };
      });
      if (done) await recordAudit(db, { action: "class_pack.expire", outcome: "success", actorUserId: null, businessId: done.businessId, resourceType: "class_pack", resourceId: r.id, metadata: { keptClasses: done.keptClasses, keptCents: done.keptCents } });
      n++;
    } catch {
      // Tried again on the next run.
    }
  }
  return n;
}

// ---- Links -------------------------------------------------------------------------------------

async function tokenLink(q: Q, crypto: FieldCrypto, table: "class_packs" | "class_bookings", id: string, base: string | null, path: string): Promise<string | null> {
  const row = (await q.query<{ link_token_enc: string | null }>(`SELECT link_token_enc FROM ${table} WHERE id = $1`, [id])).rows[0];
  if (!row) return null;
  let token = row.link_token_enc ? crypto.decrypt(row.link_token_enc) : null;
  if (!token) {
    token = randomBytes(32).toString("base64url");
    await q.query(`UPDATE ${table} SET link_token_enc = $2, link_token_lookup = $3 WHERE id = $1`, [id, crypto.encrypt(token), crypto.lookup(token)]);
  }
  return base ? `${base}${path}#${token}` : null;
}

/** The private link to a pack's page (made the first time). */
export async function packLink(db: Db | Q, crypto: FieldCrypto, businessId: string, packId: string, publicUrl?: string): Promise<string | null> {
  return tokenLink(db, crypto, "class_packs", packId, await publicBase(db, businessId, publicUrl), "/class-pack");
}

/** The private link to a drop-in's booking (made the first time). */
export async function dropinBookingLink(db: Db | Q, crypto: FieldCrypto, businessId: string, bookingId: string, publicUrl?: string): Promise<string | null> {
  return tokenLink(db, crypto, "class_bookings", bookingId, await publicBase(db, businessId, publicUrl), "/class-booking");
}

/**
 * The link in emails about a booking: the pack's page, the membership page for the person who pays for it, or only this one
 * booking. Someone else on the plan never gets the payer's link: it opens the card, the payments and cancelling (owner, 2026-12-23).
 */
export async function bookingLink(db: Db, crypto: FieldCrypto, b: { id: string; business_id: string; client_id: string; account_id: string | null; pack_id: string | null }, publicUrl?: string): Promise<string | null> {
  if (b.pack_id) return packLink(db, crypto, b.business_id, b.pack_id, publicUrl);
  if (b.account_id && (await paysFor(db, b.account_id, b.client_id))) return memberLink(db, crypto, b.business_id, b.account_id, publicUrl);
  return dropinBookingLink(db, crypto, b.business_id, b.id, publicUrl);
}

export const paysFor = async (q: Q, accountId: string, clientId: string): Promise<boolean> =>
  !!(await q.query("SELECT 1 FROM member_accounts WHERE id = $1 AND client_id = $2", [accountId, clientId])).rowCount;

/** Where to buy another pack: the public class page, when it's on. */
async function buyLink(db: Db, businessId: string, publicUrl?: string): Promise<string | null> {
  const b = (await db.query<{ booking_slug: string | null; classes_online: boolean }>("SELECT booking_slug, classes_online FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b?.classes_online || !b.booking_slug) return null;
  const base = await publicBase(db, businessId, publicUrl);
  return base ? `${base}/book-class/${b.booking_slug}` : null;
}

// ---- Emails -------------------------------------------------------------------------------------

async function logAndSend(db: Db, crypto: FieldCrypto, businessId: string, clientId: string, kind: string, build: (name: string) => { subject: string; text: string; html: string }): Promise<boolean> {
  const c = (await db.query<{ email_enc: string | null; name_enc: string }>("SELECT email_enc, name_enc FROM clients WHERE id = $1", [clientId])).rows[0];
  const to = c?.email_enc ? crypto.decrypt(c.email_enc).trim() : "";
  const mail = await mailSettings(db, crypto, businessId);
  if (!c || !to || !mail) return false;
  const msg = build(crypto.decrypt(c.name_enc));
  const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, client_id, status, attempts) VALUES ($1,$2,$3,'sending',1) RETURNING id", [businessId, kind, clientId])).rows[0]!.id;
  try {
    await sendClientMail(mail, to, msg.subject, msg.text, msg.html);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    return true;
  } catch {
    await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
    return false;
  }
}

const bizName = async (db: Db, businessId: string) => {
  const b = (await db.query<{ name: string; display_name: string | null; hipaa: boolean }>("SELECT name, display_name, hipaa FROM businesses WHERE id = $1", [businessId])).rows[0]!;
  return { name: b.display_name || b.name, hipaa: b.hipaa };
};

/** Emails a pack's purchase, with the private link (best effort, logged). */
export async function emailPackBought(db: Db, crypto: FieldCrypto, packId: string, publicUrl?: string): Promise<boolean> {
  const p = (await db.query<PackRow>("SELECT * FROM class_packs WHERE id = $1", [packId])).rows[0];
  if (!p || p.status !== "active") return false;
  const biz = await bizName(db, p.business_id);
  const link = await packLink(db, crypto, p.business_id, p.id, publicUrl);
  return logAndSend(db, crypto, p.business_id, p.client_id, "class_pack", (name) =>
    classPackEmail("bought", {
      name, business: biz.name, packName: biz.hipaa ? null : p.name, classes: p.classes, left: p.classes, expiresOn: p.expires_on, link, buyLink: null,
      paidCents: p.sale_id ? p.price_cents + p.fee_cents : 0,
    }),
  );
}

/** "1 class left" and "expires in 7 days" emails, once each per pack. */
export async function sendPackNotices(db: Db, crypto: FieldCrypto, publicUrl?: string): Promise<{ sent: number }> {
  let sent = 0;
  const packs = (
    await db.query<PackRow & { today: string }>(
      `SELECT p.*, to_char(now() AT TIME ZONE b.timezone, 'YYYY-MM-DD') AS today FROM class_packs p JOIN businesses b ON b.id = p.business_id
        WHERE p.status = 'active' AND b.closed_at IS NULL AND (p.low_emailed_at IS NULL OR (p.expires_on IS NOT NULL AND p.expiry_emailed_at IS NULL)) LIMIT 500`,
    )
  ).rows;
  for (const p of packs) {
    const left = await packLeft(db, p.id);
    const expiringSoon = !!p.expires_on && p.expiry_emailed_at === null && p.expires_on >= p.today && addDays(p.today, 7) >= p.expires_on;
    const low = p.low_emailed_at === null && p.classes > 1 && left === 1;
    if (!expiringSoon && !low) continue;
    const biz = await bizName(db, p.business_id);
    const link = await packLink(db, crypto, p.business_id, p.id, publicUrl);
    const buy = await buyLink(db, p.business_id, publicUrl);
    const base = { business: biz.name, packName: biz.hipaa ? null : p.name, classes: p.classes, left, expiresOn: p.expires_on, link, buyLink: buy };
    if (low) {
      // Claimed first so two runs never send it twice.
      const claim = await db.query("UPDATE class_packs SET low_emailed_at = now() WHERE id = $1 AND low_emailed_at IS NULL", [p.id]);
      if (claim.rowCount && (await logAndSend(db, crypto, p.business_id, p.client_id, "class_pack_low", (name) => classPackEmail("low", { name, ...base })))) sent++;
    }
    if (expiringSoon) {
      const claim = await db.query("UPDATE class_packs SET expiry_emailed_at = now() WHERE id = $1 AND expiry_emailed_at IS NULL", [p.id]);
      // Nothing left to use: no need to warn (it's marked so it isn't checked again).
      if (claim.rowCount && left > 0 && (await logAndSend(db, crypto, p.business_id, p.client_id, "class_pack_expiring", (name) => classPackEmail("expiring", { name, ...base })))) sent++;
    }
  }
  return { sent };
}

/**
 * Class reminders: everyone booked (members, drop-ins, pack holders), the owner's hours before class. Someone who
 * booked (or got a spot) inside those hours already had an email, so they aren't reminded. The waitlist isn't.
 */
export async function sendClassReminders(db: Db, crypto: FieldCrypto, publicUrl?: string): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  const rows = (
    await db.query<{
      id: string; business_id: string; client_id: string; kind: string; account_id: string | null; pack_id: string | null; class_date: string; start_minute: number;
      class_name: string; hours: number; timezone: string; hipaa: boolean; name: string; display_name: string | null; cancel_hours: number; since: Date;
    }>(
      `SELECT cb.id, cb.business_id, cb.client_id, cb.kind, cb.account_id, cb.pack_id, s.class_date, COALESCE(s.start_minute, g.start_minute) AS start_minute,
              g.name AS class_name, b.class_reminder_hours AS hours, b.timezone, b.hipaa, b.name, b.display_name, b.class_cancel_hours AS cancel_hours,
              GREATEST(cb.created_at, COALESCE(cb.changed_at, cb.created_at)) AS since
         FROM class_bookings cb JOIN class_sessions s ON s.id = cb.session_id JOIN gym_classes g ON g.id = s.class_id JOIN businesses b ON b.id = cb.business_id
        WHERE cb.status = 'booked' AND cb.reminded_at IS NULL AND s.cancelled_at IS NULL AND b.closed_at IS NULL AND b.class_reminder_hours > 0
          AND s.class_date BETWEEN to_char(now() AT TIME ZONE b.timezone - interval '1 day', 'YYYY-MM-DD') AND to_char(now() AT TIME ZONE b.timezone + interval '8 days', 'YYYY-MM-DD')
        LIMIT 1000`,
    )
  ).rows;
  for (const r of rows) {
    const now = utcToZoned(Date.now(), r.timezone);
    const until = minutesUntil(r.class_date, r.start_minute, now);
    if (until > r.hours * 60) continue;
    // Claimed first so two runs never send it twice.
    const claim = await db.query("UPDATE class_bookings SET reminded_at = now() WHERE id = $1 AND reminded_at IS NULL", [r.id]);
    if (!claim.rowCount) continue;
    // Started already, or booked inside the reminder hours: no reminder.
    const windowOpened = Date.now() - (r.hours * 60 - until) * 60_000;
    if (until <= 0 || new Date(r.since).getTime() > windowOpened) continue;
    const link = await bookingLink(db, crypto, r, publicUrl);
    const ok = await logAndSend(db, crypto, r.business_id, r.client_id, "class_reminder", (name) =>
      classReminderEmail({
        name, business: r.display_name || r.name, className: r.hipaa ? null : r.class_name, date: r.class_date, minute: r.start_minute, link, cancelHours: r.cancel_hours, fromPack: !!r.pack_id,
      }),
    ).catch(() => false);
    if (ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

// ---- Online purchase --------------------------------------------------------------------------------

/**
 * Records a pack paid online (the sale, and the pack made active), exactly once, and emails the private link.
 * Returns the pack's status afterwards.
 */
export async function settlePack(db: Db, crypto: FieldCrypto, packId: string, intent: StripeIntent, publicUrl?: string): Promise<"active" | "action" | "failed"> {
  if (intent.status === "requires_action" || intent.status === "processing") return "action";
  if (intent.status !== "succeeded") {
    await db.query("UPDATE class_packs SET status = 'failed' WHERE id = $1 AND status = 'paying'", [packId]);
    return "failed";
  }
  const done = await inTx(db, async (c) => {
    const p = (await c.query<PackRow>("SELECT * FROM class_packs WHERE id = $1 FOR UPDATE", [packId])).rows[0]!;
    if (p.sale_id) return false;
    if (intent.id !== p.payment_intent_id || intent.amount !== p.price_cents + p.fee_cents) throw new Error("payment does not match the pack");
    const today = (await todayIn(c, p.business_id)).date;
    const saleId = await addSale(c, crypto, p.business_id, {
      clientId: p.client_id, date: today, userId: null,
      lines: [{ kind: "package", name: `Class pack: ${p.name} (online)`, cents: p.price_cents }, ...(p.fee_cents ? [{ kind: "surcharge" as const, name: p.fee_bps ? surchargeLabel(p.fee_bps) : "Credit card surcharge", cents: p.fee_cents }] : [])],
      payments: [{ method: "card_online", cents: p.price_cents + p.fee_cents, reference: intent.id }],
    });
    await c.query("UPDATE class_packs SET status = 'active', sale_id = $2 WHERE id = $1", [packId, saleId]);
    return true;
  });
  if (done) {
    const p = (await db.query<{ business_id: string }>("SELECT business_id FROM class_packs WHERE id = $1", [packId])).rows[0]!;
    await recordAudit(db, { action: "class_pack.buy", outcome: "success", actorUserId: null, businessId: p.business_id, resourceType: "class_pack", resourceId: packId, metadata: { by: "online" } });
    await emailPackBought(db, crypto, packId, publicUrl).catch(() => false);
  }
  return "active";
}

/** Online pack payments whose buyer left during the bank's check: finished from Stripe's answer, or closed after an hour. */
export async function checkWaitingPackPayments(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string): Promise<{ paid: number; failed: number }> {
  const rows = (
    await db.query<{ id: string; payment_intent_id: string; stripe_secret_enc: string | null; old: boolean }>(
      `SELECT p.id, p.payment_intent_id, b.stripe_secret_enc, p.created_at < now() - interval '1 hour' AS old FROM class_packs p JOIN businesses b ON b.id = p.business_id
        WHERE p.status = 'paying' AND p.payment_intent_id IS NOT NULL AND p.created_at < now() - interval '10 minutes' LIMIT 50`,
    )
  ).rows;
  let paid = 0;
  let failed = 0;
  for (const r of rows) {
    if (!r.stripe_secret_enc) continue;
    try {
      const intent = await stripe.intent(crypto.decrypt(r.stripe_secret_enc), r.payment_intent_id);
      const out = await settlePack(db, crypto, r.id, intent, publicUrl);
      if (out === "active") paid++;
      else if (out === "failed" || r.old) {
        if (out !== "failed") await db.query("UPDATE class_packs SET status = 'failed' WHERE id = $1 AND status = 'paying'", [r.id]);
        failed++;
      }
    } catch {
      // Tried again on the next run.
    }
  }
  return { paid, failed };
}
