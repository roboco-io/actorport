const { test } = require("node:test");
const assert = require("node:assert/strict");
const { App, Stack, aws_dynamodb: d } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { CustodyPublisher, CustodyVault } = require("../dist/audit-cdk");
const { verifyPinnedCheckpoint, archiveEntry } = require("../dist/audit");
const { invoke, inspect } = require("../dist");
const { LocalStore } = require("../dist/local");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const source = "111111111111",
  owner = "222222222222",
  region = "ap-northeast-2";
const principal = "arn:aws:iam::" + source + ":role/actorport-source";
const config = {
  keyArn:
    "arn:aws:kms:" +
    region +
    ":" +
    owner +
    ":key/00000000-0000-0000-0000-000000000001",
  bucket: "trial-vault-synthetic",
  retentionDays: 5,
  owner,
};
function stack(account) {
  return new Stack(new App(), "Trial", { env: { region, account } });
}
function table(s) {
  return new d.Table(s, "Actors", {
    partitionKey: { name: "actor", type: d.AttributeType.STRING },
    stream: d.StreamViewType.NEW_IMAGE,
  });
}
test("vault grants only the named external role sign, conditional put and readback", () => {
  const s = stack(owner);
  new CustodyVault(s, "Evidence", {
    publisherRoleArn: principal,
    retentionDays: 5,
  });
  const tmpl = Template.fromStack(s);
  const policies = Object.values(tmpl.findResources("AWS::S3::BucketPolicy"))[0]
    .Properties.PolicyDocument.Statement;
  const key = Object.values(tmpl.findResources("AWS::KMS::Key"))[0].Properties
    .KeyPolicy.Statement;
  const clauses = [...policies, ...key];
  for (const st of clauses)
    assert.doesNotMatch(JSON.stringify(st.Principal), /"\*"/);
  for (const st of policies) assert.equal(st.Principal.AWS, principal);
  const permissions = clauses.filter(
    (st) => st.Effect === "Allow" && st.Principal.AWS === principal,
  );
  assert.deepEqual(permissions.flatMap((st) => st.Action).sort(), [
    "kms:Sign",
    "s3:GetObject",
    "s3:GetObjectRetention",
    "s3:GetObjectVersion",
    "s3:PutObject",
  ]);
  assert.equal(
    permissions.find((st) => st.Action === "s3:PutObject").Condition
      .StringEquals["s3:if-none-match"],
    "*",
  );
  assert.equal(
    permissions.find((st) => st.Action === "kms:Sign").Condition.StringEquals[
      "kms:SigningAlgorithm"
    ],
    "RSASSA_PKCS1_V1_5_SHA_256",
  );
  tmpl.hasResource("AWS::S3::Bucket", {
    DeletionPolicy: "Retain",
    Properties: {
      OwnershipControls: {
        Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }],
      },
      ObjectLockConfiguration: {
        Rule: { DefaultRetention: { Mode: "COMPLIANCE", Days: 5 } },
      },
    },
  });
});
test("source bootstrap has no signer. Publisher scopes KMS and S3 to approved resources", () => {
  const s = stack(source);
  new CustodyPublisher(s, "Publisher", { table: table(s) });
  Template.fromStack(s).resourceCountIs("AWS::Lambda::Function", 0);
  const t = stack(source);
  new CustodyPublisher(t, "Publisher", {
    table: table(t),
    destination: config,
    alarmTopic: new (require("aws-cdk-lib").aws_sns.Topic)(t, "Alert"),
  });
  const tmp = Template.fromStack(t);
  tmp.hasResourceProperties("AWS::Lambda::Function", {
    Environment: { Variables: { ARCHIVE_OWNER: owner } },
  });
  tmp.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
    MaximumRetryAttempts: 5,
    MaximumRecordAgeInSeconds: 21600,
    DestinationConfig: { OnFailure: {} },
  });
  tmp.resourceCountIs("AWS::CloudWatch::Alarm", 2);
  for (const alarm of Object.values(
    tmp.findResources("AWS::CloudWatch::Alarm"),
  ))
    assert.equal(alarm.Properties.AlarmActions.length, 1);
  tmp.hasResourceProperties("AWS::SQS::Queue", {
    MessageRetentionPeriod: 1209600,
  });
  const policies = JSON.stringify(tmp.findResources("AWS::IAM::Policy"));
  assert.match(policies, /kms:Sign/);
  assert.ok(
    policies.includes(config.keyArn) &&
      policies.includes(config.bucket + "/checkpoints/*"),
  );
  assert.doesNotMatch(
    policies,
    /PutObjectRetention|DeleteObject|dynamodb:PutItem|kms:CreateGrant/,
  );
});
test("reject same account, wildcard role, key mismatch and wrong region", () => {
  for (const publisherRoleArn of [
    principal.replace(source, owner),
    principal + "*",
    principal.replace("role/", "user/"),
  ]) {
    assert.throws(
      () =>
        new CustodyVault(stack(owner), "Vault", {
          publisherRoleArn,
          retentionDays: 5,
        }),
    );
  }
  for (const options of [
    { owner: source },
    { keyArn: config.keyArn.replace(region, "us-west-2") },
    { bucket: "other/*" },
    { keyArn: config.keyArn.replace(owner, source) },
  ]) {
    const s = stack(source);
    assert.throws(
      () =>
        new CustodyPublisher(s, "Publisher", {
          table: table(s),
          destination: { ...config, ...options },
        }),
    );
  }
});
test("version-pinned verification rejects changed version, lock, signature and owner", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const entry = await invoke(
    db,
    { version: "one", initial: 0, reduce: () => 1 },
    "counter",
    "c",
    {},
    "test",
  );
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const head = inspect([entry]);
  const data = Buffer.from(
    "ActorPort/checkpoint/v1\n" + require("../dist").canonical(head),
  );
  const kms = {
    async send({ input }) {
      assert.deepEqual(
        Buffer.from(input.Message),
        createHash("sha256").update(data).digest(),
      );
      return {
        Signature: sign("sha256", data, privateKey),
        KeyId: config.keyArn,
        SigningAlgorithm: input.SigningAlgorithm,
      };
    },
  };
  let body;
  let overrides = {};
  const s3 = {
    async send({ input }) {
      assert.equal(input.ExpectedBucketOwner, owner);
      if (input.Body) {
        assert.equal(input.ObjectLockMode, undefined);
        assert.equal(input.IfNoneMatch, "*");
        body = input.Body;
        return { VersionId: "locked" };
      }
      assert.equal(input.VersionId, "locked");
      return {
        VersionId: "locked",
        LastModified: new Date(),
        ObjectLockMode: "COMPLIANCE",
        ObjectLockRetainUntilDate: new Date(Date.now() + 6 * 86400000),
        Body: { transformToString: async () => body },
        ...overrides,
      };
    },
  };
  const pin = { ...config, versionId: "locked" };
  await archiveEntry(entry, config, kms, s3);
  assert.deepEqual(
    await verifyPinnedCheckpoint([entry], pin, pem, head, s3),
    head,
  );
  for (const change of [
    { VersionId: "wrong" },
    { ObjectLockMode: "GOVERNANCE" },
    { ObjectLockRetainUntilDate: new Date(0) },
    {
      Body: {
        transformToString: async () =>
          JSON.stringify({ ...head, signature: "AA==" }),
      },
    },
  ]) {
    overrides = change;
    await assert.rejects(verifyPinnedCheckpoint([entry], pin, pem, head, s3));
  }
  for (const change of [
    { versionId: "null" },
    { owner: " " },
    { owner: undefined },
  ]) {
    await assert.rejects(
      verifyPinnedCheckpoint([entry], { ...pin, ...change }, pem, head, s3),
      /Invalid/,
    );
  }
});
