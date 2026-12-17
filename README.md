# ActorPort

**Stateful serverless actors with verifiable history.**

ActorPort is a TypeScript SDK and CLI for running pure state transitions locally or on AWS. It records the command, caller label and resulting state together. You can replay an earlier version or verify an exported history offline.

**v0.1.0 Developer Preview** · Node.js 24 · Apache-2.0

Use disposable data. The preview trusts caller labels and reducer code. It does not provide immutable retention or production-grade audit controls. Read the [trust and recovery boundaries](docs/design.md) before deploying.

## Try it locally

Install [@roboco/actorport](https://www.npmjs.com/package/@roboco/actorport) from npm. No AWS account is required.

```sh
npm install -g @roboco/actorport@0.1.0
actorport init my-app
cd my-app
actorport dev
actorport call counter request-1 '{"add":3}'
actorport call counter request-1 '{"add":3}'
actorport call counter request-2 '{"add":4,"scratchMiB":256}'
actorport attempts counter
actorport replay counter 1
actorport replay counter
```

The second call returns the original result. The three attempts produce two committed versions. Replay returns 3 at version 1 and 7 at version 2. The last command allocates a temporary 256 MiB buffer during execution and replay. Omit `scratchMiB` on smaller machines.

`actorport dev` runs a one-shot smoke check against the separate demo actor. The CLI runs in the current project directory. SQLite persists state under `.actorport/`. Node may print an experimental SQLite warning. Use `actorport --help` for command syntax.

## Verify history outside the runtime

```sh
actorport history counter > history.json
actorport keygen ../witness
actorport sign history.json ../witness.private.pem > checkpoint.json
actorport verify history.json checkpoint.json ../witness.public.pem
```

Expect version 2 and a SHA-256 digest. A failed verification exits nonzero. Keep the private key outside your project. An independent reviewer needs only the CLI, export, trusted public key and latest trusted checkpoint. Keep all real exports out of source control.

## Write an actor

Edit the generated `actor.ts`. Run `npm install` inside the generated app to install the SDK locally for type checking. Choose a new actor ID for a new state schema.

```ts
import type { Actor } from '@roboco/actorport'

const counter: Actor<number, { add: number }> = {
  version: 'counter-1',
  initial: 0,
  reduce: (state, command) => state + command.add,
}
export default counter
```

For direct local SDK use, import `invoke` from `@roboco/actorport` and `LocalStore` from `@roboco/actorport/local`.

```ts
const db = new LocalStore('example.sqlite')
try {
  const entry = await invoke(db, counter, 'counter', 'request-1', { add: 3 }, 'demo')
  console.log(entry.state)
} finally {
  db.close()
}
```

For shared deployments under development, see the [retained stack identity contract](docs/identity.md). The npm preview still uses the original API.

## Deploy a disposable AWS stack

Use an AWS profile with permission to deploy into a CDK-bootstrapped account and region. Confirm the active account first. Deployment incurs AWS charges. The CLI provisions a private Lambda function, execution role, log group and DynamoDB table. Local history stays local.

```sh
export AWS_REGION=ap-northeast-2
aws sts get-caller-identity
actorport deploy 2048
actorport --aws call counter request-1 '{"add":3}'
actorport --aws history counter
actorport --aws replay counter
actorport destroy
```

The first deployment fixes the memory size in MiB for this stack. Keep `.actorport/stack.json` and the output file for subsequent commands. The last command prints a confirmation command containing the generated stack name and exits without deleting data. Export anything you need, then run the printed command with the original AWS profile and region. **Confirmed teardown deletes the remote history and logs.** CDK bootstrap assets remain in the account.

For an existing CDK app, import `ActorPort` from `@roboco/actorport/cdk` and instantiate `new ActorPort(stack, 'Actors', { entry: 'actor.ts', memoryMiB: 2048 })`. The construct retains the table and logs by default. Grant clients access with `runtime.worker.grantInvoke(principal)`. The Lambda accepts JSON such as `{"op":"call","actor":"counter","id":"request-1","command":{"add":3},"caller":"demo"}`.

## Community

[Ask a question](https://github.com/roboco-io/actorport/discussions) · [Open an issue](https://github.com/roboco-io/actorport/issues/new/choose) · [View milestones](https://github.com/roboco-io/actorport/milestones)

Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). [Report security concerns privately](SECURITY.md).

## Rust migration research

The [transition plan](docs/rust-migration.md) starts with the [portable evidence profile](protocol/README.md) and an experimental independent verifier. The existing TypeScript host remains the reference. The npm package does not require Rust.

The [DynamoDB trial](protocol/rollout/README.md) compares the Rust counter
with the released Node.js path and records the synthetic canary and rollback.
The [protocol examples](protocol/README.md) exercise local reducer bindings.
After [development setup](CONTRIBUTING.md#set-up-local-verification), run
`node protocol/demo.cjs all` to compare all six counter engines offline.

## Release validation

See the [six-pillar review](docs/well-architected.md), [Cognito cutover](docs/identity-rehearsal.md), [independent custody](docs/custody.md), [history export limits](docs/history-limits.md) and [AWS queue pilot](ops/pilot/README.md). The [evidence ledger](docs/v1-evidence.md) distinguishes observed results from pending trials.

## Development branch features

The following modules are available from this branch. Build and pack this checkout with Node.js 24 to test them. The npm preview above does not include them.

| Area | Start here |
| --- | --- |
| Independent evidence | [KMS signing, S3 retention and offline verification](docs/audit.md) · [Archive trial](ops/archive/README.md) |
| Runtime | [Delivery, timers and automatic polling](docs/delivery.md) · [Versioned payloads](docs/payloads.md) |
| Developer experience | [Read-only Inspector and version comparison](docs/inspector.md) |
| Agents | [Session recovery, tool playback and Python client](docs/agents.md) · [Local AI pilot](docs/pilot.md) |
| Operations | [Cloud recovery drill and cost estimation](ops/README.md) |

## Development branch operations

See the [observability guide](docs/operations.md) for the local Inspector, structured command diagnostics, OpenTelemetry spans and optional CDK monitoring. The [incident runbook](docs/runbook.md) includes a SQLite restore drill. These changes are under development and are not in the 0.1.0 package.

## Development

Follow the [contributor setup and troubleshooting guide](CONTRIBUTING.md#set-up-local-verification). Run `npm run hooks:install` once per clone and after hook updates. The [pre-push checks](scripts/verification.md) run the full local suite against each outgoing commit tip. Start Docker before pushing.

Run `npm ci` and `npm test` from the checkout. Use `npm pack` to build an installable archive. The [engineering guide](AGENTS.md) covers pstack workflows. See the [Histrio review](research/histrio/README.md) and [commit safety model](spec/README.md) for research and proposed acceptance tests. The model includes recipient work that this release does not implement.

Write official documentation in English. Multilingual documentation is planned for a later release.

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
