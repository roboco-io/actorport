# ActorPort engineering guide

Read [README.md](README.md) and the [acceptance tests](research/histrio/README.md#acceptance-tests-for-actorport) first. Write all official documentation in English. Identify proposals, measured results and shipped behavior separately. ActorPort is a Developer Preview.

[Ralph Loop](scripts/README.md) and pstack are development tools only. Keep them out of the runtime, public SDK and product feature list.

## Working with pstack

Use the relevant installed pstack skill proactively when its entry conditions hold. Read its instructions before use. Keep the same evidence requirements when a skill is unavailable and report any missing checks. The commands below also work without pstack.

| Task | Skill | Evidence for ActorPort |
|---|---|---|
| Design a runtime boundary | `pstack:architect` | Sketch actor identity, command and attempt IDs, ownership, transaction limits and recovery before implementation. |
| Explain an existing decision | `pstack:why` | Link the decision to pinned source, measurements or an explicit requirement. |
| Check a TLA+ model or Lean proof | `pstack:statechart` | Record model bounds or assumptions and retain a counterexample or proof result. |
| Fix a bug with a cheap local reproducer or work under explicit TDD instructions | `pstack:tdd` | Show the failing behavior, the fix and a passing regression check. |
| Change persistence, routing or replay | `pstack:blast-radius` | Exercise affected readers, retries, ownership handoffs and replay against earlier records. |
| Report performance | `pstack:benchmark-checklist` | Fix the hypothesis and workload first. Alternate comparable runs, verify completed work, report variation, errors and bottlenecks. |
| Run a long investigation | `pstack:show-me-your-work` | Keep a decision trail with evidence and outcomes. Exclude credentials and private data. |

## Verification

Follow the [contributor setup](CONTRIBUTING.md#set-up-local-verification) before pushing. Keep the pre-push hook enabled and Docker running. The hook verifies the outgoing commits independently of Ralph. If a check fails, inspect the [push evidence](scripts/verification.md#checks-before-push), resolve the failure and retry.

Run `npm run verify:pstack` for the [full local gate](scripts/verification.md). The Ralph controller runs it before a code commit. If the required pstack or TLC tools are missing, preserve the diff and report the missing dependency. Inspect the generated reports and resolve any stale or missing model coverage. A passing model does not prove deployed behavior.

Use the project skill `verify-actor-commit` for commit protocol changes. Run `python3 spec/check.py` and review the [model bounds and charts](spec/README.md).

Run `sh research/histrio/verify.sh` for the Histrio study. It checks a pinned upstream revision against the recorded evidence. A match only reproduces the upstream observations. It provides no coverage of a future ActorPort implementation.

For future runtime changes, exercise the affected guarantees:

- Trace a command through retries and link each committed transition to one success record.
- Stop a worker after commit and before acknowledgement. Recover on a fresh worker without further input.
- Replay with captured inputs and check state hashes and zero external effects.
- Check edits, gaps, reordering and tail deletion against an independently obtained checkpoint.
- Measure working memory separately from persisted state and report concurrent actors per worker.

Use the project skill `verify-actorport` for SDK and CLI releases. Maintain the formal checks separately from runtime acceptance tests.

Keep competitor research separate from deployed performance tests. Use AWS CDK for infrastructure and document the deployment scope, workload and teardown when running cloud experiments.

## Rust migration branch

Follow the [migration plan](docs/rust-migration.md) and [local worker queue](scripts/rust-loop.md). Preserve the TypeScript host as a reference and keep the original signed fixture unchanged. Report profile limits explicitly. The prototype is unpublished.
