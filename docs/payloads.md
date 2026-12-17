# Large actor snapshots with S3

This development SDK helper stores a compact reference in the actor transition. It requires a Node.js S3 client, a dedicated versioned bucket and a trusted application that authorizes each actor ID. Configure bucket access, encryption and retention separately. The deployment construct does not create this bucket.

```ts
import { S3Client } from "@aws-sdk/client-s3";
import { invoke, history, replay, type Actor } from "@roboco/actorport";
import { LocalStore } from "@roboco/actorport/local";
import { S3Payloads, type PayloadRef } from "@roboco/actorport/payloads";

const snapshots = new S3Payloads(new S3Client({}), {
  bucket: process.env.SNAPSHOT_BUCKET!,
  maxBytes: 8 * 1024 * 1024,
});
const db = new LocalStore("frames.sqlite");
const frame: Actor<PayloadRef | null, PayloadRef> = {
  version: "frames-1",
  initial: null,
  reduce: (_, ref) => ref,
};
const actor = "tenant:red/frame";
try {
  const ref = await snapshots.put(actor, Buffer.alloc(512 * 1024, 7));
  await invoke(db, frame, actor, "replace-1", ref, "operator");
  const restored = replay(frame, await history(db, actor));
  if (restored) console.log((await snapshots.read(actor, restored)).length);
} finally {
  db.close();
}
```

This example uses a real S3 bucket and can incur AWS charges. The local test uses a substitute S3 transport. Run `npm run build && node --test test/payloads.test.cjs` to check the SDK with SQLite without cloud access.

## Semantics

- Upload precedes the database commit. The key contains the actor digest and SHA-256 digest of the bytes. A conditional upload avoids replacing an existing object. On a precondition failure, the helper checks the current bytes before returning their version. An unversioned response fails closed, but the upload may already exist. Enable versioning before writing.
- Keep the returned reference for retries. Never rewrite the same key or allow delete markers while an actor depends on it. If the latest version changes, a second upload may return a different version and conflict with the original command ID. Preserve the original ref.
- The reducer is pure. Resolve external bytes only in trusted application code outside invocation and replay. Do not accept arbitrary object references from an untrusted caller. The signed history protects reference bytes only through the trusted checkpoint. It cannot guarantee availability of referenced objects.
- Reads require a matching bucket and actor-scoped key, a concrete version, exact byte count and matching local SHA-256 digest. Each read buffers one object in memory. The default maximum is 64 MiB. Set an explicit bound appropriate to the worker. Read and write permissions include GetObjectVersion, GetObject and PutObject. The helper never deletes.
- For an interrupted upload or rejected commit, use `snapshots.orphanCandidates(actor, inventory, references, cutoffMs)` for a dry run. Supply trusted per-actor inventory records of shape `{ ref, uploadedAt }` and a conservative list of references across all live commands, historical versions, queued work, pending writes and retained backups. Times use Unix milliseconds. The result excludes live and recent object versions. It is not proof of safe deletion. A concurrent producer can still commit an existing reference after a scan. Automatic cleanup needs coordination with writers and remains out of scope.
