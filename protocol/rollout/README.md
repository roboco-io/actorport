# Rust DynamoDB trial and reversible canary

This operator-run experiment covers a trusted integer counter, synthetic commands
and the published 0.1.0 storage layout. The Rust Lambda uses the AWS SDK directly.
The Node control uses the verified 0.1.0 npm archive. Its store overrides insertion
to put the same writer fence inside the transaction. Reads and the actor implementation
use release code and the trial counter definition. Both sides atomically append a
version, command receipt and winning attempt. A conditional check on the writer and
epoch prevents an old process from committing after a switch.

The trial does not implement the full development host, authentication, outbox,
timers or arbitrary reducers. Do not give either function production access.
The live test uses role-specific tables, synthetic actor names and four private
Lambda functions. The SDKs and the default CDK deployment are unchanged.

## Recorded rehearsal

On 2026-12-18 KST the operator deployed a disposable Seoul stack. All 192
synchronous invocations, including expected errors, completed. The stack reached
DELETE_COMPLETE. The [observations](observations.json) omit resource identifiers.

Each ARM64 function had 1,024 MiB and a 12 second timeout. Each engine executed
one separate cold probe and five warm batches of 16 sequential commands, with
engine order alternating between batches. Padding cycled through 0, 256, 4,096
and 16,384 bytes. The driver checked every committed version, previous hash,
receipt, attempt and resulting state. Timing includes the client round trip.
Throughput is the reciprocal of mean latency at concurrency one. Peak memory
comes from the Lambda report. Percentiles use nearest ranks.

| Warm metric | Node.js 24 | Rust |
| --- | ---: | ---: |
| Verified commits / unexpected errors | 80 / 0 | 80 / 0 |
| p50 / p95 / p99 (ms) | 60.997 / 132.591 / 153.968 | 59.147 / 133.176 / 169.613 |
| Commits per second | 13.92 | 14.80 |
| Peak memory (MiB) | 118 | 25 |
| Billed duration (ms) | 2,786 | 2,391 |
| Batch throughput median (range) | 13.81 (12.93–15.17) | 14.82 (13.75–15.59) |
| Batch p95 median (range, ms) | 134.608 (113.168–153.968) | 133.176 (127.371–169.613) |

Cold initialization took 316.32 ms for Node and 103.55 ms for Rust, one
observation each. At 80 samples p99 equals the maximum. Rust reduced memory
and billed time but did not improve tail latency. This sample does not
establish production throughput or a general speed advantage.

The cost model uses billed GB-seconds, invocation count and item sizes for
one receipt lookup, one head query, one transactional fence read and three
transactional writes per verified warm command. Each engine has an estimated
400 read and 1,280 write request units. Estimated direct cost per verified
commit was 0.995 times the baseline. This excludes logs, storage, network,
validation reads, retries and free tiers. Keep rates and billing records private.

## Controls and rollback

The driver raced a retry against a client deadline, submitted four concurrent
writes to one actor, discarded an acknowledgement after commit and retried a
conflicting command ID. Both read-only replays agreed at version six.
The trial required zero unexpected errors and exact agreement. Rust p95 had
to stay within 1.5 times the measured baseline, with peak memory and billed
duration within 1.2 times the baseline. These thresholds apply to one synthetic
canary only.

The Node writer committed 4. Both readers pinned the same head before
the handoff. A paused fence rejected the old writer. Rust returned the original
receipt on retry, added −2 and stopped at version two. A second fence rejected
a stale Rust write. The driver copied the frozen partition to a checksummed
logical backup, restored it to an empty second table and checked every row.
Node returned the Rust receipt and added 5 on the restored copy. Both readers
agreed on state 7 at version three. The original stayed at state 2. This was
a logical partition restore, not a DynamoDB point-in-time recovery exercise.
No production routing changed. Expansion requires an operator decision.

## Reproduce in a disposable account

Use an approved budget, a fresh stack name, a local AWS profile, Python 3.12+
with boto3, Rust 1.95+, Docker with ARM64 support, Node 24 and the locked npm
dependencies. Run from the repository root. Keep generated assets and evidence
private. A failed check stops advancement. Inspect the stack and remove it even
if the trial fails. Each run requires fresh empty tables.

```bash
set -euo pipefail
export AWS_REGION=ap-northeast-2 AWS_DEFAULT_REGION=ap-northeast-2
: "${AWS_PROFILE:?Select the approved profile}"
export TRIAL_NAME="ActorPortRustTrial$(openssl rand -hex 6)"
mkdir -p ".actorport/$TRIAL_NAME"
export TRIAL_ASSETS="$PWD/.actorport/$TRIAL_NAME/assets"
bash protocol/rollout/build.sh
npx --no-install cdk synth --app 'node protocol/rollout/stack.cjs' --profile "$AWS_PROFILE" -q
trap 'npx --no-install cdk destroy "$TRIAL_NAME" --app cdk.out --profile "$AWS_PROFILE" --force' EXIT
npx --no-install cdk deploy "$TRIAL_NAME" --app cdk.out --profile "$AWS_PROFILE"
python3 protocol/rollout/trial.py
```

Confirm deletion in CloudFormation. Never run this script against an existing
workload. Normal tests and Ralph workers do not deploy infrastructure.
