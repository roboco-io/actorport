# Independent account checkpoint custody

This development option places the KMS signing key and versioned S3 bucket in a second AWS account. The application account runs the DynamoDB stream consumer. Only the publisher role receives cross-account access. Use a dedicated role, key and bucket for one source table. Both stacks need concrete AWS account IDs and the same commercial AWS region. Do not reuse the archive for different tables.

## Bootstrap in three deployments

Bootstrap CDK separately in each account. Use distinct deployment credentials. Never share bootstrap trust or account-wide administrative permissions between the two operators.

1. In the source account, create an ActorPort table with `auditStream: true`. Create the publisher without a destination. Deploy and give the vault operator the resulting RoleArn. Keep writes paused until the full path is verified.
2. In the independent account, provision the vault with that exact existing role ARN. The operator chooses the retention period. **Compliance retention cannot be shortened for a protected object version.** Return Bucket and KeyArn to the source operator. Pin the public key and vault identity independently.
3. Update the same publisher construct with the destination. Preserve its logical ID and role. Replacing the role requires a new trust review and reapplying both vault policies. Avoid passing cross-account CDK tokens between stacks. Supply the concrete outputs through reviewed deployment configuration.

```ts
import { CustodyPublisher, CustodyVault } from "@roboco/actorport/audit-cdk";

// Source stack. Leave destination undefined during bootstrap.
const publisher = new CustodyPublisher(sourceStack, "Publisher", {
  table: runtime.table,
  destination: enabled ? { owner, bucket, keyArn, retentionDays } : undefined,
  alarmTopic: alerts,
});

// Separate vault stack, after deploying the source role.
new CustodyVault(vaultStack, "Evidence", { publisherRoleArn, retentionDays });
```

The bucket owner controls default retention. The publisher has no PutObjectRetention, delete, list, key administration or policy editing grant from these constructs. Conditional puts require If-None-Match. The publisher checks the expected bucket owner, exact bytes, version, compliance mode and retention on readback. Keep the same retention configuration during retries. An existing object will have the retention period that applied when written.

## Independent review

Record the object version ID, bucket, account, public key and expected actor head outside the producer's control. The verifier needs access to the exact S3 version and retention metadata. Supply a separately authenticated latest head. Reading a proof and its expected head from the same producer cannot establish freshness.

```ts
import { verifyPinnedCheckpoint } from "@roboco/actorport/audit";

await verifyPinnedCheckpoint(
  entries, { bucket, owner, versionId }, publicKeyPem, expectedHead, s3,
);
```

This method checks an actively retained version. Use verifyArchivedHistory for a separately preserved offline copy after expiry. Neither method recovers raw actor history. Back up the table separately.

## Acceptance and recovery

Before enabling traffic, submit one synthetic command twice. Confirm a single retained version, verify it with the independent reviewer and confirm that the ordinary worker cannot sign or access the archive. Test wrong key, owner and version, an expired lock and a stale checkpoint. Confirm alarm delivery in a disposable environment.

Both CustodyPublisher and AuditArchive configure up to five retry attempts, a six-hour record age limit, batch bisection and an encrypted SQS failure queue with fourteen-day message retention. Configure the optional alarmTopic to receive notifications when the queue contains a visible message or the iterator lag crosses five minutes. Monitor missing telemetry and failed destination delivery independently. The queue contains failure metadata. Preserve the implicated input before stream expiry. Compare the affected range against independently verified source evidence, repair permissions or processing failures, backfill missing versions and verify continuity before acknowledging the queue message. Do not silently skip gaps.

For teardown, pause writes, drain or reconcile pending and failed records, preserve the verification material and detach the publisher. Revoke its vault grants before deleting its role. The vault retains both key and bucket. Preserve required records and the public key independently. After approved retention ends, explicitly review each version before removing it. Schedule key deletion only after all signing needs end.

## Trust limits

A compromised source administrator may still use the publisher to sign fabricated new heads, disable delivery or omit events. A vault administrator controls future policy, key availability and future retention. Use separate operators, independent arrival monitoring and a trusted head register. This is a checkpoint archive, not an independent computation of business truth.

Local checks cover CDK synthesis and injected transports with real RSA signatures. No two-account deployment was performed. See [KMS cross-account access](https://docs.aws.amazon.com/kms/latest/developerguide/key-policy-modifying-external-accounts.html) and [S3 conditional write policies](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes-enforce.html).
