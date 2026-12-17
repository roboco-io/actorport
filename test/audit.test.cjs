const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, sign } = require("node:crypto");
const { App, Stack, aws_dynamodb: d } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { AuditArchive } = require("../dist/audit-cdk");
const {
  archiveEntry,
  archiveBatch,
  verifyArchivedHistory,
} = require("../dist/audit");
const { invoke, canonical, inspect, history } = require("../dist");
const { LocalStore } = require("../dist/local");
const config = { bucket: "archive", keyArn: "key", retentionDays: 7 };
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const pem = publicKey.export({ type: "spki", format: "pem" });
async function setup() {
  const db = new LocalStore(":memory:");
  for (const id of ["one", "two"])
    await invoke(
      db,
      { version: "v1", initial: 0, reduce: (s) => s + 1 },
      "actor",
      id,
      { secret: "private" },
      "caller",
    );
  const rows = await history(db, "actor");
  db.close();
  const saved = new Map();
  const kms = {
    async send({ input: i }) {
      assert.equal(i.MessageType, "DIGEST");
      assert.equal(i.SigningAlgorithm, "RSASSA_PKCS1_V1_5_SHA_256");
      const match = rows
        .map((row) =>
          Buffer.from(
            "ActorPort/checkpoint/v1\n" +
              canonical({
                actor: row.actor,
                version: row.version,
                hash: row.hash,
              }),
          ),
        )
        .find((m) =>
          require("node:crypto")
            .createHash("sha256")
            .update(m)
            .digest()
            .equals(i.Message),
        );
      assert.ok(match);
      return {
        KeyId: i.KeyId,
        SigningAlgorithm: i.SigningAlgorithm,
        Signature: sign("sha256", match, privateKey),
      };
    },
  };
  const s3 = {
    async send(cmd) {
      const i = cmd.input;
      if (cmd.constructor.name === "PutObjectCommand") {
        assert.equal(i.IfNoneMatch, "*");
        assert.equal(i.ObjectLockMode, "COMPLIANCE");
        assert.doesNotMatch(i.Body, /private|caller/);
        if (saved.has(i.Key))
          throw Object.assign(Error("exists"), { name: "PreconditionFailed" });
        saved.set(i.Key, i);
        return { VersionId: "1" };
      }
      const value = saved.get(i.Key);
      return {
        ...value,
        VersionId: "1",
        Body: { transformToString: async () => value.Body },
      };
    },
  };
  return { saved, s3, kms, rows };
}
test("sign version inserts, deduplicate delivery, reject substituted evidence", async () => {
  const { saved, s3, kms, rows } = await setup();
  const records = rows.map((row) => ({
    eventName: "INSERT",
    dynamodb: {
      NewImage: {
        actor: { S: row.actor },
        k: { S: "v" + String(row.version).padStart(16, "0") },
        data: { S: JSON.stringify(row) },
      },
    },
  }));
  await archiveBatch(
    [
      { eventName: "INSERT", dynamodb: { NewImage: { k: { S: "outbox" } } } },
      { eventName: "REMOVE" },
      ...records,
    ],
    config,
    kms,
    s3,
  );
  assert.equal(saved.size, 2);
  const archived = await archiveEntry(rows[1], config, kms, s3);
  const expected = inspect(rows);
  assert.deepEqual(
    verifyArchivedHistory(rows, archived.proof, pem, expected),
    expected,
  );
  const stale = await archiveEntry(rows[0], config, kms, s3);
  assert.throws(() =>
    verifyArchivedHistory(rows.slice(0, 1), stale.proof, pem, expected),
  );
  assert.throws(() =>
    verifyArchivedHistory(
      rows,
      { ...archived.proof, signature: stale.proof.signature },
      pem,
      expected,
    ),
  );
  assert.throws(() =>
    verifyArchivedHistory(rows.toReversed(), archived.proof, pem, expected),
  );
  await assert.rejects(
    archiveEntry({ ...rows[0], state: 3 }, config, kms, s3),
    /Invalid transition/,
  );
  const original = saved.get(archived.key);
  original.ObjectLockMode = "GOVERNANCE";
  await assert.rejects(
    archiveEntry(rows[1], config, kms, s3),
    /missing retention/,
  );
  original.ObjectLockMode = "COMPLIANCE";
  original.Body = "forged";
  await assert.rejects(
    archiveEntry(rows[1], config, kms, s3),
    /Archive conflict/,
  );
  records[0].dynamodb.NewImage.actor.S = "other";
  await assert.rejects(archiveBatch(records, config, kms, s3), /key mismatch/);
});
test("signing and readback errors fail closed", async () => {
  const { saved, s3, kms, rows } = await setup();
  await assert.rejects(
    archiveEntry(rows[0], config, { send: async () => ({}) }, s3),
    /Unexpected KMS/,
  );
  assert.equal(saved.size, 0);
  await assert.rejects(
    archiveEntry(rows[0], config, kms, {
      send: async () => ({ VersionId: "null" }),
    }),
    /Missing archive version/,
  );
  await assert.rejects(
    archiveEntry(rows[0], config, kms, {
      send: async () => {
        throw Error("offline");
      },
    }),
    /offline/,
  );
});
test("CDK isolates signing and creates a retained versioned compliance archive", () => {
  const stack = new Stack(new App(), "Trial");
  const table = new d.Table(stack, "Actors", {
    partitionKey: { name: "actor", type: d.AttributeType.STRING },
    stream: d.StreamViewType.NEW_IMAGE,
  });
  new AuditArchive(stack, "Audit", { table, retentionDays: 7 });
  const template = Template.fromStack(stack);
  template.hasResource("AWS::S3::Bucket", {
    DeletionPolicy: "Retain",
    Properties: {
      ObjectLockEnabled: true,
      VersioningConfiguration: { Status: "Enabled" },
      ObjectLockConfiguration: {
        Rule: { DefaultRetention: { Mode: "COMPLIANCE", Days: 7 } },
      },
    },
  });
  template.hasResourceProperties("AWS::KMS::Key", {
    KeyUsage: "SIGN_VERIFY",
    KeySpec: "RSA_2048",
  });
  template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
    StartingPosition: "TRIM_HORIZON",
    BisectBatchOnFunctionError: true,
  });
  const policies = JSON.stringify(template.findResources("AWS::IAM::Policy"));
  assert.match(policies, /kms:Sign/);
  assert.doesNotMatch(policies, /s3:DeleteObject|dynamodb:PutItem/);
});
