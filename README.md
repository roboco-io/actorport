# ActorPort

**Stateful serverless actors with verifiable history.**

ActorPort is a Roboco research project exploring how to run virtual actors on AWS managed services. Its primary goal is auditability. For any state change, an operator should be able to identify who requested it, reproduce the result, and provide evidence that an independent verifier can check.

**Status** — Research and design. No runtime or SDK has been released.

## Design goals

- Trace each command from its authenticated caller through every attempt to the outcome and any committed state changes.
- Restore a past version and replay commands without repeating external effects.
- Protect retained history against modification and let independent verifiers detect altered or missing records.
- Support working sets larger than 128 MB and recover on a fresh worker.

See the [Histrio paper and source review](research/histrio/README.md) for reproducible checks and [proposed acceptance tests](research/histrio/README.md#acceptance-tests-for-actorport).

## Development

See the [engineering guide](AGENTS.md) for pstack workflows. To reproduce the Histrio findings with Git, Go and network access, run `sh research/histrio/verify.sh`. A successful comparison confirms the recorded upstream behavior.

## Documentation

Write all official ActorPort documentation in English. We plan to add multilingual support later.

Check the [commit safety model](spec/README.md) with `python3 spec/check.py`. The model covers the proposed design only.

## Planned counter baseline

Compare two ways to update a persistent counter per actor.

- **Direct invocation** — Lambda reads the current state and uses a conditional DynamoDB transaction to commit the next version and record the command ID.
- **Queued invocation** — SQS FIFO groups commands by actor ID. Lambda processes each group in order and uses the same transaction to handle redelivery.

Send 1,000 distinct increment commands to one actor, then replay a subset with the same command IDs. Force a worker failure after a commit but before acknowledgement. After processing completes, the counter must equal 1,000. Check the command log separately for ordering, since a correct count can hide reordered commands.

Repeat with evenly distributed actor IDs. Measure time from submission to committed state (p50, p95, p99), throughput, retries and cost per committed command. Record the workload, AWS region and configuration with each result.

## Prior work

- [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/) — reference programming model.
- [Histrio](https://arxiv.org/abs/2410.21793) — serverless actor research and [implementation](https://github.com/deib-polimi/histrio).
- [MQLess](https://github.com/mqless/mqless) — actor framework for AWS Lambda.
