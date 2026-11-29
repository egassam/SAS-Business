// Starts the API against a fresh, throwaway database for browser tests. Fake data only.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";

const admin = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres@localhost:5432/postgres";
const name = "sas_business_e2e";
const client = new pg.Client({ connectionString: admin });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${name}`);
await client.end();
const url = new URL(admin);
url.pathname = `/${name}`;

const child = spawn("pnpm", ["--filter", "@sas/api", "start"], {
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "test", DATABASE_URL: url.toString(), DATA_KEY: randomBytes(32).toString("base64"), PORT: "3101", AUTH_RATE_LIMIT_PER_MINUTE: "1000", RATE_LIMIT_PER_MINUTE: "100000" },
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(code ?? 0));
