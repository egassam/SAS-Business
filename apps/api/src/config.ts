import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /**
   * "true" on the online (hosted) version. The app then refuses to start with settings that are only
   * safe in development and tests: plain-http cookies or no https PUBLIC_URL.
   */
  HOSTED: z.enum(["true", "false"]).default("false"),
  DATABASE_URL: z.string().min(1),
  /** 32-byte base64 key for field encryption. Production: from AWS KMS/Secrets Manager. */
  DATA_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "DATA_KEY must be 32 bytes, base64"),
  /**
   * Earlier data keys, comma-separated, after the data key was changed (see docs/KEY_CHANGE.md):
   * they still read what they encrypted until the rekey job has encrypted it again with DATA_KEY.
   * Keep them for old backups and activity log archives made with them.
   */
  DATA_KEY_PREVIOUS: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((k) => k.trim()).filter(Boolean))
    .refine((keys) => keys.every((k) => Buffer.from(k, "base64").length === 32), "each DATA_KEY_PREVIOUS key must be 32 bytes, base64"),
  PORT: z.coerce.number().default(3001),
  SESSION_IDLE_MINUTES: z.coerce.number().default(15),
  SESSION_MAX_HOURS: z.coerce.number().default(12),
  /** Send the session cookie only over HTTPS. Defaults to on in production; off in development (plain http). */
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  /** Folder with the built web app. When set, the API also serves the app (the Docker image). */
  WEB_DIST: z.string().optional(),
  /** How often to look for reminders to send, in seconds (0 turns the background sender off). */
  REMINDER_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(300),
  /** Run background jobs in this process. Hosted with several copies: "false" here, and one worker (src/worker.ts). */
  RUN_JOBS: z.enum(["true", "false"]).default("true"),
  /** Apply database migrations at start. Hosted: run them once per release, then start copies with "false". */
  RUN_MIGRATIONS: z.enum(["true", "false"]).default("true"),
  /** Database connections per copy of the app. Keep (copies x this) under what the database or pooler allows. */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** A direct database address for migrations, when DATABASE_URL goes through a pooler (RDS Proxy, PgBouncer). */
  DIRECT_DATABASE_URL: z.string().optional(),
  /**
   * Archive activity log months older than this many months (0 = off, the default; at least 3 when on).
   * Archives go to AUDIT_ARCHIVE_S3_BUCKET (hosted) or AUDIT_ARCHIVE_DIR, and must be kept 6 years.
   */
  AUDIT_ARCHIVE_AFTER_MONTHS: z.coerce.number().int().min(0).default(0),
  AUDIT_ARCHIVE_S3_BUCKET: z.string().optional(),
  AUDIT_ARCHIVE_S3_PREFIX: z.string().optional(),
  AUDIT_ARCHIVE_KMS_KEY_ID: z.string().optional(),
  AUDIT_ARCHIVE_DIR: z.string().optional(),
  /**
   * Videos in Workouts (owner, 2026-12-23): a private bucket online, or a folder in development and tests. Without
   * either, nothing about videos shows. The app encrypts each file itself first (src/videos.ts).
   */
  VIDEO_S3_BUCKET: z.string().optional(),
  VIDEO_KMS_KEY_ID: z.string().optional(),
  VIDEO_DIR: z.string().optional(),
  AI_PROVIDER: z.enum(["mock", "bedrock"]).default("mock"),
  BEDROCK_MODEL_ID: z.string().optional(),
  /**
   * Text reminders (owner, 2026-12-10): "aws" sends through AWS End User Messaging (covered by the AWS BAA) from
   * one shared toll-free number; "mock" keeps them in memory (development and tests); "off" (default) sends none.
   */
  SMS_PROVIDER: z.enum(["off", "mock", "aws"]).default("off"),
  /** The registered toll-free number's id or ARN (phone-...) in AWS End User Messaging. */
  SMS_ORIGINATION_ID: z.string().optional(),
  /** Optional configuration set for delivery events. */
  SMS_CONFIGURATION_SET: z.string().optional(),
  AWS_REGION: z.string().default("us-east-1"),
  /** All requests allowed per IP address per minute. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().default(300),
  /** Sign-up and sign-in attempts allowed per IP address per minute. */
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().default(10),
  /**
   * Sends two-step sign-in codes for the whole install, e.g. smtps://USER:PASS@email-smtp.us-east-2.amazonaws.com:465
   * (with SYSTEM_MAIL_FROM). Without it, codes go out through the person's business email account.
   */
  SYSTEM_SMTP_URL: z.string().optional(),
  SYSTEM_MAIL_FROM: z.email().optional(),
  /** The address clients open (hosted version, e.g. https://app.yourbusiness.com). Without it (development and tests), the app uses the address staff open it from. */
  PUBLIC_URL: z.url().optional(),
  /** Where Stripe's API is (browser tests point it at a stand-in). */
  STRIPE_API_BASE: z.url().default("https://api.stripe.com"),
  KISI_API_BASE: z.url().default("https://api.kisi.io"),
  /** Tests only: a stand-in for Plaid (online, the address follows the sandbox or production choice on the admin page). */
  PLAID_API_BASE: z.url().optional(),
  META_API_BASE: z.url().optional(),
  /** Online bookings per IP address per minute (spam guard on the public booking page). */
  BOOKING_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(5),
  /** Intake forms sent per IP address per minute (the client's form page). */
  INTAKE_SUBMIT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  AI_DAILY_LIMIT_PER_BUSINESS: z.coerce.number().default(200),
  /**
   * The No SAS Business website (https://nosasbusiness.com). When set, owners on this
   * install get the Early list page, which reads the website's sign-ups with a secret key.
   */
  EARLY_LIST_URL: z.url().optional(),
});

export type Config = z.infer<typeof schema>;

export function cookieSecure(config: Config): boolean {
  return config.COOKIE_SECURE ? config.COOKIE_SECURE === "true" : config.NODE_ENV === "production";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env);
  if (config.AUDIT_ARCHIVE_AFTER_MONTHS > 0) {
    if (config.AUDIT_ARCHIVE_AFTER_MONTHS < 3) throw new Error("AUDIT_ARCHIVE_AFTER_MONTHS must be at least 3 (or 0 for off).");
    if (!config.AUDIT_ARCHIVE_S3_BUCKET && !config.AUDIT_ARCHIVE_DIR) throw new Error("Archiving is on: set AUDIT_ARCHIVE_S3_BUCKET or AUDIT_ARCHIVE_DIR.");
  }
  const problems = hostedProblems(config);
  if (problems.length) throw new Error(`HOSTED=true, but: ${problems.join(" ")}`);
  if (config.NODE_ENV === "production" && config.AI_PROVIDER === "mock") {
    // Allowed, but say so: the coach will only give built-in guidance.
    console.warn("AI_PROVIDER=mock in production: the AI coach will use built-in guidance only.");
  }
  return config;
}

/** Settings the online version must not run with. Empty when HOSTED is off or all is well. */
export function hostedProblems(config: Config): string[] {
  if (config.HOSTED !== "true") return [];
  const problems: string[] = [];
  if (config.NODE_ENV !== "production") problems.push("NODE_ENV must be production.");
  if (!cookieSecure(config)) problems.push("COOKIE_SECURE must not be false (sign-in cookies need HTTPS).");
  if (!config.PUBLIC_URL) problems.push("PUBLIC_URL must be set to the web address clients open, e.g. https://app.yourbusiness.com.");
  else if (!config.PUBLIC_URL.startsWith("https://")) problems.push("PUBLIC_URL must start with https://.");
  if (config.STRIPE_API_BASE !== "https://api.stripe.com") problems.push("STRIPE_API_BASE is for tests only; leave it out online.");
  if (config.KISI_API_BASE !== "https://api.kisi.io") problems.push("KISI_API_BASE is for tests only; leave it out online.");
  if (config.PLAID_API_BASE) problems.push("PLAID_API_BASE is for tests only; leave it out online.");
  if (config.META_API_BASE) problems.push("META_API_BASE is for tests only; leave it out online.");
  if (config.VIDEO_DIR) problems.push("VIDEO_DIR is for development and tests only; use VIDEO_S3_BUCKET online.");
  if (config.AUDIT_ARCHIVE_AFTER_MONTHS === 0) problems.push("AUDIT_ARCHIVE_AFTER_MONTHS must be set (e.g. 12) so the activity log is archived and kept 6 years.");
  return problems;
}
