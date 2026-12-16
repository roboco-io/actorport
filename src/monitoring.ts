import {
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as actions,
  type aws_dynamodb as d,
  type aws_lambda as l,
  type aws_sns as sns,
  Duration,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

export function createMonitoring(
  scope: Construct,
  worker: l.Function,
  table: d.Table,
  topic?: sns.ITopic,
) {
  const period = Duration.minutes(1);
  const sum = { period, statistic: "Sum" };
  const metric = (metricName: string, statistic = "Sum") =>
    new cw.Metric({
      namespace: "ActorPort",
      metricName,
      dimensionsMap: { FunctionName: worker.functionName },
      period,
      statistic,
    });
  const graph = (title: string, left: cw.IMetric[]) =>
    new cw.GraphWidget({ title, left, width: 12, period });
  const dashboard = new cw.Dashboard(scope, "Dashboard");
  const errors = worker.metricErrors(sum);
  const throttles = worker.metricThrottles(sum);
  const failures = metric("Failures");
  const unresolved = metric("UnresolvedAttempts");
  const integrity = metric("IntegrityFailures");
  dashboard.addWidgets(
    graph("Command attempts per minute", [
      metric("Commands"),
      metric("Commits"),
      metric("Duplicates"),
      metric("Rejected"),
      metric("Conflicts"),
    ]),
    graph("Retries and failures per minute", [
      metric("Retries"),
      failures,
      unresolved,
      integrity,
    ]),
    graph(
      "Command latency (ms)",
      ["p50", "p95", "p99"].map((s) =>
        metric("DurationMs", s).with({ label: s }),
      ),
    ),
    graph(
      "Phase latency p95 (ms)",
      ["ReadMs", "ReduceMs", "CommitMs"].map((name) => metric(name, "p95")),
    ),
    graph("Lambda activity per minute", [
      worker.metricInvocations(sum),
      errors,
      throttles,
    ]),
    graph("DynamoDB capacity units per minute", [
      table.metricConsumedReadCapacityUnits(sum),
      table.metricConsumedWriteCapacityUnits(sum),
    ]),
    graph("Lambda duration (ms)", [
      worker.metricDuration(sum).with({ label: "Total per minute" }),
      worker
        .metricDuration({ period, statistic: "Maximum" })
        .with({ label: "Maximum" }),
    ]),
    graph("Peak process memory (MiB)", [metric("PeakMemoryMiB", "Maximum")]),
  );
  function alarm(
    id: string,
    signal: cw.IMetric,
    description: string,
    immediate = false,
  ) {
    const a = new cw.Alarm(scope, id, {
      metric: signal,
      alarmDescription: description,
      threshold: 1,
      comparisonOperator:
        cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: immediate ? 1 : 3,
      datapointsToAlarm: immediate ? 1 : 2,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    if (topic) a.addAlarmAction(new actions.SnsAction(topic));
    return a;
  }
  return {
    dashboard,
    alarms: [
      alarm(
        "WorkerErrors",
        errors,
        "Inspect failed invocations and check command receipts before retrying.",
      ),
      alarm(
        "WorkerThrottles",
        throttles,
        "Review concurrency limits and admission pressure.",
      ),
      alarm(
        "CommandFailures",
        failures,
        "Check command failures, storage availability and retry counts.",
      ),
      alarm(
        "UnresolvedAttempts",
        unresolved,
        "Inspect incomplete attempts and reconcile against committed receipts.",
        true,
      ),
      alarm(
        "IntegrityFailures",
        integrity,
        "Preserve the evidence and verify it against an independent checkpoint.",
        true,
      ),
    ],
  };
}
