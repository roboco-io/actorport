# ActorPort development harness

Ralph Loop coordinates local engineering work in this repository. It is a maintainer tool. ActorPort applications run independently of Ralph Loop, Codex and pstack.

## Before pushing

Follow the [contributor setup](../CONTRIBUTING.md#set-up-local-verification)
to install the Git hook. Ralph commits locally and may run fewer checks for
documentation changes. After review, a normal push runs the [full suite](verification.md#checks-before-push)
on each distinct outgoing tip, including the installed CLI and Lambda emulator
journeys. A previous Ralph report does not skip this step.

## Local iteration controller

Start on a clean, dedicated work/v1-* branch. Use a separate checkout for unrelated work. The controller uses the same English prompt in scripts/ralph-prompt.md each time. A local worker makes one incremental change. The controller runs the [pstack verification gate](verification.md) before committing allowed paths locally. Review commits before pushing. External verification and publication run separately. The controller stops on an unavailable worker, unexpected Git changes, a request for external evidence, three consecutive passes without a verified change, or its pass limit.

Run `python3 scripts/ralph.py --passes 1 codex exec --sandbox workspace-write --ephemeral` for one iteration. Inspect .actorport/ralph/controller.log and .actorport/ralph/progress.md. Place a STOP file in that directory to prevent a new iteration. No credentials or private logs belong in commits.

## Accepted improvements to Ralph Loop

Allocate a pass budget per milestone and cap consecutive passes in the same area. Reserve a separate review pass for independent evidence. Track any unresolved release blocker when moving on. At each milestone, compare capabilities with current upstream releases using the same workload and guarantees. Generate a draft PR automatically after independent verification, with evidence, remaining risks and rollback instructions. Keep publishing privileges outside the worker. These are targets for the controller, not current automation.
