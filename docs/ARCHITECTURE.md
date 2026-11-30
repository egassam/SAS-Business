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

## Security model

| Concern | How |
| --- | --- |
| Passwords | Argon2id (OWASP parameters), 12+ characters |
| Sessions | Random 256-bit token in an HttpOnly, SameSite=Strict, Secure cookie; only its SHA-256 is stored; 15 min idle and 12 h absolute limits |
| Two-step sign-in | TOTP authenticator apps; required for health-care businesses |
| Brute force | 5 failed sign-ins lock the account for 15 min; per-IP rate limits |
| Forgery (CSRF) | SameSite=Strict cookie plus a required `X-SAS-Request` header on every change |
| Tenant isolation | Every business route checks membership; other businesses answer 404 |
| Permissions | Role → permission map (`packages/core/src/roles.ts`), minimum necessary |
| Encryption at rest | AES-256-GCM per field with keys derived from a root key (KMS in production), plus encrypted database storage |
| Lookups on encrypted data | Keyed HMAC column (e.g. `email_lookup`) |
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
