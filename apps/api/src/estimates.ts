import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import {
  estimateDeposit, estimateStatus, estimateTotals, formatCents, formatEstimateNumber, ReachBy, utcToZoned,
  type DepositKind, type EstimateState,
} from "@sas/core";
import { recordAudit } from "./audit.js";
import { lockCredit, useCredit } from "./credit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { longDate, mailSettings, sendClientMail, sendMail } from "./email.js";
import { publicBase } from "./intake-links.js";
import { invoicePdf } from "./invoice-pdf.js";
import { syncCredit } from "./ledger.js";
import type { StripeApi } from "./stripe.js";

/**
 * Estimates (owner, 2026-12-24). The client's emails carry only the business, the number, the total and the link (with
 * the estimate itself as a PDF); the owner's email about the answer names no one. Stripe gets an amount and our ids.
 */
type Q = Pick<Db, "query"> | Pick<PoolClient, "query">;
const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const dec = (crypto: FieldCrypto, v: string | null | undefined) => (v ? crypto.decrypt(v) : "");

export async function businessToday(db: Q, businessId: string): Promise<string> {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  return utcToZoned(Date.now(), tz).date;
}

/** Everything about one estimate, for the business. The client's page and PDF are made from parts of it. */
export async function estimateView(db: Q, crypto: FieldCrypto, businessId: string, id: string) {
  const e = (await db.query("SELECT e.*, c.name_enc AS client_name_enc, c.email_enc AS client_email_enc FROM estimates e JOIN clients c ON c.id = e.client_id WHERE e.id = $1 AND e.business_id = $2", [id, businessId])).rows[0];
  if (!e) return null;
  const b = (
    await db.query(
      `SELECT name, display_name, timezone, contact_phone, phone_contact, brand_color, logo_mime, logo_version, booking_slug, invoice_from_enc, invoice_footer_enc, smtp_host, stripe_publishable_key,
              (stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL) AS takes_cards FROM businesses WHERE id = $1`,
      [businessId],
    )
  ).rows[0];
  const lines = (await db.query("SELECT * FROM estimate_lines WHERE estimate_id = $1 ORDER BY position", [id])).rows.map((l) => ({
    id: l.id as string, description: crypto.decrypt(l.description_enc), quantityHundredths: l.quantity_hundredths as number, unitCents: l.unit_cents as number, amountCents: l.amount_cents as number,
    taxable: l.taxable as boolean, serviceId: l.service_id as string | null, optional: l.optional as boolean, chosen: l.chosen as boolean,
  }));
  const dep = (await db.query("SELECT status, amount_cents, payment_intent_id, refunded_cents, invoice_payment_id FROM estimate_deposits WHERE estimate_id = $1 AND status <> 'failed' ORDER BY created_at DESC LIMIT 1", [id])).rows[0];
  const invoice = (await db.query<{ id: string; number: number | null }>("SELECT id, number FROM invoices WHERE estimate_id = $1 AND state <> 'void' ORDER BY created_at DESC LIMIT 1", [id])).rows[0];
  const visit = e.appointment_id ? (await db.query<{ start_date: string; start_minute: number }>("SELECT start_date, start_minute FROM appointments WHERE id = $1 AND cancelled_at IS NULL", [e.appointment_id])).rows[0] : undefined;
  const day = (at: Date | null) => (at ? utcToZoned(new Date(at).getTime(), b.timezone).date : null);
  const today = day(new Date())!;
  const t = estimateTotals(lines, e.tax_rate_bps);
  const state = e.state as EstimateState;
  return {
    id: e.id as string, number: e.number as number | null, state, status: estimateStatus({ state, expiresOn: e.expires_on }, today), version: e.version as number,
    clientId: e.client_id as string, clientName: crypto.decrypt(e.client_name_enc), clientEmail: dec(crypto, e.client_email_enc),
    estimateDate: e.estimate_date as string, expiresOn: e.expires_on as string, note: dec(crypto, e.note_enc), workAddress: dec(crypto, e.work_address_enc),
    lines, taxRateBps: e.tax_rate_bps as number, subtotalCents: t.subtotalCents, taxCents: t.taxCents, totalCents: t.totalCents,
    depositKind: e.deposit_kind as DepositKind | null, depositValue: (e.deposit_value ?? 0) as number,
    /** Before the answer, what it would be; after, what was agreed. */
    depositCents: state === "approved" ? (e.deposit_cents as number) : estimateDeposit(t.totalCents, e.deposit_kind, e.deposit_value ?? 0),
    deposit: dep ? { status: dep.status as "paying" | "paid" | "refunded", amountCents: dep.amount_cents as number, byCard: dep.payment_intent_id !== null, refundedCents: dep.refunded_cents as number | null, onInvoice: dep.invoice_payment_id !== null } : null,
    sentOn: day(e.sent_at), sentByEmail: e.sent_by_email as boolean, emailTo: dec(crypto, e.email_to_enc), remindedOn: day(e.reminded_at),
    decidedOn: day(e.decided_at), decidedName: dec(crypto, e.decided_name_enc), decidedByBusiness: e.decided_by !== null, declineNote: dec(crypto, e.decline_note_enc), seen: e.seen_at !== null,
    invoice: invoice ?? null, visit: visit ? { date: visit.start_date, startMinute: visit.start_minute } : null,
    business: {
      name: (b.display_name || b.name) as string, phone: b.contact_phone as string | null, phoneVia: b.phone_contact as string, from: dec(crypto, b.invoice_from_enc), footer: dec(crypto, b.invoice_footer_enc),
      color: b.brand_color as string | null, logoUrl: b.logo_mime && b.booking_slug ? `/api/book/${b.booking_slug}/logo?v=${b.logo_version}` : null, emailReady: Boolean(b.smtp_host), takesCards: b.takes_cards as boolean, publishableKey: b.stripe_publishable_key as string | null,
    },
    today,
  };
}
export type EstimateView = NonNullable<Awaited<ReturnType<typeof estimateView>>>;

export const estimateName = (v: { number: number | null }) => (v.number ? formatEstimateNumber(v.number) : "Draft estimate");

/** The estimate as a PDF: what the client sees. */
export async function estimatePdf(db: Q, businessId: string, v: EstimateView): Promise<Buffer> {
  const logo = (await db.query<{ logo: Buffer | null; logo_mime: string | null }>("SELECT logo, logo_mime FROM businesses WHERE id = $1", [businessId])).rows[0];
  const line = (l: EstimateView["lines"][number]) => ({ serviceDate: null, description: l.description, quantityHundredths: l.quantityHundredths, unitCents: l.unitCents, amountCents: l.amountCents });
  return invoicePdf({
    business: v.business.name, phone: v.business.phone, phoneVia: v.business.phoneVia, from: v.business.from, howToPay: "", footer: v.business.footer,
    number: 0, invoiceDate: v.estimateDate, dueDate: v.expiresOn, termsDays: 1, clientName: v.clientName, billTo: "", workAddress: v.workAddress, note: v.note,
    lines: v.lines.filter((l) => !l.optional || l.chosen).map(line),
    subtotalCents: v.subtotalCents, taxCents: v.taxCents, taxRateBps: v.taxRateBps, totalCents: v.totalCents, payments: [], balanceCents: v.totalCents, state: "sent",
    logo: logo?.logo && logo.logo_mime ? { bytes: logo.logo, mime: logo.logo_mime } : null,
    estimate: {
      number: v.number ? formatEstimateNumber(v.number) : "Draft",
      extras: v.lines.filter((l) => l.optional && !l.chosen).map(line),
      depositCents: v.depositCents,
      approved: v.state === "approved" && v.decidedOn ? `Approved ${longDate(v.decidedOn)}${v.decidedName ? ` by ${v.decidedName}` : ""}` : null,
    },
  });
}

/** The client's private link, made on first use. The token goes after "#", so it's never in a web address our server or anyone's logs see. */
export async function estimateLink(db: Db, crypto: FieldCrypto, businessId: string, id: string, publicUrl?: string): Promise<string | null> {
  const base = await publicBase(db, businessId, publicUrl);
  if (!base) return null;
  const fresh = randomBytes(24).toString("base64url");
  await db.query("UPDATE estimates SET token_enc = $2, token_lookup = $3 WHERE id = $1 AND token_lookup IS NULL", [id, crypto.encrypt(fresh), crypto.lookup(fresh)]);
  const token = crypto.decrypt((await db.query<{ t: string }>("SELECT token_enc AS t FROM estimates WHERE id = $1", [id])).rows[0]!.t);
  return `${base}/estimate#${token}`;
}

/** Emails the client about their estimate. Returns whether it went (null: email isn't set up). */
export async function emailEstimate(db: Db, crypto: FieldCrypto, businessId: string, id: string, kind: "send" | "remind" | "approved" | "deposit", to: string, publicUrl?: string): Promise<boolean | null> {
  const settings = await mailSettings(db, crypto, businessId);
  if (!settings) return null;
  const v = (await estimateView(db, crypto, businessId, id))!;
  const link = await estimateLink(db, crypto, businessId, id, publicUrl);
  if (!link) return null;
  const name = estimateName(v);
  const owed = v.depositCents > 0 && v.deposit?.status !== "paid" && v.business.takesCards;
  const extras = v.lines.some((l) => l.optional && !l.chosen);
  const [subject, lines, button] =
    kind === "send"
      ? [`Estimate ${name} from ${v.business.name}: ${formatCents(v.totalCents)}`, [`${v.business.name} sent you an estimate for ${formatCents(v.totalCents)}.`, extras ? "It has optional extras you can add." : "", `Read it and approve or decline it by ${longDate(v.expiresOn)}.`], "Read the estimate"]
      : kind === "remind"
        ? [`Reminder: estimate ${name} from ${v.business.name}`, [`A friendly reminder: your estimate from ${v.business.name} for ${formatCents(v.totalCents)} is waiting for your answer. It's good through ${longDate(v.expiresOn)}.`, "This is the only reminder we'll send."], "Read the estimate"]
        : kind === "approved"
          ? [`You approved estimate ${name} from ${v.business.name}`, [`Thank you. You approved estimate ${name} for ${formatCents(v.totalCents)}. A copy is attached.`, owed ? `A deposit of ${formatCents(v.depositCents)} is due before the work starts. If you haven't paid it yet, you can pay by card on the same page.` : v.depositCents > 0 && v.deposit?.status !== "paid" ? `A deposit of ${formatCents(v.depositCents)} is due before the work starts. ${v.business.name} will tell you how to pay it.` : "", `${v.business.name} will be in touch about what's next.`], owed ? "Pay the deposit" : "See the estimate"]
          : [`Deposit received: estimate ${name} from ${v.business.name}`, [`Thank you. ${v.business.name} received your ${formatCents(v.deposit?.amountCents ?? 0)} deposit for estimate ${name}. It comes off your invoice.`], "See the estimate"];
  const body = [...lines, ...(v.business.phone ? [`Questions? ${ReachBy(v.business.phoneVia, v.business.phone)}.`] : [])].filter(Boolean);
  await sendClientMail(
    settings, to, subject, [...body.slice(0, -1), `${button}: ${link}`, body.at(-1)].join("\n\n"),
    `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:560px">${body.map((l) => `<p>${esc(l!)}</p>`).join("")}<p><a href="${esc(link)}" style="display:inline-block;padding:12px 20px;background:#1d4ed8;color:#ffffff;border-radius:8px;text-decoration:none">${button}</a></p></div>`,
    kind === "deposit" ? [] : [{ filename: `${name}.pdf`, content: await estimatePdf(db, businessId, v), contentType: "application/pdf" }],
  );
  return true;
}

/** Tells the owners the client answered: the number and amount only, never who or what for. */
export async function emailOwnersAnswer(db: Db, crypto: FieldCrypto, businessId: string, id: string, what: "approved" | "declined" | "deposit", publicUrl?: string): Promise<boolean> {
  const settings = await mailSettings(db, crypto, businessId);
  const base = await publicBase(db, businessId, publicUrl);
  if (!settings) return false;
  const v = (await estimateView(db, crypto, businessId, id))!;
  const name = estimateName(v);
  const amount = formatCents(what === "deposit" ? (v.deposit?.amountCents ?? 0) : v.totalCents);
  const subject = what === "deposit" ? `Deposit paid on estimate ${name}: ${amount}` : `Estimate ${name} was ${what}: ${amount}`;
  const line = what === "approved" ? `Your client approved estimate ${name} for ${amount}. Next: book the job or make the invoice.` : what === "declined" ? `Your client declined estimate ${name} for ${amount}.` : `Your client paid the ${amount} deposit on estimate ${name}. It comes off their invoice when you send it.`;
  const link = base ? `${base}/estimates/${id}` : null;
  const owners = (await db.query<{ email_enc: string }>("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
  let sent = false;
  for (const o of owners) {
    try {
      await sendMail(settings, crypto.decrypt(o.email_enc), subject, [line, ...(link ? [`Open it: ${link}`] : [])].join("\n\n"), `<p>${esc(line)}</p>${link ? `<p><a href="${esc(link)}">Open the estimate</a></p>` : ""}`);
      sent = true;
    } catch {
      // The note on Home still shows it.
    }
  }
  return sent;
}

// ---- Deposits ------------------------------------------------------------------------------

async function tx<T>(db: Db, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** Records a deposit the card paid, exactly once: it goes on the client's account credit until the invoice. */
export async function recordEstimateDeposit(db: Db, depositId: string, intent: { id: string; amount?: number }): Promise<boolean> {
  return tx(db, async (c) => {
    const d = (await c.query("SELECT * FROM estimate_deposits WHERE id = $1 FOR UPDATE", [depositId])).rows[0];
    if (!d || d.status !== "paying") return false;
    if (intent.id !== d.payment_intent_id || intent.amount !== d.amount_cents) throw new Error("payment does not match the deposit");
    await lockCredit(c, d.client_id);
    const entry = (
      await c.query<{ id: string }>("INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method) VALUES ($1,$2,$3,'received',$4,'card_online') RETURNING id", [d.business_id, d.client_id, await businessToday(c, d.business_id), d.amount_cents])
    ).rows[0]!.id;
    await syncCredit(c, d.business_id, entry);
    await c.query("UPDATE estimate_deposits SET status = 'paid', credit_entry_id = $2, settled_at = now() WHERE id = $1", [depositId, entry]);
    return true;
  });
}

/** A deposit paid another way (cash, check…), recorded by the business. */
export async function recordDepositByHand(db: Db, v: { businessId: string; clientId: string; estimateId: string; amountCents: number; method: string; userId: string }): Promise<void> {
  await tx(db, async (c) => {
    await lockCredit(c, v.clientId);
    const entry = (
      await c.query<{ id: string }>("INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method, created_by) VALUES ($1,$2,$3,'received',$4,$5,$6) RETURNING id", [v.businessId, v.clientId, await businessToday(c, v.businessId), v.amountCents, v.method, v.userId])
    ).rows[0]!.id;
    await syncCredit(c, v.businessId, entry, v.userId);
    await c.query("INSERT INTO estimate_deposits (business_id, client_id, estimate_id, amount_cents, status, credit_entry_id, settled_at) VALUES ($1,$2,$3,$4,'paid',$5,now())", [v.businessId, v.clientId, v.estimateId, v.amountCents, entry]);
  });
}

/**
 * Gives a deposit back: to the card through Stripe, or (paid another way) written down as handed back. Only what is
 * still on the client's account. Null when Stripe couldn't.
 */
export async function refundEstimateDeposit(db: Db, crypto: FieldCrypto, stripe: StripeApi, estimateId: string, userId: string): Promise<number | null> {
  return tx(db, async (c) => {
    const d = (await c.query("SELECT d.*, e.method FROM estimate_deposits d LEFT JOIN client_credit_entries e ON e.id = d.credit_entry_id WHERE d.estimate_id = $1 AND d.status = 'paid' FOR UPDATE OF d", [estimateId])).rows[0];
    if (!d) return 0;
    const back = Math.max(0, Math.min(d.amount_cents, await lockCredit(c, d.client_id)));
    if (back > 0) {
      if (d.payment_intent_id) {
        const secret = (await c.query<{ s: string | null }>("SELECT stripe_secret_enc AS s FROM businesses WHERE id = $1", [d.business_id])).rows[0]?.s;
        if (!secret) throw new Error("no card to refund");
        const r = await stripe.refund(crypto.decrypt(secret), { paymentIntentId: d.payment_intent_id, orderId: d.id, amountCents: back, idempotencyKey: `estimate-refund-${d.id}` });
        if (r.status === "failed" || r.status === "canceled") throw new Error("refund refused");
      }
      const entry = (
        await c.query<{ id: string }>("INSERT INTO client_credit_entries (business_id, client_id, entry_date, kind, amount_cents, method, created_by) VALUES ($1,$2,$3,'paid_back',$4,$5,$6) RETURNING id", [d.business_id, d.client_id, await businessToday(c, d.business_id), -back, d.method, userId])
      ).rows[0]!.id;
      await syncCredit(c, d.business_id, entry, userId);
    }
    await c.query("UPDATE estimate_deposits SET status = 'refunded', refunded_cents = $2, settled_at = now() WHERE id = $1", [d.id, back]);
    return back;
  }).catch(() => null);
}

/** When an invoice made from an estimate is numbered, its paid deposit comes off it (inside that transaction). */
export async function applyEstimateDeposit(q: PoolClient, businessId: string, invoiceId: string): Promise<number> {
  const d = (
    await q.query(
      `SELECT d.id, d.client_id, d.amount_cents, i.total_cents, i.created_by FROM invoices i JOIN estimate_deposits d ON d.estimate_id = i.estimate_id AND d.status = 'paid' AND d.client_id = i.client_id
        WHERE i.id = $1 AND NOT EXISTS (SELECT 1 FROM invoice_payments p WHERE p.id = d.invoice_payment_id AND p.removed_at IS NULL) FOR UPDATE OF d`,
      [invoiceId],
    )
  ).rows[0];
  if (!d) return 0;
  const cents = Math.min(d.amount_cents, d.total_cents, await lockCredit(q, d.client_id));
  if (cents <= 0) return 0;
  const date = await businessToday(q, businessId);
  const payment = (
    await q.query<{ id: string }>("INSERT INTO invoice_payments (invoice_id, business_id, paid_date, method, amount_cents, created_by) VALUES ($1,$2,$3,'credit',$4,$5) RETURNING id", [invoiceId, businessId, date, cents, d.created_by])
  ).rows[0]!.id;
  await useCredit(q, { businessId, clientId: d.client_id, amountCents: cents, date, userId: d.created_by, invoicePaymentId: payment });
  await q.query("UPDATE estimate_deposits SET invoice_payment_id = $2 WHERE id = $1", [d.id, payment]);
  return cents;
}

/** Deposits whose page closed while the card was being charged: recorded if Stripe took the money, otherwise let go. */
export async function checkEstimateDeposits(db: Db, crypto: FieldCrypto, stripe: StripeApi, publicUrl?: string): Promise<{ paid: number; failed: number }> {
  const out = { paid: 0, failed: 0 };
  const rows = (
    await db.query("SELECT d.*, b.stripe_secret_enc FROM estimate_deposits d JOIN businesses b ON b.id = d.business_id WHERE d.status = 'paying' AND d.created_at < now() - interval '30 minutes' ORDER BY d.created_at LIMIT 50")
  ).rows;
  for (const d of rows) {
    try {
      const r = await settleOld(db, crypto, stripe, d, publicUrl);
      if (r === "paid") out.paid++;
      if (r === "failed") out.failed++;
    } catch {
      // Stripe unreachable: tried again next time.
    }
  }
  return out;
}

/** Finishes a payment left part-way: paid if Stripe took it; otherwise Stripe is told to drop it, so it can't be charged later. */
export async function settleOld(db: Db, crypto: FieldCrypto, stripe: StripeApi, d: { id: string; business_id: string; estimate_id: string; payment_intent_id: string | null; stripe_secret_enc: string | null }, publicUrl?: string): Promise<"paid" | "waiting" | "failed"> {
  if (d.payment_intent_id && d.stripe_secret_enc) {
    const secret = crypto.decrypt(d.stripe_secret_enc);
    const intent = await stripe.intent(secret, d.payment_intent_id);
    if (intent.status === "succeeded") {
      await depositPaid(db, crypto, d.id, intent, publicUrl);
      return "paid";
    }
    if (intent.status === "processing") return "waiting";
    if (intent.status !== "canceled") await stripe.request(secret, "POST", `/v1/payment_intents/${encodeURIComponent(d.payment_intent_id)}/cancel`, {});
  }
  await db.query("UPDATE estimate_deposits SET status = 'failed', settled_at = now() WHERE id = $1 AND status = 'paying'", [d.id]);
  return "failed";
}

/** Records the deposit and, the first time, tells the client and the owners. */
export async function depositPaid(db: Db, crypto: FieldCrypto, depositId: string, intent: { id: string; amount?: number }, publicUrl?: string): Promise<void> {
  if (!(await recordEstimateDeposit(db, depositId, intent))) return;
  const e = (await db.query("SELECT d.amount_cents, e.id, e.business_id, e.email_to_enc FROM estimate_deposits d JOIN estimates e ON e.id = d.estimate_id WHERE d.id = $1", [depositId])).rows[0];
  await recordAudit(db, { action: "estimate.deposit_paid", outcome: "success", actorUserId: null, businessId: e.business_id, resourceType: "estimate", resourceId: e.id, metadata: { depositId, amountCents: e.amount_cents } });
  if (e.email_to_enc) await emailEstimate(db, crypto, e.business_id, e.id, "deposit", crypto.decrypt(e.email_to_enc), publicUrl).catch(() => null);
  await emailOwnersAnswer(db, crypto, e.business_id, e.id, "deposit", publicUrl).catch(() => false);
}

// ---- The one friendly reminder ---------------------------------------------------------------

/** Emails each unanswered estimate's client once, some days after it was sent (9 AM to 8 PM, business time). */
export async function remindEstimates(db: Db, crypto: FieldCrypto, publicUrl?: string, now = Date.now()): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const rows = (
    await db.query(
      `SELECT e.id, e.business_id, e.email_to_enc, e.expires_on, b.timezone FROM estimates e JOIN businesses b ON b.id = e.business_id
        WHERE e.state = 'sent' AND e.sent_by_email AND e.reminded_at IS NULL AND e.reminder_tries < 3 AND e.email_to_enc IS NOT NULL AND b.closed_at IS NULL
          AND b.estimate_remind_days > 0 AND e.sent_at <= to_timestamp($1 / 1000.0) - b.estimate_remind_days * interval '1 day' ORDER BY e.sent_at LIMIT 40`,
      [now],
    )
  ).rows;
  for (const r of rows) {
    const local = utcToZoned(now, r.timezone);
    if (local.minute < 9 * 60 || local.minute >= 20 * 60 || r.expires_on < local.date) continue;
    // Claimed first, so two copies of the app never both send it.
    if (!(await db.query("UPDATE estimates SET reminded_at = now(), reminder_tries = reminder_tries + 1 WHERE id = $1 AND state = 'sent' AND reminded_at IS NULL", [r.id])).rowCount) continue;
    const sent = await emailEstimate(db, crypto, r.business_id, r.id, "remind", crypto.decrypt(r.email_to_enc), publicUrl).catch(() => null);
    if (!sent) await db.query("UPDATE estimates SET reminded_at = NULL WHERE id = $1", [r.id]);
    out[sent ? "sent" : "failed"]++;
    await recordAudit(db, { action: "estimate.reminder", outcome: sent ? "success" : "failure", actorUserId: null, businessId: r.business_id, resourceType: "estimate", resourceId: r.id });
  }
  return out;
}
