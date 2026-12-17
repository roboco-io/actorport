# Local AI pilot — recover a ticket after queue dispatch

From a development checkout with Node.js 24, run the following.

```sh
npm ci
npm run build
node examples/pilot/run.cjs
node --test test/pilot.test.cjs
```

The default provider estimates token probabilities from six synthetic examples using multinomial naive Bayes with add-one smoothing. The pilot classifies a separate synthetic complaint about a damaged order. A file represents a review queue with a receipt that binds the ticket and the provider claim. No network service or credentials are needed after installation.

1. A child process records the model input and result in SQLite. It starts a tool step, writes the queue receipt, then exits with status 37 before recording the result.
2. A fresh session reads the same file. The model step returns its saved result. The unresolved tool step raises PendingEffectError. The caller compares the claim and request digest with the queue receipt before recording the confirmed result through settle.
3. The pilot signs the four transitions and moves the closed database aside. A separate Node process checks the exported evidence with the public key. The pilot rejects a truncated copy and replays the full history. The callback log must still contain exactly one model invocation and one dispatch.
4. The pilot prints a summary and removes the temporary directory. Save stdout if you need a record.

## Optional local transformer

Use a trusted Python environment with PyTorch, Transformers, sentencepiece and a previously cached google/flan-t5-small snapshot at revision 0fc9ddf78a1e988dac52e2dac162b0ede4fd74ab. The adapter uses CPU inference, local files and safetensors. It disables remote model code and network fetching. No weights are distributed here.

```sh
ACTORPORT_PYTHON="$(command -v python3)" node examples/pilot/run.cjs --flan
```

The provider factory in examples/pilot/provider.cjs accepts a boolean selecting the transformer. Use provider(true).effect(text) as the model step and its infer function as the callback. The Python subprocess reads JSON on stdin and returns an allowlisted label. Use only synthetic or approved inputs because session history retains the text.

## Observed scope

Both providers classified the complaint as negative and dispatched it to review. The cached transformer run used torch 2.15.0 and transformers 5.27.1. The loader warned about differing tied embedding weights and retained them separately. Each run recorded one model call and one tool call. Offline replay made zero additional calls, and the independent process verified version 4.

This local fault rehearsal does not measure classifier quality, verify an actual queue service or establish independent custody of keys. The verifier runs separately on the same host and uses the same SDK. A live deployment needs a trustworthy provider receipt, separate signing and verification authorities, access controls and its own recovery drill. Never settle a step whose outcome is unknown.
