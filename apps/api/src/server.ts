import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { FieldCrypto } from "./crypto.js";
import { createDb, migrate } from "./db.js";
import { archiveStoreFromConfig } from "./audit-archive.js";
import { startJobs } from "./jobs.js";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, config.DB_POOL_MAX);
if (config.RUN_MIGRATIONS === "true") {
  // Migrations hold a session lock, so they use a direct connection when one is given (not a pooler).
  const direct = config.DIRECT_DATABASE_URL ? createDb(config.DIRECT_DATABASE_URL, 1) : db;
  const applied = await migrate(direct);
  if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
  if (direct !== db) await direct.end();
}
const app = await buildApp({ config, db });
await app.listen({ port: config.PORT, host: "0.0.0.0" });

// Appointment reminders, scheduled gift certificates and upkeep. On one computer they run here.
// With several copies of the app, set RUN_JOBS=false on them and run one worker (src/worker.ts);
// even if several copies run jobs, only the one holding the lease does the work.
const store = config.AUDIT_ARCHIVE_AFTER_MONTHS > 0 ? await archiveStoreFromConfig(config) : null;
const stopJobs =
  config.RUN_JOBS === "true" && config.REMINDER_INTERVAL_SECONDS > 0
    ? startJobs({
        db,
        crypto: new FieldCrypto(config.DATA_KEY),
        log: app.log,
        intervalSeconds: config.REMINDER_INTERVAL_SECONDS,
        publicUrl: config.PUBLIC_URL,
        auditCheck: { everyHours: config.AUDIT_CHECK_HOURS, emailSharedChains: config.HOSTED !== "true" },
        ...(store ? { archive: { store, keepMonths: config.AUDIT_ARCHIVE_AFTER_MONTHS } } : {}),
      })
    : () => {};

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stopJobs();
    await app.close();
    await db.end();
    process.exit(0);
  });
}
