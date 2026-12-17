import {
  aws_lambda as l,
  aws_scheduler as scheduler,
  aws_scheduler_targets as targets,
  aws_logs as logs,
  aws_dynamodb as d,
  aws_cloudwatch as cw,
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
    },
  ) {
    super(parent, id);
    const { table, minutes = 1, limit = 16, end } = options;
    const senders = scope(options.senders, limit);
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
      throw Error("Expected an interval of 1–1440 minutes");
    const directory = mkdtempSync(join(tmpdir(), "actorport-driver-"));
    try {
      const src = [
        "const resolver=require(" +
          JSON.stringify(resolve(options.routes)) +
          ").default;",
        "const {tick}=require(" +
          JSON.stringify(require.resolve("./poller")) +
          ");",
        "const {CloudStore}=require(" +
          JSON.stringify(require.resolve("./aws")) +
          ");",
        "const db=new CloudStore();",
        "exports.handler=async()=>{const result=await tick(db," +
          JSON.stringify(senders) +
          ",resolver,{limit:" +
          limit +
          '});console.log(JSON.stringify(result));if(result.failed)throw Error("One or more senders failed");return result;}',
      ].join("\n");
      buildSync({
        stdin: { contents: src, resolveDir: process.cwd() },
        bundle: true,
        target: "node24",
        platform: "node",
        outfile: join(directory, "index.js"),
      });
      this.worker = new l.Function(this, "Dispatcher", {
        runtime: l.Runtime.NODEJS_24_X,
        handler: "index.handler",
        code: l.Code.fromAsset(directory),
        timeout: Duration.seconds(45),
        memorySize: 512,
        retryAttempts: 0,
        environment: { ACTOR_TABLE: table.tableName },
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
      "dynamodb:DeleteItem",
    );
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
  }
}
