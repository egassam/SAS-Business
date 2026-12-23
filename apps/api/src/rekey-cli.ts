// Changing the data key, by hand (see docs/KEY_CHANGE.md). Uses the app's settings
// (DATABASE_URL, DATA_KEY, DATA_KEY_PREVIOUS). Run: pnpm --filter @sas/api rekey <command>
//   new-key   print a new random data key (put it in DATA_KEY; move the old one to DATA_KEY_PREVIOUS)
//   status    how many encrypted values are still on an earlier key, by table
//   run       encrypt them all again with DATA_KEY now (the app also does this by itself, hourly)
import { randomBytes } from "node:crypto";
import { loadConfig } from "./config.js";
import { cryptoFromConfig } from "./crypto.js";
import { createDb } from "./db.js";
import { videoStoreFromConfig } from "./videos.js";
import { RekeyError, rekeyStatus, runRekey } from "./rekey.js";

const [command] = process.argv.slice(2);
if (command === "new-key") {
  console.log(randomBytes(32).toString("base64"));
  process.exit(0);
}
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 2);
const crypto = cryptoFromConfig(config);

try {
  if (command === "status") {
    const s = await rekeyStatus(db, crypto);
    console.log(`Current data key: ${s.keyId} (earlier keys loaded: ${config.DATA_KEY_PREVIOUS.length})`);
    if (!s.remaining) console.log("Every encrypted value is on the current key.");
    else {
      console.log(`${s.remaining} values are still on an earlier key:`);
      for (const [t, n] of Object.entries(s.byTable)) console.log(`  ${t}: ${n}`);
    }
  } else if (command === "run") {
    const r = await runRekey(db, crypto, videoStoreFromConfig(config));
    console.log(`Encrypted again with key ${r.keyId}: ${r.values} values, ${r.files} files, ${r.lookups} lookup hashes.`);
    console.log(r.remaining ? `${r.remaining} values are still on an earlier key (changed while it ran): run it again.` : "Done: every encrypted value is on the new key.");
  } else {
    console.log("Usage: rekey {new-key|status|run}");
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err instanceof RekeyError ? err.message : err);
  process.exitCode = 1;
} finally {
  await db.end();
}
