// Replace QuickBooks, part 4 (owner's answers 2026-12-16): bills, payments, repeating bills and reminders.
// Vendor names, numbers and notes are encrypted; audits and emails carry ids, counts and amounts only.
import { addDaysTo, billExpenses, BILL_DUE_SOON_DAYS, expenseRepeatDates, utcToZoned, type ExpenseFrequency } from "@sas/core";
import { recordAudit } from "./audit.js";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";
import { assertOpen, syncBill } from "./ledger.js";

type Q = { query: Db["query"] };

/** A bill's expenses by category for a period, on a basis (Profit and loss): accrual by bill date, cash by payment. */
export async function billExpensesIn(db: Q, businessId: string, from: string, to: string, basis: "cash" | "accrual"): Promise<Array<{ date: string; category: string; cents: number }>> {
  const ids =
    basis === "accrual"
      ? (await db.query("SELECT id FROM bills WHERE business_id = $1 AND deleted_at IS NULL AND bill_date BETWEEN $2 AND $3", [businessId, from, to])).rows.map((r) => r.id as string)
      : (
          await db.query(
            "SELECT DISTINCT b.id FROM bills b JOIN bill_payments p ON p.bill_id = b.id AND p.deleted_at IS NULL WHERE b.business_id = $1 AND b.deleted_at IS NULL AND p.pay_date BETWEEN $2 AND $3",
            [businessId, from, to],
          )
        ).rows.map((r) => r.id as string);
  if (!ids.length) return [];
  const bills = new Map((await db.query("SELECT id, bill_date, opening_date FROM bills WHERE id = ANY($1)", [ids])).rows.map((b) => [b.id as string, { date: b.bill_date as string, opening: b.opening_date as string | null, lines: [] as Array<{ category: string; cents: number }>, pays: [] as Array<{ id: string; date: string; cents: number; account: string }> }]));
  for (const l of (await db.query("SELECT bill_id, category, amount_cents FROM bill_lines WHERE bill_id = ANY($1) ORDER BY position", [ids])).rows) bills.get(l.bill_id)!.lines.push({ category: l.category, cents: Number(l.amount_cents) });
  for (const p of (await db.query("SELECT id, bill_id, pay_date, amount_cents, account_id FROM bill_payments WHERE bill_id = ANY($1) AND deleted_at IS NULL", [ids])).rows)
    bills.get(p.bill_id)!.pays.push({ id: p.id, date: p.pay_date, cents: Number(p.amount_cents), account: p.account_id });
  const out: Array<{ date: string; category: string; cents: number }> = [];
  for (const b of bills.values()) for (const x of billExpenses({ date: b.date, lines: b.lines, opening: b.opening }, b.pays, basis)) if (x.date >= from && x.date <= to) out.push(x);
  return out;
}

/** The accounts a bill can be paid from: bank accounts, cash and cards (not contra, not clearing). */
export async function payFromAccount(db: Q, businessId: string, accountId: string): Promise<{ type: string; key: string | null }> {
  const a = (await db.query("SELECT type, key, contra FROM ledger_accounts WHERE id = $1 AND business_id = $2", [accountId, businessId])).rows[0];
  if (!a || !["asset", "liability"].includes(a.type) || a.contra || ["card_clearing", "receivable", "payable", "prepaid"].includes(a.key ?? "")) throw new HttpError(400, "Choose the account it was paid from.");
  return a;
}

/** Records a payment on a bill (run in a transaction): no more than what's left to pay. Returns its id. */
export async function addBillPayment(db: Q, crypto: FieldCrypto, businessId: string, billId: string, p: { date: string; cents: number; accountId: string }, userId: string | null): Promise<string> {
  const b = (await db.query("SELECT total_cents FROM bills WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL FOR UPDATE", [billId, businessId])).rows[0];
  if (!b) throw new HttpError(404, "not_found");
  await payFromAccount(db, businessId, p.accountId);
  await assertOpen(db, businessId, p.date);
  const paid = Number((await db.query("SELECT COALESCE(SUM(amount_cents), 0)::bigint AS s FROM bill_payments WHERE bill_id = $1 AND deleted_at IS NULL", [billId])).rows[0].s);
  const left = Number(b.total_cents) - paid;
  if (left <= 0) throw new HttpError(409, "This bill is already paid.");
  if (p.cents > left) throw new HttpError(400, `That's more than the ${(left / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })} left to pay.`);
  const id = (
    await db.query<{ id: string }>("INSERT INTO bill_payments (business_id, bill_id, pay_date, amount_cents, account_id, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [businessId, billId, p.date, p.cents, p.accountId, userId])
  ).rows[0]!.id;
  await syncBill(db, crypto, businessId, billId, userId);
  return id;
}

/** Removes a payment (run in a transaction). */
export async function removeBillPayment(db: Q, crypto: FieldCrypto, businessId: string, paymentId: string, userId: string | null): Promise<string> {
  const p = (await db.query("SELECT bill_id, pay_date FROM bill_payments WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [paymentId, businessId])).rows[0];
  if (!p) throw new HttpError(404, "not_found");
  await assertOpen(db, businessId, p.pay_date);
  await db.query("UPDATE bill_payments SET deleted_at = now() WHERE id = $1", [paymentId]);
  await syncBill(db, crypto, businessId, p.bill_id, userId);
  return p.bill_id;
}

const businessToday = async (db: Q, businessId: string) => {
  const tz = (await db.query<{ timezone: string }>("SELECT timezone FROM businesses WHERE id = $1", [businessId])).rows[0]!.timezone;
  return utcToZoned(Date.now(), tz).date;
};

/** Adds the bills repeating bills fall on, up to today (each date once). Returns how many were added. */
export async function postDueBillRepeats(db: Db, crypto: FieldCrypto, businessId: string, today?: string): Promise<number> {
  const day = today ?? (await businessToday(db, businessId));
  const repeats = (
    await db.query(
      `SELECT id, vendor_id, frequency, start_date, posted_through, due_days, lines, memo_enc FROM bill_repeats
        WHERE business_id = $1 AND stopped_at IS NULL AND start_date <= $2 AND (posted_through IS NULL OR posted_through < $2)`,
      [businessId, day],
    )
  ).rows;
  let added = 0;
  for (const r of repeats) {
    const from = r.posted_through ? addDaysTo(r.posted_through, 1) : r.start_date;
    for (const d of expenseRepeatDates({ frequency: r.frequency as ExpenseFrequency, startDate: r.start_date, endDate: null }, from, day)) {
      const lines = r.lines as Array<{ category: string; cents: number }>;
      const total = lines.reduce((t, l) => t + l.cents, 0);
      const c = await db.connect();
      try {
        await c.query("BEGIN");
        const ins = await c.query<{ id: string }>(
          `INSERT INTO bills (business_id, vendor_id, bill_date, due_date, memo_enc, total_cents, repeat_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (repeat_id, bill_date) WHERE repeat_id IS NOT NULL DO NOTHING RETURNING id`,
          [businessId, r.vendor_id, d, addDaysTo(d, r.due_days), r.memo_enc, total, r.id],
        );
        const id = ins.rows[0]?.id;
        if (id) {
          for (const [i, l] of lines.entries()) await c.query("INSERT INTO bill_lines (bill_id, position, category, amount_cents) VALUES ($1, $2, $3, $4)", [id, i, l.category, l.cents]);
          await syncBill(c, crypto, businessId, id);
        }
        await c.query("COMMIT");
        if (id) {
          added++;
          await recordAudit(db, { action: "bill.create", outcome: "success", businessId, resourceType: "bill", resourceId: id, metadata: { totalCents: total, repeat: true } });
        }
      } catch {
        // Closed books, for example: the date is skipped, not retried forever.
        await c.query("ROLLBACK").catch(() => {});
      } finally {
        c.release();
      }
    }
    await db.query("UPDATE bill_repeats SET posted_through = $2 WHERE id = $1 AND (posted_through IS NULL OR posted_through < $2)", [r.id, day]);
  }
  return added;
}

/** Background: repeating bills for every business that has them. */
export async function postAllBillRepeats(db: Db, crypto: FieldCrypto): Promise<number> {
  let n = 0;
  for (const r of (await db.query("SELECT DISTINCT business_id FROM bill_repeats WHERE stopped_at IS NULL")).rows) n += await postDueBillRepeats(db, crypto, r.business_id).catch(() => 0);
  return n;
}

/** The owner's reminder: how many bills are due soon or late, and how much. No vendor names in the email. */
export function billReminderEmail(v: { business: string; soon: { count: number; cents: number }; late: { count: number; cents: number }; link: string }) {
  const money = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
  const parts = [
    v.late.count ? `${v.late.count} ${v.late.count === 1 ? "bill is" : "bills are"} past due (${money(v.late.cents)})` : "",
    v.soon.count ? `${v.soon.count} ${v.soon.count === 1 ? "bill is" : "bills are"} due in the next ${BILL_DUE_SOON_DAYS} days (${money(v.soon.cents)})` : "",
  ].filter(Boolean);
  const subject = v.late.count ? `${v.business}: bills past due` : `${v.business}: bills due soon`;
  const text = `${parts.join(". ")}.\n\nSee them in your books: ${v.link}\n\nSAS Business`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<p>${esc(parts.join(". "))}.</p><p><a href="${esc(v.link)}">See them in your books</a></p><p>SAS Business</p>`;
  return { subject, text, html };
}

/**
 * Background: emails each business's owners once when bills come due soon and once when they're past due.
 * A business without email set up is tried again later.
 */
export async function remindBills(db: Db, crypto: FieldCrypto, publicUrl: string): Promise<{ sent: number }> {
  let sent = 0;
  const businesses = (
    await db.query(
      `SELECT DISTINCT b.business_id FROM bills b WHERE b.deleted_at IS NULL AND (b.reminded_soon_at IS NULL OR b.reminded_late_at IS NULL)
          AND b.total_cents > (SELECT COALESCE(SUM(p.amount_cents), 0) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL)
        LIMIT 50`,
    )
  ).rows;
  for (const { business_id: businessId } of businesses) {
    const today = await businessToday(db, businessId);
    const soonLimit = addDaysTo(today, BILL_DUE_SOON_DAYS);
    const rows = (
      await db.query(
        `SELECT b.id, b.due_date, b.reminded_soon_at, b.reminded_late_at,
                b.total_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM bill_payments p WHERE p.bill_id = b.id AND p.deleted_at IS NULL) AS left_cents
           FROM bills b WHERE b.business_id = $1 AND b.deleted_at IS NULL AND b.due_date <= $2`,
        [businessId, soonLimit],
      )
    ).rows.filter((r) => Number(r.left_cents) > 0);
    const late = rows.filter((r) => r.due_date < today && !r.reminded_late_at);
    const soon = rows.filter((r) => r.due_date >= today && !r.reminded_soon_at);
    if (!late.length && !soon.length) continue;
    const mail = await mailSettings(db, crypto, businessId);
    if (!mail) continue;
    const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
    const total = (xs: typeof rows) => ({ count: xs.length, cents: xs.reduce((t, r) => t + Number(r.left_cents), 0) });
    const email = billReminderEmail({ business: b.display_name || b.name, soon: total(soon), late: total(late), link: `${publicUrl.replace(/\/$/, "")}/accounting/books/bills` });
    const owners = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner'", [businessId])).rows;
    let ok = 0;
    for (const o of owners) {
      try {
        await sendMail(mail, crypto.decrypt(o.email_enc), email.subject, email.text, email.html);
        ok++;
      } catch {
        // Tried again on the next run.
      }
    }
    if (!ok) continue;
    sent += ok;
    if (late.length) await db.query("UPDATE bills SET reminded_late_at = now(), reminded_soon_at = COALESCE(reminded_soon_at, now()) WHERE id = ANY($1)", [late.map((r) => r.id)]);
    if (soon.length) await db.query("UPDATE bills SET reminded_soon_at = now() WHERE id = ANY($1)", [soon.map((r) => r.id)]);
    await recordAudit(db, { action: "bill.reminder_sent", outcome: "success", businessId, metadata: { late: late.length, soon: soon.length } });
  }
  return { sent };
}
