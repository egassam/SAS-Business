// Starts the API against a fresh, throwaway database for browser tests. Fake data only.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { SMTPServer } from "smtp-server";

// A local test mail server: every email it receives is saved to e2e/.mail as a file.
const mailDir = fileURLToPath(new URL("./.mail", import.meta.url));
rmSync(mailDir, { recursive: true, force: true });
mkdirSync(mailDir, { recursive: true });
let mailCount = 0;
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onAuth: (_a, _s, cb) => cb(null, { user: "test" }),
  onData(stream, session, cb) {
    let raw = "";
    stream.on("data", (c) => (raw += c.toString()));
    stream.on("end", () => {
      const to = session.envelope.rcptTo.map((r) => r.address).join(",");
      writeFileSync(`${mailDir}/${++mailCount}.eml`, `X-Test-To: ${to}\n${raw}`);
      cb();
    });
  },
});
smtp.listen(2526, "127.0.0.1");

// A stand-in for the No SAS Business website's early list (fake people). A test tells it
// which key to accept by posting the key to /__key (each test its own key).
const siteKeys = new Set(); // one per test run side by side
createServer((req, res) => {
  if (req.method === "POST" && req.url === "/__key") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      siteKeys.add(body);
      res.writeHead(204).end();
    });
    return;
  }
  if (req.url !== "/api/early-list/export") return res.writeHead(404).end();
  if (![...siteKeys].some((k) => req.headers.authorization === `Bearer ${k}`)) return res.writeHead(401).end();
  res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({
      signups: [
        { name: "Sam Lee", email: "sam@example.com", businessType: "Shop or retail", joinedAt: "2026-12-02T15:00:00.000Z" },
        { name: "Jamie Rivera", email: "jamie@example.com", businessType: "Massage or bodywork", joinedAt: "2026-12-01T15:00:00.000Z" },
      ],
    }),
  );
}).listen(3198, "127.0.0.1");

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
  env: { ...process.env, NODE_ENV: "test", DATABASE_URL: url.toString(), DATA_KEY: randomBytes(32).toString("base64"), PORT: "3101", AUTH_RATE_LIMIT_PER_MINUTE: "1000", RATE_LIMIT_PER_MINUTE: "100000", INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE: "1000", BOOKING_RATE_LIMIT_PER_MINUTE: "1000", REMINDER_INTERVAL_SECONDS: "2", EARLY_LIST_URL: "http://127.0.0.1:3198", SYSTEM_SMTP_URL: "smtp://127.0.0.1:2526", SYSTEM_MAIL_FROM: "codes@example.com" },
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code) => process.exit(code ?? 0));
