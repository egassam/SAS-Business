import { PassThrough } from "node:stream";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/**
 * Download all of a business's data (HIPAA: give a covered entity its records back,
 * for example when it leaves). One ZIP file with a CSV per kind of record, every
 * encrypted field opened, and stored files (receipt photos, the logo) as files.
 *
 * Which tables go in is found from the database itself, so a new module's table is
 * never left out: every table with a business_id, and every table that belongs to one
 * of those through a foreign key (sale lines to sales, and so on). Left out: sign-in
 * secrets (passwords, PINs, two-step secrets, link tokens, lookup hashes), the email
 * password, and the app's own internal tables.
 *
 * Everything is read in one read-only snapshot, so the files agree with each other.
 */

/** App-internal tables, or ones with nothing of the business's own. */
const SKIP_TABLES = new Set([
  "schema_migrations", "job_leases", "sessions", "users",
  "audit_chain_heads", "audit_archive_marks", "audit_archives", "audit_check_runs", "audit_chain_status", "video_trash",
]);

/** Columns never exported: sign-in secrets, link tokens, lookup hashes and the mailbox password. */
export function isSecretColumn(table: string, column: string): boolean {
  if (/_(lookup|hash)$/.test(column)) return true;
  if (/(^|_)(token|secret|password|pass|pin)(_|$)/.test(column)) return true;
  if (table === "businesses" && column === "early_list_key_enc") return true;
  // A new hire's page, not sent yet: theirs until they send it.
  if (table === "hr_packets" && column === "draft_enc") return true;
  // A member's private progress photos: theirs, seen only by who they chose (owner, 2026-12-22).
  if (table === "fitness_photos" && column === "file_enc") return true;
  // A form check is between the member and the one they picked, the owner left out (owner, 2026-12-23).
  if (table === "fitness_form_checks" && column.endsWith("_enc")) return true;
  return false;
}

interface Column { name: string; type: string }
interface TablePlan {
  table: string;
  columns: Column[];
  /** The SQL that picks this business's rows ($1 = business id). */
  where: string;
  orderBy: string;
}

/** Works out which tables, columns and rows belong to a business. */
export async function exportPlan(db: Pick<Db, "query">): Promise<TablePlan[]> {
  const cols = (
    await db.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT c.table_name, c.column_name, c.data_type
         FROM information_schema.columns c
         JOIN pg_class k ON k.relname = c.table_name
         JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = c.table_schema
        WHERE c.table_schema = 'public' AND k.relkind IN ('r','p') AND NOT k.relispartition
        ORDER BY c.table_name, c.ordinal_position`,
    )
  ).rows;
  const byTable = new Map<string, Column[]>();
  for (const c of cols) {
    if (SKIP_TABLES.has(c.table_name)) continue;
    const list = byTable.get(c.table_name) ?? [];
    list.push({ name: c.column_name, type: c.data_type });
    byTable.set(c.table_name, list);
  }
  const pks = (
    await db.query<{ table_name: string; columns: string[] }>(
      `SELECT c.conrelid::regclass::text AS table_name, array_agg(a.attname ORDER BY k.ord)::text[] AS columns
         FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        WHERE c.contype = 'p' AND c.connamespace = 'public'::regnamespace
        GROUP BY c.conrelid`,
    )
  ).rows;
  const pkOf = new Map(pks.map((p) => [p.table_name, p.columns]));
  const fks = (
    await db.query<{ child: string; column: string; parent: string; parent_column: string }>(
      // The owning link first (ON DELETE CASCADE): a sale line belongs to its sale, not to the service or
      // membership charge it also points at (found 2026-12-17: the download left out most sale lines, and
      // deleting a closed business with sales failed).
      `SELECT c.conrelid::regclass::text AS child, a.attname AS column, c.confrelid::regclass::text AS parent, pa.attname AS parent_column
         FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
         JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
        WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1 AND c.connamespace = 'public'::regnamespace
        ORDER BY 1, (c.confdeltype = 'c') DESC, 2`,
    )
  ).rows;

  const hasBusiness = (t: string) => (byTable.get(t) ?? []).some((c) => c.name === "business_id");
  const plans: TablePlan[] = [];
  const order = (t: string) => {
    const pk = pkOf.get(t);
    return pk?.length ? pk.map((c) => `"${c}"`).join(", ") : "ctid";
  };
  for (const [table, columns] of byTable) {
    const kept = columns.filter((c) => !isSecretColumn(table, c.name));
    if (table === "businesses") {
      plans.push({ table, columns: kept, where: "id = $1", orderBy: "id" });
    } else if (hasBusiness(table)) {
      plans.push({ table, columns: kept, where: "business_id = $1", orderBy: order(table) });
    } else {
      // Belongs to a business through its parent (the first link to a table that has business_id).
      const link = fks.find((f) => f.child === table && f.parent !== table && hasBusiness(f.parent));
      if (!link) continue;
      plans.push({
        table,
        columns: kept,
        where: `"${link.column}" IN (SELECT "${link.parent_column}" FROM "${link.parent}" WHERE business_id = $1)`,
        orderBy: order(table),
      });
    }
  }
  return plans.sort((a, b) => (a.table === "businesses" ? -1 : b.table === "businesses" ? 1 : a.table.localeCompare(b.table)));
}

/** One CSV cell. Cells that a spreadsheet would run as a formula get a leading apostrophe. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };

export interface ExportCounts { tables: number; rows: number; files: number; unreadable: number }

const README = (businessName: string, when: string) => `All data for ${businessName}, downloaded from No SAS Business on ${when}.

THIS FILE HOLDS HEALTH INFORMATION AND OTHER PRIVATE DETAILS (clients, notes,
intake forms, payroll). Keep it only on an encrypted computer or drive, never
email it, and delete it when you no longer need it.

What's inside
- One CSV file per kind of record (open in Excel, Numbers or Google Sheets).
  Columns that were stored encrypted are opened (decrypted) and named without "_enc".
  Dates and times are in UTC (ISO 8601). Amounts ending in "_cents" are in cents.
  Ids link the files together: for example appointments.csv client_id is clients.csv id.
- files/: stored files (receipt photos, your logo). The CSV column says which file.
- team.csv: the names and emails behind user ids (created_by, staff_user_id and so on).
- activity_log.csv is the business's activity log (audit_events): who did what and
  when, by ids. Each entry's hash links it to the one before it.

Not included, on purpose: passwords, PINs, two-step sign-in secrets, link tokens and
your email account's password. Members' progress photos aren't included either:
each person downloads their own. Workout videos, and what's written in form checks,
aren't included. Cell values a spreadsheet would treat as a formula
start with an apostrophe (').
`;

/** Friendlier file names for a few tables. */
const FILE_NAME: Record<string, string> = { audit_events: "activity_log", businesses: "business" };

/**
 * Streams the ZIP. Returns the stream at once; `done` resolves with the counts once
 * everything is written (or rejects, and the stream is destroyed).
 */
export function exportBusiness(db: Db, crypto: FieldCrypto, businessId: string, businessName: string, day = new Date().toISOString().slice(0, 10)): { stream: PassThrough; done: Promise<ExportCounts> } {
  const out = new PassThrough();
  const zip = new Zip((err, chunk, final) => {
    if (err) return out.destroy(err);
    out.write(Buffer.from(chunk));
    if (final) out.end();
  });
  const addFile = (name: string, data: Uint8Array, compress = true) => {
    const f = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(f);
    f.push(data, true);
  };
  const text = (s: string) => new TextEncoder().encode(s);

  const done = (async (): Promise<ExportCounts> => {
    const counts: ExportCounts = { tables: 0, rows: 0, files: 0, unreadable: 0 };
    const client = await db.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      addFile("README.txt", text(README(businessName, day)));
      for (const plan of await exportPlan(client)) {
        const name = FILE_NAME[plan.table] ?? plan.table;
        const header = plan.columns.map((c) => (c.name.endsWith("_enc") ? c.name.slice(0, -4) : c.name));
        const csv = new ZipDeflate(`${name}.csv`, { level: 6 });
        zip.add(csv);
        csv.push(text(`﻿${header.map(csvCell).join(",")}\r\n`));
        const select = plan.columns.map((c) => `"${c.name}"`).join(", ");
        const BATCH = 1000;
        for (let offset = 0; ; offset += BATCH) {
          const { rows } = await client.query(`SELECT ${select} FROM "${plan.table}" WHERE ${plan.where} ORDER BY ${plan.orderBy} LIMIT ${BATCH} OFFSET ${offset}`, [businessId]);
          let chunk = "";
          for (const row of rows) {
            const cells = plan.columns.map((c) => {
              const v = row[c.name];
              if (v === null || v === undefined) return "";
              if (c.type === "bytea") {
                // A stored file: written to files/, the cell says where.
                const data = c.name.endsWith("_enc") ? crypto.openFile(v as Buffer) : (v as Buffer);
                const mime = (row.mime ?? row[`${c.name.replace(/_enc$/, "")}_mime`]) as string | undefined;
                const id = row.id ?? `${counts.files + 1}`;
                const file = `files/${name}/${id}-${c.name.replace(/_enc$/, "")}.${EXT[mime ?? ""] ?? "bin"}`;
                addFile(file, data, false);
                counts.files += 1;
                return csvCell(file);
              }
              if (c.name.endsWith("_enc") && typeof v === "string") {
                try {
                  return csvCell(crypto.decrypt(v));
                } catch {
                  counts.unreadable += 1;
                  return csvCell("[could not be opened]");
                }
              }
              if (v instanceof Date) return csvCell(v.toISOString());
              if (typeof v === "object") return csvCell(JSON.stringify(v));
              return csvCell(String(v));
            });
            chunk += `${cells.join(",")}\r\n`;
          }
          if (chunk) csv.push(text(chunk));
          counts.rows += rows.length;
          if (rows.length < BATCH) break;
        }
        csv.push(new Uint8Array(0), true);
        counts.tables += 1;
      }
      // The team: names and emails for the user ids in the other files (created_by and so on).
      const team = (await client.query("SELECT u.id, u.name_enc, u.email_enc, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 ORDER BY m.created_at", [businessId])).rows;
      addFile(
        "team.csv",
        text(`\uFEFFuser_id,name,email,role,joined_at\r\n${team.map((t) => [t.id, crypto.decrypt(t.name_enc), crypto.decrypt(t.email_enc), t.role, new Date(t.created_at).toISOString()].map(csvCell).join(",") + "\r\n").join("")}`),
      );
      counts.tables += 1;
      counts.rows += team.length;
      await client.query("COMMIT");
      zip.end();
      return counts;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      out.destroy(err as Error);
      throw err;
    } finally {
      client.release();
    }
  })();
  return { stream: out, done };
}
