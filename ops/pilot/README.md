# Isolated support queue pilot

This pilot sends a synthetic damaged-order classification from the locally cached FLAN-T5-small model to a private AWS FIFO queue. A Lambda consumer records an immutable-by-convention receipt in a separate table using a conditional write. The client exits after the queue acknowledges submission. A new session reads the saved model output and the consumer receipt before settling the pending step. It checks one receipt and verifies the four-transition history with a fresh local key. The trial does not measure classifier accuracy or prove independent key custody.

Use a clean development checkout, the [local transformer prerequisites](../../docs/pilot.md), an explicit AWS profile and the Seoul region. Verify the selected account and budget before starting. The workload incurs AWS charges. No production queue is involved.

```sh
set -e
npm ci
npm run build
mkdir -p .actorport/pilot
export AP_PILOT=ActorPortPilot$(openssl rand -hex 6)
printf '%s\n' "$AP_PILOT" >.actorport/pilot/name
npx --no-install cdk deploy --app 'node ops/pilot/stack.cjs' --outputs-file .actorport/pilot/outputs.json
uv run --offline --no-project --with transformers --with torch --with sentencepiece node ops/pilot/run.cjs
```

Use the same AP_PILOT value for cleanup even after failure. Confirm the name and stack ARN in the outputs file and run `npx --no-install cdk destroy --app 'node ops/pilot/stack.cjs'`. This deletes the synthetic history, receipts, queue, function and logs. Never point the program at an existing service.
