# ClinicQueue Design Doc: Appointment Booking on AWS Containers

Dec 1, 2026 · @Raul Cachola

## Summary

ClinicQueue lets patients book, cancel and reschedule clinic appointments online, sends reminders 24 hours and 2 hours before, and gives the front desk a live schedule. It runs as containers on ECS Fargate in a three-tier VPC across two Availability Zones, deploys blue/green with automatic rollback, and is proven with a recorded game day and root-cause analysis.

**The business problem.** Small clinics in the Philippines take bookings by phone and Facebook Messenger, lose paid slots to no-shows (measure the real rate with your first clinic), and keep patient data in notebooks and spreadsheets. Online booking with reminders cuts no-shows and frees the front desk.

**Who uses it.**

| Role | What they do | Access |
| --- | --- | --- |
| Patient | Books, cancels, reschedules; receives reminders | Cognito self sign-up, email verification |
| Front desk | Manages the day, walk-ins, check-in | Cognito group `staff`, MFA required |
| Doctor | Sees their schedule, blocks time off | Cognito group `doctor`, MFA required |
| Clinic admin | Doctors, hours, services, reports | Cognito group `admin`, MFA required |
| Engineer | Operates the platform | IAM Identity Center |

**What v1 ships.** One clinic, multiple doctors and services; patient booking with live slot availability; no double-booking guaranteed by the database; email and SMS reminders with confirm/cancel links; staff schedule view; audit log of record access; admin reports (bookings, no-show rate). **v2:** multiple clinics (tenant isolation), online payment for deposits, two-way SMS.

**Success measures.**

| Measure | Target |
| --- | --- |
| Double bookings | 0, proven by a concurrency test |
| Booking API availability (SLO) | 99.9% over 30 days |
| Booking latency | p99 under 800 ms |
| Reminder delivery | 99% sent on time |
| Deploy downtime | 0 (blue/green) |
| Recovery from a failed AZ in the game day | under 5 minutes, no data loss |

## Decisions

| # | Decision | Choice | Why | Revisit when |
| --- | --- | --- | --- | --- |
| 1 | Region | ap-southeast-1 (Singapore) | Low latency to PH; all services available | Data-residency requirement changes |
| 2 | Compute | ECS Fargate, 2+ tasks across 2 AZs | No servers to patch; the classic setup cloud teams run | A client standardises on Kubernetes (EKS variant in M6) |
| 3 | App stack | Python FastAPI + SQLAlchemy, React frontend | Matches your stack; easy to test | n/a |
| 4 | Database | RDS PostgreSQL 16, Multi-AZ, db.t4g.micro in dev | Transactions and constraints prevent double-booking | Load needs read replicas or Aurora |
| 5 | Network egress | No NAT gateway; VPC interface endpoints for ECR, Logs, Secrets Manager, SSM, SQS; S3 gateway endpoint | Containers cannot reach the internet at all, which blocks exfiltration | An external API must be called from the app tier (add NAT + egress allow-list) |
| 6 | Reminders | EventBridge Scheduler one-time schedules → Lambda outside the VPC → SES email + SNS SMS | Exact-time reminders without a polling job | Two-way SMS (AWS End User Messaging) |
| 7 | Deployments | CodeDeploy blue/green for ECS, alarm-based rollback | Zero downtime, instant rollback | n/a |
| 8 | Identity | One Cognito user pool, groups for roles; MFA required for staff groups | One login system; per-role access | Multi-clinic tenants (v2) |
| 9 | Environments | `dev` only; build sessions use single-AZ RDS and 1 task, demo window uses full Multi-AZ | Keeps build cost low; demo shows the real thing | Before real patients: separate `prod` account |
| 10 | IaC | Terraform, S3 remote state, native locking | Same as all projects | n/a |

## Architecture

The load balancer is the only thing in a public subnet, only CloudFront can reach it, and the app and database tiers have no route to the internet.

> 📐 **Diagram (VPC tiers · request and reminder paths):** see the architecture diagram in the [README](../README.md) and step through it animated in the [live simulator](https://rmctech-ai.github.io/ClinicQueue/).

Both tasks write to the RDS primary, which keeps a synchronous standby in the other AZ. Booking events leave the VPC only through the SQS endpoint; the reminder Lambdas run outside the VPC. Governance (CloudTrail, GuardDuty, Security Hub, Config, Inspector) and observability (Container Insights, X-Ray, alarms, canary) cover every box.

## Components

All resources are created by Terraform and tagged `project=clinicqueue`, `env=dev`, `owner=rmctech-ai`, `data=personal-health`.

| Layer | Service | Key configuration | Why |
| --- | --- | --- | --- |
| Edge | Route 53 | Hosted zone, alias records, DNSSEC; health check on `/healthz` | Domain and failover signal |
| Edge | ACM | Certificates for CloudFront (us-east-1) and ALB (ap-southeast-1) | TLS everywhere |
| Edge | CloudFront | Origins: S3 frontend (OAC) and ALB for `/api/*`; caching only for static files; security headers policy; adds `x-origin-verify` header | Fast static site, one front door |
| Edge | AWS WAF (on CloudFront) | Managed Core rule set, Known bad inputs, SQL injection, IP reputation; rate rules on `/api/auth*` (50 per 5 min per IP) and `/api/bookings` (100 per 5 min) | Stops bots from grabbing all slots or guessing passwords |
| Edge | Shield Standard | Automatic | DDoS |
| Network | VPC 10.20.0.0/16, 2 AZs | Public /24 ×2 (ALB only), private app /24 ×2, isolated DB /24 ×2; no NAT | Three tiers, least exposure |
| Network | Security groups | ALB SG: 443 from CloudFront managed prefix list only; App SG: 8000 from ALB SG; DB SG: 5432 from App SG; endpoint SG: 443 from App SG | Each tier reachable only from the one above |
| Network | NACLs | Isolated subnets deny all to/from `0.0.0.0/0` except VPC CIDR | Second line of defence |
| Network | VPC endpoints | Interface: ECR API, ECR DKR, CloudWatch Logs, Secrets Manager, SSM, SQS; Gateway: S3 | AWS access without internet |
| Network | VPC Flow Logs | All traffic to CloudWatch Logs (30 days) | Network audit and investigations |
| Compute | ALB | HTTPS listener only, TLS 1.2+ policy; ALB rule requires `x-origin-verify` header, else 403; health checks; access logs to S3; deletion protection | Load balancing, origin lock |
| Compute | ECS Fargate service `api` | 0.25 vCPU / 0.5 GB per task; desired 2, min 2, max 6; spread across AZs; target tracking on CPU 60% and ALB requests per target | Scales with load |
| Compute | Task definition | Non-root user, read-only root filesystem, no privileged mode, `ulimits`; secrets injected from Secrets Manager; awslogs driver; ADOT sidecar for traces | Hardened containers |
| Compute | ECR | Image scanning (Inspector enhanced), immutable tags, lifecycle keeps last 10 images, KMS | Trusted images only |
| Identity | Cognito user pool | Self sign-up for patients with email verification; groups `staff`, `doctor`, `admin` with MFA; hosted UI with PKCE | Login without building auth |
| Identity | JWKS cache | Lambda (outside VPC) refreshes Cognito public keys daily into SSM Parameter Store; app verifies JWTs offline | JWT checks work with no internet egress |
| Data | RDS PostgreSQL 16 | Multi-AZ (demo window), db.t4g.micro, gp3 20 GB, KMS, `rds.force_ssl=1`, automated backups 7 days, PITR, deletion protection, Performance Insights, IAM auth for the migration role | Durable relational data |
| Data | Schema guard | `UNIQUE (doctor_id, slot_start)` on bookings + `SELECT … FOR UPDATE` in a transaction; Alembic migrations | Double-booking impossible |
| Data | Secrets Manager | DB credentials with automatic rotation every 30 days | No passwords in code or task env |
| Data | AWS Backup | Daily RDS snapshot, 35-day retention, vault lock, restore drill | Recovery beyond PITR |
| Data | S3 `logs` bucket | ALB access logs, Object Lock 30 days, lifecycle | Evidence and debugging |
| Async | SQS `booking-events` | App writes booking created/changed/cancelled (outbox); KMS; DLQ | Decouples reminders from the app |
| Async | Reminder scheduler Lambda | Reads queue, creates or deletes EventBridge Scheduler one-time schedules (24 h, 2 h) | Exact-time reminders |
| Async | Notifier Lambda | Sends SES email (DKIM, SPF, DMARC on the domain) and SNS SMS; signed confirm/cancel links (HMAC, 48 h expiry) | Reduces no-shows |
| Async | DLQs | On queue, scheduler targets and notifier | No reminder silently lost |
| Frontend | S3 + CloudFront | React app, atomic deploys by prefix | Static, cheap, fast |
| Observability | Container Insights, ADOT → X-Ray, CloudWatch Logs (JSON, 30 days, KMS, masking of emails and phone numbers) | Metrics, traces, logs | Find problems fast |
| Observability | Synthetics canary | Every 15 min: log in as test patient, book and cancel a test slot | End-to-end proof |
| Governance | CloudTrail, GuardDuty (incl. ECS Runtime Monitoring and RDS protection), Security Hub FSBP, Config, Inspector, Access Analyzer | Enabled in region | Continuous checks |
| Resilience | AWS Fault Injection Service | Experiment templates: stop tasks, CPU stress, RDS failover, AZ network disruption on app subnets; stop condition = canary alarm | Game day evidence |
| Cost | Budgets + Cost Anomaly Detection | $10 / $20 / $30 alerts | No surprises |

## Flows

A booking has one status: `HELD → CONFIRMED → CHECKED_IN → COMPLETED`, or `CANCELLED` / `NO_SHOW`. Holds expire after 5 minutes.

### 1. Patient books a slot

1. The patient opens `https://clinic.<domain>`; CloudFront serves the React app; WAF checks every request.
2. They sign in with Cognito (or sign up and verify email).
3. `GET /api/slots?doctor=&date=` → CloudFront → ALB (origin header checked) → Fargate task; the app verifies the JWT with the cached JWKS and returns free slots.
4. `POST /api/bookings` with an `Idempotency-Key` header. The app opens a transaction, locks the slot row (`SELECT … FOR UPDATE`), inserts the booking, writes an outbox row, commits.
5. A second patient clicking the same slot at the same moment waits for the lock, then hits the `UNIQUE (doctor_id, slot_start)` constraint and gets `409 Slot just taken` with the next free slots.
6. A relay inside the app sends outbox rows to SQS `booking-events` and marks them sent (at-least-once; consumers are idempotent).

### 2. Reminders

1. The scheduler Lambda reads `BookingConfirmed` and creates two one-time EventBridge Scheduler schedules named `bk-{id}-24h` and `bk-{id}-2h` (time zone Asia/Manila).
2. `BookingCancelled` or `BookingRescheduled` deletes or replaces those schedules.
3. At send time the notifier Lambda re-reads the booking through a read-only API call (skips if cancelled), then sends SES email and SNS SMS with signed confirm/cancel links.
4. Clicking cancel calls `POST /api/bookings/{id}/cancel?sig=` which validates the HMAC and expiry, frees the slot and emits `BookingCancelled`.

### 3. Front desk and doctors

1. Staff sign in with MFA; the app checks the `staff`/`doctor`/`admin` group on every request (deny by default).
2. The day view lists bookings; staff mark `CHECKED_IN` or `NO_SHOW`; doctors block time off (cancels affected bookings with notice).
3. Every read of a patient record writes an audit row (who, what, when, why).

### 4. Deployments

1. CI builds the image, scans it, pushes to ECR with an immutable tag.
2. A one-off Fargate task runs Alembic migrations (backward-compatible only: expand, then contract in a later release).
3. CodeDeploy starts the green task set, runs test traffic on a test listener, shifts 100% traffic, keeps blue for 15 minutes; alarms trigger automatic rollback.

### 5. Failure paths

| Failure | What happens | Who is told |
| --- | --- | --- |
| One task crashes | ALB stops routing to it; ECS replaces it | Nobody unless repeated (alarm) |
| One AZ fails | Tasks in the other AZ serve; ECS starts new tasks there; RDS fails over (about 1–2 min) | Ops alarm, then recovery notice |
| Database failover | App retries with backoff; bookings in flight return 503 with retry advice | Ops |
| SES/SNS error | Notifier retries, then DLQ; staff report shows unsent reminders | Ops alarm `ReminderDLQ` |
| Bad deploy | CodeDeploy rollback on alarm | Ops + deploy log |
| Bot floods bookings | WAF rate rule blocks; holds expire after 5 min | Ops alarm `WafBlockedSpike` |

## Security and privacy

Patient appointments are personal health information, so ClinicQueue treats every record as sensitive: private networks, encryption everywhere, least privilege, and an audit trail of who looked at what.

### Threat model (STRIDE)

| Threat | Example against ClinicQueue | Controls |
| --- | --- | --- |
| Spoofing | Staff password reused from a breach; forged cancel link | MFA required for staff groups; WAF rate limit on login; HMAC-signed links with expiry |
| Tampering | Patient edits another patient's booking (IDOR); SQL injection | Every query scoped by the user's `sub` from the JWT; ORM with bound parameters; WAF SQLi rules; request schemas |
| Repudiation | "I didn't cancel that" | Audit table (who, what, when, IP); CloudTrail; ALB access logs with Object Lock |
| Information disclosure | Patient list leaks; DB reachable from internet; secrets in task env | Isolated DB subnets, SG chain, `force_ssl`, KMS; Secrets Manager injection; log masking for emails and phones; Access Analyzer |
| Denial of service | Bot books every slot; request floods | WAF rate rules on `/api/bookings`; 5-minute holds; max 3 active bookings per patient; ALB + autoscaling; Shield Standard |
| Elevation of privilege | Patient calls staff endpoints; container escape | Group check on every staff route (deny by default); non-root, read-only containers; GuardDuty ECS Runtime Monitoring; task role scoped to its queue and secrets |
| Supply chain | Vulnerable library or base image | Pinned dependencies, Dependabot, Trivy in CI, Inspector on ECR, immutable tags, distroless or slim base image |
| Data exfiltration | Compromised container sends data out | No NAT, no internet route from app or DB subnets; endpoint policies limit to this account's resources |

### IAM roles

| Role | Allowed | Not allowed |
| --- | --- | --- |
| ECS task role `api` | `sqs:SendMessage` on `booking-events`; `ssm:GetParameter` on the JWKS parameter; `rds-db:connect` not used (password auth via secret) | S3, other queues, IAM |
| ECS task execution role | Pull from this ECR repo; read the DB secret; write its log group | Anything else |
| Migration task role | `rds-db:connect` as `migrator` user | App data via API |
| Scheduler Lambda | `scheduler:CreateSchedule`/`DeleteSchedule` in group `bookings`; `iam:PassRole` on the notifier invoke role only | Other schedule groups |
| Notifier Lambda | `ses:SendEmail` from the verified domain; `sns:Publish` to SMS only | Topics, other identities |
| GitHub plan / apply roles | Same OIDC pattern as InvoiceIQ; apply limited to the `dev` environment | IAM users, Organizations |

All app roles have a permission boundary denying `iam:*`, KMS key deletion, VPC route and SG changes, and regions other than ap-southeast-1 (us-east-1 allowed only for the ACM/CloudFront deploy role).

### Network rules

- Only CloudFront can reach the ALB (managed prefix list + origin header).
- App subnets have no route to the internet; DB subnets have no route outside the VPC.
- Endpoint policies allow only this account's ECR repository, log groups, secrets and queue.
- Flow logs on, with a Logs Insights query saved for "rejected traffic by source".

### Privacy (Philippine Data Privacy Act, RA 10173)

| Principle | How ClinicQueue shows it |
| --- | --- |
| Transparency and consent | Privacy notice and consent checkbox at sign-up, stored with timestamp and version |
| Proportionality (data minimisation) | Stores name, mobile, email, appointment reason category only; no diagnosis or notes in v1 |
| Security | Encryption, access control, MFA, audit trail, breach alarm runbook |
| Data subject rights | Patients can download their data and request deletion from their profile |
| Retention | Bookings anonymised after 2 years; logs 30 days; backups 35 days |
| Breach response | Runbook RB-10 with the 72-hour notification step to the National Privacy Commission |

This is design guidance for a portfolio project, not legal advice; a real clinic deployment needs the clinic's Data Protection Officer to review it.

### Verification

- Concurrency test: 50 parallel bookings for the same slot → exactly 1 success, 49 × 409.
- IDOR test: patient A cannot read or cancel patient B's booking (automated test).
- Security Hub FSBP ≥ 90%; Inspector: no critical CVEs in the running image; ZAP baseline clean.

## Reliability and operations

ClinicQueue survives the loss of a task, an Availability Zone or the primary database without losing a booking, and every failure mode has an alarm, a runbook and a game-day test.

### SLOs

| SLO | SLI | Target (30 days) | Alerting |
| --- | --- | --- | --- |
| Booking availability | Non-5xx responses on `/api/*` ÷ all | 99.9% | Fast burn 14.4× (1 h & 5 min) pages; slow burn 6× (6 h & 30 min) tickets |
| Booking latency | `POST /api/bookings` under 800 ms ÷ all | 99% | Slow burn ticket |
| Reminders on time | Reminders sent within 5 min of schedule ÷ due | 99% | DLQ alarm + daily report |

### Alarms (SNS `ops` → email + Slack)

| Alarm | Condition | Runbook |
| --- | --- | --- |
| `Api5xxRate` | ALB target 5xx ÷ requests > 1% for 3 of 5 min | RB-01 |
| `ApiP99` | TargetResponseTime p99 > 1.5 s for 3 of 5 min | RB-02 |
| `UnhealthyTargets` | UnHealthyHostCount ≥ 1 for 3 min | RB-03 |
| `EcsCpuHigh` / `EcsMemHigh` | > 80% for 10 min (autoscaling should already act) | RB-04 |
| `RdsCpu` / `RdsConnections` / `RdsFreeStorage` | > 80% / > 80% of max / < 2 GB | RB-05 |
| `RdsFailover` | RDS event subscription `failover` | RB-06 |
| `ReminderDLQ` | Any message in a reminder DLQ | RB-07 |
| `CanaryFailed` | Booking canary fails 2 runs | RB-01 |
| `WafBlockedSpike` | Blocked requests > 10× baseline | RB-08 |
| `GuardDutyHigh` | High-severity finding | RB-09 |
| `BudgetForecast` | Forecast > $30 | RB-11 |

### Dashboard `clinicqueue-golden-signals`

Traffic (requests, bookings per hour), errors (5xx rate, 409 conflicts, DLQ), latency (p50/p99 by route), saturation (ECS CPU/memory, task count, RDS CPU, connections, free storage), business (bookings, cancellations, no-show rate, reminders sent).

### Backup and disaster recovery

| Item | Mechanism | RPO | RTO |
| --- | --- | --- | --- |
| Database | Multi-AZ synchronous standby + PITR + daily AWS Backup | \~0 (AZ failure), 5 min (PITR) | 2 min (failover), 1 h (restore) |
| Containers | Immutable images in ECR, service re-created by Terraform | 0 | 15 min |
| Schedules | Rebuilt from bookings table by a replay script | 0 | 15 min |
| Region loss | Terraform in second region + snapshot copy (documented, not running) | 24 h | 4 h |

Restore drill: restore the latest snapshot to a new instance, point a test task at it, check 10 bookings. Documented with screenshots.

### Game day (AWS Fault Injection Service)

| Experiment | Expected result | Evidence |
| --- | --- | --- |
| Stop 50% of tasks | ALB drains, ECS replaces, no 5xx beyond 30 s | Dashboard + canary |
| CPU stress on tasks | Autoscaling adds tasks, p99 recovers | Scaling activity |
| RDS reboot with failover | 1–2 min of retries, no lost bookings | Booking count before/after |
| Network disruption in one AZ's app subnet | Traffic moves to the other AZ | ALB target health |
| Bad deploy (returns 500) | CodeDeploy rollback within 5 min | Deployment history |

Each experiment has a stop condition on the `CanaryFailed` alarm. The findings become `docs/rca/001-game-day.md`, written blameless with timeline, impact, root cause, what worked, and action items.

## Infrastructure as code and CI/CD

Same rules as InvoiceIQ: everything in Terraform, nothing clicked, no stored AWS keys.

### Repo layout

```text
ClinicQueue/
  bootstrap/              # state bucket, GitHub OIDC provider, plan/apply roles
  infra/
    envs/dev/             # main.tf, dev.tfvars (build vs demo profile)
    modules/
      network/            # VPC, subnets, NACLs, endpoints, flow logs
      edge/               # Route 53, ACM, CloudFront, WAF
      auth/               # Cognito, JWKS refresher
      ecs/                # cluster, service, task def, autoscaling, ALB, CodeDeploy
      ecr/
      database/           # RDS, parameter group, secret + rotation, AWS Backup
      reminders/          # SQS, scheduler + notifier Lambdas, SES identity, DLQs
      observability/      # logs, alarms, dashboard, canary, SLOs
      security/           # KMS, CloudTrail, GuardDuty, Security Hub, Config, Inspector, boundary
      resilience/         # FIS experiment templates
      cost/
  app/
    api/                  # FastAPI, SQLAlchemy, Alembic migrations, Dockerfile
    tests/                # unit, API, concurrency, IDOR tests
  frontend/               # React + Vite
  lambdas/                # scheduler, notifier, jwks-refresher
  docs/adr/  docs/runbooks/  docs/rca/  docs/privacy/
  .github/workflows/
```

### Build profile vs demo profile (`dev.tfvars`)

| Setting | Build sessions | Demo window |
| --- | --- | --- |
| `rds_multi_az` | false | true |
| `ecs_desired_count` | 1 | 2 |
| `endpoint_azs` | 1 | 2 |
| `enable_waf` | false | true |
| `canary_rate` | rate(1 hour) | rate(15 minutes) |

### Pipeline (GitHub Actions)

| Trigger | Job | Steps | Gate |
| --- | --- | --- | --- |
| Pull request | `quality` | ruff, mypy, Bandit, pytest (unit + API + concurrency with a Postgres service container), frontend tests, gitleaks | Must pass |
| Pull request | `image` | Docker build, Trivy image scan (fail on critical/high), hadolint | Must pass |
| Pull request | `plan` | OIDC read-only role, `terraform plan`, Checkov, plan as PR comment | Reviewed |
| Merge to `main` | `infra` | `terraform apply` of saved plan | Environment `dev` |
| Merge to `main` | `release` | Push image (git SHA tag) to ECR, run migration task, CodeDeploy blue/green, frontend to S3 prefix + invalidate | Auto-rollback on alarms |
| After deploy | `smoke` | Book, reschedule, cancel a test appointment through CloudFront | Fails the run on any error |
| Weekly | `security` | ZAP baseline, Inspector findings export | Issues opened |

## Cost

ClinicQueue bills by the hour, so the plan is short build sessions plus one 3-day demo window: about $25–30 in total, or about $20 with a 2-day window. Figures are approximate list prices from memory; confirm in the AWS Pricing Calculator for ap-southeast-1 in M0.

**Note on endpoints vs NAT:** VPC endpoints are not always cheaper than a NAT gateway. With six interface endpoints in two AZs they cost more (about $3.70 a day vs about $1.50 a day for one NAT gateway plus data). The design keeps endpoints because blocking all internet egress is the stronger security story; the build profile halves the cost by using one AZ.

| Item | Basis (approx.) | Build session, per hour | Demo window, per day |
| --- | --- | --- | --- |
| ALB | \~$0.025/h + LCUs | $0.03 | $0.65 |
| Fargate tasks | 0.25 vCPU + 0.5 GB ≈ $0.015/h each | $0.015 (1 task) | $0.75 (2 tasks) |
| RDS PostgreSQL db.t4g.micro | \~$0.025/h single-AZ, double for Multi-AZ, + storage | $0.03 | $1.30 |
| VPC interface endpoints | \~$0.013/h each per AZ, 6 endpoints | $0.08 (1 AZ) | $3.70 (2 AZs) |
| AWS WAF | $5/month + $1/rule, prorated | off | $0.35 |
| CloudWatch, Container Insights, canary, logs | low volume | $0.02 | $0.50 |
| Secrets Manager, KMS, Route 53 | monthly fees, prorated | $0.01 | $0.20 |
| SES, SNS SMS, Lambda, SQS, Scheduler | test volume; SMS to PH numbers is billed per message, check the current rate | \~$0 | $0.20 |
| **Total** |  | **\~$0.19/h** | **\~$7.65/day** |

Example budget: 30 build hours ($6) + 3 demo days ($23) + FIS experiments (under $1) ≈ $30. Use a 2-day demo window to land near $20.

### Cost controls

- Run `make up PROFILE=build` at the start of a session and `make down` at the end; the database is restored from the latest snapshot on the next `up` (about 10 minutes).
- Budgets alerts at $10, $20, $30; Cost Anomaly Detection on.
- Optional EKS bonus: an EKS control plane adds about $0.10/h (\~$2.40/day); record it in a single 4-hour session (about $1).

## Build plan

Seven weeks at about 8–10 hours a week, planned for March to mid-April, after InvoiceIQ. Most work runs locally (Docker Compose with Postgres) so AWS hours stay low.

### M0 · Foundations (week 1)

- [ ] Price the design in the AWS Pricing Calculator; ADR-001 to ADR-010 from the Decisions table.
- [ ] Repo, pre-commit, `bootstrap/` (state, OIDC roles); Budgets first.
- [ ] Local stack: FastAPI + Postgres + React in Docker Compose.

### M1 · The app, locally (weeks 1–2)

- [ ] Data model: clinics, doctors, services, slots, bookings, audit; Alembic migrations.
- [ ] Booking API with row lock + unique constraint + idempotency keys; outbox table.
- [ ] Tests: unit, API, IDOR, and the 50-way concurrency test (exactly one winner).
- [ ] React screens: patient booking, staff day view, admin.

### M2 · Network and data on AWS (week 3)

- [ ] Modules `network`, `security`, `database`, `ecr`: VPC, endpoints, SGs, NACLs, flow logs, RDS, secret rotation, KMS, CloudTrail.
- [ ] Exit check: a one-off Fargate task connects to RDS; app subnets cannot reach the internet (prove with a failed `curl`).

### M3 · Running service (week 4)

- [ ] Modules `ecs`, `edge`, `auth`: ALB with origin lock, service with autoscaling, CloudFront, WAF, Cognito, JWKS refresher.
- [ ] Exit check: book an appointment through the real domain; direct ALB access returns 403.

### M4 · Reminders (week 5)

- [ ] Module `reminders`: SQS outbox relay, scheduler and notifier Lambdas, SES domain with DKIM/SPF/DMARC, SMS, signed links, DLQs.
- [ ] Exit check: a booking 3 hours ahead gets the 2-hour reminder on time; cancel link works once.

### M5 · Delivery and observability (week 6)

- [ ] Full pipeline with CodeDeploy blue/green and rollback; migration task.
- [ ] Module `observability`: alarms, dashboard, canary, SLOs; runbooks RB-01 to RB-11.
- [ ] Security Hub ≥ 90%, Inspector clean, ZAP clean; Well-Architected Tool review.

### M6 · Game day and showcase (week 7)

- [ ] Demo profile on; FIS experiments; write the RCA.
- [ ] Restore drill; record the demo video; README, diagrams, cost screenshot.
- [ ] Optional: EKS variant of the same service, one recorded session.
- [ ] Tear down.

## Demo script and teardown

### Demo video (6 minutes)

1. **0:00 Problem (30 s).** Clinics lose slots to no-shows and phone-tag; ClinicQueue books online and reminds patients.
2. **0:30 Architecture (60 s).** Edge → VPC tiers → Fargate → RDS Multi-AZ; no internet egress; reminders pipeline.
3. **1:30 Patient flow (45 s).** Sign up, book, receive the email/SMS reminder, cancel via the link.
4. **2:15 Race test (30 s).** Run the script: 50 patients hit the same slot; exactly 1 succeeds.
5. **2:45 Scale (30 s).** Load test; tasks go from 2 to 5; p99 stays under target.
6. **3:15 Bad deploy (45 s).** Push a version that returns 500; CodeDeploy rolls back automatically.
7. **4:00 Game day (60 s).** Stop half the tasks; force an RDS failover; dashboard and canary recover; show the RCA.
8. **5:00 Security and cost (45 s).** Direct ALB call gets 403; failed `curl` from the container; Security Hub score; Cost Explorer.
9. **5:45 Close (15 s).**

### Teardown checklist

- [ ] Screenshots: architecture, dashboard during game day, CodeDeploy rollback, Security Hub, Cost Explorer, FIS results.
- [ ] Final RDS snapshot kept (cents per month) or deleted.
- [ ] `make destroy`; confirm no ALB, endpoints, NAT, RDS, ENIs remain (`aws ec2 describe-network-interfaces`).
- [ ] Delete ECR images, SES identity, Scheduler group, log groups.
- [ ] Check Cost Explorer two days later.

## Well-Architected checklist

| Pillar | Evidence in ClinicQueue |
| --- | --- |
| Operational excellence | Terraform with build/demo profiles; CI/CD with image scanning and blue/green; runbooks per alarm; game day + RCA |
| Security | WAF; CloudFront-only ALB; three-tier VPC with no egress; SG chain + NACLs; MFA for staff; IDOR tests; non-root read-only containers; KMS; Secrets Manager rotation; GuardDuty runtime monitoring; Inspector; Data Privacy Act controls |
| Reliability | Two AZs; Multi-AZ RDS; ECS self-healing and autoscaling; idempotent bookings; outbox + DLQs; PITR, AWS Backup and a tested restore; FIS experiments |
| Performance efficiency | Fargate right-sized (0.25 vCPU); target tracking; CloudFront caching for static files; database indexes on (doctor, slot) |
| Cost optimization | Build vs demo profiles; scale to 1 task and single-AZ when building; Budgets and anomaly detection; teardown |
| Sustainability | Graviton (arm64) Fargate tasks and t4g database; resources off between sessions |
