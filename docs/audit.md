# Automatic checkpoint archive

This development feature signs one checkpoint per new committed version. It runs asynchronously outside the worker role. The operator chooses the retention period explicitly. This feature is not in the npm 0.1.0 preview.

## Provision the signer

Enable DynamoDB Streams with new images on the actor table. The construct accepts a table with a stream ARN. For imported tables, verify that records include new images.

```ts
import { ActorPort } from "@roboco/actorport/cdk";
import { AuditArchive } from "@roboco/actorport/audit-cdk";

const runtime = new ActorPort(stack, "Runtime", {
  entry: "actor.ts",
  identity,
  auditStream: true,
});
const archive = new AuditArchive(stack, "Evidence", {
  table: runtime.table,
  retentionDays: 30,
});
```

The separate Lambda reads committed version inserts from the stream. It checks the actor ID, version key and transition digest before calling KMS. The signer uses a retained RSA-2048 signing key and signs a SHA-256 digest with RSASSA-PKCS1-v1_5. The signed bytes are UTF-8 `ActorPort/checkpoint/v1`, one newline, then canonical JSON containing actor, version and hash. Attempt records and rejected commands remain outside the signed chain.

Each checkpoint object stores the signed head and signature. It includes the actor identifier, but excludes raw state, inputs and caller labels. Store only pseudonymous actor IDs. The path is `checkpoints/<digest(actor)>/<16-digit-version>.json`. S3 writes are conditional on key absence. After a lost reply the signer accepts a matching existing object only if it has a version ID and active compliance retention. A different signature, conflicting head or missing lock fails the batch. Do not rotate keys in place without first planning how to handle retries signed by the earlier key.

**Compliance retention is irreversible for each protected version until expiry.** The stack retains the key and bucket. Storage and KMS costs can continue after stack deletion. Protect the signer and bucket administrators separately. Object Lock protects an individual version, while a new version or delete marker can hide it. Preserve the exact object version ID and public key outside the runtime's control.

## Verify an export offline

An independent operator retrieves the exact archive version and pins a trusted copy of the latest head and the signing public key. Export the KMS public key in SPKI PEM format. The verifier needs no AWS credentials or network connection.

```ts
import { verifyArchivedHistory } from "@roboco/actorport/audit";

const head = verifyArchivedHistory(entries, archivedProof, publicKeyPem, expectedHead);
```

The expected head contains exactly `actor`, `version` and `hash`. Obtain it independently of the history being checked. The verifier inspects the complete chain and rejects altered content, a truncated export or a stale proof. A valid old export with its matching old proof cannot establish freshness on its own. The preview CLI's Ed25519 proof format is separate.

## Operational boundaries

A command acknowledgement can precede the archive write. The five-minute IteratorAge alarm is a warning threshold. Attach notifications and independently monitor signer errors, stream health and pending versions. Silence does not prove successful archival. The stream only contains its retained records. Backfill and reconcile earlier versions from independently verified exports before migration. Do not grant untrusted principals direct signer invocation, table writes or KMS signing access. This same-account construct does not guarantee cross-account custody or honest inputs from a compromised writer.

Run `npm run build && node --test test/audit.test.cjs`. Tests use a real SQLite history, locally generated RSA signatures, injected AWS clients and CDK synthesis. Live stream delivery, AWS permissions, retention enforcement and backup recovery require separate deployment tests.

See [KMS Sign](https://docs.aws.amazon.com/kms/latest/APIReference/API_Sign.html) and [S3 Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html).

For a vault in a separate AWS account, bounded retries, failed-batch recovery and alarms, see [independent custody](custody.md).
