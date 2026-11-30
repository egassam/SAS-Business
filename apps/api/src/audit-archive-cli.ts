// Activity log archives, by hand. Uses the same settings as the app (DATABASE_URL,
// DATA_KEY, AUDIT_ARCHIVE_*). Run: pnpm --filter @sas/api archive <command>
//   list                     archived months and months still in the database
//   run                      archive every month older than AUDIT_ARCHIVE_AFTER_MONTHS now
//   check <YYYY-MM | all>    re-check archived months against their files
//   export <YYYY-MM> <file>  write one archived month as readable JSON lines (for an
//                            auditor). That file is NOT encrypted: keep it safe and delete it after.
import { writeFile } from "node:fs/promises";
import { archiveOldMonths, archiveStoreFromConfig, checkArchivedMonth, monthTables, readArchive } from "./audit-archive.js";
import { loadConfig } from "./config.js";
import { FieldCrypto } from "./crypto.js";
import { createDb } from "./db.js";

const [command, arg, out] = process.argv.slice(2);
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 2);
const crypto = new FieldCrypto(config.DATA_KEY);
const store = await archiveStoreFromConfig(config);
const needStore = () => {
  if (!store) throw new Error("Set AUDIT_ARCHIVE_S3_BUCKET or AUDIT_ARCHIVE_DIR.");
  return store;
};

try {
  if (command === "list") {
    const archived = (await db.query("SELECT month, event_count, archived_at, location FROM audit_archives ORDER BY month")).rows;
    console.log("Archived:");
    for (const a of archived) console.log(`  ${a.month}  ${a.event_count} events  ${new Date(a.archived_at).toISOString().slice(0, 10)}  ${a.location}`);
    if (!archived.length) console.log("  (none)");
    console.log(`In the database: ${(await monthTables(db)).join(" ")}`);
  } else if (command === "run") {
    if (config.AUDIT_ARCHIVE_AFTER_MONTHS < 3) throw new Error("Set AUDIT_ARCHIVE_AFTER_MONTHS (at least 3).");
    const done = await archiveOldMonths(db, crypto, needStore(), config.AUDIT_ARCHIVE_AFTER_MONTHS);
    for (const d of done) console.log(`Archived ${d.month}: ${d.events} events -> ${d.location}`);
    if (!done.length) console.log("Nothing old enough to archive.");
  } else if (command === "check" && arg) {
    const months = arg === "all" ? (await db.query("SELECT month FROM audit_archives ORDER BY month")).rows.map((r) => r.month as string) : [arg];
    let bad = 0;
    for (const m of months) {
      const problem = await checkArchivedMonth(db, crypto, needStore(), m);
      console.log(`${m}: ${problem ?? "OK"}`);
      if (problem) bad++;
    }
    process.exitCode = bad ? 1 : 0;
  } else if (command === "export" && arg && out) {
    const rec = (await db.query("SELECT location FROM audit_archives WHERE month = $1", [arg])).rows[0];
    if (!rec) throw new Error(`No archive for ${arg}.`);
    const { events } = readArchive(crypto, await needStore().get(rec.location));
    await writeFile(out, events.map((e) => JSON.stringify(e)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
    console.log(`Wrote ${events.length} events to ${out}. It is not encrypted: keep it safe and delete it when done.`);
  } else {
    console.log("Usage: archive list | run | check <YYYY-MM|all> | export <YYYY-MM> <file>");
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
