# Cognito identity and cutover rehearsal

On December 17, 2026, we deployed two disposable, IAM-invoked ActorPort workers and separate DynamoDB tables in Seoul. A dedicated Amazon Cognito Essentials user pool issued five-minute RS256 access tokens. Its V2 pre-token function assigned the app client audience, synthetic tenant and exact actor grants. Public signup was disabled. The stack used the development runtime at 03487a2.

## Observed evidence

- The red writer submitted one increment and retried it. The worker derived the caller digest from signed claims and ignored a conflicting tenant and caller in the body. The red reader saw one version. The blue writer saw neither red history nor attempts.
- The source denied five requests, covering a reader write, a reader attempt query, another actor, a missing token and an altered signature. The destination also denied the reader write.
- The operator signed the source history locally, checked attempt links and receipts, verified the empty destination, then copied the actor’s four record families in one conditional transaction. The destination matched the signed head and accepted a duplicate retry. The blue history remained empty.
- Routing the same request back to the original worker preserved version 1 and state 7. The destination received no new business writes. The trial does not establish rollback after divergent writes, public signup safety, automated failover, a live issuer key rotation or independent signing custody.

CloudFormation reported DELETE_COMPLETE for the stack and all 17 resources. No trial log group remained. The disposable workers used the normal authenticated handler. They did not enable table retention or point-in-time recovery. The operator could access both tables. No uncontrolled clients were running. This fixture excludes messages, timers, payloads and histories exceeding 100 items. Never use the fixture copier to migrate a live store. See [identity migration guidance](identity.md).

## Repeat safely

Use a fresh, isolated checkout and a named test profile with a bootstrapped Seoul environment. Run the local tests first. The live trial incurs AWS charges. It creates only synthetic users and keeps passwords and access tokens in process memory. Never enable SDK debug logging during the trial. The experiment uses Lambda invocation rather than an HTTP endpoint.

```sh
set -e
umask 077
npm ci
npm run build
node --test test/identity-rehearsal.test.cjs
mkdir -p .actorport/identity
npm install --prefix .actorport/identity --ignore-scripts @aws-sdk/client-cognito-identity-provider@3.1192.0
export AWS_REGION=ap-northeast-2
aws sts get-caller-identity
node -e 'require("node:fs").writeFileSync(".actorport/identity/name","ActorPortIdentity"+require("node:crypto").randomBytes(6).toString("hex"),{flag:"wx"})'
export ACTORPORT_IDENTITY_TRIAL=$(cat .actorport/identity/name)
npx --no-install cdk deploy --app 'node ops/identity/stack.cjs' "$ACTORPORT_IDENTITY_TRIAL" --outputs-file .actorport/identity/outputs.json
node ops/identity/prove.cjs
```

Do not rerun against existing users. After success or failure inspect the trial name, account, stack ARN and trial tag before removing the test stack. Verify deletion including both tables, the user pool and all Lambda log groups. Shared CDK bootstrap infrastructure remains.

```sh
export ACTORPORT_IDENTITY_TRIAL=$(cat .actorport/identity/name)
aws cloudformation describe-stacks --stack-name "$ACTORPORT_IDENTITY_TRIAL"
npx --no-install cdk destroy --app 'node ops/identity/stack.cjs' "$ACTORPORT_IDENTITY_TRIAL"
```
