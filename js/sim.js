/* ClinicQueue simulator engine: follows one booking (or one attack, deploy or outage) through the production design.
   Every control can be switched off to see what breaks. Nothing leaves the browser. */
window.SIM = (function () {
  const EVENTS = {
    book: 'Patient books Dr. Reyes, Tue 9:00',
    race: 'Two patients book the same 9:00 slot at the same instant',
    reminder: 'Reminder for tomorrow\'s 9:00 appointment',
    peek: 'Logged-in patient changes /appointments/1043 to 1044',
    flood: 'Bot holds every free slot (3,000 requests a minute)',
    egress: 'Compromised npm package tries to send patient data out',
    spike: 'Monday 8:00 AM rush: 10× normal traffic',
    deploy: 'Release v2.3 has a bug in /book',
    azfail: 'Availability Zone ap-southeast-1a goes down at 10:15'
  };
  const fields = [
    { id: 'event', label: 'What happens', options: Object.entries(EVENTS) },
    { id: 'path', label: 'Entry point', options: [['cloudfront', 'https://clinicqueue.example (CloudFront)'], ['direct', 'ALB DNS name directly (…elb.amazonaws.com)']] }
  ];
  const controls = [
    { id: 'waf', group: 'EDGE', label: 'AWS WAF on CloudFront', desc: 'Managed rules, bot control, rate limit on /book' },
    { id: 'originLock', group: 'EDGE', label: 'ALB origin lock', desc: 'Security group = CloudFront prefix list + secret header rule' },
    { id: 'authz', group: 'APP', label: 'Ownership check', desc: 'Appointment must belong to the patient in the JWT' },
    { id: 'autoscale', group: 'APP', label: 'ECS service auto scaling', desc: 'Target tracking: CPU 60%, 2 → 10 tasks' },
    { id: 'lock', group: 'DATA', label: 'Row lock (SELECT … FOR UPDATE)', desc: 'Second booker waits, then sees the slot is taken' },
    { id: 'unique', group: 'DATA', label: 'UNIQUE(doctor_id, slot_start)', desc: 'Database refuses a second booking for one slot' },
    { id: 'outbox', group: 'DATA', label: 'Transactional outbox', desc: 'Booking + "send reminders" saved in one transaction' },
    { id: 'noNat', group: 'NETWORK', label: 'No NAT, VPC endpoints only', desc: 'Containers cannot reach the internet' },
    { id: 'bluegreen', group: 'DELIVERY', label: 'CodeDeploy blue/green + alarm rollback', desc: '10% canary, auto-rollback on 5xx alarm' },
    { id: 'twoAZ', group: 'RESILIENCE', label: 'ECS tasks spread over 2 AZs', desc: 'Lose one AZ, keep serving' },
    { id: 'multiAZ', group: 'RESILIENCE', label: 'RDS Multi-AZ', desc: 'Standby in another AZ, automatic failover' },
    { id: 'dlq', group: 'RESILIENCE', label: 'SQS retries + DLQ', desc: 'Failed notifications are retried, then parked' }
  ];
  const env = [
    { id: 'crash', label: 'A container dies right after saving', desc: 'Task killed mid-request (deploy, OOM, Spot)' },
    { id: 'sesDown', label: 'Email/SMS provider failing for 2 hours', desc: 'SES throttling and SMS errors' }
  ];
  const defaults = { event: 'book', path: 'cloudfront', controls: Object.fromEntries(controls.map(c => [c.id, true])), env: {} };
  const ATTACKS = ['peek', 'flood', 'egress'];

  function run(cfg) {
    const c = Object.assign({}, defaults.controls, cfg.controls || {}), e = cfg.env || {};
    const ev = EVENTS[cfg.event] ? cfg.event : 'book';
    const T = [], inc = [], saves = [], notes = [];
    let status = 'STARTED', affected = 0, down = '0 min', phi = 'none';
    const attack = ATTACKS.includes(ev) || cfg.path === 'direct';
    const hop = (svc, act, res, note) => T.push({ svc, act, res, note });
    const done = (verdict, headline) => ({ verdict, headline, status, paid: 0, loss: affected, trace: T, incidents: inc, saves, notes, controls: c,
      metrics: [['FINAL STATUS', status], ['PATIENTS AFFECTED', String(affected)], ['DOWNTIME', down], ['DATA EXPOSED', phi]] });
    const stop = (svc, act, note, save) => { hop(svc, act, 'block', note); saves.push(save); status = 'BLOCKED'; return done('BLOCKED', `${svc} stopped it`); };
    const verdict = (ok, head) => done(inc.length ? 'INCIDENT' : attack ? 'BLOCKED' : 'SAFE', inc.length ? head : ok);

    /* internal events (no request from the internet) */
    if (ev === 'egress') {
      hop('ECS task (api)', 'postinstall script in a compromised npm package runs at start-up', 'warn', 'supply-chain attack');
      hop('ECS task (api)', 'reads DATABASE_URL, dumps 200 patient rows, connects to collector.attacker.example:443', 'warn');
      if (c.noNat) {
        hop('VPC route table', 'private app subnet has no 0.0.0.0/0 route (no NAT gateway, no internet gateway)', 'block', 'only VPC endpoints: ECR, Logs, Secrets Manager, SQS, KMS, STS + S3 gateway');
        hop('Route 53 Resolver DNS Firewall', 'query for attacker.example blocked and logged', 'pass');
        hop('GuardDuty', 'finding: Backdoor/DNS lookup from an ECS task → Security Hub → page security', 'pass');
        saves.push('No NAT + VPC endpoints meant the stolen data had nowhere to go'); status = 'BLOCKED'; return done('BLOCKED', 'exfiltration had no route out');
      }
      hop('NAT gateway', 'forwards the connection to the internet', 'fail');
      inc.push('200 patient records (names, phone numbers, visit reasons) left the VPC. Under the Data Privacy Act (RA 10173) this is a breach that must be reported to the NPC and to patients within 72 hours.');
      affected = 200; phi = '200 records'; status = 'BREACH'; return done('INCIDENT', 'patient data exfiltrated');
    }
    if (ev === 'deploy') {
      hop('GitHub Actions', 'tests pass, image built, scanned by ECR (no critical CVEs), pushed by digest', 'pass');
      if (c.bluegreen) {
        hop('CodeDeploy', 'green task set (v2.3) started; 10% of traffic shifted for 5 minutes', 'pass');
        hop('CloudWatch alarm', 'green 5xx rate 31% > 2% for 1 minute → ALARM', 'flag');
        hop('CodeDeploy', 'automatic rollback: 100% traffic back to blue (v2.2) in under a minute', 'block');
        saves.push('Blue/green with alarm rollback limited the bug to a few requests'); affected = 4; down = '0 min'; status = 'ROLLED_BACK';
        notes.push('About 4 patients saw an error and retried successfully. The team fixes the bug and redeploys.');
        return done('SAFE', 'bad release rolled back automatically');
      }
      hop('ECS rolling update', 'replaces every task with v2.3 in about 4 minutes', 'warn');
      hop('ALB', '31% of /book requests return 500', 'fail');
      hop('On-call', 'a patient calls the clinic 25 minutes later; manual rollback takes 10 more minutes', 'fail');
      inc.push('A buggy release went to 100% of users at once. For 35 minutes almost a third of bookings failed and patients called the front desk instead.');
      affected = 85; down = '35 min (partial)'; status = 'DEGRADED'; return done('INCIDENT', 'bad release hit every patient');
    }
    if (ev === 'azfail') {
      hop('AWS', 'ap-southeast-1a: EC2 networking impaired at 10:15', 'warn');
      let bad = false;
      if (c.twoAZ) hop('ALB + ECS', 'health checks remove 1a tasks; 1b tasks keep serving; ECS starts replacements in 1b', 'pass', '2 → 4 tasks in 1b within 3 minutes');
      else { hop('ECS service', 'all tasks were placed in 1a: no healthy targets', 'fail'); hop('ALB', '503 Service Unavailable for every request', 'fail'); bad = true; inc.push('Every task was in one Availability Zone. The whole app was down until someone changed the subnets and redeployed (about 50 minutes).'); }
      if (c.multiAZ) { hop('RDS Multi-AZ', 'primary in 1a lost; automatic failover to the standby in 1b (synchronous copy, no data lost)', 'flag', 'about 90 seconds of connection errors, retried by the app'); }
      else { hop('RDS (single-AZ)', 'database unreachable', 'fail'); hop('On-call', 'restores the latest snapshot + logs into 1b (about 2 hours)', 'fail'); bad = true; inc.push('A single-AZ database took the clinic offline for about 2 hours, and bookings made in the last 5 minutes before the failure had to be re-entered from phone notes.'); }
      if (!bad) { saves.push('Two AZs for tasks and RDS Multi-AZ turned an AZ outage into a 90-second blip'); affected = 3; down = '~2 min'; status = 'SERVING'; return done('SAFE', 'survived the AZ outage'); }
      affected = c.multiAZ ? 120 : 260; down = c.multiAZ ? '~50 min' : '~2 h'; status = 'OUTAGE'; return done('INCIDENT', 'an AZ failure became an outage');
    }
    if (ev === 'reminder') {
      hop('EventBridge Scheduler', 'one-time schedule fires 24 h before the appointment', 'pass');
      hop('SQS reminders', 'message queued: appointment 1043, channel SMS + email', 'pass');
      return notify('reminder', '24-hour reminder delivered');
    }

    /* requests from the internet */
    if (cfg.path === 'direct') {
      hop('Attacker', 'calls clinicqueue-alb-123.ap-southeast-1.elb.amazonaws.com directly, skipping CloudFront', 'warn', 'WAF is not on this path');
      if (c.originLock) return stop('ALB security group', 'source IP is not in the CloudFront managed prefix list → connection refused', 'and the listener rule requires the secret X-Origin-Verify header', 'The ALB origin lock closed the side door around CloudFront and WAF');
      hop('ALB', 'origin lock off: request accepted from the internet', 'fail');
      inc.push('The ALB is reachable directly, so WAF rate limits, bot control and managed rules are all bypassed.');
    } else {
      hop('CloudFront', 'serves the app (HTTPS, TLS 1.2+), forwards /api/* with the secret origin header', 'pass');
      if (ev === 'flood') {
        if (c.waf) return stop('AWS WAF', 'bot control + rate rule: 3,000 /book requests a minute from one client > 50 per 5 min', 'HTTP 403 for the bot; real patients unaffected', 'WAF stopped a bot from hoarding every free slot');
      }
      if (c.waf) hop('AWS WAF', 'managed rules + bot control: request looks normal', 'pass'); else hop('AWS WAF', 'switched off: no inspection at the edge', 'warn');
    }
    if (ev === 'flood') {
      hop('ECS api', 'creates 3,000 pending holds (10-minute hold each)', 'fail');
      inc.push('A bot held every free slot for the week. Real patients saw "fully booked" and called the clinic; the slots were released only after the holds expired.');
      if (cfg.path === 'cloudfront') inc.push('AWS WAF bot control and a rate rule on /book would have stopped it at the edge.');
      affected = 140; status = 'DEGRADED'; return done('INCIDENT', 'a bot hoarded every slot');
    }
    hop('ALB → ECS api', 'Cognito JWT verified (JWKS cached in the task), patient p-2207', 'pass');

    if (ev === 'peek') {
      hop('ECS api', 'GET /api/appointments/1044 (belongs to patient p-3391)', 'warn', 'IDOR: insecure direct object reference');
      if (c.authz) return stop('Ownership check', 'WHERE id = 1044 AND patient_id = p-2207 → no row → 404', '404, not 403, so the attacker can\'t tell the record exists', 'The ownership check stopped a patient reading someone else\'s appointment');
      hop('RDS', 'returns appointment 1044: name, phone, doctor, visit reason', 'fail');
      inc.push('A patient could read any other patient\'s appointment by changing a number in the URL. Scripted over IDs 1–5,000, that is a reportable breach under the Data Privacy Act.');
      affected = 5000; phi = 'any appointment'; status = 'BREACH'; return done('INCIDENT', 'one patient can read every appointment');
    }
    if (ev === 'spike') {
      if (c.autoscale) {
        hop('CloudWatch', 'CPU 85% on 2 tasks for 2 minutes', 'flag');
        hop('Application Auto Scaling', 'target tracking (CPU 60%) adds tasks: 2 → 8 in about 3 minutes', 'pass');
        hop('ALB', 'p95 latency back under 400 ms; 0.1% errors during scale-out', 'pass');
        hop('RDS Proxy', 'pools connections from 8 tasks; database CPU 45%', 'pass');
        saves.push('Auto scaling absorbed the Monday rush'); status = 'SERVING'; affected = 0; return done('SAFE', 'Monday rush handled');
      }
      hop('ECS api', '2 fixed tasks at 100% CPU', 'fail'); hop('ALB', 'p95 latency 8 s, 18% 504 Gateway Timeout', 'fail');
      inc.push('Two fixed tasks could not handle 10× traffic. For about 40 minutes, roughly 1 in 5 booking attempts timed out.');
      affected = 140; down = '40 min (partial)'; status = 'DEGRADED'; return done('INCIDENT', 'Monday rush overwhelmed the app');
    }
    if (ev === 'race') {
      hop('ECS api (task A)', 'patient Ana: BEGIN; book Dr. Reyes Tue 9:00', 'pass');
      hop('ECS api (task B)', 'patient Ben, 3 ms later: BEGIN; book the same slot', 'warn');
      if (c.lock) {
        hop('RDS PostgreSQL', 'SELECT … FROM slots WHERE id = 881 FOR UPDATE: Ben waits for Ana\'s row lock', 'pass');
        hop('RDS PostgreSQL', 'Ana commits; Ben\'s transaction re-reads the slot: taken', 'block');
        hop('ECS api', 'Ben gets 409 "slot just taken" with the next free times (9:30, 10:00)', 'pass');
        saves.push('The row lock made the second booking wait and fail cleanly');
      } else if (c.unique) {
        hop('RDS PostgreSQL', 'both read the slot as free; Ana inserts first', 'pass');
        hop('RDS PostgreSQL', 'Ben\'s INSERT violates unique constraint appointments_doctor_slot_key', 'block', 'ERROR 23505');
        hop('ECS api', 'catches 23505 → 409 "slot just taken"', 'pass');
        saves.push('The UNIQUE constraint was the last line of defense against a double booking');
        notes.push('Without the row lock, Ben only finds out at commit time. Both layers together are best: the lock for a clean experience, the constraint as a guarantee.');
      } else {
        hop('RDS PostgreSQL', 'both read the slot as free; both INSERTs succeed', 'fail');
        inc.push('Ana and Ben both got a confirmation for Dr. Reyes at 9:00. One of them is turned away at the clinic.');
        affected = 2; status = 'DOUBLE_BOOKED'; return done('INCIDENT', 'two patients booked one slot');
      }
      status = 'CONFIRMED'; affected = 0;
      return notify('book', 'one booking, one clean refusal');
    }
    /* book */
    hop('RDS PostgreSQL', 'INSERT appointment 1043 (slot locked, constraint checked)', 'pass');
    if (e.crash) {
      if (c.outbox) {
        hop('RDS PostgreSQL', 'same transaction: INSERT outbox row "AppointmentBooked"; COMMIT', 'pass');
        hop('ECS task', 'killed right after the commit (deploy / OOM)', 'warn');
        hop('Outbox relay', 'next poll finds the unsent outbox row and publishes it to SQS', 'pass');
        saves.push('The transactional outbox kept the booking and its reminders together, even though the container died');
      } else {
        hop('RDS PostgreSQL', 'COMMIT', 'pass');
        hop('ECS task', 'killed before it could publish "AppointmentBooked" to SQS', 'fail');
        inc.push('The booking is saved but no confirmation or reminders were ever scheduled. The patient forgets and becomes a no-show; the doctor has an empty slot.');
        affected = 1; status = 'CONFIRMED (silent)'; return verdict('', 'booking saved, reminders lost');
      }
    } else hop('RDS PostgreSQL', c.outbox ? 'same transaction: INSERT outbox row; COMMIT; relay publishes to SQS' : 'COMMIT; app publishes to SQS separately', 'pass');
    hop('EventBridge Scheduler', 'creates reminders at T-24 h and T-2 h', 'pass');
    status = 'CONFIRMED';
    if (cfg.path === 'direct') { status = 'CONFIRMED (via side door)'; affected = 0; }
    return notify('book', 'booked, confirmed, reminders scheduled');

    function notify(kind, okHead) {
      if (e.sesDown) {
        if (c.dlq) {
          hop('Notifier λ', 'SES Throttling / SMS 503: message returns to SQS (visibility timeout), retried with backoff', 'flag');
          hop('SQS DLQ', 'after 5 attempts the message is parked; alarm NotifyDLQNotEmpty pages ops', 'flag');
          hop('Ops redrive', 'provider recovers; DLQ redriven to the queue; message delivered 2 h late', 'pass');
          saves.push('Retries + DLQ delayed the message instead of losing it');
          if (kind === 'reminder') notes.push('Because the T-2 h reminder also exists, the patient still got a reminder before the visit.');
        } else {
          hop('Notifier λ', 'SES Throttling: error swallowed, message deleted', 'fail');
          inc.push(kind === 'reminder' ? 'The reminder was never sent. No-shows like this cost the clinic a consultation fee each time.' : 'The confirmation never reached the patient, who calls the clinic to ask whether the booking worked.');
          affected = Math.max(affected, 1); if (status === 'STARTED') status = 'NOT_SENT'; return verdict(okHead, 'notification silently lost');
        }
      } else hop('Notifier λ', kind === 'reminder' ? 'SMS via SNS + email via SES: "Reminder: Dr. Reyes tomorrow 9:00"' : 'confirmation email via SES + SMS via SNS', 'pass');
      if (status === 'STARTED') status = 'SENT';
      return verdict(okHead, 'side door left open');
    }
  }
  return { title: 'CLINICQUEUE SIMULATOR', intro: 'Pick what happens (a booking, an attack, a release, an outage), switch controls on or off, then RUN. Every hop shows which AWS service handled it, which control fired, and how many patients were affected when a control was off.', fields, controls, env, defaults, run, EVENTS };
})();
