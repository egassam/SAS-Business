import { AUDIT_COLUMNS, GENESIS, archivedChainEnds, rowChecksOut, trackKey, type AuditRow } from "./audit.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { mailSettings, sendMail } from "./email.js";

/**
 * The activity log check. Every chain is recomputed from where its archived months
 * ended; a chain is broken when an event's hash is wrong, an event sits in the wrong
 * chain, or the chain's newest events are missing. The daily run records the result,
 * logs an alert line for the operator's alarm (hosted: a CloudWatch alarm on it), and
 * emails the owners and admins of a business once when its chain stops checking out.
 */

export interface ChainCheck {
  /** Events read. */
  events: number;
  /** Every chain seen (with events or a remembered head). */
  chains: Set<string>;
  /** Broken chains, each with the first event that did not check out. */
  broken: Map<string, number>;
  /** The first problem in the order the old single check found it (rows first, then heads). */
  first: number | null;
}

const BATCH = 5000;

/**
 * Checks every chain, or only `chainKey`. Reads in batches, so a large log never sits
 * in memory at once. Run it in one snapshot (see `checkInSnapshot`), or events written
 * while it reads could look like missing ones.
 */
export async function checkAuditChains(db: Pick<Db, "query">, chainKey?: string): Promise<ChainCheck> {
  const prevByChain = await archivedChainEnds(db);
  if (chainKey) for (const k of [...prevByChain.keys()]) if (k !== chainKey) prevByChain.delete(k);
  const lastSeqByChain = new Map<string, number>();
  const broken = new Map<string, number>();
  const chains = new Set<string>();
  let first: number | null = null;
  let events = 0;
  let after = -1;
  for (;;) {
    const { rows } = await db.query<AuditRow>(
      chainKey
        ? `SELECT ${AUDIT_COLUMNS} FROM audit_events WHERE chain_key = $2 AND seq > $1 ORDER BY seq LIMIT ${BATCH}`
        : `SELECT ${AUDIT_COLUMNS} FROM audit_events WHERE seq > $1 ORDER BY seq LIMIT ${BATCH}`,
      chainKey ? [after, chainKey] : [after],
    );
    for (const r of rows) {
      const key = trackKey(r);
      chains.add(key);
      if (!broken.has(key) && !rowChecksOut(r, prevByChain.get(key) ?? GENESIS)) {
        broken.set(key, Number(r.seq));
        first ??= Number(r.seq);
      }
      prevByChain.set(key, r.hash);
      lastSeqByChain.set(key, Number(r.seq));
    }
    events += rows.length;
    if (rows.length < BATCH) break;
    after = Number(rows[rows.length - 1]!.seq);
  }
  // The remembered last event of each chain must be the real last event, so a
  // chain's newest events cannot quietly go missing.
  const heads = (
    await db.query<{ chain_key: string; last_seq: string; last_hash: string }>(
      chainKey ? "SELECT chain_key, last_seq, last_hash FROM audit_chain_heads WHERE chain_key = $1" : "SELECT chain_key, last_seq, last_hash FROM audit_chain_heads",
      chainKey ? [chainKey] : [],
    )
  ).rows;
  let headProblem: number | null = null;
  for (const h of heads) {
    chains.add(h.chain_key);
    if (prevByChain.get(h.chain_key) !== h.last_hash && !broken.has(h.chain_key)) {
      broken.set(h.chain_key, Number(h.last_seq));
      headProblem ??= Number(h.last_seq);
    }
  }
  for (const [key, seq] of lastSeqByChain) {
    if (key !== "legacy" && !heads.some((h) => h.chain_key === key) && !broken.has(key)) {
      broken.set(key, seq);
      headProblem ??= seq;
    }
  }
  return { events, chains, broken, first: first ?? headProblem };
}

/** Runs `fn` in one read-only snapshot, so events written meanwhile are not half seen. */
export async function checkInSnapshot<T>(db: Db, fn: (q: Pick<Db, "query">) => Promise<T>): Promise<T> {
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

/** A business's chain key, or null for the account and legacy chains. */
function businessOf(chainKey: string): string | null {
  return chainKey.startsWith("b:") ? chainKey.slice(2) : null;
}

export interface ChainStatus {
  checkedAt: string | null;
  ok: boolean | null;
  brokenSince: string | null;
}

/** Saves one chain's result; returns true when the chain has just broken (it was fine or never checked). */
export async function saveChainResult(db: Pick<Db, "query">, chainKey: string, brokenAt: number | null): Promise<boolean> {
  const { rows } = await db.query<{ newly: boolean }>(
    `INSERT INTO audit_chain_status AS s (chain_key, checked_at, ok, first_broken_seq, broken_since)
     VALUES ($1, now(), $2::bigint IS NULL, $2, CASE WHEN $2::bigint IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (chain_key) DO UPDATE SET
       checked_at = now(),
       ok = EXCLUDED.ok,
       first_broken_seq = CASE WHEN EXCLUDED.ok THEN NULL ELSE least(s.first_broken_seq, EXCLUDED.first_broken_seq) END,
       broken_since = CASE WHEN EXCLUDED.ok THEN NULL ELSE coalesce(s.broken_since, now()) END,
       alerted_at = CASE WHEN EXCLUDED.ok THEN NULL ELSE s.alerted_at END
     RETURNING (NOT ok AND alerted_at IS NULL) AS newly`,
    [chainKey, brokenAt],
  );
  return rows[0]!.newly;
}

export async function chainStatus(db: Pick<Db, "query">, businessId: string): Promise<ChainStatus> {
  const r = (await db.query("SELECT checked_at, ok, broken_since FROM audit_chain_status WHERE chain_key = $1", [`b:${businessId}`])).rows[0];
  if (!r) return { checkedAt: null, ok: null, brokenSince: null };
  return { checkedAt: new Date(r.checked_at).toISOString(), ok: r.ok, brokenSince: r.broken_since ? new Date(r.broken_since).toISOString() : null };
}

/** The alert email: no names, no events, only that the check found a problem and what to do. */
export function auditAlertEmail(businessName: string): { subject: string; text: string; html: string } {
  const subject = "Activity log check: action needed";
  const lines = [
    `The daily check of ${businessName}'s activity log in No SAS Business found an entry that was changed or removed outside the app.`,
    "The app records every sign-in, change and view of protected information, and links each entry to the one before it, so a change made directly in the database shows up here.",
    "What to do now:",
    "1. Open No SAS Business, More, Activity log, to see when it was found.",
    "2. Leave the computer and its backups as they are, so nothing that could explain it is lost.",
    "3. Treat it as a possible security incident: follow your incident response plan and contact the person who looks after your computer or account.",
    "This email has no client information in it.",
  ];
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return { subject, text: lines.join("\n\n"), html: lines.map((l) => `<p>${esc(l)}</p>`).join("") };
}

/** Emails the owners and admins of a business from its own mailbox. Returns how many were sent. */
async function alertBusiness(db: Db, crypto: FieldCrypto, businessId: string): Promise<number> {
  const mail = await mailSettings(db, crypto, businessId);
  if (!mail) return 0;
  const b = (await db.query("SELECT name, display_name FROM businesses WHERE id = $1", [businessId])).rows[0];
  if (!b) return 0;
  const people = (await db.query("SELECT u.email_enc FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role IN ('owner','admin')", [businessId])).rows;
  const email = auditAlertEmail(b.display_name || b.name);
  let sent = 0;
  for (const p of people) {
    try {
      await sendMail(mail, crypto.decrypt(p.email_enc), email.subject, email.text, email.html);
      sent += 1;
    } catch {
      // The screen still shows the problem; the operator's alarm comes from the log line.
    }
  }
  return sent;
}

export interface CheckLog {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/** The log line the operator's alarm watches for (hosted: a CloudWatch metric filter). */
export const ALERT_MESSAGE = "ALERT activity log check found a problem";
export const FAILED_MESSAGE = "ALERT activity log check could not run";
const EVERY_MS = 24 * 60 * 60 * 1000;

/**
 * The daily check. Skips when a check finished in the last 24 hours (unless `force`),
 * so restarts and several app copies never repeat it. `check` is for tests.
 */
export async function runAuditCheck(
  db: Db,
  crypto: FieldCrypto,
  log: CheckLog,
  opts: { force?: boolean; check?: () => Promise<ChainCheck> } = {},
): Promise<{ ran: boolean; broken: number; alerted: number }> {
  if (!opts.force) {
    const last = (await db.query("SELECT 1 FROM audit_check_runs WHERE error IS NULL AND finished_at > now() - $1 * interval '1 millisecond'", [EVERY_MS])).rowCount;
    if (last) return { ran: false, broken: 0, alerted: 0 };
  }
  const run = (await db.query<{ id: string }>("INSERT INTO audit_check_runs DEFAULT VALUES RETURNING id")).rows[0]!.id;
  let result: ChainCheck;
  try {
    result = await (opts.check ?? (() => checkInSnapshot(db, (q) => checkAuditChains(q))))();
  } catch (err) {
    const name = (err as Error)?.name ?? "Error";
    await db.query("UPDATE audit_check_runs SET finished_at = now(), error = $2 WHERE id = $1", [run, name.slice(0, 60)]);
    log.error({ err: { name } }, FAILED_MESSAGE);
    throw err;
  }
  let alerted = 0;
  const newlyBroken: string[] = [];
  for (const key of new Set([...result.chains, ...result.broken.keys()])) {
    if (await saveChainResult(db, key, result.broken.get(key) ?? null)) newlyBroken.push(key);
  }
  for (const key of newlyBroken) {
    const businessId = businessOf(key);
    if (businessId) alerted += await alertBusiness(db, crypto, businessId);
    await db.query("UPDATE audit_chain_status SET alerted_at = now() WHERE chain_key = $1", [key]);
  }
  await db.query("UPDATE audit_check_runs SET finished_at = now(), events_checked = $2, chains_checked = $3, broken_chains = $4 WHERE id = $1", [
    run, result.events, result.chains.size, result.broken.size,
  ]);
  if (result.broken.size) {
    // Ids and counts only: which chains, and the first event that did not check out.
    log.error({ brokenChains: result.broken.size, newlyBroken: newlyBroken.length, chains: [...result.broken.keys()].slice(0, 20), firstBrokenSeq: result.first }, ALERT_MESSAGE);
  } else {
    log.info({ events: result.events, chains: result.chains.size }, "activity log check: all entries check out");
  }
  return { ran: true, broken: result.broken.size, alerted };
}
