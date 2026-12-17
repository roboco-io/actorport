const c = require("aws-cdk-lib");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { validateName, objectKey } = require("./drill.cjs");
const name = process.env.ACTORPORT_ARCHIVE_TRIAL;
validateName(name);
const folder = join(".actorport", name);
const trial = JSON.parse(readFileSync(join(folder, "outputs.json")))[name];
const evidence = JSON.parse(readFileSync(join(folder, "evidence.json")));
const until = Date.parse(evidence.retainUntil);
const owner = trial.StackArn.split(":")[4];
if (
  !evidence.verified ||
  !Number.isFinite(until) ||
  !evidence.versionId ||
  !trial.StackArn.includes(":stack/" + name + "/") ||
  !trial.Bucket.startsWith(name.slice(0, 25).toLowerCase() + "-")
)
  throw Error("Unverified trial");
const app = new c.App();
const stack = new c.Stack(app, name + "Expiry", {
  env: { account: owner, region: "ap-northeast-2" },
});
const key = objectKey(name);
const role = new c.aws_iam.Role(stack, "Role", {
  assumedBy: new c.aws_iam.ServicePrincipal("lambda.amazonaws.com"),
});
const grant = (actions, resources, conditions) =>
  role.addToPolicy(
    new c.aws_iam.PolicyStatement({ actions, resources, conditions }),
  );
const bucket = "arn:aws:s3:::" + trial.Bucket;
grant(["s3:ListBucketVersions"], [bucket]);
grant(
  ["s3:GetObjectVersion", "s3:GetObjectRetention", "s3:GetObjectLegalHold"],
  [bucket + "/" + key],
);
grant(["s3:DeleteObjectVersion"], [bucket + "/" + key], {
  StringEquals: { "s3:VersionId": evidence.versionId },
});
grant(
  ["cloudformation:DescribeStacks", "cloudformation:DeleteStack"],
  [trial.StackArn, stack.stackId],
);
const logGroup = new c.aws_logs.LogGroup(stack, "Logs", {
  removalPolicy: c.RemovalPolicy.DESTROY,
});
logGroup.grantWrite(role);
const fn = new c.aws_lambda.Function(stack, "Expire", {
  runtime: c.aws_lambda.Runtime.NODEJS_24_X,
  code: c.aws_lambda.Code.fromInline(
    readFileSync(join(__dirname, "expire.cjs"), "utf8"),
  ),
  handler: "index.handler",
  timeout: c.Duration.seconds(60),
  memorySize: 256,
  role,
  logGroup,
  environment: {
    TRIAL: stack.toJsonString({
      stack: trial.StackArn,
      cleaner: stack.stackId,
      name,
      bucket: trial.Bucket,
      version: evidence.versionId,
      key,
      owner,
      until,
    }),
  },
});
const schedule = new c.aws_scheduler.Schedule(stack, "Once", {
  schedule: c.aws_scheduler.ScheduleExpression.at(new Date(until + 300000)),
  target: new c.aws_scheduler_targets.LambdaInvoke(fn, { retryAttempts: 2 }),
  timeWindow: c.aws_scheduler.TimeWindow.off(),
});
new c.CfnOutput(stack, "CleanupFunction", { value: fn.functionName });
new c.CfnOutput(stack, "ScheduleName", { value: schedule.scheduleName });
app.synth();
