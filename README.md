# ActorPort

ActorPort is a Roboco research project exploring serverless virtual actors built entirely on AWS managed services.

**Status** — Research and design. No runtime or SDK has been released.

An application addresses an actor by ID. The question is whether the runtime can preserve that actor’s state and command order across retries and worker failures without an always-on cluster.

## First experiment

Compare two ways to update a persistent counter per actor.

- **Direct invocation** — Lambda reads the current state and uses a conditional DynamoDB transaction to commit the next version and record the command ID.
- **Queued invocation** — SQS FIFO groups commands by actor ID. Lambda processes each group in order and uses the same transaction to handle redelivery.

Send 1,000 distinct increment commands to one actor, then replay a subset with the same command IDs. Force a worker failure after a commit but before acknowledgement. After processing completes, the counter must equal 1,000. Check the command log separately for ordering, since a correct count can hide reordered commands.

Repeat with evenly distributed actor IDs. Measure time from submission to committed state (p50, p95, p99), throughput, retries and cost per committed command. Record the workload, AWS region and configuration with each result.

## Prior work

- [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/) — reference programming model.
- [Histrio](https://arxiv.org/abs/2410.21793) — serverless actor research and [implementation](https://github.com/deib-polimi/histrio).
- [MQLess](https://github.com/mqless/mqless) — actor framework for AWS Lambda.
