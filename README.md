# 🏥 ClinicQueue: Clinic Booking on AWS Containers

**ClinicQueue** lets patients book a doctor online and sends SMS and email reminders so fewer people miss appointments. It runs on **ECS Fargate in a 3-tier VPC across two Availability Zones** with **RDS PostgreSQL Multi-AZ**, and is designed to be **Well-Architected and production-ready**: no double bookings, no internet egress from containers, blue/green deploys with automatic rollback, and tested AZ failover.

This repo has two parts:

1. **An interactive simulator** (live now). Push a booking, an attack, a bad release or an AZ outage through the full design. Switch any control off and see how many patients are affected.
2. **The real build** (after my AWS Cloud Practitioner exam on Dec 15, 2026). Terraform, GitHub Actions with OIDC, an AWS FIS game day, a demo video, then teardown.

> Created by **Raul** ([@rmctech-ai](https://github.com/rmctech-ai)) · Freelance AI Automation Specialist on the path to Cloud Security.
> 🏠 Part of **[Raul's Cloud Learning Hub](https://rmctech-ai.github.io/)** · ▶ Live simulator: **https://rmctech-ai.github.io/ClinicQueue/**
> The Explorer format is inspired by [Protocol Explorer](https://protocol-explorer-alpha.vercel.app/) by Dilum Sanjaya. The architecture, simulator engine and all scenarios are my own work.

![ClinicQueue simulator](docs/screenshots/simulator.png)

---

## 📘 HOW IT WORKS

| | |
|---|---|
| **The simulator** | Open the **▶ SIMULATOR** tab. Pick what happens (a booking, two patients racing for one slot, a reminder, an IDOR attempt, a scalper bot, a compromised npm package, the Monday rush, a buggy release, an AZ outage) and the entry point. Switch any of the **12 controls** on or off and add failures (a container dies mid-request, email/SMS provider down). Press **RUN**: every hop shows the AWS service, the control that fired, and the patients affected, downtime and data exposed. |
| **The scenarios** | 10 lessons: the happy booking, double booking, the outbox pattern, IDOR, bots and the side door, egress control, auto scaling, blue/green rollback, AZ failure, and reminder retries. Each has an animated diagram, 5 steps, a quiz, real CLI/SQL commands and a **challenge**. |
| **Course tip** | For each scenario, say out loud which **Well-Architected pillar** the control belongs to (Security, Reliability, Performance, Cost, Operational Excellence). |
| **Then build it for real** | Every simulator control maps to a Terraform resource in the table below. |

Everything runs in your browser. Nothing touches a real AWS account.

---

## 🏗️ Architecture

```
Patient ─▶ CloudFront + WAF ─▶ ALB (public subnets, 2 AZs; SG = CloudFront prefix list + secret header)
                                  │
                                  ▼
                 ECS Fargate api tasks (private app subnets, 2 AZs, no NAT)
                    │   └─ VPC endpoints: ECR, Logs, Secrets Manager, SQS, KMS, STS + S3 gateway
                    ▼
        RDS Proxy ─▶ RDS PostgreSQL Multi-AZ (private data subnets)
                    │  appointment + outbox row in one transaction
                    ▼
        outbox relay ─▶ SQS (DLQ) ─▶ worker ─▶ EventBridge Scheduler (T-24 h, T-2 h)
                                                   ─▶ SQS reminders (DLQ) ─▶ notifier λ ─▶ SES email + SNS SMS
Delivery: GitHub Actions (OIDC) ─▶ ECR (scan, push by digest) ─▶ CodeDeploy blue/green (canary 10%, alarm rollback)
```

| Layer | Services | What it protects against |
|---|---|---|
| Edge | CloudFront, AWS WAF (managed rules, Bot Control, rate rule on /book), ACM | Bots, floods, bad inputs |
| Origin | ALB with CloudFront prefix-list SG + `X-Origin-Verify` listener rule (secret rotated) | Bypassing the edge |
| Identity | Cognito (patients, staff with MFA), JWT verified in the task, ownership check on every query | IDOR / BOLA, account misuse |
| Compute | ECS Fargate across 2 AZs, target-tracking auto scaling, read-only root FS, non-root user | Load spikes, AZ failure, container tampering |
| Network | 3-tier VPC (public / app / data), no NAT gateway, 6 interface endpoints + S3 gateway, DNS Firewall | Data exfiltration, surprise NAT bills |
| Data | RDS PostgreSQL Multi-AZ, RDS Proxy, `UNIQUE(doctor_id, slot_start)` + `FOR UPDATE`, KMS, PITR | Double booking, data loss, connection storms |
| Messaging | Transactional outbox, SQS with DLQs, EventBridge Scheduler, SES + SNS | Lost reminders, dual-write bugs |
| Delivery | GitHub Actions with OIDC, ECR scanning, CodeDeploy blue/green with alarm rollback | Bad releases, leaked credentials |
| Operations | CloudWatch dashboards/alarms, Container Insights, X-Ray, GuardDuty, AWS FIS game day, runbooks | Silent failures, untested failover |
| Compliance | Data Privacy Act (RA 10173): encryption, access logging, breach runbook (72-hour NPC notice) | Legal exposure on patient data |

**Region:** ap-southeast-1 (Singapore) · **Estimated cost:** about $25–30 a month running, or **about $20** for a short build with a 2-day demo window, then `terraform destroy`.

## 🧪 Simulator controls → real resources

| Simulator control | Real AWS resource |
|---|---|
| AWS WAF on CloudFront | `aws_wafv2_web_acl` (CLOUDFRONT): Core rule set, Bot Control, rate rule on `/api/bookings` |
| ALB origin lock | SG ingress from `com.amazonaws.global.cloudfront.origin-facing` + listener rule on `X-Origin-Verify` |
| Ownership check | Every query scoped `AND patient_id = :sub`; authorization tests per endpoint |
| ECS service auto scaling | `aws_appautoscaling_policy` target tracking CPU 60%, min 2 / max 10 |
| Row lock, UNIQUE | `SELECT … FOR UPDATE` in the booking transaction; migration adding `appointments_doctor_slot_key` |
| Transactional outbox | `outbox` table + relay process publishing to SQS |
| No NAT, VPC endpoints only | `aws_vpc_endpoint` × 6 interface + S3 gateway; app route tables with no `0.0.0.0/0` |
| CodeDeploy blue/green | `aws_codedeploy_deployment_group` (ECS, `ECSCanary10Percent5Minutes`, alarm-based auto rollback) |
| Tasks over 2 AZs, RDS Multi-AZ | ECS service subnets in 1a + 1b; `aws_db_instance` with `multi_az = true` |
| SQS retries + DLQ | `redrive_policy` with `maxReceiveCount = 5`, DLQ alarm, redrive runbook |

## 🗺️ Build plan

| Milestone | Deliverable |
|---|---|
| M0 | Account hardening, budgets, Terraform state, GitHub OIDC role |
| M1 | VPC (3 tiers × 2 AZs), endpoints, security groups |
| M2 | RDS Multi-AZ + RDS Proxy, schema with constraints, migrations |
| M3 | ECS Fargate service behind ALB, CloudFront + WAF, Cognito |
| M4 | Outbox relay, SQS, EventBridge Scheduler, SES/SNS notifier |
| M5 | CodeDeploy blue/green pipeline, dashboards, alarms |
| M6 | k6 load + concurrency tests, AWS FIS game day, RCA write-up, demo video, teardown |

> 📄 The full design document (requirements, Well-Architected review, threat model, cost breakdown) lives in my Claude doc. To keep a copy here, export it as Markdown and save it as `docs/DESIGN.md`.

## 🛠️ Run locally

```bash
git clone https://github.com/rmctech-ai/ClinicQueue.git && cd ClinicQueue
python3 -m http.server 8000            # open http://localhost:8000
node tools/validate.js js/lessons      # lesson data checks
node tools/check-sim.js                # every challenge: starter fails, solution passes
node tools/build-cheatsheet.js         # regenerates CHEATSHEET.md
```

Files: `js/sim.js` is the ClinicQueue engine, `js/lab.js` is the shared simulator UI, and `js/lessons/` holds the scenarios.

## License

MIT © 2026 Raul (rmctech-ai)
