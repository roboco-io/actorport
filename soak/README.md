# Single-region endurance trial

The December trial pins the ActorPort core at 96b8b97. It runs a trusted synthetic workload directly through the SDK and DynamoDB adapter in one scheduled Lambda per minute. It does not test the identity gateway, sustained concurrent writes to one hot actor, a production pilot or the final 1.0 artifact.

The schedule has 4,322 minute slots with a fixed end. Each claims a unique marker, spreads 231 or 232 commands over 48 seconds, resubmits every 97th ID, reads back the records and replays that slot. Each slot has a distinct actor. The checks require one million effects, all slots, matching hashes, 72 hours of observed elapsed time and at most 60 seconds between one batch completing and the next starting. No replacement batches hide missed slots. The separate fault probe throws after a successful commit and retries with the same ID.

The CDK stack has a synthetic table with capped on-demand throughput, a 1 GiB worker with a 59-second timeout, one week of log retention and a time-limited schedule with no automatic invocation retries. Do not deploy a second stack for an active trial. Under the configured workspace profile and region run `node soak/status.cjs` from this worktree to inspect progress. Deployment metadata stays in .actorport. After the deadline, the collector saves the control records to .actorport/results.json and deletes the pinned test stack. A STOP file in that worktree's .actorport directory prevents deletion. The schedule ends independently of the collector. Check for retained resources if the host stops or credentials expire.

## Candidate isolation

Use a separate clean checkout of the exact verified commit. Never replace the baseline trial's files or stack. Run the full pstack verification first and keep the resulting report.json and candidate.tgz together. After confirming the remaining test budget, run the following in the candidate checkout with an explicit profile and the Seoul region.

```sh
set -e
npm ci
node soak/prepare.cjs "$evidence/report.json" "$evidence/candidate.tgz"
npm install --prefix .actorport/installed --ignore-scripts --no-audit --no-fund "$evidence/candidate.tgz"
npx --no-install cdk deploy --app 'node soak/stack.cjs' --outputs-file .actorport/outputs.json
name=$(node -p 'require("./.actorport/candidate.json").name')
aws cloudformation describe-stacks --stack-name "$name" --query 'Stacks[0].StackId' --output text >.actorport/stack-id
node soak/status.cjs
```

Prepare assigns a new stack name and a start time four to five minutes ahead. The worker bundles the installed candidate code, with the same one-million-command workload used by the earlier run. The status report records the source commit and archive SHA-256. A missing slot fails the run. Before leaving the host, arrange to run `python3 soak/collect.py` with the same credentials at the end of the test. The collector reads the recorded stack ARN and removes only that stack after checking the trial identity and saving the final evidence. Verify cleanup independently.
