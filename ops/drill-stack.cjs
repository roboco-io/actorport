const c = require("aws-cdk-lib");
const { ActorPort } = require("../dist/cdk");
const app = new c.App();
const name = process.env.ACTORPORT_DRILL;
if (!/^ActorPortDrill[a-f0-9]{12}$/.test(name))
  throw Error("Expected isolated trial name");
const s = new c.Stack(app, name, { env: { region: "ap-northeast-2" } });
const topic = new c.aws_sns.Topic(s, "Alerts");
const queue = new c.aws_sqs.Queue(s, "Evidence", {
  retentionPeriod: c.Duration.days(1),
});
topic.addSubscription(new c.aws_sns_subscriptions.SqsSubscription(queue));
const runtime = new ActorPort(s, "Trial", {
  entry: "examples/actor.ts",
  memoryMiB: 512,
  disposable: true,
  observability: true,
  alarmTopic: topic,
  tags: { Project: "ActorPort", Environment: "rehearsal" },
});
for (const [key, value] of Object.entries({
  Table: runtime.table.tableName,
  Worker: runtime.worker.functionName,
  Queue: queue.queueUrl,
  Alarm: runtime.monitoring.alarms.find(
    (x) => x.node.id === "IntegrityFailures",
  ).alarmName,
}))
  new c.CfnOutput(s, key, { value });
app.synth();
