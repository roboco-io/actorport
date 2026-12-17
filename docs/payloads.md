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

## Opt-in maintenance for managed uploads

`S3Payloads` remains non-destructive. Only `ManagedS3Payloads` supports collection. It uses the isolated `actorport/managed-v1/` namespace and requires a single authoritative actor store with strongly consistent reads and atomic insert-if-absent semantics. Never point independent stores at the same managed bucket and actor namespace. Do not allow lifecycle expiration, out-of-band writes, direct references from untrusted clients or rollback of fence records. Keep the ordinary writer role separate from the maintenance role. The latter also needs ListBucketVersions and DeleteObjectVersion.

```ts
import { ManagedS3Payloads } from "@roboco/actorport/payloads";

const managed = new ManagedS3Payloads(client, { bucket, store: db });
const plan = await managed.review(actor, retainedRefs);
console.log(plan.candidates.length); // Read only
```

Use managed.put for every producer, including staged writes. The uploader acquires a permanent pin before returning a reference. A crash after the pin can leak storage by design. A crash before the pin leaves a potential orphan. A writer and a collector race on the **same immutable decision key** in the actor partition. A pin defeats collection. A tombstone prevents future use of that version even if a worker restarts. Persist all decision keys alongside the database and keep restores fenced off until reconciled.

Review scans the actor's complete version inventory, digest-checked history, durable pins and supplied references. Include all independently retained references and pending migrations. Quiesce any external producer that cannot participate in the pin protocol. An inventory with missing referenced versions, delete markers or broken pagination fails closed. Only unpinned versions older than 24 hours qualify. Keep the manifest in trusted operator storage. Its digest detects changes but is not an authorization signature.

After explicit review, a privileged maintenance process may call `await managed.collect(actor, plan, retainedRefs)`. This permanently deletes exact object versions. The helper compares the inventory and references again, rejects plans older than ten minutes, verifies each candidate's version, size and SHA-256 digest, and fences each deletion. The operation is not atomic across files. After a timeout or crash, review again before resuming. A tombstone remains after successful deletion. A new upload of the same content gets a different version and a separate pin.

These guarantees require every producer to use the same pin protocol. They do not cover arbitrary external references. The maintenance tests use SQLite and an injected S3 service, without contacting AWS or deleting cloud data.
