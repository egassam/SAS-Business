import pg from "pg";
import { AUDIT_COLUMNS, GENESIS, archivedChainEnds, chainKeyFor, recordAudit, rowChecksOut, trackKey, type AuditRow } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";
import type { JobLog } from "./jobs.js";

/**
 * The activity log check. Every chain of the activity log is recomputed, starting
 * where its archived months ended: the original single chain ("legacy"), the shared
 * account chain (sign-ins and the like) and one chain per business. A chain is
 * broken when an event's hash does not match its contents and the event before it,
 * when an event sits in another business's chain, or when the chain's remembered
 * last event is not its real last event (newest events removed).
 *
 * Results hold chain keys and event numbers only: never names or anything a person typed.
 */

/** A chain that does not check out, and the first event number where it stops checking out. */
export interface ChainBreak {
  chain: string;
  seq: number;
}

export interface CheckResult {
  events: number;
  chains: number;
  broken: ChainBreak[];
}

type Query = Pick<Db, "query">;
const BATCH = 5000;

/**
 * Runs `fn` on one consistent snapshot of the database, so events written while the
 * check runs (the app keeps working) can never look like missing or extra events.
 * A transaction client passed in (tests) is used as it is.
 */
async function onSnapshot<T>(db: Query, fn: (q: Query) => Promise<T>): Promise<T> {
  if (!(db instanceof pg.Pool)) return fn(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Checks the whole activity log, or with `businessId`, that business's chain (plus
 * the original single chain, which may hold its older events, and any of its events
 * filed under another chain). Reads in batches, so a large log never sits in memory at once.
 */
export async function checkChains(db: Query, businessId?: string): Promise<CheckResult> {
  return onSnapshot(db, async (q) => {
    const own = businessId ? chainKeyFor(businessId) : null;
    const archived = await archivedChainEnds(q);
    const last = new Map<string, string>();
    const lastSeq = new Map<string, number>();
    const broken = new Map<string, number>();
    const breakAt = (chain: string, seq: number) => {
      if (!broken.has(chain)) broken.set(chain, seq);
    };
    let events = 0;
    let after = 0;
    for (;;) {
      const { rows } = await q.query<AuditRow>(
        own
          ? `SELECT ${AUDIT_COLUMNS} FROM audit_events WHERE seq > $1 AND (chain_key = $2 OR chain_key IS NULL OR business_id = $3) ORDER BY seq LIMIT ${BATCH}`
          : `SELECT ${AUDIT_COLUMNS} FROM audit_events WHERE seq > $1 ORDER BY seq LIMIT ${BATCH}`,
        own ? [after, own, businessId] : [after],
      );
      for (const r of rows) {
        events++;
        const seq = Number(r.seq);
        const key = trackKey(r);
        // An event of a business filed under another chain breaks that business's chain.
        const home = r.chain_key === null ? null : chainKeyFor(r.business_id);
        if (home && home !== r.chain_key) {
          if (!own || home === own) breakAt(home, seq);
          if (own) continue; // Its own chain is not read here.
        }
        if (broken.has(key)) continue;
        if (!rowChecksOut(r, last.get(key) ?? archived.get(key) ?? GENESIS)) {
          breakAt(key, seq);
          continue;
        }
        last.set(key, r.hash);
        lastSeq.set(key, seq);
      }
      if (rows.length < BATCH) break;
      after = Number(rows[rows.length - 1]!.seq);
    }
    // Each chain's remembered last event must be its real last event.
    const heads = (
      await q.query<{ chain_key: string; last_seq: string; last_hash: string }>(
        own ? "SELECT chain_key, last_seq, last_hash FROM audit_chain_heads WHERE chain_key = $1" : "SELECT chain_key, last_seq, last_hash FROM audit_chain_heads",
        own ? [own] : [],
      )
    ).rows;
    for (const h of heads) {
      if (broken.has(h.chain_key)) continue;
      if ((last.get(h.chain_key) ?? archived.get(h.chain_key) ?? GENESIS) !== h.last_hash) breakAt(h.chain_key, Number(h.last_seq));
    }
    for (const [key, seq] of lastSeq) {
      if (key !== "legacy" && !broken.has(key) && !heads.some((h) => h.chain_key === key)) breakAt(key, seq);
    }
    const chains = new Set([...lastSeq.keys(), ...broken.keys(), ...heads.map((h) => h.chain_key)]);
    return { events, chains: chains.size, broken: [...broken].map(([chain, seq]) => ({ chain, seq })).sort((a, b) => a.seq - b.seq) };
  });
}

/** The breaks that matter to one business: its own chain, the original single chain and the shared account chain. */
export function breaksFor(businessId: string, broken: ChainBreak[]): ChainBreak[] {
  const own = chainKeyFor(businessId);
  return broken.filter((b) => b.chain === own || b.chain === "legacy" || b.chain === "account");
}

/** Saves a check's result. */
export async function saveCheck(db: Query, result: CheckResult, businessId: string | null = null): Promise<{ id: string; checkedAt: Date }> {
  const { rows } = await db.query<{ id: string; checked_at: Date }>(
    "INSERT INTO audit_checks (business_id, events, chains, broken) VALUES ($1,$2,$3,$4) RETURNING id, checked_at",
    [businessId, result.events, result.chains, JSON.stringify(result.broken)],
  );
  return { id: rows[0]!.id, checkedAt: rows[0]!.checked_at };
}

/** The alert email: no names, no health details, only that the check found a problem and what to do. */
export function securityAlertEmail(business: string, seq: number) {
  const subject = `Action needed: ${business}'s activity log check found a problem`;
  const lines = [
    `The daily check of ${business}'s activity log in No SAS Business found entries that were changed or are missing (from entry #${seq}).`,
    "The activity log is the record of every sign-in, change and view of protected information. Entries can only be added, so this means someone or something changed the database directly.",
    "What to do: open No SAS Business, then More, Activity log, to see the check. Do not delete anything. Contact No SAS Business support, and your HIPAA security officer if you have one: this may be a security incident you need to look into.",
  ];
  const text = lines.join("\n\n");
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = lines.map((l) => `<p>${esc(l)}</p>`).join("");
  return { subject, text, html };
}

/** Emails the business's own mailbox (if it has one) about a newly broken chain. */
async function alertBusiness(db: Db, crypto: FieldCrypto, businessId: string, seq: number): Promise<"sent" | "failed" | "no_mailbox"> {
  const mail = await mailSettings(db, crypto, businessId);
  if (!mail) return "no_mailbox";
  const b = (await db.query<{ name: string; display_name: string | null }>("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b) return "no_mailbox";
  const msg = securityAlertEmail(b.display_name || b.name, seq);
  const log = (await db.query<{ id: string }>("INSERT INTO email_log (business_id, kind, status, attempts) VALUES ($1,'security_alert','sending',1) RETURNING id", [businessId])).rows[0]!.id;
  try {
    await sendMail(mail, mail.fromAddress, msg.subject, msg.text, msg.html);
    await db.query("UPDATE email_log SET status = 'sent', sent_at = now() WHERE id = $1", [log]);
    return "sent";
  } catch {
    await db.query("UPDATE email_log SET status = 'failed', error = 'could not be sent' WHERE id = $1", [log]);
    return "failed";
  }
}

/**
 * The daily check, run by the background jobs: when the last whole-app check is
 * older than `everyHours`, checks every chain, saves the result and records it in
 * the activity log. A newly broken chain (not broken at the previous check) raises
 * the alert: an error line in the app's log that starts with "ACTIVITY LOG CHECK
 * FAILED" (the hosted version turns that line into an alarm, see docs/AWS_SETUP.md)
 * and an email to the business's own mailbox. The shared chains (account, legacy)
 * are emailed to every business only when `emailSharedChains` (the computer install,
 * where the owner is the only one to tell); online, the alarm goes to whoever runs the app.
 * Returns null when no check was due.
 */
export async function runScheduledCheck(
  db: Db,
  crypto: FieldCrypto,
  log: JobLog,
  opts: { everyHours: number; emailSharedChains: boolean; now?: Date; checker?: (db: Db) => Promise<CheckResult> },
): Promise<(CheckResult & { alerted: ChainBreak[] }) | null> {
  const now = opts.now ?? new Date();
  const previous = (
    await db.query<{ checked_at: Date; broken: ChainBreak[] }>("SELECT checked_at, broken FROM audit_checks WHERE business_id IS NULL ORDER BY checked_at DESC, id DESC LIMIT 1")
  ).rows[0];
  if (previous && now.getTime() - new Date(previous.checked_at).getTime() < opts.everyHours * 3_600_000) return null;

  const result = await (opts.checker ?? checkChains)(db);
  await saveCheck(db, result);
  const alerted = result.broken.filter((b) => !previous?.broken.some((p) => p.chain === b.chain && p.seq === b.seq));
  await recordAudit(db, {
    action: "audit.check",
    outcome: result.broken.length ? "failure" : "success",
    metadata: { events: result.events, chains: result.chains, broken: result.broken.length, newly_broken: alerted.length },
  });
  if (result.broken.length) {
    // Chain keys (business ids) and event numbers only.
    log.error({ broken: result.broken, newlyBroken: alerted.length }, "ACTIVITY LOG CHECK FAILED: entries were changed or are missing");
  } else {
    log.info({ events: result.events, chains: result.chains }, "activity log check passed");
  }

  for (const b of alerted) {
    let businesses: string[] = [];
    if (b.chain.startsWith("b:")) businesses = [b.chain.slice(2)];
    else if (opts.emailSharedChains) businesses = (await db.query<{ id: string }>("SELECT id FROM businesses")).rows.map((r) => r.id);
    for (const id of businesses) {
      const sent = await alertBusiness(db, crypto, id, b.seq).catch(() => "failed" as const);
      await recordAudit(db, { action: "audit.alert", outcome: sent === "sent" ? "success" : "failure", resourceType: "business", resourceId: id, metadata: { chain: b.chain === `b:${id}` ? "business" : b.chain, seq: b.seq, email: sent } }).catch(() => {});
    }
  }
  return { ...result, alerted };
}
