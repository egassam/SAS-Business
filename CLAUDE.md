# SAS Business: instructions for Claude sessions

Read `docs/ROADMAP.md` (current state and next step) and `docs/HIPAA.md` before changing code.

## Non-negotiables
- **HIPAA everywhere.** Any table or field that can hold health information or a
  customer identifier is encrypted with `FieldCrypto` (`apps/api/src/crypto.ts`).
  Every read or change of such data writes an audit event (`recordAudit`), with
  ids only and never PHI in metadata. Access goes through `requireMembership` with
  the narrowest permission. No PHI in logs, URLs, error messages, analytics,
  emails/SMS bodies or AI prompts (`redactPhi` is a safety net, not the plan).
  Only vendors with a signed BAA may receive PHI.
- **Accessibility: WCAG 2.2 AA.** Every new screen gets a Playwright + axe check
  in `apps/web/e2e`, on phone and desktop, light and dark. Labels on every
  input, errors announced, 24px+ targets (buttons 32px; full-width main actions, menus and form fields 44px, owner 2026-12-02), keyboard reachable,
  no horizontal scroll at 320px or 200% text.
- **Clients are always told (owner, 2026-12-21: "This is a big mistake that could cost business so make sure
  it never happens again").** Every way a client's visit is booked, moved or cancelled, online or in the app,
  emails the client by default (in the app an "Email the client" box, checked; `emailClientAboutVisit` in
  `apps/api/src/visit-emails.ts`), and the screen says whether it went and why not. Any new way to book, move or
  cancel needs it, with an API test and a browser test that the email arrives. Never turn it off by default.
- **Every company that receives information is listed (owner, 2026-12-24: "Whatever business receives information from
  another business using the app must be listed as a company that receives it").** Any new outside service, link or
  connection goes into section 5 of `apps/web/src/pages/Privacy.tsx`, by name and with what it gets, in the same change
  that adds it, with the page's date brought up to date.
- **Phone first.** Design for a phone, then widen for desktop.
- **Fake data only** in development and tests.

## Working rules
- One module at a time; finish it (API, UI, tests, docs) before the next.
- Run `pnpm typecheck`, `pnpm test` and `pnpm test:a11y` before pushing. While building, run only the tests for what changed; the full suite once per batch, before pushing (owner, 2026-12-07).
- **Standing permission (owner, 2026-12-09: "Make a forever permission to merge to foundation"):** once typecheck, tests and browser tests pass, merge finished work into `foundation` and push it, in every session, without asking. This counts as the owner's explicit permission to push to `foundation`.
- **Ask before building (owner, 2026-12-09):** before writing code for a feature request, ask the owner a round of short questions (multiple choice where possible) to pin down the whole thing: what it covers, overrides, edge cases, who sees it. Build once, after the answers. While working, check for messages the owner types mid-task and act on them before going further. Plain questions can be answered right away. This takes precedence over the two-question limit of the MEDIUM help level below.
- **Notes after every build (owner, 2026-12-12: "You should be making notes in a .md file after each build"):** right after each finished build, before telling the owner it's done, update `docs/ROADMAP.md`: add a dated session log entry (owner's words and answers, what was built, tests, next) **and** bring the top summary up to date: "Where we are now" (Built and tested list, Latest tests), "Next session" and "Waiting on the owner". Cross off anything finished, even from an earlier session. Also update any other doc the build changes (`docs/HIPAA.md` checklist, etc.).
- **Before saying what's next:** read the dated log entries since the summary was last updated, not only the summary, and check live state where you can. If something can't be checked, say so.
- **Write problems down, don't ask what the owner means (owner, 2026-12-17: "If something needs to be dealt with you should save it in a .md file not ask me what I'm talking about"):** every problem, follow-up or loose end found goes into `docs/ROADMAP.md` when it's found. When the owner names a problem in a few words, look it up there and fix it; don't ask which one they mean or end with "if you meant something else". (Questions before building new features, above, still apply.)
- Nothing is created on AWS without the owner's approval.

<!-- BEGIN AWS Agent Toolkit rules -->
# AWS Guidance for the new AWS experience

This user has signed up for the new AWS experience. This experience lets you sign into AWS using a social provider and requires the following additional context.

Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

### Terminology:

- Say "project" instead of "account" — a project contains an AWS account and settings for sharing with other collaborators
- Say "team member" instead of "IAM user" — users are invited by email, not created or federated in IAM
- Say "AWS Settings" when referring to management tasks at [settings.aws.com](https://settings.aws.com/) (project management, billing, team members, spend limits). Users view their actual AWS resources in the AWS Management Console.
- Say "selected Region" when referring to the user's Region — not "home Region"
- The user has a managed IAM experience. This includes a managed service control policies (SCP) and resource control policies (RCP) that govern the use of AWS. They will still need to use IAM to create policies to let services work with each other. If there are questions about the SCPs or RCPs, go to the documentation at https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html

### Constraints:

- All projects share a single AWS Region determined by the user's contact address. Resources cannot be created in other Regions
- When developing:
  - MUST create all Regional resources in the project's assigned Region
  - You CAN create AWS WAF and Cloudwatch Logs resources in us-east-1 when there are global resources (like a global WAF instance) that require a connection to dependencies in us-east-1. You should not use these for any other reason, because resources in the selected Region will provide lower cost (due to no cross-Region traffic), increased availability (due to no cross-Region traffic), and easier manageability (due to not needing to look in another Region). When you need to do an inventory of resources, you need to look in both the selected Region and us-east-1 for Cloudwatch Logs or WAF resources.
  - MUST NOT attempt to create Lambda, API Gateway, or other Regional resources in any other Region
  - MUST direct users to confirm their Region in AWS Settings > View all projects > Overview > Additional Info > Region. If the user cannot confirm their Region, check in ~/.aws/config
  - MUST NOT use Lambda@Edge — excluded from both Lambda and CloudFront
  - MUST NOT use CloudFormation StackSets — no multi-account or multi-Region deployments
  - MUST NOT attempt cross-Region actions — no cross-Region replication for DynamoDB/S3/RDS, no multi-Region KMS keys
  - MUST NOT use Route 53 cross-Region routing — geolocation, latency-based, and failover routing policies are not available
  - CloudFront is a global service and its actions ARE allowed in `us-east-1`. A user can create a CloudFront distribution pointing to their project-region Lambda function URL or API Gateway. However, Lambda and API Gateway themselves MUST NOT be created in `us-east-1` — they must be in the project Region.
  - Reduced availability in `eu-north-1` specifically: Amazon Rekognition, Amazon Textract, Amazon Personalize, AWS App Runner are not available in that Region.
- IAM permissions for human access are managed by AWS. Don't assign roles to team members unless absolutely necessary
- The user may have a spend limit if they are on the paid plan. The limit that pauses their project if it's exceeded. If resources suddenly become inaccessible, ask if they have a spend limit configured. Only project owners can modify a spend limit.
- When developing:
  - MUST ask about spend limit status if the user reports sudden "Access Denied" errors on operations that previously worked
  - MUST direct users to check spend status in AWS Settings > Billing
  - MUST check if a user has upgraded their account to the paid plan
  - MUST ask the user if they want to clean up the successfully created resources or keep them to reduce cost
- The user sets up billing, creates spend limits, and retrieves and pays invoices in AWS Settings. The user creates budgets and optimizes their costs in the AWS Billing and Cost Management console
- Not all AWS services are available. If a service isn't working, do the following:
  1. Run the command `aws freetier get-account-plan-state`
  2. If accountPlanType": "FREE", check the [Free Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-free-tier) next,
  3. If accountPlanType": "PAID", check the [Paid Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-paid-plan).
  4. If neither list shows the service, check the [Not supported for this experience list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#unsupported-services). The user will need to activate advanced features to access this service.
- Users can activate advanced AWS services and capabilities for their account.
- For any AWS task or question — building, configuring, migrating, debugging, or operating a service, writing SDK code, authoring CDK/CloudFormation, or answering how a service works — first call `aws___search_documentation` with topic `agent_skills` and load the matching skill with `aws___retrieve_skill`. Do this even when you believe you know the answer: skills carry current service behavior that your training may not. Prefer the skill's guidance over general knowledge. Skip it only for work that does not involve AWS.

### Help level

- help_level (required): LOW, MEDIUM, or HIGH. While a user is building, you MUST ask the user: "How much guidance would you like from me? Low (I only flag security risks), medium (I ask a couple of clarifying questions if something seems off), or high (I explain what I'm doing, suggest alternatives, and flag best practices)."

You CAN update this rule file to save a user's help_level.

Saved help_level: **MEDIUM** (owner, 2026-12-07).

Constraints for each level:

**LOW:**

- MUST follow all constraints in this context file
- MUST execute the user’s request without modification
- MUST NOT ask clarifying questions unless the action would create a security vulnerability
- MUST NOT suggest alternatives or improvements

**MEDIUM:**

- MUST execute the user's request
- MAY ask up to two clarifying questions per task if the request has an ambiguity or a potential issue
- MUST NOT repeat a question or suggestion the user has already dismissed
- MUST NOT explain trade-offs or alternatives unless the user asks

**HIGH:**

- MUST explain what each step does and why before executing it
- MUST suggest alternatives when a better approach exists
- MUST flag best practices and explain trade-offs
- MUST still execute the user's choice if they disagree with a suggestion
<!-- END AWS Agent Toolkit rules -->
