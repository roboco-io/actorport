import {
  aws_lambda as l,
  aws_scheduler as scheduler,
  aws_scheduler_targets as targets,
  aws_logs as logs,
  aws_dynamodb as d,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as actions,
  aws_iam as iam,
  type aws_sns as sns,
  RemovalPolicy,
  Duration,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { buildSync } from "esbuild";
import { scope } from "./poller";
export { startPoller, tick, type BatchResult } from "./poller";

export class DeliverySchedule extends Construct {
  readonly worker: l.Function;
  readonly acknowledger: l.Function;
  readonly heartbeat: cw.Alarm;
  readonly schedule: scheduler.Schedule;
  readonly errors: cw.Alarm;
  constructor(
    parent: Construct,
    id: string,
    options: {
      table: d.ITable;
      senders: readonly string[];
      routes: string;
      minutes?: number;
      limit?: number;
      end?: Date;
      alarmTopic?: sns.ITopic;
    },
  ) {
    super(parent, id);
    const { table, minutes = 1, limit = 16, end } = options;
    const senders = scope(options.senders, limit);
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
      throw Error("Expected an interval of 1–1440 minutes");
    const directory = mkdtempSync(join(tmpdir(), "actorport-driver-"));
    try {
      const ackDir = join(directory, "ack");
      const workerDir = join(directory, "worker");
      const embed = (file: string) =>
        "require(" + JSON.stringify(require.resolve(file)) + ")";
      buildSync({
        stdin: {
          contents: [
            "const db=new (" + embed("./aws") + ".CloudStore)();",
            "const {acknowledge}=" + embed("./delivery") + ";",
            "exports.handler=async({sender,k})=>{await acknowledge(db," +
              JSON.stringify(senders) +
              ",sender,k);return true}",
          ].join("\n"),
          resolveDir: process.cwd(),
        },
        platform: "node",
        bundle: true,
        target: "node24",
        outfile: join(ackDir, "index.js"),
      });
      this.acknowledger = new l.Function(this, "Acknowledger", {
        runtime: l.Runtime.NODEJS_24_X,
        handler: "index.handler",
        code: l.Code.fromAsset(ackDir),
        timeout: Duration.seconds(10),
        memorySize: 512,
        environment: { ACTOR_TABLE: table.tableName },
        logGroup: new logs.LogGroup(this, "AckLogs", {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      });
      table.grant(this.acknowledger, "dynamodb:GetItem");
      this.acknowledger.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["dynamodb:DeleteItem"],
          resources: [table.tableArn],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": senders },
            Null: { "dynamodb:LeadingKeys": "false" },
          },
        }),
      );
      const src = [
        "const resolver=require(" +
          JSON.stringify(resolve(options.routes)) +
          ").default;",
        "exports.handler=" +
          embed("./dispatcher") +
          ".dispatcher(" +
          JSON.stringify(senders) +
          ",resolver," +
          limit +
          ");",
      ].join("\n");
      buildSync({
        stdin: { contents: src, resolveDir: process.cwd() },
        bundle: true,
        target: "node24",
        platform: "node",
        outfile: join(workerDir, "index.js"),
      });
      this.worker = new l.Function(this, "Dispatcher", {
        runtime: l.Runtime.NODEJS_24_X,
        handler: "index.handler",
        code: l.Code.fromAsset(workerDir),
        timeout: Duration.seconds(45),
        memorySize: 512,
        retryAttempts: 0,
        environment: {
          ACTOR_TABLE: table.tableName,
          ACK_FUNCTION: this.acknowledger.functionName,
        },
        logGroup: new logs.LogGroup(this, "Logs", {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    table.grant(
      this.worker,
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
    );
    this.acknowledger.grantInvoke(this.worker);
    this.schedule = new scheduler.Schedule(this, "Tick", {
      schedule: scheduler.ScheduleExpression.rate(Duration.minutes(minutes)),
      end,
      timeWindow: scheduler.TimeWindow.off(),
      target: new targets.LambdaInvoke(this.worker, { retryAttempts: 0 }),
    });
    this.errors = new cw.Alarm(this, "DispatchErrors", {
      metric: this.worker.metricErrors({
        period: Duration.minutes(minutes),
        statistic: "Sum",
      }),
      threshold: 1,
      comparisonOperator:
        cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
    this.heartbeat = new cw.Alarm(this, "MissingTicks", {
      metric: this.worker.metricInvocations({
        period: Duration.minutes(minutes),
        statistic: "Sum",
      }),
      threshold: 1,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 3,
      treatMissingData: cw.TreatMissingData.BREACHING,
    });
    if (options.alarmTopic) {
      for (const alarm of [this.errors, this.heartbeat])
        alarm.addAlarmAction(new actions.SnsAction(options.alarmTopic));
    }
  }
}
