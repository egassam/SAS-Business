import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { FieldCrypto } from "./crypto.js";
import { createDb, migrate } from "./db.js";
import { sendDueReminders } from "./email.js";
import { sendDueGifts } from "./gifts.js";

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const applied = await migrate(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
const app = await buildApp({ config, db });
await app.listen({ port: config.PORT, host: "0.0.0.0" });

// Appointment reminders and scheduled gift certificates: check every few minutes while the app is running.
if (config.REMINDER_INTERVAL_SECONDS > 0) {
  const crypto = new FieldCrypto(config.DATA_KEY);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await sendDueReminders(db, crypto);
      if (r.sent || r.failed) app.log.info({ sent: r.sent, failed: r.failed }, "appointment reminders");
      const g = await sendDueGifts(db, crypto);
      if (g.sent || g.failed) app.log.info({ sent: g.sent, failed: g.failed }, "scheduled gift certificates");
    } catch (err) {
      app.log.error({ err: { name: (err as Error).name } }, "reminder run failed");
    } finally {
      running = false;
    }
  };
  setInterval(tick, config.REMINDER_INTERVAL_SECONDS * 1000).unref();
  setTimeout(tick, 10_000).unref();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
}
