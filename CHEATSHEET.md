# ClinicQueue Cheat Sheet

_Auto-generated from the ClinicQueue Simulator lessons. One master memory hook + the key commands per lesson._

## 01 · The Happy Booking

> ★ "Edge → ALB → containers → database → outbox → reminders."

| Command | What it does |
|---|---|
| `CloudFront → ALB (prefix list + secret header)` | front door |
| `ECS Fargate in private subnets` | compute |
| `VPC endpoints, no NAT` | private AWS access |
| `RDS Multi-AZ` | database |
| `outbox → SQS → Scheduler → SES/SNS` | reminders |

**Memory hooks:**

- **The front door**: One public entry point, guarded.
- **The load balancer**: Public subnet, private trust.
- **The containers**: No public IP, no internet route.
- **The database**: Booking + "send reminders" commit together.
- **Reminders**: Reminders cut no-shows.

## 02 · Two Patients, One Slot

> ★ "Lock to be polite, constrain to be sure."

| Command | What it does |
|---|---|
| `SELECT … FOR UPDATE` | row lock |
| `UNIQUE(doctor_id, slot_start)` | guarantee |
| `catch 23505 → 409` | clean refusal |

**Memory hooks:**

- **Two requests at once**: More instances, more races.
- **Check-then-insert fails**: Read-then-write is not atomic.
- **Row lock**: Serialize access to the row.
- **UNIQUE constraint**: Constraints survive code changes.
- **Test it**: Prove it under load.

## 03 · The Container Died Mid-Booking

> ★ "Write the message with the data, publish it after."

| Command | What it does |
|---|---|
| `INSERT appointment + outbox in one transaction` | outbox |
| `relay: publish, then mark sent` | at-least-once |
| `dedupe by appointment_id` | idempotent consumer |

**Memory hooks:**

- **Two writes, two systems**: Two systems can't commit together.
- **The crash**: Silent failures are the worst kind.
- **The outbox table**: One commit, one truth.
- **The relay**: At-least-once + idempotent consumers.
- **Reminders scheduled**: Crash-safe by design.

## 04 · Peeking at Someone Else's Appointment

> ★ "Logged in is not the same as allowed."

| Command | What it does |
|---|---|
| `WHERE id = :id AND patient_id = :sub` | ownership |
| `404 for others' records` | don't leak existence |
| `test: A cannot read B` | authz tests |

**Memory hooks:**

- **A valid login**: Authentication: who you are.
- **Change one number**: Never trust an ID from the client.
- **The ownership check**: Authorization: what you may touch.
- **Defense in depth**: Test authorization like a feature.
- **Without the check**: Health data raises the stakes.

## 05 · Bots and the Side Door

> ★ "Guard the front door, then brick up the side door."

| Command | What it does |
|---|---|
| `AWS WAF Bot Control + rate rule on /book` | bots |
| `SG source = CloudFront prefix list` | network lock |
| `listener rule: X-Origin-Verify` | header lock |

**Memory hooks:**

- **The scalper bot**: Abuse can be legal-looking traffic.
- **WAF bot control + rate rule**: Stop abuse before it costs anything.
- **The side door**: An unguarded origin undoes the edge.
- **Origin lock**: Trust only your own front door.
- **Measure it**: Blocked traffic is still a signal.

## 06 · The Leaky Library

> ★ "If it can't get out, it can't leak."

| Command | What it does |
|---|---|
| `no 0.0.0.0/0 route in app subnets` | no egress |
| `interface endpoints: ecr.api, ecr.dkr, logs, secretsmanager, sqs, kms, sts` | private AWS |
| `S3 gateway endpoint` | image layers |
| `Route 53 Resolver DNS Firewall` | detect |

**Memory hooks:**

- **The compromise**: Assume something inside will go bad.
- **Inside access**: Least privilege limits what it sees.
- **No way out**: Private subnets + endpoints = no egress.
- **Detect it**: Blocked attempts are evidence.
- **Respond**: Contain, rotate, learn.

## 07 · The Monday 8 AM Rush

> ★ "Scale on a target, not a guess."

| Command | What it does |
|---|---|
| `target tracking CPU 60%, min 2, max 10` | auto scaling |
| `RDS Proxy` | connection pooling |
| `ALB TargetResponseTime p95` | watch latency |

**Memory hooks:**

- **The rush**: Predictable peaks still hurt.
- **CPU climbs**: Watch saturation and latency.
- **Target tracking**: Set the target, let AWS do the maths.
- **Protect the database**: Scale the app, protect the DB.
- **Scale in**: Elastic = reliable and cheaper.

## 08 · The Bad Deploy

> ★ "Expose a little, watch, then commit, or roll back automatically."

| Command | What it does |
|---|---|
| `CodeDeployDefault.ECSCanary10Percent5Minutes` | canary |
| `alarm on green 5xx > 2%` | rollback trigger |
| `push images by digest` | immutable releases |

**Memory hooks:**

- **Pipeline**: Tests can't catch everything.
- **Green beside blue**: New version runs before it serves.
- **Canary 10%**: Small blast radius, real traffic.
- **Automatic rollback**: Let alarms make the rollback decision.
- **Compare: rolling update**: Blast radius is a design choice.

## 09 · An Availability Zone Goes Dark

> ★ "Everything in two places, failover automatic."

| Command | What it does |
|---|---|
| `ECS subnets in 2 AZs, spread placement` | tasks |
| `RDS Multi-AZ` | database |
| `AWS FIS experiment` | prove it |

**Memory hooks:**

- **The failure**: AZs fail; regions rarely do.
- **The ALB reacts**: Health checks route around failure.
- **RDS fails over**: Synchronous standby = no data loss.
- **Prove it**: Untested failover is a hope.
- **Single-AZ: the comparison**: Redundancy at every layer.

## 10 · Reminders When Email Is Down

> ★ "Retry, park, alarm, redrive."

| Command | What it does |
|---|---|
| `maxReceiveCount 5 → DLQ` | park failures |
| `NotifyDLQNotEmpty alarm` | tell someone |
| `aws sqs start-message-move-task` | redrive |

**Memory hooks:**

- **The schedule fires**: Schedules per appointment, no cron scans.
- **The provider fails**: Fail loudly; never swallow errors.
- **Retries**: Queues retry for free.
- **DLQ + alarm**: Nothing disappears silently.
- **Redrive**: Delayed beats lost.

