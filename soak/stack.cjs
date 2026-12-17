const c = require("aws-cdk-lib");
const {
  aws_iam: iam,
  aws_dynamodb: d,
  aws_lambda: l,
  aws_logs: logs,
  aws_scheduler: sched,
} = c;
const { buildSync } = require("esbuild");
const fs = require("node:fs");
const start = Number(fs.readFileSync(".actorport/start", "utf8"));
if (!Number.isSafeInteger(start) || start % 60000 !== 0)
  throw Error("Set start epoch milliseconds at minute boundary");
const candidate = fs.existsSync(".actorport/candidate.json")
  ? require("../.actorport/candidate.json")
  : null;
if (
  candidate &&
  (!/^ActorPortRC[a-f0-9]{12}$/.test(candidate.name) ||
    candidate.start !== start)
)
  throw Error("Invalid candidate");
const app = new c.App();
const stack = new c.Stack(app, candidate?.name ?? "ActorPortSoakV1", {
  env: { region: "ap-northeast-2" },
});
const removalPolicy = c.RemovalPolicy.DESTROY;
const type = d.AttributeType.STRING;
const table = new d.Table(stack, "Synthetic", {
  partitionKey: { name: "actor", type },
  sortKey: { name: "k", type },
  billingMode: d.BillingMode.PAY_PER_REQUEST,
  maxReadRequestUnits: 100,
  maxWriteRequestUnits: 100,
  removalPolicy,
});
buildSync({
  entryPoints: ["soak/worker.cjs"],
  platform: "node",
  bundle: true,
  target: "node24",
  alias: candidate
    ? {
        "@actorport-trial": require("node:path").resolve(
          ".actorport/installed/node_modules/@roboco/actorport/dist",
        ),
      }
    : { "@actorport-trial": require("node:path").resolve("dist") },
  outfile: ".actorport/asset/index.js",
});
const fn = new l.Function(stack, "Work", {
  runtime: l.Runtime.NODEJS_24_X,
  handler: "index.handler",
  code: l.Code.fromAsset(".actorport/asset"),
  timeout: c.Duration.seconds(59),
  memorySize: 1024,
  retryAttempts: 0,
  logGroup: new logs.LogGroup(stack, "Log", {
    retention: logs.RetentionDays.ONE_WEEK,
    removalPolicy,
  }),
  environment: { START: String(start), ACTOR_TABLE: table.tableName },
});
table.grant(fn, "dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem");
const role = new iam.Role(stack, "TickRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
});
fn.grantInvoke(role);
const date = (ms) => new Date(ms).toISOString();
const timer = new sched.CfnSchedule(stack, "Timer", {
  scheduleExpression: "rate(1 minute)",
  startDate: date(start),
  endDate: date(start + 4322 * 60000 - 1000),
  flexibleTimeWindow: { mode: "OFF" },
  target: {
    arn: fn.functionArn,
    roleArn: role.roleArn,
    input: JSON.stringify({ tick: "<aws.scheduler.scheduled-time>" }),
    retryPolicy: { maximumRetryAttempts: 0, maximumEventAgeInSeconds: 60 },
  },
});
for (const [k, value] of Object.entries({
  Worker: fn.functionName,
  Table: table.tableName,
  TimerName: timer.ref,
}))
  new c.CfnOutput(stack, k, { value });
app.synth();
