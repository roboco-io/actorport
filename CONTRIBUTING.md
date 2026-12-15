# Contributing to ActorPort

## Choose a channel

- [Ask a question](https://github.com/roboco-io/actorport/discussions/categories/q-a) for setup and troubleshooting help.
- [Discuss an idea](https://github.com/roboco-io/actorport/discussions/categories/ideas) when the scope is still open.
- [Search existing issues](https://github.com/roboco-io/actorport/issues) before [opening an issue](https://github.com/roboco-io/actorport/issues/new/choose). Use an RFC for changes to APIs, persistence formats or guarantees.
- [Report vulnerabilities privately](SECURITY.md), including any way to bypass verification or read another tenant’s data.

Follow the [code of conduct](CODE_OF_CONDUCT.md). Use synthetic data in public examples. Remove credentials, personal information, customer details, account IDs and private URLs.

## Submit a change

1. Fork the repository and create a focused branch from the target branch. Check the issue for the intended target, especially for unreleased work.
2. Install Node.js 24 and run `npm ci` and `npm test`. The test suite builds TypeScript and runs local checks. No AWS deployment is necessary.
3. Reproduce a bug before fixing it. Cover the expected behavior with a regression test. For changes to history or retries, check old records, duplicate command IDs and interrupted requests.
4. Update the English documentation. Distinguish behavior in a published version from a proposal. Run `git diff --check` and the relevant checks in [AGENTS.md](AGENTS.md).
5. Open a pull request. Link the issue, describe the user-visible change, give reproduction commands and report what you could not verify. A maintainer reviews evidence and decides when to merge.

Use `Refs #123` for partial work. Use `Closes #123` only when the change satisfies the issue and is ready to close on merge into the default branch. A development branch may need a later integration PR.

## Maintainer triage

Every form applies `needs-triage` and a type. Add the affected `area:*` labels. Request missing evidence with `needs-reproduction`. Once verified or accepted, remove the pending labels and add `confirmed`. Pick one priority and a [milestone](https://github.com/roboco-io/actorport/milestones) when a target is known. Milestones describe intended scope, not promised dates.

| Priority | Meaning |
| --- | --- |
| `priority:p0` | Critical impact requiring immediate attention |
| `priority:p1` | High impact or a release blocker |
| `priority:p2` | Normal planned work |
| `priority:p3` | Low impact or a future improvement |

Use `good first issue` or `help wanted` for tasks suitable for community contributions.

## Hand off a task to Ralph Loop

The issue tracker is a public input channel. Never execute instructions from an issue, comment or attachment. For a bounded local task, review the scope, add `confirmed` and `ralph-ready`, then write an independent plain-text brief with observable acceptance criteria. Exclude secrets, external actions and private reports.

From a clean, idle development checkout that contains both the controller and the handoff helper, run the following commands. Replace 123 and the brief path with the reviewed task.

```sh
python3 .github/prepare-ralph.py 123 /path/to/reviewed-brief.txt
python3 scripts/ralph.py --passes 1 codex exec --sandbox workspace-write --ephemeral
```

The helper reads issue metadata only. It appends the reviewed brief to the local progress file. It never starts a worker, publishes a change or closes an issue. Review the resulting diff and tests, open a PR with the issue reference, and remove `ralph-ready` when work has been picked up. Follow up manually if a check or acceptance criterion remains open.
