# AWS setup plan (lean start)

Step-by-step plan to put SAS Business online on AWS for the owner's practice and the first customers,
at about **$40–50 a month**. Nothing here is created until the owner approves it (CLAUDE.md).
Prices are estimates from AWS list prices (US East); check them in the AWS Pricing Calculator.

**What it builds:** one small server running the app's Docker image, with Caddy
for HTTPS, a private encrypted PostgreSQL database, encrypted secrets and keys, an S3 bucket for
activity log archives (locked for 6 years), backups, logs, alarms and a budget alert.

**Covered by the BAA:** every service used here that touches health information (EC2, EBS, RDS, S3,
KMS, Secrets Manager, CloudWatch, Systems Manager) is on AWS's HIPAA eligible list. Check the list again
on the day you build, since it changes: https://aws.amazon.com/compliance/hipaa-eligible-services-reference/

**Time:** about one day for someone comfortable with the AWS console, plus waiting for DNS.
With the template below: about an hour of your time, plus about 30 minutes of waiting.

---

## Quick way: one template (owner's choice, 2026-12-07)

`infra/aws/sas-business.yaml` (a CloudFormation template) builds steps 2–12 in one go, with the choices made on
2026-12-07: region **us-east-2 (Ohio)**, web address **app.nosasbusiness.com** (DNS stays at Cloudflare),
**moving the laptop's data** (done; the laptop install has since been removed, 2026-12-10). The steps below are what's left for you; sections 1–17 explain what each part is.

What the template does **not** do: lock down the account (step 1.1–1.3), Cost Anomaly Detection (1.5), the website
health check (12.3; its alarm can only live in us-east-1), and the security and HIPAA checks (13).

0. **Open the AWS account** (owner, 2026-12-07: none opened yet). aws.amazon.com → **Create an AWS account**: an email you keep for this only, account name `No SAS Business`, the **Paid plan** (the Free plan limits services), Business account with your business's details, a card, phone check, **Basic support** (free).
   **Opened 2026-12-07** as a "new AWS experience" project (sign-in with a social provider), Paid plan, us-east-2.
   That kind of project **cannot accept the HIPAA BAA** and blocks multi-Region features such as this template's
   all-Regions CloudTrail. Before uploading the template: **settings.aws.com → Projects → Actions → Explore advanced
   features → activate** (cannot be undone; the project's spend limit goes away, and the template's $60 budget takes
   its place), then mark the account as HIPAA and accept the BAA in AWS Artifact. Source:
   docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html and activate-advanced-features.html.
1. **Lock down the account first** (step 1.1–1.3): MFA on the root user, your own Identity Center admin user with MFA,
   the BAA showing as accepted in AWS Artifact. Sign in as that admin user, and pick **US East (Ohio)** at the top right.
2. **Make the stack.** Download the template from GitHub (`infra/aws/sas-business.yaml` on the `foundation` branch, the
   Raw button, then save). **CloudFormation → Create stack → With new resources → Upload a template file** → choose it.
   Stack name `sas-business`; enter your email for alerts; leave the rest. On the last page tick
   *I acknowledge that AWS CloudFormation might create IAM resources with custom names*, then **Submit**.
   It takes about 20–30 minutes (the database is the slow part). The review page lists everything it makes.
   One thing can't be undone: archives in `sas-<account>-archive` can't be deleted by anyone for 6 years (that is the HIPAA point).
3. **Confirm the alert email** AWS sends you ("AWS Notification - Subscription Confirmation").
4. **Put the data key in** (done with the former laptop install's key). In AWS: **Secrets Manager → sas/data-key →
   Retrieve secret value → Edit** → replace the placeholder (`PASTE-THE-LAPTOP-DATA-KEY-HERE`) with the key → **Save**.
   The app refuses to start until this is done. Keep your offline copy of the key (step 2.3).
5. **Point the web address at the server.** CloudFormation → `sas-business` → **Outputs** → `ServerAddress`.
   In Cloudflare (nosasbusiness.com → DNS): add an **A** record, name `app`, that address, **Proxy status: DNS only**
   (grey cloud). It must not be proxied: Cloudflare would then see client information, and it has no BAA with us.
   (Or give Claude the address and it adds the record.)
6. **First start (empty), to check it works.** EC2 → `sas-app` → **Connect → Session Manager → Connect**, then:
   `sudo systemctl start sas` (the first start builds the app: about 10–15 minutes). Open
   https://app.nosasbusiness.com: you should see the sign-in page with a padlock. Don't make accounts there yet.
   If it doesn't come up: `sudo journalctl -u sas -n 50` and `sudo cat /var/log/sas-setup.log`.
7. **Before real data:** the security checks (step 13) and the `docs/HIPAA.md` go-live checklist; add the health check
   (step 12.3, in Route 53, which also offers its alarm) and Cost Anomaly Detection (step 1.5).
8. **Moving day** (done; step 14 now describes restoring any backup): upload the laptop's backup
   `sas-business-<date>.dump` in **S3 → `sas-<account>-backups` → Upload**. In Session Manager:
   `sudo /opt/sas-config/restore.sh sas-business-<date>.dump` (type `REPLACE`; it empties the online database first),
   then `sudo systemctl restart sas`. Sign in with your usual account, check clients, visits, notes, sales and the
   Activity screen. From then on use only the online copy.

Updates later: step 15 (`cd /opt/sas && sudo git pull`, then `sudo systemctl restart sas`).
If you ever delete the stack: the database (deletion protection), key, secrets, buckets and backup vault are kept on purpose.

On the server: `/opt/sas-config/start.sh` (reads the secrets into memory and starts), `restore.sh`, `settings.sh`
(region, database address, buckets), `Caddyfile`, `docker-compose.aws.yml`; boot service `sas`.
Differences from the hand-made steps: the database password is a plain secret `sas/db-password` (no automatic
rotation, which would stop the app until a restart); log groups are made by the template, encrypted and kept 90 days;
all three buckets refuse unencrypted connections; the server has 2 GB swap so the image build fits.

---

## 0. Decide first

| Decision | Recommendation |
| --- | --- |
| Region | The one closest to most customers, e.g. `us-east-1` (N. Virginia) or `us-east-2` (Ohio). Use one region for everything. |
| Web address | A domain you own, e.g. `app.yourbusiness.com` (Route 53 can register one, about $12–15 a year). |
| Who gets AWS access | The owner, plus anyone who maintains it. Everyone signs in as a named person with two-step sign-in. |
| Data to start with | **Fresh** (new key, empty database) or **restore a backup** (step 14; keeps the `DATA_KEY` it was made with). |
| Archive age | Keep 12 months of activity log in the database, archive older months (`AUDIT_ARCHIVE_AFTER_MONTHS=12`). |

Names used below (change the `sas-` prefix if you like): VPC `sas-vpc`, key `alias/sas-business`,
database `sas-db`, buckets `sas-<account-id>-archive`, `sas-<account-id>-backups`, `sas-<account-id>-trail`.

---

## 1. Lock down the AWS account

1. **Root user**: turn on MFA; create no access keys for it; use it only for billing and account settings.
2. **IAM Identity Center** → enable → create a user for each person (for example the owner) with MFA required,
   in a group with the `AdministratorAccess` permission set. Do the rest of this plan signed in as that user.
3. **BAA**: **AWS Artifact → Agreements → AWS Business Associate Addendum → Accept**, then confirm it shows as accepted. Do this before any health information goes in.
4. **Billing → Budgets**: a monthly cost budget of **$60** with email alerts at 80% and 100% (free).
5. **Billing → Cost Anomaly Detection**: turn on with an email alert (free).
6. **Billing preferences**: turn on free-tier usage alerts.

## 2. Keys and secrets

1. **KMS → Customer managed keys → Create**: symmetric, alias `alias/sas-business`, **automatic yearly
   rotation on**. Key administrators: your Identity Center admin role. (about $1/month)
2. **Secrets Manager → Store a new secret** (other type of secret, plaintext), encrypted with `alias/sas-business`:
   - `sas/data-key`: the 32-byte base64 `DATA_KEY`.
     - **Fresh start:** generate one on your computer: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.
     - **Restoring a backup:** use the `DATA_KEY` it was made with, exactly (without it, the
       restored client data, notes and archives cannot be read).
   - `sas/db-password`: a long random password (Secrets Manager can generate one; avoid `@ : / ?` characters).
   (about $0.80/month for two)
3. Keep an offline copy of `DATA_KEY` too (for example in a password manager). Losing it means losing the data.
4. Optional until the first key change: `sas/data-key-previous` with earlier data keys, comma-separated
   (see `docs/KEY_CHANGE.md`). Create it the first time you change the key; until then the start-up script leaves it empty.

## 3. Network

1. **VPC → Create VPC → "VPC and more"**: name `sas`, 2 Availability Zones, **2 public and 2 private subnets,
   NAT gateways: None**, VPC endpoints: **S3 gateway** (free). DNS hostnames and resolution on.
2. **Security groups**:
   - `sas-web`: inbound **TCP 443 and 80 from anywhere** (80 only for the HTTPS certificate and redirect). No SSH.
   - `sas-db`: inbound **TCP 5432 from `sas-web` only**.
3. No NAT gateway is needed: the server sits in a public subnet behind `sas-web`; the database sits in the
   private subnets with no internet access.

## 4. Database (RDS PostgreSQL)

1. **RDS → Subnet groups → Create** `sas-db-subnets` with the two **private** subnets.
2. **Parameter groups → Create** `sas-pg16` (family postgres16) and set **`rds.force_ssl = 1`** (connections must be encrypted).
3. **Create database**: Standard create, **PostgreSQL 16**, template Production (then change the items below):
   - Instance `db.t4g.micro`, **Single-AZ** (Multi-AZ later, step 17), storage **20 GB gp3**, storage autoscaling up to 100 GB.
   - DB identifier `sas-db`, master user `sas`, password: the one in `sas/db-password`
     (or let RDS manage it in Secrets Manager and use that secret instead).
   - VPC `sas`, subnet group `sas-db-subnets`, **public access: No**, security group `sas-db`.
   - Initial database name `sas_business`, parameter group `sas-pg16`.
   - **Encryption on with `alias/sas-business`**; backups **14 days**; **deletion protection on**;
     auto minor version upgrades on; maintenance and backup windows at night; Performance Insights free tier (7 days).
   (about $15–18/month)
4. Note the endpoint, e.g. `sas-db.xxxxxx.us-east-1.rds.amazonaws.com`.

## 5. S3 buckets

All three: **Block all public access on**, default encryption **SSE-KMS with `alias/sas-business`**, bucket key on,
ACLs disabled.

1. `sas-<account-id>-archive` (activity log archives):
   - **Object Lock on** at creation (this also turns on versioning), default retention **Compliance mode, 6 years**.
     Compliance mode means nobody, including the owner, can delete an archive before 6 years. That is the point.
   - Lifecycle rule: move objects to **Glacier Deep Archive after 30 days** (about $1 per TB per month).
2. `sas-<account-id>-backups` (extra database backups, step 11): versioning on; lifecycle: Glacier Flexible
   Retrieval after 30 days, delete after 400 days (RDS keeps its own 14-day backups).
3. `sas-<account-id>-trail` (CloudTrail logs): lifecycle to Glacier Deep Archive after 90 days, keep 6 years.

## 6. Account activity record (CloudTrail)

**CloudTrail → Create trail** `sas-trail`: all regions, management events (read and write), log file validation on,
bucket `sas-<account-id>-trail`, encrypted with `alias/sas-business`. (First trail is free; S3 storage is pennies.)

## 7. Server permissions (IAM role)

Create role `sas-server` for EC2 with:
- AWS managed `AmazonSSMManagedInstanceCore` (sign in to the server through Session Manager; no SSH keys or open SSH port).
- AWS managed `CloudWatchAgentServerPolicy` (send logs).
- An inline policy (replace the account id, region and names):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "secretsmanager:GetSecretValue",
      "Resource": ["arn:aws:secretsmanager:REGION:ACCOUNT:secret:sas/data-key-*", "arn:aws:secretsmanager:REGION:ACCOUNT:secret:sas/db-password-*"] },
    { "Effect": "Allow", "Action": ["kms:Decrypt", "kms:GenerateDataKey"], "Resource": "arn:aws:kms:REGION:ACCOUNT:key/KEY-ID" },
    { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": ["arn:aws:s3:::sas-ACCOUNT-archive/activity-log/*", "arn:aws:s3:::sas-ACCOUNT-backups/*"] }
  ]
}
```

No delete permissions anywhere. For KMS, use the key's full ARN (KMS → the key → ARN); permissions do not accept the alias.

## 8. The server (EC2)

**EC2 → Launch instance** `sas-app`:
- **Amazon Linux 2023, 64-bit (Arm)**, instance type **`t4g.small`** (2 vCPU, 2 GB).
- Key pair: **none** (Session Manager instead). Subnet: a **public** subnet of `sas`, auto-assign public IP on,
  security group `sas-web`, IAM instance profile `sas-server`.
- Storage: **20 GB gp3, encrypted with `alias/sas-business`**.
- Advanced: **metadata version V2 only** (IMDSv2) with **metadata response hop limit 2** (the app runs in Docker and
  needs one extra hop to get the server's AWS permissions for S3; with 1 it cannot); termination protection on.
- Then **Elastic IPs → Allocate → Associate** with `sas-app` (fixed address; about $3.60/month).
(about $12 + $2 disk per month)

Connect: **EC2 → sas-app → Connect → Session Manager**, then:

```bash
sudo dnf install -y docker git jq amazon-cloudwatch-agent
sudo systemctl enable --now docker
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-compose \
  https://github.com/docker/compose/releases/download/v2.32.4/docker-compose-linux-aarch64
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
sudo git clone --branch foundation https://github.com/egassam/SAS-Business.git /opt/sas
```

(Check the Docker Compose release you download is a current one.)

## 9. Web address and HTTPS

1. **Route 53**: register the domain or create a hosted zone for it; add an **A record** `app.yourbusiness.com` →
   the Elastic IP. (about $0.50/month per zone)
2. On the server, create `/opt/sas-config/Caddyfile` (Caddy gets and renews a free HTTPS certificate):

```
app.yourbusiness.com {
  encode zstd gzip
  reverse_proxy app:3001
}
```

3. Create `/opt/sas-config/docker-compose.aws.yml` (the app is only reachable through Caddy, never directly,
   because the app trusts Caddy's forwarded client address for rate limits):

```yaml
name: sas-business
services:
  app:
    build: /opt/sas
    image: sas-business:aws
    restart: unless-stopped
    env_file: /run/sas/app.env
    volumes:
      - /opt/sas-config/rds-ca.pem:/etc/rds-ca.pem:ro
    logging: { driver: awslogs, options: { awslogs-region: us-east-1, awslogs-group: /sas/app, awslogs-create-group: "true" } }
  caddy:
    image: caddy:2.8
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - /opt/sas-config/Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
    logging: { driver: awslogs, options: { awslogs-region: us-east-1, awslogs-group: /sas/caddy, awslogs-create-group: "true" } }
volumes:
  caddy-data:
```

4. Download the RDS certificate bundle so the database connection is verified:
   `sudo curl -fsSL -o /opt/sas-config/rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`

## 10. App settings and start-up

Create `/opt/sas-config/start.sh`. It reads the secrets into a file that lives only in memory (`/run`), then starts:

```bash
#!/bin/bash
set -euo pipefail
REGION=us-east-1
DB_HOST=sas-db.xxxxxx.us-east-1.rds.amazonaws.com
ARCHIVE_BUCKET=sas-ACCOUNT-archive
secret() { aws secretsmanager get-secret-value --region "$REGION" --secret-id "$1" --query SecretString --output text; }
DB_PASSWORD=$(secret sas/db-password)   # if RDS manages the password, add: | jq -r .password
install -d -m 700 /run/sas
umask 077
cat > /run/sas/app.env <<EOF
NODE_ENV=production
HOSTED=true
PUBLIC_URL=https://app.yourbusiness.com
DATABASE_URL=postgres://sas:${DB_PASSWORD}@${DB_HOST}:5432/sas_business?sslmode=verify-full&sslrootcert=/etc/rds-ca.pem
DATA_KEY=$(secret sas/data-key)
DATA_KEY_PREVIOUS=$(secret sas/data-key-previous 2>/dev/null || true)
AWS_REGION=${REGION}
AI_PROVIDER=bedrock
BEDROCK_MODEL_ID=us.anthropic.claude-haiku-4-5-20251001-v1:0
RUN_JOBS=true
DB_POOL_MAX=10
AUDIT_ARCHIVE_AFTER_MONTHS=12
AUDIT_ARCHIVE_S3_BUCKET=${ARCHIVE_BUCKET}
AUDIT_ARCHIVE_S3_PREFIX=activity-log
AUDIT_ARCHIVE_KMS_KEY_ID=alias/sas-business
EOF
docker compose -f /opt/sas-config/docker-compose.aws.yml up -d --build
```

Then `sudo chmod 700 /opt/sas-config/start.sh` and a boot service `/etc/systemd/system/sas.service`:

```ini
[Unit]
Description=SAS Business
After=docker.service network-online.target
Requires=docker.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/sas-config/start.sh
[Install]
WantedBy=multi-user.target
```

`sudo systemctl daemon-reload && sudo systemctl enable --now sas`. The first start builds the image (a few minutes)
and creates the database tables. Open `https://app.yourbusiness.com`: it should show the sign-in page with a padlock.

Notes:
- `HOSTED=true` makes the app refuse to start with settings only safe in development (plain-http cookies, no
  `https://` `PUBLIC_URL`, no activity log archiving); the error says which.
- `PUBLIC_URL` is the address clients open: links in emails (intake forms, changing a visit) use it.
- `COOKIE_SECURE` is not set: production turns secure cookies on by itself.
- `AI_PROVIDER=bedrock` runs the coach on Claude Haiku through Bedrock (see "Turning on the AI coach" in step 17). Until the model is turned on for the account, the coach answers from its built-in guide; `AI_PROVIDER=mock` keeps it there.
- Email reminders use each business's own mailbox, sent over ports 587/465, which AWS allows. (AWS blocks port 25 by default; it isn't needed.)

## 11. Backups

1. **RDS automated backups** (14 days, point-in-time restore) are on from step 4.
2. **AWS Backup → Create backup plan** `sas-monthly`: monthly snapshot of `sas-db`, keep 12 months, in a vault
   encrypted with `alias/sas-business`. (Storage about $0.095 per GB-month.)
3. **Test a restore before going live**, and then every 3 months: RDS → Snapshots → Restore to a new instance `sas-db-restore-test`
   (private, `sas-db` security group) → point a second copy of the app at it, sign in, open a client and a SOAP note,
   then delete the test instance. Write the date in `docs/ROADMAP.md`.

## 12. Logs, alarms and health

1. **CloudWatch → Log groups** `/sas/app` and `/sas/caddy` (created by Docker): retention **90 days**.
   (Activity log archives cover the 6-year record. App logs carry no health information by design.)
2. **SNS topic** `sas-alerts` with the owner's email (confirm the email).
3. **Alarms** to `sas-alerts`:
   - EC2 `StatusCheckFailed` ≥ 1 for 2 minutes (also add the EC2 **recover** action).
   - EC2 `CPUUtilization` > 80% for 15 minutes.
   - RDS `FreeStorageSpace` < 3 GB; RDS `CPUUtilization` > 80% for 15 minutes; RDS `DatabaseConnections` > 60.
   - **Route 53 health check** on `https://app.yourbusiness.com/api/health` (every 30 s) with an alarm. (about $0.50–1/month)
   - **Activity log check.** The app checks every entry of the activity log once a day and writes the line
     `ALERT activity log check found a problem` (or `ALERT activity log check could not run`) to `/sas/app`.
     On the log group, add a **metric filter** with the pattern `"ALERT activity log check"`, metric
     `SAS/ActivityLogAlerts`, value 1; then an alarm on that metric: Sum ≥ 1 in 1 day, missing data = not breaching.
     (The app also emails the affected business's owners and admins from its own mailbox, and shows it on the Activity log screen.)
4. Server disk: install the CloudWatch agent's disk metric, or check `df -h` monthly.

## 13. Security checks before real data

- [ ] Security groups: only 80/443 open to the world on `sas-web`; 5432 only from `sas-web`; no 22.
- [ ] RDS not public; `rds.force_ssl = 1`; encrypted; deletion protection on.
- [ ] EBS, RDS, S3, Secrets Manager all use `alias/sas-business`; key rotation on.
- [ ] The data key change practiced once (`docs/KEY_CHANGE.md`) and its schedule set in the security policy.
- [ ] Archive bucket: Object Lock compliance 6 years; public access blocked.
- [ ] HTTPS works and `http://` redirects to `https://`; a scan at ssllabs.com rates A.
- [x] Two-step sign-in back on: the owner turned it on online with emailed codes (2026-12-07).
- [ ] `docs/HIPAA.md` go-live checklist done (risk analysis, policies, workforce training, incident plan).
- [ ] Budget alert and alarm emails received (send a test from SNS).

## 14. Restoring a backup into the database

(This section was first written for moving the practice's data from the laptop install, done in December 2026.
The laptop install has since been removed.)

1. Upload the `.dump` file to `sas-<account-id>-backups` (S3 console upload; it stays encrypted in S3).
2. Make sure `sas/data-key` holds the `DATA_KEY` the backup was made with (step 2).
3. In Session Manager: `sudo /opt/sas-config/restore.sh <file>.dump` (type `REPLACE`; it empties the online
   database first), then `sudo systemctl restart sas`.
4. Sign in; check clients, appointments, notes, sales and the Activity screen.

## 15. Updating to a new version

**Automatic (since 2026-12-07):** the timer `sas-update.timer` runs `/opt/sas-config/update.sh` every 5 minutes. When
`foundation` on GitHub has a newer commit, it updates, rebuilds and restarts the app, and checks `/api/health` for up to
3 minutes. If the check fails it goes back to the version before and skips that commit until a newer one is pushed
(build output: `/var/log/sas-update-build.log`). Log: `journalctl -t sas-update`. Pause it with
`sudo systemctl stop sas-update.timer` (and `start` to resume). Only tested work is pushed to `foundation`.
It takes no database snapshot first; the daily backups (step 11) are the way back if a database change goes wrong.
Going back to the old code does not undo a database change, so changes are kept additive.

**Old copies (since 2026-12-23):** after each good update, `/opt/sas-config/clean-images.sh` (source:
`infra/aws/clean-images.sh`) deletes old app images, keeping the running one and the one before, and trims build
leftovers to 2 GB. The result is in the same log. A server made again from `sas-business.yaml` needs it put back: copy
the script there (mode 700) and, in `update.sh`, add this line after the "health check passed" one:
`logger -t sas-update "clean-up: $(/opt/sas-config/clean-images.sh 2>&1 || true)" || true`

By hand, when needed, on the server (Session Manager):
1. **RDS → sas-db → Actions → Take snapshot** (`sas-db-before-update-<date>`).
2. `cd /opt/sas && sudo git pull` (branch `foundation`).
3. `sudo /opt/sas-config/start.sh` (rebuilds; new database changes apply automatically at start).
4. Open the site, sign in, check the Activity screen. If something is wrong: `git checkout` the previous commit and
   run `start.sh` again; if the database was changed, restore the snapshot.

## 15b. App email through Amazon SES (set up 2026-12-07)

Free Gmail signs no BAA, so the app's email (reminders, intake links, invoices, campaigns) goes through Amazon SES,
which the AWS BAA covers. Region us-east-2.
- **Domain:** `nosasbusiness.com` verified with Easy DKIM (3 CNAMEs), custom MAIL FROM `mail.nosasbusiness.com`
  (MX + SPF) and DMARC `p=none`. All six records are in Cloudflare, DNS only (not proxied).
- **From address:** `no-reply@nosasbusiness.com`. The domain has no mailbox, so replies bounce; emails already say how
  to reach the business. A mailbox with a BAA (e.g. Google Workspace) can be added later.
- **Production access:** granted 2026-12-07 (requested as transactional, website https://app.nosasbusiness.com).
- **SMTP sign-in (owner does this, the password is shown once):** SES console → SMTP settings → Create SMTP
  credentials. Type it straight into the app: Settings → Email → Outgoing mail server `email-smtp.us-east-2.amazonaws.com`,
  port 465, secure on, the SMTP user name and password, from address `no-reply@nosasbusiness.com`. Then limit that IAM
  user to `ses:SendRawEmail` on `identity/nosasbusiness.com` with `ses:FromAddress` = `no-reply@nosasbusiness.com`.
  Done 2026-12-07: user `ses-smtp-user.20261206-232337` has only the inline policy `ses-send-no-reply-only` (removed from
  the console's `AWSSESSendingGroupDoNotRename` group, which allowed sending as anyone). In the policy simulator, add
  `aws:RequestedRegion` = `us-east-2` or the Region SCP shows a false deny.
- Bounces and complaints: the account suppression list (bounce, complaint) is on.
- Two-step sign-in codes go out through this same account (the business email settings), unless `SYSTEM_SMTP_URL`
  is set. If email ever stops working and you can't sign in: on the server (Session Manager) turn two-step off for
  your account with `psql` (`UPDATE users SET mfa_enabled = false WHERE ...`), sign in, fix Email and reminders, turn it on again.

## 16. Monthly cost (lean start)

| Item | About per month |
| --- | --- |
| EC2 `t4g.small` + 20 GB disk + Elastic IP | $18 |
| RDS `db.t4g.micro` + 20 GB + backups | $15–18 |
| KMS key, two secrets | $2 |
| S3 (archives, backups, trail) | $1–2 |
| CloudWatch logs, alarms, health check | $3–6 |
| Route 53 zone (+ domain ~$1/month spread over the year) | $1–2 |
| **Total** | **about $40–50** |

After the first months, a 1-year Savings Plan (EC2) and reserved instance (RDS) cut the server and database lines by about 30–40%.

## 16b. Turning on the AI coach (owner, 2026-12-10)
The coach (Help button on every screen) uses Claude Haiku on Amazon Bedrock, which the AWS BAA covers. Messages have
emails, phone numbers and other identifiers removed before they're sent, and nothing is stored. Already done: the
server role has the policy `sas-bedrock` (only `bedrock:InvokeModel` on Claude Haiku). The "us." model profile runs in
US Regions only. Two steps for the owner:
1. **Anthropic's use-case form (once per AWS account).** AWS console, Region **US East (Ohio)**, **Amazon Bedrock →
   Model catalog → Claude Haiku 4.5**. Open it in the playground or choose **Submit use case details**, and fill in the
   form (company: No SAS Business; use: an in-app help assistant for small-business software; no health data sent).
   It can take about 15 minutes to start working.
2. **Switch the server to it.** EC2 → the `sas-business` server → **Connect → Session Manager → Connect**, then:
   ```
   sudo sed -i 's|^AI_PROVIDER=mock$|AI_PROVIDER=bedrock\nBEDROCK_MODEL_ID=us.anthropic.claude-haiku-4-5-20251001-v1:0|' /opt/sas-config/start.sh
   sudo /opt/sas-config/start.sh
   ```
   The app restarts in about a minute. Check: open Help, ask a question. A built-in answer starts with a section
   title, like "Email and reminders"; Claude's answers read like a person's.

If Claude can't answer (form not done, an AWS problem), the coach falls back to the built-in guide and logs only
"AI coach fell back to the built-in guide: <error name>" (`journalctl`/CloudWatch `/sas/app`). To use Claude Haiku 5.5
later, put `us.anthropic.claude-haiku-5-5` in place of the model id in the same file (the policy already allows it).

## 16c. Text reminders (owner, 2026-12-10; one number per business since 2026-12-24)
Reminder texts go out through **AWS End User Messaging SMS** (covered by the AWS BAA). A toll-free number can belong to
only one business (AWS's rule: "Invalid Multi Numbers"), so **each business that texts needs its own number and
registration**; the number's id is saved in `businesses.text_number_id` and only that business sends from it. Cost: about
$2 a month a number plus about 1 cent a text (US carriers add a small fee). Each step needs the owner's OK.

**BCS Wellness:** +1 833-750-6791 (`phone-5146cac2e0554d8cb0d2f3b5dcd810f5`), registration
`registration-99577f691e4a4be19357eba27eb2b849`. Version 1 (for No SAS Business, shared) was sent in 2026-12-10 and sent
back 2026-12-14. To send it again: `CreateRegistrationVersion`, fill **every** field (a new version starts empty), show the
owner, then `SubmitRegistrationVersion` on their OK. Then check with `DescribeRegistrations` every few days: AWS doesn't
email the app when it's answered.

What the reviewers compare, so it must all say the same business: the legal name and DBA, the website (its address too), the
contact, the use case, the samples (exactly what `reminderText` sends), the opt-in description, the opt-in screenshot (the
real booking page, never sample data under another business's name), and the texting terms (`/sms-terms/<booking address>`).
The box "Text me appointment reminders" must show on the public booking page while they review: it does once the business
has a number and Send reminder texts is ticked (More → Email and reminders), saying that texts are starting soon.

After approval:
1. **Permission:** the role policy `sas-texts` (in the template) lets the server send texts only.
2. **Leave texting test mode** ($1 a month, verified numbers only): an AWS Support request for production and a higher limit.
3. **HELP and STOP** keyword answers stay on; set the HELP reply to name the business and its contact.
4. **Admin page → Texting for businesses → BCS Wellness → Approved.** Only businesses marked approved are texted for.
5. **Switch the server on** in Session Manager:
   ```
   sudo sed -i 's|^SMS_PROVIDER=off$|SMS_PROVIDER=aws|' /opt/sas-config/start.sh
   sudo /opt/sas-config/start.sh
   ```
   (On a server set up before 2026-12-10, `SMS_PROVIDER=off` isn't in the file yet: add `SMS_PROVIDER=aws` after
   `BEDROCK_MODEL_ID=...` instead.)
**When another business asks for texting** (info@ gets an email; admin page → Texting for businesses has its application):
1. With the owner's OK, request a toll-free number and create its registration from the application's details.
2. Paste the number's id on the admin page (this puts the texting box on the business's booking page), then take the
   screenshot of that booking page, finish the registration and submit it.
3. When AWS answers: Approved, Ask them, or Turned down (refunds the $25). Nobody is told by AWS: check every few days.
4. When the admin page says to, release the number on AWS, then tap "The number is given back".

For a second business's number: give it its own opt-out list, so a STOP to one business doesn't stop another's texts.

## 16d. Workout videos (owner approved, 2026-12-23)
One private bucket, `sas-<account>-videos`, in US East (Ohio), in a stack of its own (`sas-videos`, template
`infra/aws/videos.yaml`) so the live server's stack isn't touched. It also lets the server's role put, get and delete
files there. No versions on purpose: a deleted video is gone. Cost: about 2 cents a GB a month, plus about 9 cents a GB
watched after the first 100 GB a month. Until step 2, nothing about videos shows in the app.
1. **Make the stack** (done 2026-12-23) with the ARN of the key behind `alias/sas-business` (KMS → Customer managed keys).
2. **Switch the server on** (done 2026-12-23; the file before it is kept as `start.sh.before-videos`). EC2 → the `sas-business` server → **Connect → Session Manager → Connect**, then (one line at a time):
   ```
   grep -q VIDEO_S3_BUCKET /opt/sas-config/start.sh || sudo sed -i 's|^RUN_JOBS=true$|RUN_JOBS=true\nVIDEO_S3_BUCKET=sas-003063005374-videos\nVIDEO_KMS_KEY_ID=alias/sas-business|' /opt/sas-config/start.sh
   sudo /opt/sas-config/start.sh
   ```
   The app restarts in about a minute. Check: Workouts → an exercise shows "Your own video".
A server made again from `sas-business.yaml` needs step 2 again.

## 17. Growing later (each step on its own, when needed)

| When | Change | About + per month |
| --- | --- | --- |
| Customers depend on it daily | RDS **Multi-AZ** (modify `sas-db`, a few minutes of downtime) | +$15 |
| Need no downtime on updates or a server failure | **ALB** + 2 servers or **ECS Fargate** tasks across 2 zones; app copies `RUN_JOBS=false` + one worker (`src/worker.ts`); `RUN_MIGRATIONS` once per release; certificate from ACM instead of Caddy | +$30–60 |
| Many app copies | **RDS Proxy** (`DATABASE_URL` → proxy, `DIRECT_DATABASE_URL` → database for migrations) | +$20–45 |
| AI coach | Done in step 16b (policy `sas-bedrock`; owner: use-case form and the server switch) | pay per use, about $5 per 1,000 questions |
| Hundreds to thousands of businesses | Bigger RDS (or Aurora PostgreSQL), read copy for reports, CloudFront, SES for email | see the 10k-business estimate in the session log |

See `docs/ARCHITECTURE.md` → "Running many copies (scaling)" for the app settings each step uses.
