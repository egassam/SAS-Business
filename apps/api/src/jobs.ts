import { randomUUID } from "node:crypto";
import { refreshDueCalendars } from "./calendar-refresh.js";
import { hostname } from "node:os";
import { ArchiveError, archiveOldMonths, type ArchiveStore } from "./audit-archive.js";
import { runAuditCheck } from "./audit-check.js";
import { deleteDueBusinesses } from "./closing.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { sendDueReminders, type MailSettings } from "./email.js";
import type { SmsSender } from "./sms.js";
import { billExtraTexts, sendTextLimitNotices } from "./texting.js";
import { sendDueGifts } from "./gifts.js";
import { sendCampaignBatch } from "./campaigns.js";
import { sendPortalInviteBatch } from "./routes/portal-invite.js";
import { publishDuePosts } from "./social.js";
import { sendAutoEmails } from "./auto-emails.js";
import { runInvoiceFollowUps } from "./invoice-jobs.js";
import { forgetFormerMembers } from "./fitness.js";
import { tidyVideos, type VideoStore } from "./videos.js";
import { deleteOldSaleDrafts } from "./routes/sale-drafts.js";
import { RekeyError, rekeyIfNeeded } from "./rekey.js";
import { checkWaitingGiftOrders } from "./routes/online-gifts.js";
import { checkWaitingInvoicePayments } from "./routes/invoice-pay.js";
import { checkWaitingPortalFeePayments } from "./routes/portal-pay.js";
import { checkWaitingCardRequests } from "./routes/card-requests.js";
import { remindLaterCharges, sendLaterChargeLinks } from "./later-charges.js";
import { checkEstimateDeposits, remindEstimates } from "./estimates.js";
import { checkDepositHolds } from "./deposits.js";
import { runMonthlyBilling } from "./routes/monthly-billing.js";
import { checkWaitingMembershipPayments, runMembershipAutopay, sendMembershipRenewals } from "./routes/membership-billing.js";
import type { StripeApi } from "./stripe.js";
import { sendTaxNotices, syncAllPlans } from "./platform-billing.js";
import { syncAllSoftware } from "./software-sync.js";
import { PLATFORM_CONTACT } from "./routes/data.js";
import { syncAllPayouts } from "./bank.js";
import { syncAllConnections } from "./bank-link.js";
import { syncAllAssets } from "./assets.js";
import { postAllBillRepeats, remindBills } from "./bills.js";
import { remindHrExpiries } from "./routes/hr.js";
import { remindEstimatedTax } from "./estimated-tax.js";
import { fillBirthdaysFromForms } from "./form-birthdays.js";
import { backfillDueBusinesses, syncExpiredGifts } from "./ledger.js";
import { checkDueBooks } from "./routes/accounting.js";
import { checkWaitingPackPayments, expirePacks, sendClassReminders, sendPackNotices, syncAllPackUses } from "./class-packs.js";

export interface JobLog {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

const LEASE = "background-jobs";
const UPKEEP_EVERY_MS = 60 * 60 * 1000;

/**
 * Takes (or renews) the background-jobs lease. Only one copy of the app holds it
 * at a time; if that copy stops, the lease runs out and another takes over.
 * Uses a table row, not a session lock, so it works through connection poolers.
 */
export async function takeLease(db: Db, holder: string, seconds: number, name = LEASE): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO job_leases (name, holder, expires_at) VALUES ($1, $2, now() + $3 * interval '1 second')
     ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
      WHERE job_leases.holder = EXCLUDED.holder OR job_leases.expires_at < now()
     RETURNING holder`,
    [name, holder, seconds],
  );
  return rows.length === 1;
}

/** Keeps the activity log's month tables created three months ahead. */
export async function auditUpkeep(db: Db): Promise<void> {
  await db.query("SELECT audit_ensure_months(now()::date, (now() + interval '3 months')::date)");
}

/**
 * Runs reminders, scheduled gift certificates and upkeep every `intervalSeconds`,
 * in whichever copy of the app holds the lease. Returns a function that stops it.
 * Each email is also claimed in email_log before it is sent, so even an overlap
 * during a hand-over never sends twice.
 */
export function startJobs(opts: {
  db: Db;
  crypto: FieldCrypto;
  log: JobLog;
  intervalSeconds: number;
  /** Archive activity log months older than keepMonths (hosted). */
  archive?: { store: ArchiveStore; keepMonths: number };
  /** The address for links in emails (online); without it (development and tests), each business's learned address. */
  publicUrl?: string;
  /** Stripe, to finish gift certificate orders whose buyer left during the bank's check. */
  stripe?: StripeApi;
  /** The install's own sender (for No SAS Business's own emails to owners), when it has one. */
  systemMail?: MailSettings | null;
  /** Text reminders, when texting is set up (SMS_PROVIDER). */
  sms?: SmsSender | null;
  /** Tests only: a stand-in for Plaid. */
  plaidApiBase?: string;
  /** Where workout videos are kept, when they are. */
  videoStore?: VideoStore | null;
  metaApiBase?: string;
}): () => void {
  const { db, crypto, log, intervalSeconds, archive, publicUrl, stripe, sms, plaidApiBase, metaApiBase, videoStore = null } = opts;
  const holder = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const leaseSeconds = Math.max(intervalSeconds * 3, 600);
  let running = false;
  let lastUpkeep = 0;
  let lastMembershipRun = 0;
  let lastTextBillRun = 0;
  let lastMonthlyBillingRun = 0;
  let lastRenewalRun = 0;
  let lastAssetRun = 0;
  let lastWorkoutRun = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (!(await takeLease(db, holder, leaseSeconds))) return;
      if (Date.now() - lastUpkeep > UPKEEP_EVERY_MS) {
        await auditUpkeep(db);
        lastUpkeep = Date.now();
        // Once a day: check every chain of the activity log, and alert on a problem.
        // Its own failures are logged (with an alert line) inside; the rest still runs.
        await runAuditCheck(db, crypto, log).catch(() => {});
        // While the data key is being changed: encrypt everything again with the new key.
        try {
          const r = await rekeyIfNeeded(db, crypto, videoStore);
          if (r) log.info({ ...r }, r.remaining ? "data key change: some values still on an earlier key" : "data key change: everything is on the new key");
        } catch (err) {
          log.error({ err: { name: (err as Error)?.name, message: err instanceof RekeyError ? err.message : undefined } }, "ALERT data key change could not finish");
        }
        // Closed businesses whose 30 days are up are deleted for good.
        const deleted = await deleteDueBusinesses(db, log);
        if (deleted) log.info({ deleted }, "closed businesses deleted");
        if (archive) {
          try {
            for (const a of await archiveOldMonths(db, crypto, archive.store, archive.keepMonths)) {
              log.info({ month: a.month, events: a.events }, "activity log month archived");
            }
          } catch (err) {
            // Messages name a month and event number only.
            log.error({ err: { name: (err as Error).name, message: err instanceof ArchiveError ? err.message : undefined } }, "activity log archiving stopped");
          }
        }
      }
      const r = await sendDueReminders(db, crypto, Date.now(), { publicUrl, sms });
      if (r.sent || r.failed) log.info({ sent: r.sent, failed: r.failed }, "appointment reminders");
      if (r.texts && (r.texts.sent || r.texts.failed)) log.info({ sent: r.texts.sent, failed: r.texts.failed }, "text reminders");
      const c = await sendCampaignBatch(db, crypto);
      if (c.sent || c.failed) log.info({ sent: c.sent, failed: c.failed }, "campaign emails");
      // Planner posts scheduled for Facebook and Instagram.
      const sp = await publishDuePosts(db, crypto, { metaApiBase, publicUrl });
      if (sp.published || sp.failed) log.info({ published: sp.published, failed: sp.failed }, "social posts");
      const pi = await sendPortalInviteBatch(db, crypto);
      if (pi.sent || pi.failed) log.info({ sent: pi.sent, failed: pi.failed }, "client portal invitations");
      const a = await sendAutoEmails(db, crypto, Date.now(), 40, publicUrl);
      if (a.sent || a.failed) log.info({ sent: a.sent, failed: a.failed }, "automatic emails");
      const inv = await runInvoiceFollowUps(db, crypto, Date.now(), 40, { publicUrl });
      if (inv.made || inv.sent || inv.failed) log.info({ made: inv.made, sent: inv.sent, failed: inv.failed }, "repeating invoices and reminders");
      const er = await remindEstimates(db, crypto, publicUrl);
      if (er.sent || er.failed) log.info({ sent: er.sent, failed: er.failed }, "estimate reminders");
      // Bills (books part 4): repeating bills, then the owner's due-soon and past-due emails.
      const rb = await postAllBillRepeats(db, crypto);
      if (rb) log.info({ made: rb }, "repeating bills");
      if (publicUrl) {
        const br = await remindBills(db, crypto, publicUrl);
        if (br.sent) log.info({ sent: br.sent }, "bill reminders");
        // HR: staff licenses and insurance about to expire, or expired.
        const hx = await remindHrExpiries(db, crypto, publicUrl);
        if (hx.sent) log.info({ sent: hx.sent }, "HR expiry reminders");
        // Estimated taxes (books part 7): the owner's email 7 days before each due date.
        const et = await remindEstimatedTax(db, crypto, publicUrl);
        if (et.sent) log.info({ sent: et.sent }, "estimated tax reminders");
        // Cards to charge later (owner, 2026-12-20): the owner's morning email while any are left.
        const lr = await remindLaterCharges(db, crypto, publicUrl);
        if (lr.sent) log.info({ sent: lr.sent }, "cards to charge reminders");
      }
      // Group classes: reminder emails, class packs' classes used (and kept when a pack expires), and pack notices.
      const crm = await sendClassReminders(db, crypto, publicUrl);
      if (crm.sent || crm.failed) log.info({ sent: crm.sent, failed: crm.failed }, "class reminders");
      const pu = await syncAllPackUses(db, crypto);
      if (pu) log.info({ synced: pu }, "class pack classes put in the books");
      const pe = await expirePacks(db, crypto);
      if (pe) log.info({ closed: pe }, "expired class packs closed");
      const pn = await sendPackNotices(db, crypto, publicUrl);
      if (pn.sent) log.info({ sent: pn.sent }, "class pack notices");
      // Assets (books part 5): each month's depreciation once the month has ended; checked hourly.
      if (Date.now() - lastAssetRun > 60 * 60 * 1000) {
        lastAssetRun = Date.now();
        const af = await syncAllAssets(db, crypto);
        if (af) log.info({ failed: af }, "asset depreciation not posted");
      }
      if (Date.now() - lastRenewalRun > 15 * 60 * 1000) {
        lastRenewalRun = Date.now();
        const mr = await sendMembershipRenewals(db, crypto, publicUrl);
        if (mr.sent || mr.failed) log.info({ sent: mr.sent, failed: mr.failed }, "membership renewal reminders");
      }
      // Former members' workouts: noted when their access ends, deleted a year later (owner, 2026-12-22).
      if (Date.now() - lastWorkoutRun > 6 * 60 * 60 * 1000) {
        lastWorkoutRun = Date.now();
        const fm = await forgetFormerMembers(db);
        if (fm.deleted) log.info({ deleted: fm.deleted }, "former members' workouts deleted after a year");
      }
      // Workout videos: form checks past 90 days, and files of deleted videos (owner, 2026-12-23).
      if (videoStore) {
        try {
          const tv = await tidyVideos(db, videoStore);
          if (tv.expired || tv.files) log.info({ expired: tv.expired, files: tv.files }, "workout videos deleted");
        } catch (err) {
          // Storage not answering doesn't stop the rest; it's tried again next time.
          log.error({ err: { name: (err as Error).name } }, "workout videos could not be tidied");
        }
      }
      // Sales in progress left untouched for 7 days (owner, 2026-12-20).
      const sd = await deleteOldSaleDrafts(db);
      if (sd) log.info({ deleted: sd }, "old sales in progress thrown away");
      // Gift certificates that just expired: unused money becomes income in the accrual books.
      const eg = await syncExpiredGifts(db, crypto);
      if (eg) log.info({ synced: eg }, "expired gift certificates put in the books");
      // Birthdays from intake forms filled in before 2026-12-22, once for each business.
      const bd = await fillBirthdaysFromForms(db, crypto);
      if (bd.filled) log.info(bd, "birthdays filled in from intake forms");
      // Records made before the books existed: one business per run, then the daily books-equal-reports check.
      const bf = await backfillDueBusinesses(db, crypto);
      if (bf.done || bf.failed) log.info({ businesses: bf.done, failed: bf.failed }, "past records put in the books");
      const bad = await checkDueBooks(db, crypto);
      if (bad.length) log.error({ businessIds: bad }, "books don't match the reports");
      const g = await sendDueGifts(db, crypto);
      if (g.sent || g.failed) log.info({ sent: g.sent, failed: g.failed }, "scheduled gift certificates");
      if (stripe) {
        const o = await checkWaitingGiftOrders(db, crypto, stripe);
        if (o.paid || o.failed) log.info({ paid: o.paid, closed: o.failed }, "online gift certificate orders checked");
        const ip = await checkWaitingInvoicePayments(db, crypto, stripe, publicUrl);
        if (ip.paid || ip.failed) log.info({ paid: ip.paid, closed: ip.failed }, "invoice card payments checked");
        const pf = await checkWaitingPortalFeePayments(db, crypto, stripe, publicUrl);
        if (pf.paid || pf.failed) log.info({ paid: pf.paid, closed: pf.failed }, "portal fee card payments checked");
        const dh = await checkDepositHolds(db, crypto, stripe);
        if (dh.paid || dh.released) log.info({ paid: dh.paid, released: dh.released }, "online booking deposits checked");
        const ed = await checkEstimateDeposits(db, crypto, stripe, publicUrl);
        if (ed.paid || ed.failed) log.info({ paid: ed.paid, closed: ed.failed }, "estimate deposits checked");
        const cr = await checkWaitingCardRequests(db, crypto, stripe);
        if (cr.paid || cr.failed) log.info({ paid: cr.paid, reopened: cr.failed }, "QR card payments checked");
        // Cards to charge later: the pay link emailed the next morning, once card payments work again.
        const ll = await sendLaterChargeLinks(db, crypto, stripe, publicUrl);
        if (ll.sent || ll.failed) log.info({ sent: ll.sent, failed: ll.failed }, "card to charge pay links emailed");
        const pw = await checkWaitingPackPayments(db, crypto, stripe, publicUrl);
        if (pw.paid || pw.failed) log.info({ paid: pw.paid, closed: pw.failed }, "class pack card payments checked");
        const mw = await checkWaitingMembershipPayments(db, crypto, stripe, publicUrl);
        if (mw.paid || mw.failed) log.info({ paid: mw.paid, closed: mw.failed }, "membership card payments checked");
        // Dues come up by the day: saved cards are charged every 15 minutes at most.
        if (Date.now() - lastMembershipRun > 15 * 60 * 1000) {
          lastMembershipRun = Date.now();
          const ma = await runMembershipAutopay(db, crypto, stripe, publicUrl);
          if (ma.paid || ma.failed) log.info({ paid: ma.paid, failed: ma.failed }, "membership automatic payments");
        }
        // No SAS Business subscriptions, read again from Stripe once a day each.
        const sp = await syncAllPlans(db, crypto, stripe);
        if (sp.synced || sp.failed) log.info({ synced: sp.synced, failed: sp.failed }, "subscriptions checked");
        // Texts past a month's included ones, charged after the month ends.
        const xt = Date.now() - lastTextBillRun > 60 * 60 * 1000 ? await billExtraTexts(db, crypto, stripe) : { billed: 0, failed: 0 };
        if (Date.now() - lastTextBillRun > 60 * 60 * 1000) lastTextBillRun = Date.now();
        if (xt.billed || xt.failed) log.info({ billed: xt.billed, failed: xt.failed }, "extra texts billed");
        // Software companies' own Stripe accounts, read again every 6 hours each.
        const sw = await syncAllSoftware(db, crypto, stripe);
        if (sw.synced || sw.failed) log.info({ synced: sw.synced, failed: sw.failed }, "software subscriptions read from Stripe");
        // Stripe payouts into the books (and matched to bank lines), every 6 hours each.
        const po = await syncAllPayouts(db, crypto, stripe);
        if (po.synced || po.failed) log.info({ synced: po.synced, failed: po.failed }, "stripe payouts read");
        // Live bank connections (books part 8): each about once a day, sooner when Plaid has news.
        const bl = await syncAllConnections(db, crypto, { stripe, plaidBase: plaidApiBase, publicUrl });
        if (bl.synced || bl.failed) log.info({ synced: bl.synced, failed: bl.failed }, "bank connections read");
      }
      // Clients billed monthly: last month's draft invoice, on or after the 1st (looked at every 15 minutes).
      if (Date.now() - lastMonthlyBillingRun > 15 * 60 * 1000) {
        lastMonthlyBillingRun = Date.now();
        const mb = await runMonthlyBilling(db, crypto);
        if (mb.made) log.info({ made: mb.made }, "monthly billing drafts made");
      }
      const cal = await refreshDueCalendars(db, crypto);
      if (cal.ok || cal.failed) log.info({ ok: cal.ok, failed: cal.failed }, "calendars read for busy times");
      const tl = await sendTextLimitNotices(db, crypto, opts.systemMail ?? null);
      if (tl) log.info({ sent: tl }, "text limit notices");
      const tn = await sendTaxNotices(db, crypto, opts.systemMail ?? null, PLATFORM_CONTACT);
      if (tn.sent || tn.failed) log.info({ sent: tn.sent, failed: tn.failed }, "sales tax notices");
    } catch (err) {
      log.error({ err: { name: (err as Error).name } }, "background jobs failed");
    } finally {
      running = false;
    }
  };
  const every = setInterval(tick, intervalSeconds * 1000);
  every.unref();
  const first = setTimeout(tick, Math.min(10_000, intervalSeconds * 1000));
  first.unref();
  return () => {
    clearInterval(every);
    clearTimeout(first);
  };
}
