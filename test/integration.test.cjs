const test = require("node:test");
const assert = require("node:assert/strict");
const { ActorPort } = require("@roboco/actorport/cdk");
const { AuditArchive } = require("@roboco/actorport/audit-cdk");
const { Template } = require("aws-cdk-lib/assertions");
const { App, Stack } = require("aws-cdk-lib");
test("a retained stack can archive streamed versions without giving the worker signing rights", () => {
  const stack = new Stack(new App(), "AuditIntegration");
  const actor = new ActorPort(stack, "Actor", {
    identity: {
      issuer: "https://id.example.org",
      audience: "actors",
      jwksUri: "https://id.example.org/keys",
    },
    entry: "examples/actor.ts",
    auditStream: true,
    observability: true,
  });
  const archive = new AuditArchive(stack, "Archive", {
    table: actor.table,
    retentionDays: 14,
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties("AWS::DynamoDB::Table", {
    StreamSpecification: { StreamViewType: "NEW_IMAGE" },
    DeletionProtectionEnabled: true,
  });
  template.resourceCountIs("AWS::Lambda::EventSourceMapping", 1);
  const policies = Object.values(
    template.findResources("AWS::IAM::Policy"),
  ).filter((p) => JSON.stringify(p).includes("kms:Sign"));
  assert.equal(policies.length, 1);
  const roles = policies[0].Properties.Roles.map((r) => r.Ref);
  assert.ok(
    roles.includes(stack.getLogicalId(archive.signer.role.node.defaultChild)),
  );
  assert.ok(
    !roles.includes(stack.getLogicalId(actor.worker.role.node.defaultChild)),
  );
});
test("outbox commits preserve receipt integrity and replay after redelivery", async (t) => {
  const {
    invoke,
    checkReceipts,
    history,
    replay,
    verifyHistory,
    checkpoint,
  } = require("@roboco/actorport");
  const { LocalStore } = require("@roboco/actorport/local");
  const { drain } = require("@roboco/actorport/delivery");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const target = { initial: 0, version: "v1", reduce: (n, x) => n + x };
  const sender = {
    ...target,
    messages: (n, x) => [{ to: "counter", command: x }],
  };
  const commit = () => invoke(db, sender, "source", "one", 4, "operator");
  await commit();
  await commit();
  const entries = await history(db, "source");
  const { publicKey, privateKey } =
    require("node:crypto").generateKeyPairSync("ed25519");
  assert.deepEqual(
    verifyHistory(entries, checkpoint(entries, privateKey), publicKey),
    await checkReceipts(db, "source"),
  );
  assert.equal(replay(sender, entries), 4);
  await drain(db, "source", () => target);
  await drain(db, "source", () => target);
  assert.equal((await checkReceipts(db, "counter")).version, 1);
});
