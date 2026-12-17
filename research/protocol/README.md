# Research for a language-neutral ActorPort protocol

December 18, 2026 · Research note · [Development baseline 3264960](https://github.com/roboco-io/actorport/tree/32649609eae6a0dfd23d83694f8139946aab4749)

**Recommendation.** Define the transaction and replay semantics once. Keep storage, receipts, identity, delivery and signing in the host. Let an application written in another language supply a deterministic state transition. Prove the split first with the existing Node.js host and a Python reducer. Treat a standalone Python host as a separate compatibility milestone.

This note records an Exa search of primary specifications and two local experiments. It proposes decisions for review. No protocol version, endpoint or new runtime has shipped. The development branch includes features beyond the npm preview. All implementation observations refer to the baseline above.

## What needs to interoperate?

| Contract | Producer and consumer | First question to settle |
| --- | --- | --- |
| Client invocation | Application to host | Which actor, command and caller constitute the same business request after a timeout? |
| Reducer execution | Host to language implementation and back | What data can a reducer see, what can it propose, and who can commit the result? |
| Evidence and replay | Host to an independent verifier or replay engine | What exact bytes are hashed, which artifacts are required, and which claims can a verifier make without the reducer? |

A Python client can submit requests without executing a Python actor. A Python verifier can check evidence without a host. A Python reducer can run under a Node.js coordinator without implementing a second database protocol. Document these capabilities separately.

## Findings from primary sources

| Source | Relevant mechanism | Decision for ActorPort to consider |
| --- | --- | --- |
| [Apache Flink StateFun request/reply schema](https://github.com/apache/flink-statefun/blob/accd75ea0109845c4b4c0ddd74021147af1439d4/statefun-sdk-protos/src/main/protobuf/sdk/request-reply.proto) · [Python handler](https://github.com/apache/flink-statefun/blob/56ef7e5bec2c20e11c518d406a0b4c2290c50c64/statefun-python-sdk/statefun/request_reply.py) | A typed address identifies a function instance. The runtime supplies state and invocations. The reply carries mutations, messages and delayed work. Presence is explicit. | Closest reducer interface. Start with one command per transition. Return proposed state and an ordered message plan. Distinguish absent values, nulls and empty data. |
| [Restate invocation protocol](https://github.com/restatedev/sdk-shared-core/blob/c033ab02160be40b4277adea6b9a2da9d991c1cd/docs/service-invocation-protocol.md) | A versioned message stream separates replay of recorded work from new execution. Completion, suspension and errors terminate streams explicitly. | Negotiate versions before running code. Treat interrupted work as uncertain until reconciled. Defer streaming and suspension until there is a concrete consumer. |
| [Microsoft Durable Task worker protocol](https://github.com/microsoft/durabletask-protobuf/blob/882583c1177706e148c3b146d4b2ba1c1d242e4c/protos/orchestrator_service.proto) | Workers acquire work and return typed results, including entity batches and orchestration actions. | Use an assignment ID and a base revision to reject late replies. A client retry and a worker retry are different events. |
| [Dapr Actors API](https://docs.dapr.io/reference/api/actors_api/) · [reentrancy](https://docs.dapr.io/developing-applications/building-blocks/actors/actor-reentrancy/) | The invocation path names a type, ID and method. State transactions and reentrancy have separate rules. | Separate public addressing from physical partition keys. Define reentrancy explicitly. Use asynchronous outgoing messages for the first profile. |
| [Orleans identity](https://learn.microsoft.com/en-us/dotnet/orleans/grains/grain-identity) · [delivery guarantees](https://learn.microsoft.com/en-us/dotnet/orleans/implementation/messaging-delivery-guarantees) | Type and key determine identity. A retry policy changes duplicate delivery risk. | Scope receipts to a stable logical target. Specify the effect of duplicate delivery separately from execution count. |
| [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/) | Interleaving depends on asynchronous operations and runtime coordination. | State the serialization point precisely. ActorPort can evaluate more than one candidate transition concurrently. Its conditional commit determines the winning order. |
| [Temporal workflow definitions](https://docs.temporal.io/workflow-definition) · [data converters](https://docs.temporal.io/default-custom-data-converters) | Replay depends on deterministic workflow decisions. External effects and payload conversion have dedicated mechanisms. | Compare the emitted message plan as well as state. Record nondeterminism, codec versions and artifact identities. |
| [WIT](https://component-model.bytecodealliance.org/design/wit.html) · [A2A protocol bindings](https://a2a-protocol.org/latest/topics/custom-protocol-bindings/) | WIT describes component interfaces. A2A separates semantic behavior from transport bindings for agent communication. | Consider WIT for a future in-process WASM adapter and A2A at an application edge. Neither defines ActorPort's receipt, commit or signed-history rules. |

### Delivery, transport and data choices

- [AWS retry guidance](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/) separates repeated intent from reuse of an identifier with different parameters. [CloudEvents 1.0.2](https://github.com/cloudevents/spec/blob/v1.0.2/cloudevents/spec.md) uses source and event ID together for event identity. A bridge should preserve both fields and map them to a stable destination command ID. A new trace ID must never defeat deduplication.
- [Connect](https://connectrpc.com/docs/protocol/) and [gRPC retry semantics](https://github.com/grpc/proposal/blob/master/A6-client-retries.md) provide precedents for versioned messages, deadlines and attempt limits. A network timeout alone cannot establish whether a state transition committed. Use an explicit outcome and a receipt lookup. Defer the network binding while the first adapter can use a local framed byte stream.
- [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) provides a useful HTTP projection of typed errors. Keep a stable machine-readable reason, outcome certainty and retry guidance in the core. [W3C Trace Context](https://www.w3.org/TR/trace-context/) belongs to diagnostics. Keep credentials and execution metadata outside the business fingerprint.
- [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/) can describe data shape. Follow the [JSON Schema test suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite) pattern of portable cases and language-specific drivers. A schema validator running after parsing cannot recover duplicate member names or lost number precision.
- [Protobuf's serialization guidance](https://protobuf.dev/programming-guides/serialization-not-canonical/) explains why deterministic serialization alone is insufficient for portable hashes. A future Protobuf transport could carry canonical payload bytes. Preserve field numbers following the [evolution rules](https://protobuf.dev/programming-guides/proto3/). Do not hash arbitrary serialized messages.
- [I-JSON](https://www.rfc-editor.org/rfc/rfc7493.html) and [JCS](https://www.rfc-editor.org/rfc/rfc8785.html) provide a foundation for the JSON profile. JCS orders names by UTF-16 code units, preserves array order and string content, and defines number rendering. The safe-integer restriction proposed below is an additional ActorPort choice.

## Local evidence

We sent [17 raw JSON inputs](cases.json) through Node's JSON parser, ActorPort's canonicalizer, the SQLite-backed reducer and the Ed25519 checkpoint path. Python independently parsed and canonicalized each original input, then verified the actual JSON history and signature exported by Node. The issuer and verifier ran on one machine with a fresh test key. This measures interoperability, not independent custody.

| Observation | Consequence |
| --- | --- |
| Both paths accepted 12 inputs and produced equal canonical bytes for all 12. Python verified 11 of those 12 exports. | Comparing serializers alone misses an export and reparse failure. |
| Node parsed 9007199254740992 and 9007199254740993 as the same number. Python rejected both integer literals during canonicalization. | With the same actor, caller and command ID, the second request was classified as a duplicate. Quoted decimal strings produced a conflict. The information was lost before hashing. |
| Both sides accepted the initial token `1e20`. The Node export contained the integer spelling `100000000000000000000`. Python rejected that integer during verification. The `1e21` control stayed in exponent notation and verified. | Define acceptance by mathematical constraints, independent of input spelling. Test the full signed round trip. |
| Node accepted a duplicate member written with an escaped name. Python rejected the original input but verified the Node export after one member had already disappeared. | Check member uniqueness on decoded names while reading the original bytes. A valid signature cannot attest to discarded input. |
| Node accepted an escaped lone surrogate and Python rejected it. Both rejected overflow at canonicalization. Underflow `1e-400` and zero were classified as duplicates by Node. | Reject malformed Unicode and unacceptable numeric ranges before conversion. |
| Reordered object members produced a duplicate. Null versus absent, and composed versus decomposed accented text, each produced conflicts. | Preserve these distinctions. Do not silently normalize Unicode in the host. |

See [observed results](observed.tsv) and [eight retry pairs](retries.json). Of the 16 inputs Node accepted, Python verified 12 exports including the collapsed duplicate-name case. These findings do not establish full JCS compliance. The probe exercises the development SDK with the same parser used by the CLI. It does not measure a Python actor runtime.

### Reproduce

From a checkout of the research branch with Node.js 24 and uv, run the following. The recorded run used Node 24.14.0, Python 3.12.10, rfc8785 0.1.4 and cryptography 51.0.1.

```sh
npm ci
npm run build
uv venv --python 3.12 .actorport/interop
uv pip install --python .actorport/interop/bin/python ./python
.actorport/interop/bin/python research/protocol/probe.py > .actorport/probe.tsv
node research/protocol/retries.cjs > .actorport/retries.json
diff -u research/protocol/observed.tsv .actorport/probe.tsv
diff -u research/protocol/retries.json .actorport/retries.json
```

The probes emit observed behavior for a pinned implementation. Some observations are defects. Future conformance tests should require the corrected behavior rather than preserve these defects.

## Proposed scope for the first RFC

1. **Identity and retries.** Model tenant, actor type and actor ID as distinct fields. Assign identity from trusted context. Use the logical actor and caller-provided command ID as the receipt key. Bind caller identity, operation, command schema and input to its fingerprint. Exclude attempt ID, credential, deadline and trace. A retry with the same fingerprint returns the original committed result. Reuse with changed intent conflicts. Keep an explicit receipt lifetime and define late retries. The baseline stores only committed receipts. A rejected attempt does not reserve that ID.
2. **Reducer negotiation.** Exchange supported protocol versions, required capabilities, schema IDs, reducer version and artifact digest. Refuse incompatible combinations before execution. Authenticate the worker independently of its capability claims. Pin the accepted combination for the whole attempt.
3. **Execution and commit.** Send a unique execution ID, base version and hash, state, command and recorded deterministic inputs. A worker returns the matching ID and either a rejection or proposed state with an ordered message and timer plan. The host validates the reply and commits the transition, receipt, successful attempt and pending work atomically. Reject stale worker replies. On contention reread the receipt and state before recomputing. Only a durable commit authorizes a success response.
4. **Portable data.** Start with UTF-8, exact scalar strings, objects with unique decoded names, ordered arrays, booleans, null and integers from −9007199254740991 through 9007199254740991. Require plain integer tokens in this first profile. Encode arbitrary-precision integers and decimals as schema-defined strings. Reserve a separate reviewed numeric profile for floating-point applications. Use UTC timestamps with defined precision and a distinct deadline representation. Require limits on bytes, nesting and collection sizes.
5. **Evidence.** Version the canonicalization, fingerprint, history and signature profiles independently. Define the exact signed bytes, key identity and trusted-head source. Preserve legacy verification for existing [Ed25519](../../src/index.ts) and [KMS RSA](../../src/audit.ts) records. Never rewrite old digests. History verification establishes integrity relative to a trusted checkpoint. Replay additionally needs matching reducer code and recorded inputs. A signed head alone cannot establish freshness.
6. **Binding and recovery.** Start with one request and one response per evaluation. Specify bounded framing, correlation, deadline, cancellation and failure semantics. An interrupted worker cannot assume it owns a commit. The host reconciles the receipt before retrying. For external effects use a recorded claim, a provider receipt and explicit settlement, as in [AgentSession](../../src/agents.ts). No automatic repetition of an uncertain tool call.

### Decisions to resolve before freezing the wire format

| Decision | Suggested test |
| --- | --- |
| Can a transport preserve original bytes? | Send duplicate keys, unsafe integers and lone surrogates through the actual transport. If an intermediary parses JSON first, carry opaque bytes through that boundary or declare a weaker profile. |
| How do we migrate existing actor keys and profiles? | Resume an old command after an upgrade and compare its original receipt and proof. Reject ambiguous mappings. Include the [tenant-qualified identity](../../src/identity.ts) and [delivery ID namespace](../../src/delivery.ts). |
| What changes are compatible? | Send an unknown required feature, a new optional transport field and a semantic field unknown to an old host. Never silently discard data that changes execution or evidence. |
| What must match across runtimes? | Replay fixed TypeScript and Python reducers with identical metadata and compare state, ordered effects and preimages byte for byte. Do not compare independent random attempt IDs or wall clocks. |
| How do we prove a second host interoperates? | Swap the host under a fixed reducer, kill a worker after proposing a transition, redeliver after commit, and check one receipt, one effect and a verifiable chain. |

The next deliverable should be a versioned RFC with positive and negative raw-byte fixtures, a language-independent runner contract and a compatibility matrix. Keep wire IDs, framing details and new signature domains provisional until these tests work in two implementations.
