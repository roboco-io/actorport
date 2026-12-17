# Single-day archive rehearsal

This operator-only CDK stack creates a disposable ActorPort table with new-image streams, a worker, the AuditArchive signer, an RSA signing key and a versioned S3 bucket with one day of compliance retention. Use only synthetic inputs. This stack is separate from the endurance trial.

**A locked version cannot be removed before its retention deadline.** The exact deadline comes from S3. Expiration does not delete the object. Keep the local deployment record until teardown. KMS deletion remains pending for seven days after stack deletion. Review resource costs, account, permissions and retention before deployment. No live AWS access is needed for local validation.

## Local test

```sh
npm ci
npm run build
node --test test/archive-drill.test.cjs
```

The test synthesizes the CDK template and runs a fake AWS CLI transport with a real local RSA signature. It exercises an empty deployment, wrong stack ID, extra versions, active retention, forged evidence and exact-version cleanup.

## Authorized cloud run

Use an isolated checkout, AWS CLI v2, a bootstrapped Seoul environment and a named profile. Run the steps separately. Stop if the identity or deployment is unexpected. The workload invokes the counter twice with one ID. The first write creates one checkpoint. The retry must return that same transition.

```sh
export AWS_PROFILE=roboco AWS_REGION=ap-northeast-2
aws sts get-caller-identity
export ACTORPORT_ARCHIVE_TRIAL="ActorPortArchive$(openssl rand -hex 6)"
id="$ACTORPORT_ARCHIVE_TRIAL"
umask 077
mkdir -p ".actorport/$id"
npx --no-install cdk deploy --app 'node ops/archive/stack.cjs' "$id" --require-approval never --outputs-file ".actorport/$id/outputs.json"
node ops/archive/drill.cjs prove "$id" --confirm "$id"
node ops/archive/drill.cjs status "$id"
```

The script verifies the deployed stack ARN, trial tag and output identities before invocation. It obtains the public key with GetPublicKey and retrieves the exact checkpoint version. The original worker response provides the expected head independently of the archived proof. It checks version ID, active compliance retention, chain, SHA-256 digest and signature. Local files in .actorport/$id include entries.json, proof.json, expected.json, public.pem and evidence.json. Keep the original outputs and evidence outside source control. This is a single-account test. Independent custody and malicious administrator resistance require separate validation.

If the signer is delayed, inspect the stack and rerun prove on the same trial. Never start a fresh stack to repair a delayed result. No test attempts to bypass retention or delete a protected version.

## Cleanup

Set id to the recorded trial name in the same checkout. Ensure no further writes are in flight. A stack with no objects can be removed immediately. For a written stack wait until the UTC retainUntil time printed by status has passed. Cleanup refuses unexpected versions, keys, delete markers, active locks and identity mismatches. If retention metadata is unavailable after expiry, the tool requires matching local verified evidence. Preserve the files for manual review if checks fail.

```sh
node ops/archive/drill.cjs status "$id"
node ops/archive/drill.cjs cleanup "$id" --confirm "$id"
```

The script removes only the pinned synthetic object version, confirms the bucket is empty and requests deletion by stack ARN. CloudFormation deletes the bucket, signer, worker, table and trial log groups and schedules key deletion. Keep the public key for future verification. Shared CDK bootstrap resources remain. The teardown overrides apply only to this test stack. Never use them with production evidence.

## Optional expiry job

After successful proof, use the same trial name, region, profile and checkout. The following creates a separate, one-shot cleanup stack. Review its resource scope before deploying it. Do not combine the expiry job with manual cleanup.

```sh
npx --no-install cdk deploy --app 'node ops/archive/schedule-cleanup.cjs' "${id}Expiry" --outputs-file ".actorport/$id/cleaner.json"
```

The job is scheduled five minutes after the observed retention expiry. It validates the trial stack, tag, bucket, exact object version and current retention. It refuses extra versions and delete markers. It requests deletion of the single object version, then the trial stack and its own cleanup stack. Deletion requests are asynchronous. Check both stack statuses and the KMS deletion schedule after the job runs. A blocked cleanup, changed retention or deployment failure requires operator review.
