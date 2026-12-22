import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { LATER_PAID_METHODS, can, formatCents, utcToZoned, type LaterReason } from "@sas/core";
import { businessToday } from "./assets.js";
import { recordAudit } from "./audit.js";
import { HttpError, requireMembership } from "./auth.js";
import { HIDDEN_CLIENT, canSeeClient } from "./client-access.js";
import type { Config } from "./config.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailErrorText, mailSettings, sendMail, sendClientMail } from "./email.js";
import { publicBase } from "./intake-links.js";
import { syncSale } from "./ledger.js";
import type { StripeApi } from "./stripe.js";

/**
 * Card, charge later (owner, 2026-12-20). When card payments are down (the card service, the reader or the
 * internet), staff finish the sale with "Card, charge later" and say why. The amount waits as money the client
 * owes, on the "Cards to charge" list, until it's paid: by a pay link (emailed or copied to text, the credit card
 * surcharge applies), at the next visit, or another way. The pay link is emailed by itself the next morning if
 * card payments work again, and the owner gets a short email each morning while any are left.
 * Emails carry the business, the amount and the link: never services, dates or anything about the visit.
 */

type Q = { query: Db["query"] };

/** How long a pay link works. */
export const LATER_LINK_DAYS = 14;
/** The morning emails go out from this hour of the business's day (and the client's not after 8 pm). */
const MORNING_HOUR = 8;
const EVENING_HOUR = 20;

/** Checks for a sale paid with "Card, charge later", before the sale is saved. Returns the problem, if any. */
export async function laterChargeProblem(
  db: Q,
  p: { businessId: string; clientId: string | null; payments: Array<{ method: string; amountCents: number; laterReason?: LaterReason }> },
): Promise<string | null> {
  const later = p.payments.filter((x) => x.method === "later");
  if (!later.length) return null;
  if (later.length > 1) return "Use Card, charge later once on a sale.";
  if (!p.clientId) return "Choose the client: a card to charge later is for a client.";
  if (!later[0]!.laterReason) return "Say why the card can't be charged now.";
  if (later[0]!.amountCents < 50) return "Card payments start at $0.50.";
  const c = (await db.query("SELECT email_enc, phone_enc FROM clients WHERE id = $1 AND business_id = $2", [p.clientId, p.businessId])).rows[0];
  if (!c?.email_enc && !c?.phone_enc) return "Add the client's email or phone first, so they can get the pay link.";
  return null;
}

/** In the sale's transaction: writes the card to charge down. */
export async function addLaterCharge(c: Q, p: { businessId: string; saleId: string; clientId: string; amountCents: number; reason: LaterReason; userId: string }): Promise<string> {
  return (
    await c.query<{ id: string }>(
      "INSERT INTO later_charges (business_id, sale_id, client_id, amount_cents, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [p.businessId, p.saleId, p.clientId, p.amountCents, p.reason, p.userId],
    )
  ).rows[0]!.id;
}

/** A sale whose card is still to charge can't be refunded (there's nothing paid to give back yet). */
export async function hasOpenLaterCharge(c: Q, saleId: string): Promise<boolean> {
  return ((await c.query("SELECT 1 FROM later_charges WHERE sale_id = $1 AND status = 'open'", [saleId])).rowCount ?? 0) > 0;
}

/** Its card was never paid and is written off. */
export async function laterWrittenOff(c: Q, saleId: string): Promise<boolean> {
  return ((await c.query("SELECT 1 FROM later_charges WHERE sale_id = $1 AND status = 'written_off'", [saleId])).rowCount ?? 0) > 0;
}

async function inTx<T>(db: Db, run: (c: import("pg").PoolClient) => Promise<T>): Promise<T> {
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
}

/**
 * The client paid the pay link (called once the card payment is recorded): the card to charge is paid by card,
 * with the surcharge they paid, and the payment goes on its sale (so it can be refunded from the receipt).
 * If staff already marked it paid another way, nothing changes here and the payment waits at checkout to be refunded.
 */
export async function payLaterByCard(db: Db, crypto: FieldCrypto, requestId: string): Promise<void> {
  const done = await inTx(db, async (c) => {
    const r = (await c.query("SELECT later_charge_id, fee_cents, business_id FROM card_requests WHERE id = $1 AND status = 'paid' AND later_charge_id IS NOT NULL", [requestId])).rows[0];
    if (!r) return null;
    const today = await businessToday(c, r.business_id);
    const l = (
      await c.query<{ sale_id: string }>(
        `UPDATE later_charges SET status = 'paid', paid_method = 'card_online', fee_cents = $2, paid_date = $3, paid_at = now(), card_request_id = $4
          WHERE id = $1 AND status = 'open' RETURNING sale_id`,
        [r.later_charge_id, r.fee_cents, today, requestId],
      )
    ).rows[0];
    if (!l) return null;
    await c.query("UPDATE card_requests SET sale_id = $2 WHERE id = $1", [requestId, l.sale_id]);
    await syncSale(c, crypto, r.business_id, l.sale_id, null);
    return { businessId: r.business_id as string, id: r.later_charge_id as string };
  });
  if (done) {
    await recordAudit(db, { action: "later_charge.paid", outcome: "success", actorUserId: null, businessId: done.businessId, resourceType: "later_charge", resourceId: done.id, metadata: { method: "card_online" } });
  }
}

/** The pay link for a card to charge: the open one if it still has a day left, or a new one. */
async function payLink(db: Db, crypto: FieldCrypto, publicUrl: string | undefined, l: { id: string; business_id: string; amount_cents: number }, userId: string | null): Promise<string> {
  const base = await publicBase(db, l.business_id, publicUrl);
  if (!base) throw new HttpError(400, "no_address", "Open the app at the address clients use (not this computer's own address) to make a pay link.");
  const stripe = (await db.query("SELECT stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL AS ok FROM businesses WHERE id = $1", [l.business_id])).rows[0];
  if (!stripe?.ok) throw new HttpError(400, "stripe_not_connected", "Connect Stripe first (More, then Sell gift certificates online) to send pay links.");
  return inTx(db, async (c) => {
    await c.query("SELECT 1 FROM later_charges WHERE id = $1 FOR UPDATE", [l.id]);
    const open = (
      await c.query("SELECT id, status, token_enc FROM card_requests WHERE later_charge_id = $1 AND status IN ('open','paying') AND expires_at > now() + interval '1 day' ORDER BY created_at DESC LIMIT 1", [l.id])
    ).rows[0];
    if (open) return `${base}/card/${crypto.decrypt(open.token_enc)}`;
    const token = randomBytes(24).toString("base64url");
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO card_requests (business_id, amount_cents, token_enc, token_lookup, created_by, later_charge_id, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6, now() + $7 * interval '1 day') RETURNING id`,
        [l.business_id, l.amount_cents, crypto.encrypt(token), crypto.lookup(token), userId, l.id, LATER_LINK_DAYS],
      )
    ).rows[0]!.id;
    await c.query("UPDATE later_charges SET card_request_id = $2 WHERE id = $1", [l.id, id]);
    return `${base}/card/${token}`;
  });
}

/** The client's email with the pay link: the business, the amount and the link, nothing about the visit. */
export function laterChargeEmail(v: { business: string; cents: number; link: string; phone: string | null }) {
  const money = formatCents(v.cents);
  const subject = `${v.business}: finish your card payment`;
  const call = v.phone ? ` Questions? Call us at ${v.phone}.` : "";
  const text =
    `Hello,\n\nWe couldn't charge your card at your visit because card payments weren't working on our side. ` +
    `You can pay the ${money} by card here:\n\n${v.link}\n\nThe link works for ${LATER_LINK_DAYS} days.${call}\n\nThank you,\n${v.business}`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html =
    `<p>Hello,</p><p>We couldn't charge your card at your visit because card payments weren't working on our side. You can pay the ${esc(money)} by card here:</p>` +
    `<p><a href="${esc(v.link)}">Pay ${esc(money)} by card</a></p><p>The link works for ${LATER_LINK_DAYS} days.${esc(call)}</p><p>Thank you,<br>${esc(v.business)}</p>`;
  return { subject, text, html };
}

async function emailLink(db: Db, crypto: FieldCrypto, publicUrl: string | undefined, l: { id: string; business_id: string; amount_cents: number; client_id: string }, userId: string | null): Promise<void> {
  const c = (await db.query("SELECT email_enc FROM clients WHERE id = $1", [l.client_id])).rows[0];
  if (!c?.email_enc) throw new HttpError(400, "no_email", "This client has no email. Copy the pay link and text it instead.");
  const mail = await mailSettings(db, crypto, l.business_id);
  if (!mail) throw new HttpError(400, "email_not_set_up", "Set up email first (More, then Email settings), or copy the pay link and text it.");
  const link = await payLink(db, crypto, publicUrl, l, userId);
  const b = (await db.query("SELECT name, display_name, contact_phone FROM businesses WHERE id = $1", [l.business_id])).rows[0];
  const msg = laterChargeEmail({ business: b.display_name || b.name, cents: l.amount_cents, link, phone: b.contact_phone });
  try {
    await sendClientMail(mail, crypto.decrypt(c.email_enc), msg.subject, msg.text, msg.html);
  } catch (err) {
    throw new HttpError(502, "email_failed", `The email didn't go out: ${mailErrorText(err)}`);
  }
}

export async function registerLaterCharges(app: FastifyInstance, { db, crypto, config }: { db: Db; crypto: FieldCrypto; config: Config }): Promise<void> {
  async function seller(req: Parameters<typeof requireMembership>[1], businessId: string) {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "sales:write")) throw new HttpError(403, "forbidden");
    return m;
  }
  async function own(m: { businessId: string; userId: string }, laterId: string) {
    const id = z.uuid().safeParse(laterId);
    if (!id.success) throw new HttpError(404, "not_found");
    const l = (await db.query("SELECT l.*, s.receipt_number FROM later_charges l JOIN sales s ON s.id = l.sale_id WHERE l.id = $1 AND l.business_id = $2", [id.data, m.businessId])).rows[0];
    if (!l || !(await canSeeClient(db, m.businessId, m.userId, l.client_id))) throw new HttpError(404, "not_found");
    return l;
  }

  /** How many cards are left to charge, and for how much (the home screen). Counts only. */
  app.get<{ Params: { id: string } }>("/api/businesses/:id/later-charges/summary", async (req) => {
    const m = await seller(req, req.params.id);
    const r = (await db.query<{ n: number; c: string }>("SELECT count(*)::int AS n, COALESCE(SUM(amount_cents), 0) AS c FROM later_charges WHERE business_id = $1 AND status = 'open'", [m.businessId])).rows[0]!;
    return { count: r.n, cents: Number(r.c) };
  });

  /** The cards still to charge (all, or one client's for checkout), oldest first. */
  app.get<{ Params: { id: string }; Querystring: { clientId?: string } }>("/api/businesses/:id/later-charges", async (req) => {
    const m = await seller(req, req.params.id);
    const clientId = req.query.clientId ? z.uuid().safeParse(req.query.clientId) : null;
    if (clientId && !clientId.success) throw new HttpError(400, "invalid_input", "Choose a client.");
    if (clientId && !(await canSeeClient(db, m.businessId, m.userId, clientId.data!))) throw new HttpError(404, "not_found");
    const rows = (
      await db.query(
        `SELECT l.id, l.sale_id, l.client_id, l.amount_cents, l.reason, l.created_at, l.emailed_at, l.auto_emailed_at, s.receipt_number, s.sale_date,
                c.name_enc, c.email_enc IS NOT NULL AS has_email, u.name_enc AS by_name_enc,
                (SELECT r.status FROM card_requests r WHERE r.later_charge_id = l.id AND r.status = 'paying' LIMIT 1) AS paying
           FROM later_charges l JOIN sales s ON s.id = l.sale_id JOIN clients c ON c.id = l.client_id LEFT JOIN users u ON u.id = l.created_by
          WHERE l.business_id = $1 AND l.status = 'open' ${clientId ? "AND l.client_id = $2" : ""}
          ORDER BY l.created_at LIMIT 200`,
        clientId ? [m.businessId, clientId.data] : [m.businessId],
      )
    ).rows;
    const showNames = can(m.role, "phi:read");
    const charges = [];
    for (const r of rows) {
      const sees = await canSeeClient(db, m.businessId, m.userId, r.client_id);
      if (clientId && !sees) continue;
      charges.push({
        id: r.id as string,
        saleId: r.sale_id as string,
        receiptNumber: r.receipt_number as number,
        saleDate: r.sale_date as string,
        amountCents: r.amount_cents as number,
        reason: r.reason as LaterReason,
        clientId: sees ? (r.client_id as string) : null,
        clientName: showNames ? (sees ? crypto.decrypt(r.name_enc) : HIDDEN_CLIENT) : null,
        hasEmail: sees && (r.has_email as boolean),
        /** Who took the sale. */
        takenBy: r.by_name_enc ? crypto.decrypt(r.by_name_enc) : "",
        /** When the pay link was last emailed (by staff, or by itself the next morning). */
        emailedAt: (r.emailed_at ?? r.auto_emailed_at ?? null) as string | null,
        /** The client is paying the link right now. */
        paying: !!r.paying,
      });
    }
    await recordAudit(db, {
      action: "later_charge.list", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: clientId ? "client" : "business", resourceId: clientId ? clientId.data! : m.businessId, ip: req.ip,
      metadata: { count: charges.length },
    });
    return { charges };
  });

  /** The pay link, to copy and text (or show): made if there isn't one. */
  app.post<{ Params: { id: string; laterId: string } }>("/api/businesses/:id/later-charges/:laterId/link", async (req) => {
    const m = await seller(req, req.params.id);
    const l = await own(m, req.params.laterId);
    if (l.status !== "open") throw new HttpError(409, "paid", "This card was already charged.");
    const url = await payLink(db, crypto, config.PUBLIC_URL, l, m.userId);
    await recordAudit(db, { action: "later_charge.link", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "later_charge", resourceId: l.id, ip: req.ip });
    return { url };
  });

  /** Emails the pay link to the client. */
  app.post<{ Params: { id: string; laterId: string } }>("/api/businesses/:id/later-charges/:laterId/email", async (req) => {
    const m = await seller(req, req.params.id);
    const l = await own(m, req.params.laterId);
    if (l.status !== "open") throw new HttpError(409, "paid", "This card was already charged.");
    try {
      await emailLink(db, crypto, config.PUBLIC_URL, l, m.userId);
    } catch (err) {
      await recordAudit(db, { action: "later_charge.email", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "later_charge", resourceId: l.id, ip: req.ip });
      throw err;
    }
    await db.query("UPDATE later_charges SET emailed_at = now() WHERE id = $1", [l.id]);
    await recordAudit(db, { action: "later_charge.email", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "later_charge", resourceId: l.id, ip: req.ip });
    return { ok: true };
  });

  /** Paid another way (on another card machine, cash, ...): the card to charge is closed and the money is in. */
  app.post<{ Params: { id: string; laterId: string } }>("/api/businesses/:id/later-charges/:laterId/paid", async (req) => {
    const m = await seller(req, req.params.id);
    const b = z
      .object({ method: z.enum(LATER_PAID_METHODS, { message: "Choose how it was paid." }), reference: z.string().trim().max(60).optional() })
      .parse(req.body);
    const l = await own(m, req.params.laterId);
    await inTx(db, async (c) => {
      const locked = (await c.query("SELECT status, sale_id FROM later_charges WHERE id = $1 FOR UPDATE", [l.id])).rows[0];
      if (locked.status !== "open") throw new HttpError(409, "paid", "This card was already charged.");
      if ((await c.query("SELECT 1 FROM card_requests WHERE later_charge_id = $1 AND status = 'paying'", [l.id])).rowCount) {
        throw new HttpError(409, "paying", "The client is paying the link right now. Wait a moment, then reload.");
      }
      const today = await businessToday(c, m.businessId);
      await c.query(
        "UPDATE later_charges SET status = 'paid', paid_method = $2, paid_date = $3, paid_at = now(), paid_by = $4, reference_enc = $5 WHERE id = $1",
        [l.id, b.method, today, m.userId, b.reference ? crypto.encrypt(b.reference) : null],
      );
      // The pay link stops working.
      await c.query("UPDATE card_requests SET status = 'canceled' WHERE later_charge_id = $1 AND status = 'open'", [l.id]);
      await syncSale(c, crypto, m.businessId, locked.sale_id, m.userId);
    });
    await recordAudit(db, { action: "later_charge.paid", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "later_charge", resourceId: l.id, ip: req.ip, metadata: { method: b.method } });
    return { ok: true };
  });

  /**
   * Never paid: written off (a bad debt that day), or put back on the list. Owners only (finance:write). It's about the
   * money, so it doesn't matter whose client it is; nothing about the client is returned.
   */
  app.post<{ Params: { id: string; laterId: string } }>("/api/businesses/:id/later-charges/:laterId/write-off", async (req) => {
    const m = await requireMembership(db, req, req.params.id, "finance:write");
    const { undo } = z.object({ undo: z.boolean().default(false) }).parse(req.body ?? {});
    const id = z.uuid().safeParse(req.params.laterId);
    if (!id.success) throw new HttpError(404, "not_found");
    await inTx(db, async (c) => {
      const l = (await c.query("SELECT status, sale_id FROM later_charges WHERE id = $1 AND business_id = $2 FOR UPDATE", [id.data, m.businessId])).rows[0];
      if (!l) throw new HttpError(404, "not_found");
      if (l.status !== (undo ? "written_off" : "open")) throw new HttpError(409, "changed", undo ? "This card isn't written off." : l.status === "paid" ? "This card was already charged." : "This card is already written off.");
      if (undo) {
        await c.query("UPDATE later_charges SET status = 'open', written_off_on = NULL, written_off_by = NULL WHERE id = $1", [id.data]);
      } else {
        if ((await c.query("SELECT 1 FROM card_requests WHERE later_charge_id = $1 AND status = 'paying'", [id.data])).rowCount) {
          throw new HttpError(409, "paying", "The client is paying the link right now. Wait a moment, then reload.");
        }
        await c.query("UPDATE later_charges SET status = 'written_off', written_off_on = $2, written_off_by = $3 WHERE id = $1", [id.data, await businessToday(c, m.businessId), m.userId]);
        // The pay link stops working.
        await c.query("UPDATE card_requests SET status = 'canceled' WHERE later_charge_id = $1 AND status = 'open'", [id.data]);
      }
      await syncSale(c, crypto, m.businessId, l.sale_id, m.userId);
    });
    await recordAudit(db, { action: undo ? "later_charge.write_off_undo" : "later_charge.write_off", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "later_charge", resourceId: id.data, ip: req.ip });
    return { ok: true };
  });
}

/** The business's hour and day now. */
async function localNow(db: Q, businessId: string, nowMs: number): Promise<{ date: string; hour: number; tz: string }> {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  const z = utcToZoned(nowMs, tz);
  return { date: z.date, hour: Math.floor(z.minute / 60), tz };
}

/**
 * Background: the morning after the sale, emails the pay link to clients with an email, once, if the business's
 * card payments work again (Stripe answers). Staff who already emailed or copied it are not doubled.
 */
export async function sendLaterChargeLinks(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string, nowMs = Date.now()): Promise<{ sent: number; failed: number }> {
  const rows = (
    await db.query(
      `SELECT l.id, l.business_id, l.client_id, l.amount_cents, l.created_at, b.stripe_secret_enc
         FROM later_charges l JOIN businesses b ON b.id = l.business_id JOIN clients c ON c.id = l.client_id
        WHERE l.status = 'open' AND l.emailed_at IS NULL AND l.auto_emailed_at IS NULL AND c.email_enc IS NOT NULL AND b.closed_at IS NULL
          AND b.stripe_secret_enc IS NOT NULL AND b.stripe_publishable_key IS NOT NULL AND l.created_at < now() - interval '4 hours'
          AND l.created_at > now() - interval '30 days'
          AND NOT EXISTS (SELECT 1 FROM card_requests r WHERE r.later_charge_id = l.id AND r.status = 'paying')
        ORDER BY l.created_at LIMIT 50`,
    )
  ).rows;
  let sent = 0;
  let failed = 0;
  const working = new Map<string, boolean>();
  for (const l of rows) {
    const now = await localNow(db, l.business_id, nowMs);
    if (now.hour < MORNING_HOUR || now.hour >= EVENING_HOUR) continue;
    if (utcToZoned(new Date(l.created_at).getTime(), now.tz).date >= now.date) continue;
    if (!working.has(l.business_id)) {
      working.set(l.business_id, await stripe.checkKey(crypto.decrypt(l.stripe_secret_enc)).then(() => true, () => false));
    }
    if (!working.get(l.business_id)) continue;
    try {
      await emailLink(db, crypto, publicUrl, l, null);
    } catch {
      // No email set up, or the email didn't go: tried again on a later run (the owner's morning email lists it).
      failed++;
      continue;
    }
    await db.query("UPDATE later_charges SET auto_emailed_at = now() WHERE id = $1", [l.id]);
    await recordAudit(db, { action: "later_charge.email", outcome: "success", actorUserId: null, businessId: l.business_id, resourceType: "later_charge", resourceId: l.id, metadata: { automatic: true } });
    sent++;
  }
  return { sent, failed };
}

/** The owner's morning email: how many cards are left to charge, and for how much (counts only, no names). */
export function laterReminderEmail(v: { business: string; count: number; cents: number; link: string }) {
  const what = `${v.count} ${v.count === 1 ? "card is" : "cards are"} still to charge (${formatCents(v.cents)})`;
  const subject = `${v.business}: ${v.count} ${v.count === 1 ? "card" : "cards"} to charge`;
  const text = `${what}. Send the pay links or mark them paid: ${v.link}\n\nSAS Business`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `<p>${esc(what)}.</p><p><a href="${esc(v.link)}">See cards to charge</a></p><p>SAS Business</p>`;
  return { subject, text, html };
}

/** Background: each morning, emails the owners while cards from before today are left to charge. */
export async function remindLaterCharges(db: Db, crypto: FieldCrypto, publicUrl: string, nowMs = Date.now()): Promise<{ sent: number }> {
  const due = (
    await db.query<{ business_id: string }>(
      `SELECT DISTINCT l.business_id FROM later_charges l JOIN businesses b ON b.id = l.business_id
        WHERE l.status = 'open' AND b.closed_at IS NULL AND (b.later_reminded_on IS NULL OR b.later_reminded_on < (to_timestamp($1 / 1000.0) AT TIME ZONE b.timezone)::date) LIMIT 50`,
      [nowMs],
    )
  ).rows;
  let sent = 0;
  for (const { business_id: businessId } of due) {
    const now = await localNow(db, businessId, nowMs);
    if (now.hour < MORNING_HOUR) continue;
    const open = (
      await db.query("SELECT amount_cents, created_at FROM later_charges WHERE business_id = $1 AND status = 'open'", [businessId])
    ).rows.filter((r) => utcToZoned(new Date(r.created_at).getTime(), now.tz).date < now.date);
    if (!open.length) continue;
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) continue;
    const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
    const msg = laterReminderEmail({ business: b.display_name || b.name, count: open.length, cents: open.reduce((t, r) => t + Number(r.amount_cents), 0), link: `${publicUrl.replace(/\/$/, "")}/sales#cards-to-charge` });
    const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
    let ok = 0;
    for (const o of owners) {
      try {
        await sendMail(mail, crypto.decrypt(o.email_enc), msg.subject, msg.text, msg.html);
        ok++;
      } catch {
        // Tried again on the next run.
      }
    }
    if (!ok) continue;
    sent += ok;
    await db.query("UPDATE businesses SET later_reminded_on = $2 WHERE id = $1", [businessId, now.date]);
    await recordAudit(db, { action: "later_charge.reminder_sent", outcome: "success", businessId, metadata: { count: open.length } });
  }
  return { sent };
}

