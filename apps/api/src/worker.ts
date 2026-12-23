// The background worker for the hosted version: reminders, scheduled gift
// certificates and upkeep, without serving web requests. Run one of these and set
// RUN_JOBS=false on the app copies. Start: node --import tsx src/worker.ts
import { watchStripe } from "./service-health.js";
import { loadConfig } from "./config.js";
import { cryptoFromConfig } from "./crypto.js";
import { archiveStoreFromConfig } from "./audit-archive.js";
import { createDb } from "./db.js";
import { startJobs } from "./jobs.js";
import { videoStoreFromConfig } from "./videos.js";
import { createSmsSender } from "./sms.js";
import { stripeApi } from "./stripe.js";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, Math.min(config.DB_POOL_MAX, 4));
const log = {
  info: (obj: object, msg: string) => console.log(JSON.stringify({ level: "info", msg, ...obj })),
  error: (obj: object, msg: string) => console.error(JSON.stringify({ level: "error", msg, ...obj })),
};
const store = config.AUDIT_ARCHIVE_AFTER_MONTHS > 0 ? await archiveStoreFromConfig(config) : null;
const stop = startJobs({
  db,
  crypto: cryptoFromConfig(config),
  log,
  intervalSeconds: config.REMINDER_INTERVAL_SECONDS || 300,
  publicUrl: config.PUBLIC_URL,
  stripe: stripeApi(config.STRIPE_API_BASE, fetch, watchStripe(db)),
  plaidApiBase: config.PLAID_API_BASE,
  metaApiBase: config.META_API_BASE,
  videoStore: videoStoreFromConfig(config),
  sms: createSmsSender(config),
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
