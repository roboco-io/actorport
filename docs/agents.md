# Recorded agent sessions

This development API runs a sequence of model or tool calls against a trusted ActorPort store. Use a dedicated actor ID for each session and one stable caller. Step numbers start at 1. Keep the provider name, version, inputs and sampling parameters in the effect. Supply only data approved for storage. Provider credentials belong in the callback, outside the recorded input.

```ts
import { LocalStore } from "@roboco/actorport/local";
import { AgentSession, PendingEffectError, playback } from "@roboco/actorport/agents";
import { history } from "@roboco/actorport";

const db = new LocalStore("agent.sqlite");
const session = new AgentSession(db, "bot-42", "operator");
const effect = {
  kind: "model",
  name: "draft-v1",
  input: { message: "Suggest a greeting", temperature: 0 },
} as const;
try {
  const draft = await session.run(1, effect, async (input, claim) => {
    // Replace this example with a provider call using claim as an idempotency key.
    return { text: "Hello" };
  });
  await session.run(2, { kind: "tool", name: "preview", input: draft },
    async (input) => ({ preview: input }));
  console.log(playback(await history(db, "bot-42")));
} catch (error) {
  if (error instanceof PendingEffectError) {
    console.error("Check provider records for", error.claim);
  }
  throw error;
} finally {
  db.close();
}
```

A begin command commits the input and a fresh claim before the callback runs. A competing request cannot take that claim. A finish command records the returned JSON and advances the cursor. Restart by opening the same database and running the same steps with identical inputs. Completed steps return recorded results. Playback validates the chain and reducer transitions without a callback. Use an independently trusted checkpoint to detect a missing tail or a rewritten history.

## Interrupted calls

A crash can occur before dispatch, while waiting or after an external effect. The database alone cannot distinguish these cases. The SDK refuses to repeat a pending call. Pause competing writers, inspect `await session.turns()`, and reconcile the pending claim with the provider. Only after confirming the actual result, call `await session.settle(1, effect, claim, confirmedResult)`. The settlement is recorded as reconciled. Never invent a result or reissue a non-idempotent request automatically. If the provider cannot confirm it, leave the session pending.

This protocol does not guarantee exactly-once external effects. It depends on the provider for idempotency and recovery. Use finite JSON inputs and outputs under the runtime size limit. The SDK reads and replays the full transcript for each lookup. Use short sessions. This is an SDK workflow, independent of the CLI counter reducer and public preview.

## Python client

From the repository root, build the CLI and install the local Python package into a virtual environment. There is no released Python distribution yet.

```sh
npm ci
npm run build
python3 -m venv .actorport/python
.actorport/python/bin/python -m pip install ./python
.actorport/python/bin/python -m unittest discover -s python/tests -v
```

With a matching ActorPort CLI on PATH and a trusted counter project, call the SDK as follows.

```python
from actorport import Client, verify_history

client = Client("my-app", caller="demo")
entry = client.call("counter", "first", {"add": 3})
assert client.replay("counter", 1)["state"] == 3
```

The client executes the CLI in the project directory. It supports call, history, attempts and replay. The optional aws=True flag selects the CLI's AWS path. The caller label is not a credential. The command travels as a process argument, so avoid secrets and large inputs. On timeout inspect the original command and retry only with the same ID and payload.

The verifier uses Python only. Supply the trusted public key and latest checkpoint separately from the history.

```python
from pathlib import Path
from actorport import loads, verify_history

head = verify_history(
    loads(Path("history.json").read_bytes()),
    loads(Path("checkpoint.json").read_bytes()),
    Path("witness.public.pem").read_bytes(),
    actor="counter",
)
```

Verification checks the SHA-256 chain, contiguous versions, unique command and attempt IDs, expected actor and Ed25519 checkpoint. It does not authenticate caller labels or unsigned attempts. Use the shared I-JSON subset with safe integer values and valid Unicode. The Python encoder rejects unsafe integers. The tests exercise CLI-generated evidence, Unicode key ordering, retries, replay, tampering, truncation and an incorrect key.
