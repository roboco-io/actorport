const c = require("aws-cdk-lib");
const { ActorPort } = require("../../dist/cdk");
const { AuditArchive } = require("../../dist/audit-cdk");
const { validateName } = require("./drill.cjs");

function create(app, name) {
  validateName(name);
  const stack = new c.Stack(app, name, { env: { region: "ap-northeast-2" } });
  c.Tags.of(stack).add("ActorPortArchiveTrial", name);
  const runtime = new ActorPort(stack, "Synthetic", {
    entry: "examples/actor.ts",
    memoryMiB: 512,
    disposable: true,
    auditStream: true,
  });
  const archive = new AuditArchive(stack, "SingleDay", {
    table: runtime.table,
    retentionDays: 1,
  });
  // Limit these overrides to disposable, synthetic rehearsal resources.
  for (const resource of archive.node.findAll()) {
    if (
      resource instanceof c.aws_logs.CfnLogGroup ||
      resource instanceof c.aws_s3.CfnBucket ||
      resource instanceof c.aws_kms.CfnKey
    )
      resource.applyRemovalPolicy(c.RemovalPolicy.DESTROY);
  }
  archive.key.node.defaultChild.pendingWindowInDays = 7;
  for (const [id, value] of Object.entries({
    StackArn: stack.stackId,
    Worker: runtime.worker.functionArn,
    Bucket: archive.bucket.bucketName,
    KeyArn: archive.key.keyArn,
    Table: runtime.table.tableName,
    Signer: archive.signer.functionArn,
  }))
    new c.CfnOutput(stack, id, { value });
  return stack;
}
module.exports = { create };
if (require.main === module) {
  const app = new c.App();
  create(app, process.env.ACTORPORT_ARCHIVE_TRIAL);
  app.synth();
}
