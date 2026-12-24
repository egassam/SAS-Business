# Architecture

## Shape

```
apps/web  ──HTTPS (same origin, /api)──▶  apps/api  ──▶  PostgreSQL
   │                                         │
   └── uses packages/core (shared rules) ◀───┘──▶  AI provider (Bedrock, BAA-covered)
```

- **Core platform** (shared by every module): accounts and sessions, businesses
  and memberships, roles and permissions, audit log, field encryption, AI coach,
  setup wizard, design system.
- **Business templates** (`packages/core/src/templates.ts`) choose the default
  modules and the wording (patients, clients, guests…) per business type, and
  mark health-care types, which must use two-step sign-in.
- **Modules** (`packages/core/src/modules.ts`) plug into the core. Each declares
  whether it can hold PHI. A module adds its own migrations, API routes (always
  behind `requireMembership`), screens and tests.
- **Parts** (`packages/core/src/menu-extras.ts`) are the smaller pieces a business
  can turn off (memberships, intake forms, SOAP notes…). Every module and part
  has a kind of business (every, health, fitness, lessons, beauty, services, software); the Modules screen
  and the More menu are grouped by it. A new screen for one kind of business
  gets a part there.

## Security model

| Concern | How |
| --- | --- |
| Passwords | Argon2id (OWASP parameters), 12+ characters |
| Sessions | Random 256-bit token in an HttpOnly, SameSite=Strict, Secure cookie; only its SHA-256 is stored; 15 min idle and 12 h absolute limits |
| Two-step sign-in | A 6-digit code emailed at each sign-in (keyed hash stored; once, 10 minutes, 5 tries); required for health-care businesses. Sent by `SYSTEM_SMTP_URL` when set, otherwise by the business email account. "Remember this device" skips it for 30 days on one browser (`sas_rd` cookie, path `/api/auth`, hash in `remembered_devices`) |
| Client portal | `/portal/<booking slug>` (owner turns it on). Clients sign in with a code emailed to their address on file (`portal_codes`, keyed hashes); `sas_portal` cookie (path `/api/portal`, hash in `portal_sessions`, 30 min idle, 8 h max). Shows the clients whose email matches: visits, forms due, receipts, contact choices. Changes go through visit and forms links (`src/routes/portal.ts`). Testing mode and invitations (`portal_invites`, `src/routes/portal-invite.ts`): in testing only invited addresses sign in |
| Brute force | 5 failed sign-ins lock the account for 15 min; per-IP rate limits |
| Forgery (CSRF) | SameSite=Strict cookie plus a required `X-SAS-Request` header on every change |
| Tenant isolation | Every business route checks membership; other businesses answer 404 |
| Permissions | Role → permission map (`packages/core/src/roles.ts`), minimum necessary |
| Encryption at rest | AES-256-GCM per field with keys derived from a root key (KMS in production), plus encrypted database storage. Each value names its key; the key can be changed without stopping the app (`src/rekey.ts`, `docs/KEY_CHANGE.md`) |
| Lookups on encrypted data | Keyed HMAC column (e.g. `email_lookup`); searched with every loaded key (`crypto.lookups`) so a key change never locks anyone out |
| Audit | Append-only table (database triggers block edits/deletes), SHA-256 hash chain per business (plus one account chain for sign-in and other events with no business; events from before 2026-11-30 stay in the original single chain), `verifyAuditChain` checks them all |
| Caching | `Cache-Control: no-store` on every API response |
| Headers | Helmet: HSTS, CSP, frame blocking, no-sniff |
| AI | Redaction before the provider; per-business daily limit; each use audited |

## Planned production setup (AWS, under the BAA)

- Web app: S3 + CloudFront. API: ECS Fargate (or Lambda) behind an ALB with TLS 1.2+.
- Database: RDS PostgreSQL, encrypted, automated backups, Multi-AZ when needed.
- Keys: KMS customer-managed key; the root data key comes from Secrets Manager / KMS.
- Email/SMS: SES / End User Messaging, with no PHI in message bodies.
- AI: Amazon Bedrock (Claude).
- Logs: CloudWatch + CloudTrail, retained 6 years for HIPAA documentation.
Only HIPAA-eligible AWS services may touch PHI.

## Running many copies (scaling)

One copy of the app runs everything in one process with the defaults. With several copies of the app:

| Setting | Where | What it does |
| --- | --- | --- |
| `RUN_JOBS=false` | every app copy | App copies only serve requests. |
| `node --import tsx src/worker.ts` (`pnpm --filter @sas/api worker`) | one worker | Reminders, scheduled gift certificates and upkeep (activity log month tables created 3 months ahead). |
| `RUN_MIGRATIONS=false` | app copies and worker | Run migrations once per release (one copy or a task with `RUN_MIGRATIONS=true`). |
| `DB_POOL_MAX` (default 10) | each copy | Connections per copy; keep copies × this under the database or pooler limit. |
| `DATABASE_URL` → RDS Proxy or PgBouncer (transaction mode) | all | Shares database connections between copies. |
| `DIRECT_DATABASE_URL` | the copy that migrates | Migrations hold a session lock, so they go straight to the database, not the pooler. |

- **One job runner at a time**: jobs take a lease row (`job_leases`), renewed while running; if that copy stops, another takes over when the lease runs out. Each email is also claimed in `email_log` before sending, so a hand-over never sends twice. Nothing holds a session-level lock between requests, so transaction pooling is safe.
- **Activity log by month**: `audit_events` is partitioned by month (UTC). `audit_chain_heads` holds each chain's last event so writes do not search old months; `verifyAuditChain` checks the heads against the events. Every month table refuses row changes and emptying. A month with no table is created on demand (`audit_ensure_month`).
- **Archiving old months** (`src/audit-archive.ts`, off by default): with `AUDIT_ARCHIVE_AFTER_MONTHS=12` (at least 3) and `AUDIT_ARCHIVE_S3_BUCKET` (optional `AUDIT_ARCHIVE_S3_PREFIX`, `AUDIT_ARCHIVE_KMS_KEY_ID`) or `AUDIT_ARCHIVE_DIR`, the job runner archives each month older than that, oldest first: (1) every event in the month must check out, continuing each chain from earlier archives, or nothing happens; (2) the month is written as gzipped JSON lines, encrypted with a key derived from `DATA_KEY` (AES-256-GCM, same key as backups), and stored without overwriting (S3 with KMS encryption); (3) the file is read back and its SHA-256 compared; (4) in one transaction the archive and each chain's end in that month are recorded (`audit_archives`, `audit_archive_marks`, both append-only) and the month's table is detached and dropped. `verifyAuditChain` starts each chain from the newest mark. By hand: `pnpm --filter @sas/api archive list | run | check <YYYY-MM|all> | export <YYYY-MM> <file>` (export writes readable JSON lines for an auditor: not encrypted, delete after use).
- **Archive bucket (set up with AWS, owner approval)**: S3 bucket with Object Lock (compliance mode, 6-year retention), KMS encryption, a lifecycle rule to Glacier Deep Archive after 30 days (reading back a file then takes hours; `check` on old months must wait for a restore), no public access, and access only for the worker's role. Back up `DATA_KEY`: without it, archives cannot be read.
- **Sales are not split by month**: seven tables point at a sale; indexes on every link (019) and `(business_id, sale_date)` keep it fast. Revisit only at very large sizes.
