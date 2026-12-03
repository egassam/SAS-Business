// Sets a new password for an account, on the computer that runs the app.
// Run: pnpm --filter @sas/api reset-password <email>   (it asks for the new password)
import { createInterface } from "node:readline/promises";
import { loadConfig } from "./config.js";
import { FieldCrypto } from "./crypto.js";
import { createDb } from "./db.js";
import { resetPassword } from "./password-reset.js";

const config = loadConfig();
const db = createDb(config.DATABASE_URL, 2);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
async function ask(prompt: string): Promise<string> {
  process.stdout.write(prompt);
  const next = await lines.next();
  return next.done ? "" : String(next.value);
}
try {
  const email = (process.argv[2] ?? (await ask("Email of the account: "))).trim();
  const first = await ask("New password (at least 12 characters): ");
  const again = await ask("Type it again: ");
  if (first !== again) {
    console.log("The two passwords are different. Nothing was changed.");
    process.exitCode = 1;
  } else {
    const r = await resetPassword(db, new FieldCrypto(config.DATA_KEY), email, first);
    if ("problem" in r) {
      console.log(`${r.problem} Nothing was changed.`);
      process.exitCode = 1;
    } else console.log("Done. Sign in with the new password. The account was signed out everywhere else.");
  }
} finally {
  rl.close();
  await db.end();
}
