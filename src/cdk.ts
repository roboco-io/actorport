import { createMonitoring } from "./monitoring";
import { checkIdentity, type IdentityConfig } from "./identity";
import {
  aws_dynamodb as d,
  aws_lambda as l,
  aws_logs as logs,
  type aws_sns as sns,
  Tags,
  RemovalPolicy,
  Duration,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

export class ActorPort extends Construct {
  readonly monitoring?: ReturnType<typeof createMonitoring>;
  readonly worker: l.Function;
  readonly table: d.Table;
  constructor(
    scope: Construct,
    id: string,
    options: {
      entry: string;
      memoryMiB?: number;
      disposable?: boolean;
      identity?: IdentityConfig;
      observability?: boolean;
      auditStream?: boolean;
      alarmTopic?: sns.ITopic;
      tags?: Record<string, string>;
    },
  ) {
    super(scope, id);
    const {
      disposable = false,
      identity: config,
      observability = false,
      auditStream = false,
      alarmTopic,
      tags,
    } = options;
    if (typeof auditStream !== "boolean")
      throw Error("auditStream must be a boolean");
    if (typeof observability !== "boolean")
      throw Error("observability must be a boolean");
    if (alarmTopic && !observability)
      throw Error("alarmTopic requires observability");
    for (const [name, value] of Object.entries(tags ?? {}))
      Tags.of(this).add(name, value);
    if (
      config !== undefined &&
      (!config || typeof config !== "object" || Array.isArray(config))
    )
      throw Error("Invalid identity configuration");
    const identity = config && {
      issuer: config.issuer,
      audience: config.audience,
      jwksUri: config.jwksUri,
    };
    if (typeof disposable !== "boolean")
      throw Error("disposable must be a boolean");
    if (!disposable && !identity)
      throw Error("Retained stacks require identity configuration");
    if (identity) checkIdentity(identity);
    const removalPolicy = disposable
      ? RemovalPolicy.DESTROY
      : RemovalPolicy.RETAIN;
    const type = d.AttributeType.STRING;
    this.table = new d.Table(this, identity ? "TenantHistory" : "History", {
      ...(auditStream ? { stream: d.StreamViewType.NEW_IMAGE } : {}),
      partitionKey: { name: "actor", type },
      sortKey: { name: "k", type },
      billingMode: d.BillingMode.PAY_PER_REQUEST,
      deletionProtection: !disposable,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: !disposable,
      },
      removalPolicy,
    });
    const folder = mkdtempSync(join(tmpdir(), "actorport-build-"));
    try {
      buildSync({
        stdin: {
          contents: [
            "const def=require(" +
              JSON.stringify(resolve(options.entry)) +
              ").default;",
            "const {execute}=require(" +
              JSON.stringify(require.resolve("./service")) +
              ");",
            "const {CloudStore}=require(" +
              JSON.stringify(require.resolve("./aws")) +
              ");",
            observability
              ? "const observer=require(" +
                JSON.stringify(require.resolve("./exporters")) +
                ").cloudObserver;"
              : "const observer=undefined;",
            identity
              ? "const authorize=require(" +
                JSON.stringify(require.resolve("./identity")) +
                ").authorizer(JSON.parse(process.env.ACTOR_IDENTITY));exports.handler=async input=>execute(new CloudStore(),def,await authorize(input),observer);"
              : "exports.handler=input=>execute(new CloudStore(),def,input,observer);",
          ].join("\n"),
          resolveDir: process.cwd(),
        },
        platform: "node",
        target: "node24",
        bundle: true,
        outfile: join(folder, "index.js"),
      });
      this.worker = new l.Function(this, "Worker", {
        runtime: l.Runtime.NODEJS_24_X,
        handler: "index.handler",
        code: l.Code.fromAsset(folder),
        timeout: Duration.seconds(30),
        ...(observability ? { loggingFormat: l.LoggingFormat.TEXT } : {}),
        memorySize: options.memoryMiB ?? 2048,
        environment: {
          ACTOR_TABLE: this.table.tableName,
          ...(identity ? { ACTOR_IDENTITY: JSON.stringify(identity) } : {}),
        },
        logGroup: new logs.LogGroup(this, "Logs", {
          removalPolicy,
          retention: logs.RetentionDays.ONE_WEEK,
        }),
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    this.table.grant(
      this.worker,
      "dynamodb:GetItem",
      "dynamodb:Query",
      "dynamodb:PutItem",
    );
    if (observability)
      this.monitoring = createMonitoring(
        this,
        this.worker,
        this.table,
        alarmTopic,
      );
  }
}
