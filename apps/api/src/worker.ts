// The background worker for the hosted version: reminders, scheduled gift
// certificates and upkeep, without serving web requests. Run one of these and set
// RUN_JOBS=false on the app copies. Start: node --import tsx src/worker.ts
import { loadConfig } from "./config.js";
import { FieldCrypto } from "./crypto.js";
import { archiveStoreFromConfig } from "./audit-archive.js";
import { createDb } from "./db.js";
import { startJobs } from "./jobs.js";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, Math.min(config.DB_POOL_MAX, 4));
const log = {
  info: (obj: object, msg: string) => console.log(JSON.stringify({ level: "info", msg, ...obj })),
  error: (obj: object, msg: string) => console.error(JSON.stringify({ level: "error", msg, ...obj })),
};
const store = config.AUDIT_ARCHIVE_AFTER_MONTHS > 0 ? await archiveStoreFromConfig(config) : null;
const stop = startJobs({
  db,
  crypto: new FieldCrypto(config.DATA_KEY),
  log,
  intervalSeconds: config.REMINDER_INTERVAL_SECONDS || 300,
  publicUrl: config.PUBLIC_URL,
  auditCheck: { everyHours: config.AUDIT_CHECK_HOURS, emailSharedChains: config.HOSTED !== "true" },
  ...(store ? { archive: { store, keepMonths: config.AUDIT_ARCHIVE_AFTER_MONTHS } } : {}),
});
log.info({}, "background worker started");

// Keeps the process alive (the job timers do not).
const alive = setInterval(() => {}, 60_000);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stop();
    clearInterval(alive);
    await db.end();
    process.exit(0);
  });
}
