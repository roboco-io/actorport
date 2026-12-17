import {
  Duration,
  RemovalPolicy,
  aws_dynamodb as d,
  aws_kms as kms,
  aws_lambda as l,
  aws_lambda_event_sources as sources,
  aws_s3 as s3,
  aws_iam as iam,
  aws_cloudwatch as cw,
  aws_logs as logs,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export class AuditArchive extends Construct {
  readonly bucket: s3.Bucket;
  readonly key: kms.Key;
  readonly signer: l.Function;
  readonly lagAlarm: cw.Alarm;
  constructor(
    scope: Construct,
    id: string,
    options: { table: d.ITable; retentionDays: number },
  ) {
    super(scope, id);
    const { table, retentionDays } = options;
    if (!table.tableStreamArn)
      throw Error("Enable NEW_IMAGE streams for the actor table");
    if (
      !Number.isSafeInteger(retentionDays) ||
      retentionDays < 1 ||
      retentionDays > 36500
    )
      throw Error("Invalid retention");
    this.bucket = new s3.Bucket(this, "Archive", {
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.compliance(
        Duration.days(retentionDays),
      ),
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.key = new kms.Key(this, "SigningKey", {
      keySpec: kms.KeySpec.RSA_2048,
      keyUsage: kms.KeyUsage.SIGN_VERIFY,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const folder = mkdtempSync(join(tmpdir(), "actorport-signer-"));
    try {
      buildSync({
        entryPoints: [require.resolve("./audit")],
        platform: "node",
        target: "node24",
        bundle: true,
        outfile: join(folder, "index.js"),
      });
      this.signer = new l.Function(this, "Signer", {
        runtime: l.Runtime.NODEJS_24_X,
        handler: "index.handler",
        code: l.Code.fromAsset(folder),
        memorySize: 512,
        timeout: Duration.seconds(60),
        logGroup: new logs.LogGroup(this, "SignerLogs", {
          retention: logs.RetentionDays.ONE_MONTH,
        }),
        environment: {
          ARCHIVE_BUCKET: this.bucket.bucketName,
          SIGNING_KEY: this.key.keyArn,
          RETENTION_DAYS: String(retentionDays),
        },
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    this.key.grant(this.signer, "kms:Sign");
    this.signer.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "s3:PutObject",
          "s3:PutObjectRetention",
          "s3:GetObject",
          "s3:GetObjectVersion",
          "s3:GetObjectRetention",
        ],
        resources: [this.bucket.arnForObjects("checkpoints/*")],
      }),
    );
    this.signer.addEventSource(
      new sources.DynamoEventSource(table, {
        startingPosition: l.StartingPosition.TRIM_HORIZON,
        batchSize: 5,
        bisectBatchOnError: true,
        filters: [
          l.FilterCriteria.filter({
            eventName: l.FilterRule.isEqual("INSERT"),
            dynamodb: { NewImage: { k: { S: l.FilterRule.beginsWith("v") } } },
          }),
        ],
      }),
    );
    this.lagAlarm = new cw.Alarm(this, "StreamLag", {
      metric: this.signer.metric("IteratorAge", {
        statistic: "Maximum",
        period: Duration.minutes(1),
      }),
      evaluationPeriods: 1,
      threshold: 300000,
      treatMissingData: cw.TreatMissingData.NOT_BREACHING,
    });
  }
}
