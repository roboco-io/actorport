const c = require("aws-cdk-lib");
const { buildSync } = require("esbuild");
const stackName = process.env.AP_PILOT;
if (!/^ActorPortPilot[a-f0-9]{12}$/.test(stackName))
  throw Error("Use an isolated pilot name");
const app = new c.App();
const stack = new c.Stack(app, stackName, {
  env: { region: "ap-northeast-2" },
});
const { aws_dynamodb: d, aws_sqs: q, aws_lambda: l } = c;
const tableOptions = {
  billingMode: d.BillingMode.PAY_PER_REQUEST,
  removalPolicy: c.RemovalPolicy.DESTROY,
};
const str = d.AttributeType.STRING;
const actors = new d.Table(stack, "ActorStore", {
  ...tableOptions,
  partitionKey: { name: "actor", type: str },
  sortKey: { name: "k", type: str },
});
const receipts = new d.Table(stack, "ReceiptStore", {
  ...tableOptions,
  partitionKey: { name: "claim", type: str },
});
const dlq = new q.Queue(stack, "Failures", { fifo: true });
const queue = new q.Queue(stack, "ReviewQueue", {
  fifo: true,
  visibilityTimeout: c.Duration.seconds(90),
  deadLetterQueue: { queue: dlq, maxReceiveCount: 3 },
});
buildSync({
  entryPoints: ["ops/pilot/consumer.cjs"],
  outfile: ".actorport/pilot/code/index.js",
  bundle: true,
  platform: "node",
  target: "node24",
});
const worker = new l.Function(stack, "ReviewConsumer", {
  code: l.Code.fromAsset(".actorport/pilot/code"),
  runtime: l.Runtime.NODEJS_24_X,
  handler: "index.handler",
  timeout: c.Duration.seconds(12),
  memorySize: 512,
  environment: { RECEIPTS: receipts.tableName },
  logGroup: new c.aws_logs.LogGroup(stack, "TrialLogs", {
    removalPolicy: c.RemovalPolicy.DESTROY,
  }),
});
worker.addEventSource(
  new c.aws_lambda_event_sources.SqsEventSource(queue, { batchSize: 1 }),
);
receipts.grant(worker, "dynamodb:PutItem", "dynamodb:GetItem");
for (const [k, value] of Object.entries({
  Actors: actors.tableName,
  Receipts: receipts.tableName,
  Review: queue.queueUrl,
  Stack: stack.stackId,
}))
  new c.CfnOutput(stack, k, { value });
app.synth();
