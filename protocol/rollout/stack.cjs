const cdk = require("aws-cdk-lib");
const { aws_lambda: l, aws_dynamodb: d, aws_logs: logs } = cdk;
const path = require("node:path");
const app = new cdk.App();
const name = process.env.TRIAL_NAME;
if (
  !/^ActorPortRustTrial[a-f0-9]{12}$/.test(name) ||
  process.env.CDK_DEFAULT_REGION !== "ap-northeast-2"
)
  throw Error("Expected a new Seoul trial");
const stack = new cdk.Stack(app, name, {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "ap-northeast-2" },
});
const removalPolicy = cdk.RemovalPolicy.DESTROY;
const key = (name) => ({ name, type: d.AttributeType.STRING });
cdk.Tags.of(stack).add("Project", "ActorPortRustTrial");
for (const role of ["Primary", "Restore"]) {
  const table = new d.Table(stack, role, {
    partitionKey: key("actor"),
    sortKey: key("k"),
    billingMode: d.BillingMode.PAY_PER_REQUEST,
    removalPolicy,
  });
  new cdk.CfnOutput(stack, role + "Table", { value: table.tableName });
  for (const engine of ["Rust", "Node"]) {
    const id = role + engine;
    const rust = engine === "Rust";
    const logGroup = new logs.LogGroup(stack, id + "Logs", {
      removalPolicy,
      retention: logs.RetentionDays.ONE_DAY,
    });
    const worker = new l.Function(stack, id, {
      code: l.Code.fromAsset(path.resolve(process.env.TRIAL_ASSETS, engine)),
      runtime: rust ? l.Runtime.PROVIDED_AL2023 : l.Runtime.NODEJS_24_X,
      architecture: l.Architecture.ARM_64,
      handler: rust ? "bootstrap" : "index.handler",
      timeout: cdk.Duration.seconds(12),
      memorySize: 1024,
      logGroup,
      environment: { ACTOR_TABLE: table.tableName },
    });
    table.grant(
      worker,
      "dynamodb:Query",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:ConditionCheckItem",
    );
    new cdk.CfnOutput(stack, id + "Function", { value: worker.functionName });
  }
}
