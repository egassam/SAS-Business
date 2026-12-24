import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PoolClient } from "pg";
import { z } from "zod";
import {
  addDays, ADDRESS_MAX, brandPalette, can, CREDIT_MONEY_METHODS, ESTIMATE_REMIND_DAYS, ESTIMATE_VALID_DAYS, estimateDeposit, estimateStatus, estimateTotals, formatCents, invoiceLinesProblem, MAX_ESTIMATE_LINES,
} from "@sas/core";
import { recordAudit } from "../audit.js";
import { HttpError, requireMembership } from "../auth.js";
import { requireFullClient, visibleSql } from "../client-access.js";
import type { FieldCrypto } from "../crypto.js";
import type { Db } from "../db.js";
import { mailErrorText } from "../email.js";
import {
  businessToday, depositPaid, emailEstimate, emailOwnersAnswer, estimateLink, estimateName, estimatePdf, estimateView, recordDepositByHand, refundEstimateDeposit, settleOld, type EstimateView,
} from "../estimates.js";
import { publicBase } from "../intake-links.js";
import { StripeError, type StripeApi, type StripeIntent } from "../stripe.js";
import { invoiceCore } from "./invoices.js";
import { inTransaction } from "./scheduling.js";

/**
 * Estimates (owner, 2026-12-24). The same people who can use invoices make and see them, for clients they may see.
 * The client answers on a private link (no sign-in); its token is only ever sent in request bodies.
 */
export async function registerEstimates(app: FastifyInstance, { db, crypto, stripe, publicUrl }: { db: Db; crypto: FieldCrypto; stripe: StripeApi; publicUrl?: string }): Promise<void> {
  type P = { Params: { id: string } };
  type E = { Params: { id: string; estimateId: string } };
  const enc = (v: string) => (v ? crypto.encrypt(v) : null);
  const core = invoiceCore(db, crypto);

  async function member(req: FastifyRequest, businessId: string, need: "read" | "write") {
    const m = await requireMembership(db, req, businessId, null);
    if (!can(m.role, "phi:read") || !can(m.role, need === "write" ? "finance:write" : "finance:read")) throw new HttpError(403, "forbidden", "Your role can't use estimates.");
    if (!(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND NOT 'estimates' = ANY(menu_off)", [m.businessId])).rowCount) throw new HttpError(404, "not_found", "Estimates are off. Turn them on in More, Modules.");
    return m;
  }
  /** The estimate, if this person may see its client. */
  async function load(q: Pick<Db, "query"> | PoolClient, m: { businessId: string; userId: string }, id: string, lock = false) {
    const ok = z.uuid().safeParse(id);
    const row = ok.success ? (await q.query(`SELECT e.* FROM estimates e JOIN clients c ON c.id = e.client_id WHERE e.id = $1 AND e.business_id = $2 AND ${visibleSql("c", 3)} ${lock ? "FOR UPDATE OF e" : ""}`, [id, m.businessId, m.userId])).rows[0] : null;
    if (!row) throw new HttpError(404, "not_found");
    return row;
  }
  const audit = (req: { ip: string }, m: { businessId: string; userId: string }, action: string, id: string | null, metadata: Record<string, string | number | boolean> = {}) =>
    recordAudit(db, { action, outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "estimate", ...(id ? { resourceId: id } : {}), ip: req.ip, metadata });

  // ---- Settings --------------------------------------------------------------------------

  app.get<P>("/api/businesses/:id/estimate-settings", async (req) => {
    const m = await member(req, req.params.id, "read");
    const b = (await db.query("SELECT estimate_valid_days, estimate_remind_days, tax_rate_bps, smtp_host, stripe_secret_enc, stripe_publishable_key FROM businesses WHERE id = $1", [m.businessId])).rows[0];
    return { validDays: b.estimate_valid_days, remindDays: b.estimate_remind_days, taxRateBps: b.tax_rate_bps, emailReady: Boolean(b.smtp_host), takesCards: Boolean(b.stripe_secret_enc && b.stripe_publishable_key) };
  });
  app.put<P>("/api/businesses/:id/estimate-settings", async (req) => {
    const m = await member(req, req.params.id, "write");
    const one = (list: readonly number[], message: string) => z.number().int().refine((d) => list.includes(d), message);
    const b = z.object({ validDays: one(ESTIMATE_VALID_DAYS, "Choose how long an estimate is good for."), remindDays: one(ESTIMATE_REMIND_DAYS, "Choose when to remind them.") }).parse(req.body);
    await db.query("UPDATE businesses SET estimate_valid_days = $2, estimate_remind_days = $3 WHERE id = $1", [m.businessId, b.validDays, b.remindDays]);
    await audit(req, m, "estimate_settings.update", null, b);
    return { ok: true };
  });

  // ---- List and Home ------------------------------------------------------------------------

  app.get<P & { Querystring: { client?: string; answered?: string } }>("/api/businesses/:id/estimates", async (req) => {
    const m = await member(req, req.params.id, "read");
    const client = req.query.client ? z.uuid().parse(req.query.client) : null;
    // Home: answers nobody has acted on yet.
    const answered = req.query.answered === "1";
    const today = await businessToday(db, m.businessId);
    const rows = (
      await db.query(
        `SELECT e.id, e.number, e.state, e.client_id, e.estimate_date, e.expires_on, e.total_cents, e.appointment_id, c.name_enc,
                (SELECT status FROM estimate_deposits d WHERE d.estimate_id = e.id AND d.status IN ('paid','paying') LIMIT 1) AS deposit, e.deposit_cents
           FROM estimates e JOIN clients c ON c.id = e.client_id
          WHERE e.business_id = $1 AND ${visibleSql("c", 2)} AND ($3::uuid IS NULL OR e.client_id = $3)
            ${answered ? "AND e.state IN ('approved','declined') AND e.seen_at IS NULL" : ""}
          ORDER BY ${answered ? "e.decided_at DESC" : "e.state = 'draft' DESC, e.estimate_date DESC, e.number DESC NULLS FIRST, e.created_at DESC"} LIMIT ${answered ? 10 : 500}`,
        [m.businessId, m.userId, client],
      )
    ).rows;
    await audit(req, m, "estimate.list", null, { count: rows.length });
    return {
      estimates: rows.map((r) => ({
        id: r.id, number: r.number, status: estimateStatus({ state: r.state, expiresOn: r.expires_on }, today), clientId: r.client_id, clientName: crypto.decrypt(r.name_enc), estimateDate: r.estimate_date, expiresOn: r.expires_on, totalCents: r.total_cents,
        depositCents: r.deposit_cents, depositPaid: r.deposit === "paid",
      })),
    };
  });

  // ---- Making and changing ---------------------------------------------------------------------

  const body = z
    .object({
      clientId: z.uuid({ message: "Choose who the estimate is for." }),
      expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the last day it's good.").optional(),
      note: z.string().trim().max(1000, "Keep the message under 1,000 letters.").default(""),
      workAddress: z.string().trim().max(ADDRESS_MAX).default(""),
      deposit: z.object({ kind: z.enum(["percent", "amount"]), value: z.number().int().min(1, "Enter the deposit.").max(100_000_000) }).nullable().default(null),
      lines: z
        .array(
          z.object({
            description: z.string().trim().min(1, "Describe what you are charging for.").max(300), quantityHundredths: z.number().int().min(1).max(1_000_000), unitCents: z.number().int().min(0).max(100_000_000),
            taxable: z.boolean().default(false), serviceId: z.uuid().nullable().default(null), optional: z.boolean().default(false),
          }),
        )
        .max(MAX_ESTIMATE_LINES, `An estimate can have up to ${MAX_ESTIMATE_LINES} lines.`),
    })
    .superRefine((v, ctx) => {
      const problem = invoiceLinesProblem(v.lines) ?? (v.lines.every((l) => l.optional) ? "Add at least one line that isn't an optional extra." : null);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
      if (v.deposit?.kind === "percent" && v.deposit.value > 100) ctx.addIssue({ code: "custom", message: "A deposit can be up to 100 percent." });
      if (estimateTotals(v.lines.map((l) => ({ ...l, chosen: true })), 0).subtotalCents > 100_000_000) ctx.addIssue({ code: "custom", message: "An estimate can be up to $1,000,000." });
    });
  type Body = z.infer<typeof body>;

  async function check(m: { businessId: string; userId: string }, b: Body) {
    await requireFullClient(db, m, b.clientId);
    const ids = [...new Set(b.lines.map((l) => l.serviceId).filter(Boolean))];
    if (ids.length && (await db.query("SELECT 1 FROM services WHERE business_id = $1 AND id = ANY($2)", [m.businessId, ids])).rowCount !== ids.length) throw new HttpError(400, "invalid_input", "One of the services was not found. Choose it again.");
    if (b.expiresOn && b.expiresOn < (await businessToday(db, m.businessId))) throw new HttpError(400, "invalid_input", "The last day it's good can't be in the past.");
  }
  async function write(q: PoolClient, id: string, b: Body, rate: number) {
    const lines = b.lines.map((l) => ({ ...l, chosen: false }));
    await q.query("DELETE FROM estimate_lines WHERE estimate_id = $1", [id]);
    const cents = estimateTotals(lines.map((l) => ({ ...l, optional: false })), 0).lineCents;
    for (const [i, l] of lines.entries()) {
      await q.query("INSERT INTO estimate_lines (estimate_id, position, description_enc, quantity_hundredths, unit_cents, amount_cents, taxable, service_id, optional) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [id, i, crypto.encrypt(l.description), l.quantityHundredths, l.unitCents, cents[i], l.taxable, l.serviceId, l.optional]);
    }
    await q.query(
      `UPDATE estimates SET client_id = $2, note_enc = $3, work_address_enc = $4, deposit_kind = $5, deposit_value = $6, tax_rate_bps = $7, total_cents = $8, expires_on = COALESCE($9, expires_on), version = version + 1, updated_at = now() WHERE id = $1`,
      [id, b.clientId, enc(b.note), enc(b.workAddress), b.deposit?.kind ?? null, b.deposit?.value ?? null, rate, estimateTotals(lines, rate).totalCents, b.expiresOn ?? null],
    );
  }
  const defaults = async (businessId: string) => (await db.query<{ rate: number; days: number }>("SELECT tax_rate_bps AS rate, estimate_valid_days AS days FROM businesses WHERE id = $1", [businessId])).rows[0]!;

  app.post<P>("/api/businesses/:id/estimates", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const b = body.parse(req.body);
    await check(m, b);
    const d = await defaults(m.businessId);
    const today = await businessToday(db, m.businessId);
    const id = await inTransaction(db, async (q) => {
      const id = (await q.query<{ id: string }>("INSERT INTO estimates (business_id, client_id, estimate_date, expires_on, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [m.businessId, b.clientId, today, addDays(today, d.days), m.userId])).rows[0]!.id;
      await write(q, id, b, d.rate);
      return id;
    });
    await audit(req, m, "estimate.create", id, { clientId: b.clientId, lines: b.lines.length });
    return reply.status(201).send({ id });
  });

  /** A draft, or a sent one nobody has answered (send it again afterwards). */
  app.put<E>("/api/businesses/:id/estimates/:estimateId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const b = body.parse(req.body);
    await load(db, m, req.params.estimateId);
    await check(m, b);
    const d = await defaults(m.businessId);
    await inTransaction(db, async (q) => {
      const e = await load(q, m, req.params.estimateId, true);
      if (e.state !== "draft" && e.state !== "sent") throw new HttpError(409, "answered", "This estimate was already answered, so it can't be changed. Copy it to make a new one.");
      if (e.state === "sent" && e.client_id !== b.clientId) throw new HttpError(409, "sent", "This was already sent to its client. Copy it to make one for someone else.");
      await write(q, e.id, b, d.rate);
    });
    await audit(req, m, "estimate.update", req.params.estimateId, { clientId: b.clientId, lines: b.lines.length });
    return { ok: true };
  });

  app.get<E>("/api/businesses/:id/estimates/:estimateId", async (req) => {
    const m = await member(req, req.params.id, "read");
    const e = await load(db, m, req.params.estimateId);
    await audit(req, m, "estimate.view", e.id);
    return estimateView(db, crypto, m.businessId, e.id);
  });

  app.delete<E>("/api/businesses/:id/estimates/:estimateId", async (req) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    if (e.state !== "draft") throw new HttpError(409, "sent", "Only drafts can be deleted. Close a sent estimate instead.");
    await db.query("DELETE FROM estimates WHERE id = $1 AND state = 'draft'", [e.id]);
    await audit(req, m, "estimate.delete", e.id);
    return { ok: true };
  });

  app.post<E>("/api/businesses/:id/estimates/:estimateId/copy", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    await requireFullClient(db, m, e.client_id);
    const d = await defaults(m.businessId);
    const v = (await estimateView(db, crypto, m.businessId, e.id))!;
    const today = await businessToday(db, m.businessId);
    const id = await inTransaction(db, async (q) => {
      const id = (await q.query<{ id: string }>("INSERT INTO estimates (business_id, client_id, estimate_date, expires_on, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [m.businessId, e.client_id, today, addDays(today, d.days), m.userId])).rows[0]!.id;
      await write(q, id, { clientId: v.clientId, note: v.note, workAddress: v.workAddress, deposit: v.depositKind ? { kind: v.depositKind, value: v.depositValue } : null, lines: v.lines }, d.rate);
      return id;
    });
    await audit(req, m, "estimate.create", id, { copiedFrom: e.id });
    return reply.status(201).send({ id });
  });

  app.get<E>("/api/businesses/:id/estimates/:estimateId/pdf", async (req, reply) => {
    const m = await member(req, req.params.id, "read");
    const e = await load(db, m, req.params.estimateId);
    const v = (await estimateView(db, crypto, m.businessId, e.id))!;
    const pdf = await estimatePdf(db, m.businessId, v);
    await audit(req, m, "estimate.pdf", e.id);
    return reply.header("content-type", "application/pdf").header("content-disposition", `attachment; filename="${estimateName(v).replace(/ /g, "-")}.pdf"`).header("cache-control", "no-store").send(pdf);
  });

  // ---- Sending ---------------------------------------------------------------------------------

  /** Emails it, or only gets it ready (a link to send another way). The first time, it takes the next number. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/send", async (req) => {
    const m = await member(req, req.params.id, "write");
    const b = z.discriminatedUnion("how", [z.object({ how: z.literal("email"), to: z.email({ message: "Enter an email address like name@example.com." }).max(254) }), z.object({ how: z.literal("link") })]).parse(req.body);
    if (!(await publicBase(db, m.businessId, publicUrl))) throw new HttpError(400, "no_address", "The app doesn't know its own web address yet, so it can't make a link.");
    if (b.how === "email" && !(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND smtp_host IS NOT NULL", [m.businessId])).rowCount) throw new HttpError(400, "email_not_set_up", "Set up email first: More, then Email and reminders. Or copy the link and send it yourself.");
    const id = req.params.estimateId;
    await inTransaction(db, async (q) => {
      const e = await load(q, m, id, true);
      if (e.state !== "draft" && e.state !== "sent") throw new HttpError(409, "answered", "This estimate was already answered.");
      if (e.expires_on < (await businessToday(q, m.businessId))) throw new HttpError(409, "expired", "This estimate has expired. Change the last day it's good, then send it.");
      if (e.total_cents === 0) throw new HttpError(400, "invalid_input", "This estimate is for $0.00. Add an amount first.");
      if (e.number === null) {
        const n = (await q.query<{ n: number }>("UPDATE businesses SET estimate_next_number = estimate_next_number + 1 WHERE id = $1 RETURNING estimate_next_number - 1 AS n", [m.businessId])).rows[0]!.n;
        await q.query("UPDATE estimates SET number = $2 WHERE id = $1", [id, n]);
      }
      // Sent (again): the days until the reminder start over.
      await q.query("UPDATE estimates SET state = 'sent', sent_at = now(), reminded_at = NULL, reminder_tries = 0, updated_at = now() WHERE id = $1", [id]);
    });
    const url = await estimateLink(db, crypto, m.businessId, id, publicUrl);
    if (b.how === "email") {
      try {
        await emailEstimate(db, crypto, m.businessId, id, "send", b.to, publicUrl);
        await db.query("UPDATE estimates SET sent_by_email = true, email_to_enc = $2 WHERE id = $1", [id, crypto.encrypt(b.to)]);
      } catch (err) {
        await recordAudit(db, { action: "estimate.send", outcome: "failure", actorUserId: m.userId, businessId: m.businessId, resourceType: "estimate", resourceId: id, ip: req.ip, metadata: { how: "email" } });
        throw new HttpError(502, "email_failed", `The email did not go out. ${mailErrorText(err).slice(0, 300)} Then choose Send again.`);
      }
    }
    await audit(req, m, "estimate.send", id, { how: b.how });
    return { ok: true, url };
  });

  // ---- The business's own answers ----------------------------------------------------------------

  /** Approved in person or on the phone: which extras, and it's as if the client had answered. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/approve", async (req) => {
    const m = await member(req, req.params.id, "write");
    const b = z.object({ extras: z.array(z.uuid()).max(MAX_ESTIMATE_LINES).default([]) }).parse(req.body);
    await load(db, m, req.params.estimateId);
    await decide(req.params.estimateId, { approve: true, extras: b.extras, userId: m.userId });
    await audit(req, m, "estimate.approve", req.params.estimateId, { by: "business" });
    return { ok: true };
  });

  /** Closes one that isn't going ahead; its link says so. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/close", async (req) => {
    const m = await member(req, req.params.id, "write");
    await inTransaction(db, async (q) => {
      const e = await load(q, m, req.params.estimateId, true);
      if (e.state === "draft") throw new HttpError(409, "draft", "This is a draft. Delete it instead.");
      if ((await q.query("SELECT 1 FROM estimate_deposits WHERE estimate_id = $1 AND status = 'paid' AND invoice_payment_id IS NULL", [e.id])).rowCount) throw new HttpError(409, "deposit", "A deposit was paid on this estimate. Give it back first, then close it.");
      if ((await q.query("SELECT 1 FROM estimate_deposits WHERE estimate_id = $1 AND status = 'paying'", [e.id])).rowCount) throw new HttpError(409, "deposit", "The client is paying the deposit right now. Try again in a few minutes.");
      await q.query("UPDATE estimates SET state = 'cancelled', seen_at = now(), updated_at = now() WHERE id = $1", [e.id]);
    });
    await audit(req, m, "estimate.close", req.params.estimateId);
    return { ok: true };
  });

  /** Puts the note on Home away. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/seen", async (req) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    await db.query("UPDATE estimates SET seen_at = now() WHERE id = $1", [e.id]);
    return { ok: true };
  });

  // ---- After the yes --------------------------------------------------------------------------------

  /** The job was booked from it. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/booked", async (req) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    const b = z.object({ appointmentId: z.uuid() }).parse(req.body);
    if (!(await db.query("SELECT 1 FROM appointments WHERE id = $1 AND business_id = $2 AND client_id = $3", [b.appointmentId, m.businessId, e.client_id])).rowCount) throw new HttpError(400, "invalid_input", "That visit isn't this client's.");
    await db.query("UPDATE estimates SET appointment_id = $2, seen_at = now() WHERE id = $1", [e.id, b.appointmentId]);
    await audit(req, m, "estimate.booked", e.id, { appointmentId: b.appointmentId });
    return { ok: true };
  });

  /** A draft invoice with the lines and extras they approved. Made once; asked again, the same one. */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/invoice", async (req, reply) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    if (e.state !== "approved") throw new HttpError(409, "not_approved", "The client hasn't approved this estimate yet.");
    await requireFullClient(db, m, e.client_id);
    const v = (await estimateView(db, crypto, m.businessId, e.id))!;
    const s = await core.settingsRow(m.businessId);
    const today = await businessToday(db, m.businessId);
    const made = await core.tx(async (q) => {
      await load(q, m, e.id, true);
      const have = (await q.query<{ id: string }>("SELECT id FROM invoices WHERE estimate_id = $1 AND state <> 'void'", [e.id])).rows[0];
      if (have) return { id: have.id, isNew: false };
      const id = (
        await q.query<{ id: string }>(
          `INSERT INTO invoices (business_id, client_id, invoice_date, terms_days, due_date, note_enc, work_address_enc, subtotal_cents, taxable_cents, tax_cents, total_cents, estimate_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8,$9) RETURNING id`,
          [m.businessId, e.client_id, today, s.invoice_terms_days, addDays(today, s.invoice_terms_days), enc(`Estimate ${estimateName(v)}`), e.work_address_enc, e.id, m.userId],
        )
      ).rows[0]!.id;
      // The tax rate they approved, not today's.
      await core.writeLines(q, id, v.lines.filter((l) => !l.optional || l.chosen).map((l) => ({ serviceDate: null, serviceId: l.serviceId, description: l.description, quantityHundredths: l.quantityHundredths, unitCents: l.unitCents, taxable: l.taxable, privateNote: "" })), v.taxRateBps);
      await q.query("UPDATE estimates SET seen_at = now() WHERE id = $1", [e.id]);
      return { id, isNew: true };
    });
    if (made.isNew) await recordAudit(db, { action: "invoice.create", outcome: "success", actorUserId: m.userId, businessId: m.businessId, resourceType: "invoice", resourceId: made.id, ip: req.ip, metadata: { estimateId: e.id } });
    return reply.status(made.isNew ? 201 : 200).send({ id: made.id });
  });

  /** The deposit was paid another way (cash, check, Venmo…). */
  app.post<E>("/api/businesses/:id/estimates/:estimateId/deposit", async (req) => {
    const m = await member(req, req.params.id, "write");
    const b = z.object({ method: z.enum(CREDIT_MONEY_METHODS, { message: "Choose how it was paid." }) }).parse(req.body);
    const e = await load(db, m, req.params.estimateId);
    if (e.state !== "approved" || !e.deposit_cents) throw new HttpError(409, "no_deposit", "No deposit is due on this estimate.");
    try {
      await recordDepositByHand(db, { businessId: m.businessId, clientId: e.client_id, estimateId: e.id, amountCents: e.deposit_cents, method: b.method, userId: m.userId });
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new HttpError(409, "paid", "This deposit is already paid, or is being paid right now.");
      throw err;
    }
    await audit(req, m, "estimate.deposit_recorded", e.id, { amountCents: e.deposit_cents, method: b.method });
    return { ok: true };
  });

  app.post<E>("/api/businesses/:id/estimates/:estimateId/deposit/refund", async (req) => {
    const m = await member(req, req.params.id, "write");
    const e = await load(db, m, req.params.estimateId);
    if ((await db.query("SELECT 1 FROM estimate_deposits d JOIN invoice_payments p ON p.id = d.invoice_payment_id WHERE d.estimate_id = $1 AND d.status = 'paid' AND p.removed_at IS NULL", [e.id])).rowCount) throw new HttpError(409, "on_invoice", "This deposit already came off an invoice. Take that payment off the invoice first.");
    const back = await refundEstimateDeposit(db, crypto, stripe, e.id, m.userId);
    if (back === null) throw new HttpError(502, "refund_failed", "The card processor didn't give the money back. Try again in a few minutes.");
    await audit(req, m, "estimate.deposit_refund", e.id, { amountCents: back });
    return { refundedCents: back };
  });

  // ---- The answer (client or business) -------------------------------------------------------------

  async function decide(id: string, a: { approve: boolean; extras?: string[]; userId?: string; name?: string; note?: string; version?: number; expectedCents?: number }): Promise<void> {
    await inTransaction(db, async (q) => {
      const e = (await q.query("SELECT * FROM estimates WHERE id = $1 FOR UPDATE", [id])).rows[0];
      const today = await businessToday(q, e.business_id);
      const status = estimateStatus({ state: e.state, expiresOn: e.expires_on }, today);
      if (status === "approved" || status === "declined") throw new HttpError(409, "answered", `This estimate was already ${status}.`);
      if (status === "cancelled") throw new HttpError(409, "closed", "This estimate was closed by the business.");
      if (!a.userId && status !== "sent") throw new HttpError(409, "expired", "This estimate has expired. Ask the business for a new one.");
      if (a.version !== undefined && a.version !== e.version) throw new HttpError(409, "changed", "This estimate was just changed. Please read it again.");
      let deposit = 0;
      let total = e.total_cents as number;
      if (a.approve) {
        const want = new Set(a.extras ?? []);
        const lines = (await q.query("SELECT id, quantity_hundredths, unit_cents, taxable, optional FROM estimate_lines WHERE estimate_id = $1", [id])).rows;
        if ([...want].some((x) => !lines.some((l) => l.id === x && l.optional))) throw new HttpError(400, "invalid_input", "One of the extras isn't on this estimate. Please read it again.");
        total = estimateTotals(lines.map((l) => ({ description: "", quantityHundredths: l.quantity_hundredths, unitCents: l.unit_cents, taxable: l.taxable, optional: l.optional, chosen: want.has(l.id) })), e.tax_rate_bps).totalCents;
        if (a.expectedCents !== undefined && a.expectedCents !== total) throw new HttpError(409, "changed", `The total is ${formatCents(total)}. Please read it again.`);
        deposit = estimateDeposit(total, e.deposit_kind, e.deposit_value ?? 0);
        await q.query("UPDATE estimate_lines SET chosen = true WHERE estimate_id = $1 AND id = ANY($2)", [id, [...want]]);
      }
      if (e.number === null) {
        // Approved in person before it was ever sent: it still gets a number.
        const n = (await q.query<{ n: number }>("UPDATE businesses SET estimate_next_number = estimate_next_number + 1 WHERE id = $1 RETURNING estimate_next_number - 1 AS n", [e.business_id])).rows[0]!.n;
        await q.query("UPDATE estimates SET number = $2 WHERE id = $1", [id, n]);
      }
      await q.query(
        `UPDATE estimates SET state = $2, total_cents = $3, deposit_cents = $4, decided_at = now(), decided_by = $5, decided_name_enc = $6, decline_note_enc = $7, seen_at = CASE WHEN $5::uuid IS NULL THEN NULL ELSE seen_at END, updated_at = now() WHERE id = $1`,
        [id, a.approve ? "approved" : "declined", total, deposit, a.userId ?? null, enc(a.name ?? ""), enc(a.note ?? "")],
      );
    });
  }

  // ---- The client's page (no sign-in: the private link is the key) -------------------------------------

  const token = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/, "This link isn't valid. Ask the business for a new one.");
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
  const gone = () => new HttpError(404, "not_found", "This link isn't valid. Ask the business for a new one.");
  async function byToken(t: string): Promise<EstimateView & { businessId: string }> {
    const r = (await db.query<{ id: string; business_id: string }>("SELECT e.id, e.business_id FROM estimates e JOIN businesses b ON b.id = e.business_id WHERE e.token_lookup = $1 AND b.closed_at IS NULL AND e.state <> 'draft'", [crypto.lookup(t)])).rows[0];
    if (!r) throw gone();
    return { ...(await estimateView(db, crypto, r.business_id, r.id))!, businessId: r.business_id };
  }
  /** What the client sees: never their email address, who made it, or anything else about them. */
  const page = (v: EstimateView) => ({
    business: v.business.name, phone: v.business.phone ?? "", phoneVia: v.business.phoneVia, from: v.business.from, logoUrl: v.business.logoUrl, palette: v.business.color ? brandPalette(v.business.color) : null,
    name: estimateName(v), status: v.status, version: v.version, clientName: v.clientName, estimateDate: v.estimateDate, expiresOn: v.expiresOn, note: v.note, workAddress: v.workAddress,
    lines: v.lines.map((l) => ({ id: l.id, description: l.description, quantityHundredths: l.quantityHundredths, unitCents: l.unitCents, amountCents: l.amountCents, taxable: l.taxable, optional: l.optional, chosen: l.chosen })),
    taxRateBps: v.taxRateBps, depositKind: v.depositKind, depositValue: v.depositValue, depositCents: v.depositCents, depositPaid: v.deposit?.status === "paid", decidedOn: v.decidedOn, decidedName: v.decidedName,
    takesCards: v.business.takesCards, publishableKey: v.business.takesCards ? v.business.publishableKey : null,
  });

  app.post("/api/estimate/open", limit(30), async (req) => {
    const b = z.object({ token }).parse(req.body);
    const v = await byToken(b.token);
    await recordAudit(db, { action: "estimate.client_view", outcome: "success", actorUserId: null, businessId: v.businessId, resourceType: "estimate", resourceId: v.id, ip: req.ip });
    return page(v);
  });

  app.post("/api/estimate/answer", limit(10), async (req) => {
    const b = z
      .object({
        token, answer: z.enum(["approve", "decline"]), name: z.string().trim().min(2, "Type your full name.").max(120), version: z.number().int(), extras: z.array(z.uuid()).max(MAX_ESTIMATE_LINES).default([]),
        expectedCents: z.number().int().optional(), note: z.string().trim().max(500, "Keep the note under 500 letters.").default(""),
      })
      .parse(req.body);
    const v = await byToken(b.token);
    const approve = b.answer === "approve";
    await decide(v.id, { approve, extras: b.extras, name: b.name, version: b.version, ...(approve ? { expectedCents: b.expectedCents ?? -1 } : { note: b.note }) });
    await recordAudit(db, { action: approve ? "estimate.approve" : "estimate.decline", outcome: "success", actorUserId: null, businessId: v.businessId, resourceType: "estimate", resourceId: v.id, ip: req.ip, metadata: { by: "client" } });
    await emailOwnersAnswer(db, crypto, v.businessId, v.id, approve ? "approved" : "declined", publicUrl).catch(() => false);
    const emailed = approve && v.emailTo ? await emailEstimate(db, crypto, v.businessId, v.id, "approved", v.emailTo, publicUrl).catch(() => false) : false;
    return { ...page((await estimateView(db, crypto, v.businessId, v.id))!), emailed: emailed === true };
  });

  type Paid = { status: "paid" } | { status: "action"; depositId: string; clientSecret: string } | { status: "failed"; message: string };
  async function settle(depositId: string, intent: StripeIntent): Promise<Paid> {
    if (intent.status === "requires_action" || intent.status === "processing") return { status: "action", depositId, clientSecret: intent.client_secret ?? "" };
    if (intent.status !== "succeeded") {
      await db.query("UPDATE estimate_deposits SET status = 'failed', settled_at = now() WHERE id = $1 AND status = 'paying'", [depositId]);
      return { status: "failed", message: intent.last_payment_error?.message ?? "The card didn't go through. Nothing was charged." };
    }
    await depositPaid(db, crypto, depositId, intent, publicUrl);
    return { status: "paid" };
  }

  /** The deposit by card, right after approving (or later, from the same link). No card fee is added to a deposit. */
  app.post("/api/estimate/deposit", limit(10), async (req): Promise<Paid> => {
    const b = z.object({ token, confirmationTokenId: z.string().regex(/^ctoken_[A-Za-z0-9_]+$/, "Enter your card details again."), expectedCents: z.number().int() }).parse(req.body);
    const v = await byToken(b.token);
    if (v.state !== "approved" || !v.depositCents) throw new HttpError(409, "no_deposit", "No deposit is due on this estimate.");
    if (v.deposit?.status === "paid") throw new HttpError(409, "paid", "This deposit is already paid. Thank you!");
    if (b.expectedCents !== v.depositCents) throw new HttpError(409, "changed", `The deposit is ${formatCents(v.depositCents)}. Please reload this page.`);
    const s = (await db.query("SELECT stripe_secret_enc FROM businesses WHERE id = $1 AND stripe_secret_enc IS NOT NULL AND stripe_publishable_key IS NOT NULL", [v.businessId])).rows[0];
    if (!s) throw new HttpError(400, "cards_off", `${v.business.name} isn't taking cards online right now. Please ask them how to pay the deposit.`);
    // A payment left part-way (the bank's check was closed): finished or dropped first, so nobody pays twice.
    const old = (await db.query("SELECT d.*, b.stripe_secret_enc FROM estimate_deposits d JOIN businesses b ON b.id = d.business_id WHERE d.estimate_id = $1 AND d.status = 'paying'", [v.id])).rows[0];
    if (old) {
      if (!old.payment_intent_id && Date.now() - new Date(old.created_at).getTime() < 60_000) throw new HttpError(409, "paying", "Your deposit is being paid. Wait a minute, then reload this page.");
      const was = await settleOld(db, crypto, stripe, old, publicUrl);
      if (was === "paid") return { status: "paid" };
      if (was === "waiting") throw new HttpError(409, "paying", "Your deposit is still going through. Wait a few minutes, then reload this page.");
    }
    const depositId = await db
      .query<{ id: string }>("INSERT INTO estimate_deposits (business_id, client_id, estimate_id, amount_cents) VALUES ($1,$2,$3,$4) RETURNING id", [v.businessId, v.clientId, v.id, v.depositCents])
      .then((r) => r.rows[0]!.id)
      .catch((err: { code?: string }) => {
        if (err.code === "23505") throw new HttpError(409, "paying", "Your deposit is being paid. Wait a minute, then reload this page.");
        throw err;
      });
    let intent: StripeIntent;
    try {
      intent = await stripe.charge(crypto.decrypt(s.stripe_secret_enc), {
        amountCents: v.depositCents, confirmationTokenId: b.confirmationTokenId, orderId: depositId, idempotencyKey: `estimate-${depositId}`,
        // The private link stays out of what Stripe gets; the page keeps it while the bank checks.
        returnUrl: `${(await publicBase(db, v.businessId, publicUrl)) ?? ""}/estimate?deposit=${depositId}`,
      });
    } catch (err) {
      await db.query("UPDATE estimate_deposits SET status = 'failed', settled_at = now() WHERE id = $1", [depositId]);
      if (err instanceof StripeError && err.type === "card_error") return { status: "failed", message: err.message || "The card was declined. Nothing was charged." };
      throw new HttpError(502, "stripe_unavailable", "Couldn't reach the card processor. Nothing was charged. Please try again.");
    }
    await db.query("UPDATE estimate_deposits SET payment_intent_id = $2 WHERE id = $1", [depositId, intent.id]);
    return settle(depositId, intent);
  });

  /** After the bank's check (3-D Secure). */
  app.post("/api/estimate/deposit/finish", limit(20), async (req): Promise<Paid> => {
    const b = z.object({ token, depositId: z.uuid() }).parse(req.body);
    const v = await byToken(b.token);
    const d = (await db.query("SELECT d.status, d.payment_intent_id, b.stripe_secret_enc FROM estimate_deposits d JOIN businesses b ON b.id = d.business_id WHERE d.id = $1 AND d.estimate_id = $2", [b.depositId, v.id])).rows[0];
    if (!d) throw gone();
    if (d.status === "paid") return { status: "paid" };
    if (!d.payment_intent_id || !d.stripe_secret_enc) throw gone();
    return settle(b.depositId, await stripe.intent(crypto.decrypt(d.stripe_secret_enc), d.payment_intent_id));
  });
}
