# Operating ActorPort

This development branch adds opt-in diagnostics, a local HTML Inspector, a CDK dashboard and a SQLite recovery drill. The published 0.1.0 package does not have these features. Build from source with Node.js 24. Use synthetic inputs until production controls are verified.

## Follow one command locally

From the repository root, run the following in a POSIX shell. Each CLI invocation starts a fresh process.

```sh
npm ci
npm run build
cli="$PWD/dist/cli.js"
node "$cli" init diagnostic-demo
cd diagnostic-demo
ACTORPORT_TELEMETRY=stderr node "$cli" call counter one '{"add":3}'
ACTORPORT_TELEMETRY=stderr node "$cli" call counter one '{"add":3}'
node "$cli" call counter two '{"add":4}'
node "$cli" attempts counter
node "$cli" inspect counter > .actorport/report.html
```

Open the report locally. Expect two versions, three attempts and a final value of 7. A duplicate returns the original entry. Its diagnostic event has a fresh attempt ID and the same command hash. The CLI keeps JSON results on stdout. With telemetry enabled, diagnostics go to stderr alongside any runtime warnings.

Treat the report as sensitive. Hidden values are still present in the HTML. The Inspector reads one actor from the local database. It does not execute the reducer, contact AWS or prove the freshness of the latest version. Verify a signed export against a separately retained checkpoint before trusting it. See the [recovery runbook](runbook.md) for a repeatable lost-acknowledgement drill.

## Instrument a TypeScript application

The optional last argument of `invoke` accepts an observer. Set up an OpenTelemetry provider and its exporter in your application before creating a trace observer.

```ts
import { invoke } from "@roboco/actorport";
import { traceObserver } from "@roboco/actorport/observability";

const observe = traceObserver();
await invoke(db, counter, "counter", "one", { add: 3 }, "demo", observe);
```

The observer creates one completion span named `actorport.command` with the measured start time. Read, reducer and commit timings are cumulative attributes across internal retries. They exclude other work such as backoff. An application can pass a configured tracer directly. Use a bounded batch processor, configure sampling and flush it during shutdown. Without a provider the OpenTelemetry API alone sends no traces.

Use the observer to collect an attempt UUID, a SHA-256 correlation key derived from actor and command IDs, duration, retry count, outcome and optional version. These identifiers are pseudonymous and can be guessed for predictable inputs. Restrict log access. The built-in diagnostic events omit raw actor and command IDs, caller, state, payload and exception text. Application logs, CLI results and uncaught runtime errors need their own handling.

Observer exceptions and rejected promises do not roll back commands. A slow synchronous observer can still delay a reply. Stream observers drop events during backpressure. A hard process exit can prevent the completion event. Input validation and authorization can also fail before measurement starts. Reconcile intake rows, outcomes and receipts when investigating missing events.

## Enable AWS monitoring in CDK

```ts
const runtime = new ActorPort(stack, "Actors", {
  entry: "actor.ts",
  identity,
  observability: true,
  alarmTopic: alerts,
  tags: { Project: "ActorPort", Environment: "test", Owner: "operations" },
});
```

Supply a [trusted identity configuration](identity.md). The optional alerts object is an SNS topic. Attach a confirmed subscription and test delivery in your account. Without a topic the alarms have no notification action. The disposable CLI deployment does not enable monitoring. CDK exposes the dashboard and alarms on `runtime.monitoring`. Enabling these resources incurs CloudWatch charges.

The worker emits [embedded metrics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html) in the ActorPort namespace with FunctionName as the sole dimension. The dashboard combines attempt outcomes, internal retries, p50/p95/p99 runtime duration, phase p95, native Lambda activity and duration, DynamoDB consumption and peak process memory. Peak memory is the high-water mark of the process across warm invocations. Lambda duration and capacity units are usage indicators. Reconcile them with billing data before estimating cost per commit.

| Signal | Interpretation |
| --- | --- |
| Commands, Commits, Duplicates | One completion event per observed invocation of the command path. Duplicate deliveries do not add a commit. |
| Conflicts, Rejected, Retries | Command ID reuse with a different input, reducer rejection, and internal conditional write retries respectively. |
| Failures | Infrastructure or integrity errors and exhausted contention retries. Rejections and input conflicts are counted separately. |
| UnresolvedAttempts | An observed attempt with confirmed intake and no confirmed terminal write. This counter cannot detect a process that died before emission. |
| IntegrityFailures | A stored transition or receipt integrity check failed during command execution. Offline signature failures and all historical records require separate verification. |

Worker errors, throttles and command failures alarm on at least one event in two of three one-minute periods. Integrity failures and unresolved attempts alarm on the first affected minute. Missing data is non-breaching. Test monitoring silence separately. These defaults are starting points for pilot testing.

## Remaining operational work

The following controls are targets for the pilot. The [Seoul rehearsal](../ops/README.md) observed an integrity alarm delivered through SNS to a test queue and verified a restored table. A [single-day archive trial](../ops/archive/README.md) verified KMS signing and S3 compliance retention on one synthetic checkpoint. Cross-account custody, continuous backlog monitoring and production recovery objectives remain unverified.

## First investigation

A client times out after a successful commit and retries. An operator should be able to look up one command and see two attempts, one committed version, the returned receipt and whether independent storage has confirmed the audit record. If the client never acknowledged a response, report delivery as unknown.

Use the same event vocabulary in the SDK, Inspector and cloud dashboards. Record the deployment revision, operation, attempt, outcome, elapsed time and trace context. Correlate a command across retries while giving each attempt a separate span. Restrict searches by tenant. Keep identifiers in protected, access-controlled diagnostics. Never put actor IDs, command IDs, caller names or tenant IDs in metric dimensions. Exclude tokens, prompts, command bodies and state values from telemetry.

## What to measure

| Operator question | Signal | Decision or drill |
|---|---|---|
| Are commands finishing? | Distinct accepted commands with a terminal result within the target interval, divided by distinct accepted commands whose interval has elapsed | Count a retry once at command level. Show rejected requests, duplicates and failures separately. Report no traffic as unknown. |
| Where is time spent? | End-to-end p50, p95 and p99, with separate queue, state read, reducer and transaction spans | Inject contention on one actor and identify the slow stage. Compare warm and cold workers separately. |
| Is history independently verifiable? | Age of oldest unarchived commit, outstanding version count, signer heartbeat, rejected signatures and chain gaps | Stop the signer while commands succeed. Alert on the growing backlog. An idle actor alone should not trigger an alert. |
| Can work get stranded? | Age and count of unresolved attempts, undelivered messages and overdue timers | Interrupt a sender after commit. Verify recipient recovery, duplicate suppression and timer delivery. |
| Are resources under pressure? | Peak memory relative to allocation, throttles, transaction conflicts and cost per distinct commit | Test a hot actor and a distributed workload. Check that unrelated actors can still progress under backpressure. |

## Implementation sequence

1. **Start with the runtime.** Exercise the structured events and OpenTelemetry spans with a bounded exporter. Validate the synthesized dashboard against real traffic. Keep business state correct when the telemetry destination is offline. Verify this with a failing exporter.
2. **Connect Inspector.** Link a trace to a version diff, replay and independently verified checkpoint. Label sampled traces and missing evidence. Allow read-only access by default. Test cross-tenant denial and ensure historical replay cannot send live effects.
3. **Make alerts actionable.** Agree on latency, availability and archive-lag targets with pilot operators after measuring baseline workloads. Define an owner, notification destination, escalation and recovery check for each alarm. Page immediately on confirmed integrity violations. Use a separate warning for telemetry gaps.
4. **Exercise recovery.** Add project, environment, owner and cost allocation tags. Test a canary deployment and rollback, restore a backup into an isolated table and compare receipts and signed checkpoints before cutover. Record observed recovery time, lost versions, detection delay and corrective actions.

## Incident checklist

- **Timeout after commit.** Check the receipt and transition before retrying. Preserve the original command ID, caller and input. Confirm a single state change.
- **Audit lag.** Check signer health and storage permissions. Resume from the last trusted checkpoint and verify continuity. Preserve the unverified interval in the incident record.
- **Integrity mismatch.** Quarantine the affected export. Preserve original evidence and verify against an independently held checkpoint. Never re-sign suspect history to clear an alarm.
- **Overload.** Identify the saturated resource, bound retries and apply admission control. Verify backlog drain and recovery of unrelated actors.

Sampled telemetry can aid diagnosis. It cannot establish completeness of an audit history. The pilot must explicitly decide whether writes may continue while independent retention is unavailable and how long an unverified interval may persist.
