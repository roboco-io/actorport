const { test } = require("node:test");
const assert = require("node:assert/strict");
const { App, Stack, aws_sns } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { ActorPort } = require("../dist/cdk");
const preview = { entry: "examples/actor.ts", disposable: true };
test("monitoring is off by default", () => {
  const stack = new Stack(new App(), "Unmonitored");
  const runtime = new ActorPort(stack, "Runtime", preview);
  assert.equal(runtime.monitoring, undefined);
  const template = Template.fromStack(stack);
  template.resourceCountIs("AWS::CloudWatch::Alarm", 0);
  template.resourceCountIs("AWS::CloudWatch::Dashboard", 0);
});
test("monitoring binds alarms and graphs to the worker and table", () => {
  const stack = new Stack(new App(), "Monitored");
  const topic = new aws_sns.Topic(stack, "Alerts");
  new ActorPort(stack, "Runtime", {
    ...preview,
    observability: true,
    alarmTopic: topic,
    tags: { Owner: "operators" },
  });
  const template = Template.fromStack(stack);
  template.resourceCountIs("AWS::CloudWatch::Dashboard", 1);
  const [worker] = Object.keys(template.findResources("AWS::Lambda::Function"));
  const [table] = Object.keys(template.findResources("AWS::DynamoDB::Table"));
  const [topicId] = Object.keys(template.findResources("AWS::SNS::Topic"));
  const [dashboard] = Object.values(
    template.findResources("AWS::CloudWatch::Dashboard"),
  );
  const body = JSON.stringify(dashboard.Properties.DashboardBody);
  for (const name of [
    worker,
    table,
    "ActorPort",
    "DurationMs",
    "ReadMs",
    "ReduceMs",
    "CommitMs",
    "Commands",
    "Commits",
    "Duplicates",
    "Retries",
    "Failures",
    "UnresolvedAttempts",
    "IntegrityFailures",
    "Conflicts",
    "Rejected",
    "PeakMemoryMiB",
    "ConsumedReadCapacityUnits",
    "ConsumedWriteCapacityUnits",
    "Invocations",
    "Throttles",
  ])
    assert.ok(body.includes(name), name);
  const alarms = Object.values(
    template.findResources("AWS::CloudWatch::Alarm"),
  );
  assert.deepEqual(alarms.map((a) => a.Properties.MetricName).sort(), [
    "Errors",
    "Failures",
    "IntegrityFailures",
    "Throttles",
    "UnresolvedAttempts",
  ]);
  for (const { Properties: props } of alarms) {
    assert.equal(props.TreatMissingData, "notBreaching");
    assert.deepEqual(props.Dimensions, [
      { Name: "FunctionName", Value: { Ref: worker } },
    ]);
    assert.deepEqual(props.AlarmActions, [{ Ref: topicId }]);
    assert.equal(
      props.Namespace,
      ["Errors", "Throttles"].includes(props.MetricName)
        ? "AWS/Lambda"
        : "ActorPort",
    );
  }
  template.hasResourceProperties("AWS::Lambda::Function", {
    Tags: [{ Key: "Owner", Value: "operators" }],
  });
  template.hasResourceProperties("AWS::DynamoDB::Table", {
    Tags: [{ Key: "Owner", Value: "operators" }],
  });
});

test("retained monitoring uses text logs without provisioning a notification destination", () => {
  const stack = new Stack(new App(), "RetainedMonitor");
  const runtime = new ActorPort(stack, "Runtime", {
    entry: "examples/actor.ts",
    identity: {
      issuer: "https://example.org",
      audience: "ap",
      jwksUri: "https://example.org/keys",
    },
    observability: true,
  });
  assert.equal(runtime.monitoring.alarms.length, 5);
  const template = Template.fromStack(stack);
  template.hasResourceProperties("AWS::Lambda::Function", {
    LoggingConfig: { LogFormat: "Text" },
  });
  template.resourceCountIs("AWS::SNS::Topic", 0);
  for (const { Properties: p } of Object.values(
    template.findResources("AWS::CloudWatch::Alarm"),
  )) {
    const immediate = ["IntegrityFailures", "UnresolvedAttempts"].includes(
      p.MetricName,
    );
    assert.equal(p.Period, 60);
    assert.equal(p.Threshold, 1);
    assert.equal(p.EvaluationPeriods, immediate ? 1 : 3);
    assert.equal(p.DatapointsToAlarm, immediate ? 1 : 2);
    assert.equal(p.AlarmActions, undefined);
  }
});
test("a malformed flag or orphaned alarm topic fails synthesis early", () => {
  const stack = new Stack(new App(), "InvalidMonitor");
  assert.throws(
    () =>
      new ActorPort(stack, "InvalidFlag", {
        ...preview,
        observability: "false",
      }),
    /boolean/,
  );
  assert.throws(
    () =>
      new ActorPort(stack, "MissingFlag", {
        ...preview,
        alarmTopic: new aws_sns.Topic(stack, "Alerts"),
      }),
    /requires observability/,
  );
});
