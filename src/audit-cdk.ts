import {
  CfnOutput,
  Stack,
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
  aws_sqs as sqs,
  aws_sns as sns,
  aws_cloudwatch_actions as actions,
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
  readonly failures: sqs.Queue;
  readonly failureAlarm: cw.Alarm;
  constructor(
    scope: Construct,
    id: string,
    options: {
      table: d.ITable;
      retentionDays: number;
      alarmTopic?: sns.ITopic;
    },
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
    const worker = bindSigner(
      this,
      table,
      {
        bucket: this.bucket.bucketName,
        keyArn: this.key.keyArn,
        retentionDays,
      },
      options.alarmTopic,
    );
    this.failures = worker.failures;
    this.failureAlarm = worker.failureAlarm;
    this.signer = worker.signer;
    this.lagAlarm = worker.lagAlarm;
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
  }
}

type Destination = {
  bucket: string;
  keyArn: string;
  retentionDays: number;
  owner: string;
};
function bindSigner(
  parent: Construct,
  table: d.ITable,
  {
    keyArn,
    bucket,
    owner,
    retentionDays,
  }: Omit<Destination, "owner"> & { owner?: string },
  topic?: sns.ITopic,
  role?: iam.IRole,
) {
  let signer: l.Function;
  const folder = mkdtempSync(join(tmpdir(), "actorport-signer-"));
  try {
    buildSync({
      entryPoints: [require.resolve("./audit")],
      platform: "node",
      target: "node24",
      bundle: true,
      outfile: join(folder, "index.js"),
    });
    signer = new l.Function(parent, "Signer", {
      role,
      runtime: l.Runtime.NODEJS_24_X,
      handler: "index.handler",
      code: l.Code.fromAsset(folder),
      memorySize: 512,
      timeout: Duration.seconds(60),
      logGroup: new logs.LogGroup(parent, "SignerLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
      }),
      environment: {
        ARCHIVE_BUCKET: bucket,
        SIGNING_KEY: keyArn,
        ...(owner ? { ARCHIVE_OWNER: owner } : {}),
        RETENTION_DAYS: String(retentionDays),
      },
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  if (role) signer.logGroup.grantWrite(role);
  const failures = new sqs.Queue(parent, "FailedBatches", {
    retentionPeriod: Duration.days(14),
    encryption: sqs.QueueEncryption.SQS_MANAGED,
  });
  signer.addEventSource(
    new sources.DynamoEventSource(table, {
      startingPosition: l.StartingPosition.TRIM_HORIZON,
      batchSize: 5,
      bisectBatchOnError: true,
      retryAttempts: 5,
      maxRecordAge: Duration.hours(6),
      onFailure: new sources.SqsDlq(failures),
      filters: [
        l.FilterCriteria.filter({
          eventName: l.FilterRule.isEqual("INSERT"),
          dynamodb: { NewImage: { k: { S: l.FilterRule.beginsWith("v") } } },
        }),
      ],
    }),
  );
  const lagAlarm = new cw.Alarm(parent, "StreamLag", {
    metric: signer.metric("IteratorAge", {
      statistic: "Maximum",
      period: Duration.minutes(1),
    }),
    evaluationPeriods: 1,
    threshold: 300000,
    treatMissingData: cw.TreatMissingData.NOT_BREACHING,
  });

  const failureAlarm = new cw.Alarm(parent, "FailedArchiveBatches", {
    metric: failures.metricApproximateNumberOfMessagesVisible({
      period: Duration.minutes(1),
      statistic: "Maximum",
    }),
    threshold: 1,
    comparisonOperator:
      cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    evaluationPeriods: 1,
    treatMissingData: cw.TreatMissingData.NOT_BREACHING,
  });
  if (topic)
    for (const alarm of [lagAlarm, failureAlarm])
      alarm.addAlarmAction(new actions.SnsAction(topic));
  return { signer, lagAlarm, failures, failureAlarm };
}

const signCondition = {
  StringEquals: { "kms:SigningAlgorithm": "RSASSA_PKCS1_V1_5_SHA_256" },
};
const readback = [
  "s3:GetObject",
  "s3:GetObjectVersion",
  "s3:GetObjectRetention",
];
const writeCondition = { StringEquals: { "s3:if-none-match": "*" } };
function checkAccounts(stack: Stack, other: string, days: number) {
  if (
    !/^[0-9]{12}$/.test(stack.account) ||
    !/^[0-9]{12}$/.test(other) ||
    stack.account === other
  )
    throw Error("Use distinct explicit source and vault accounts");
  if (!Number.isSafeInteger(days) || days < 1 || days > 36500)
    throw Error("Invalid retention");
}

export class CustodyVault extends Construct {
  readonly bucket: s3.Bucket;
  readonly key: kms.Key;
  constructor(
    parent: Construct,
    id: string,
    options: { publisherRoleArn: string; retentionDays: number },
  ) {
    super(parent, id);
    const { publisherRoleArn, retentionDays } = options;
    const role = /^arn:aws:iam::([0-9]{12}):role\/[a-zA-Z0-9_+=,.@\/-]+$/.exec(
      publisherRoleArn,
    );
    if (!role) throw Error("Use a concrete source IAM role ARN");
    checkAccounts(Stack.of(this), role[1], retentionDays);
    const principals = [new iam.ArnPrincipal(publisherRoleArn)];
    this.bucket = new s3.Bucket(this, "Evidence", {
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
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
    this.key.addToResourcePolicy(
      new iam.PolicyStatement({
        principals,
        actions: ["kms:Sign"],
        resources: ["*"],
        conditions: signCondition,
      }),
    );
    const resources = [this.bucket.arnForObjects("checkpoints/*")];
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals,
        resources,
        actions: ["s3:PutObject"],
        conditions: {
          ...writeCondition,
          Bool: { "aws:SecureTransport": "true" },
        },
      }),
    );
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        principals,
        resources,
        actions: readback,
        conditions: { Bool: { "aws:SecureTransport": "true" } },
      }),
    );
    new CfnOutput(this, "Bucket", { value: this.bucket.bucketName });
    new CfnOutput(this, "KeyArn", { value: this.key.keyArn });
  }
}

export class CustodyPublisher extends Construct {
  readonly role: iam.Role;
  readonly signer?: l.Function;
  readonly lagAlarm?: cw.Alarm;
  readonly failures?: sqs.Queue;
  readonly failureAlarm?: cw.Alarm;
  constructor(
    parent: Construct,
    id: string,
    {
      table,
      destination,
      alarmTopic,
    }: { table: d.ITable; destination?: Destination; alarmTopic?: sns.ITopic },
  ) {
    super(parent, id);
    if (!table.tableStreamArn)
      throw Error("Enable NEW_IMAGE streams for the actor table");
    this.role = new iam.Role(this, "PublisherRole", {
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
    });
    new CfnOutput(this, "RoleArn", { value: this.role.roleArn });
    if (!destination) return;
    const { owner, bucket, keyArn, retentionDays } = destination;
    const stack = Stack.of(this);
    checkAccounts(stack, owner, retentionDays);
    const key =
      /^arn:aws:kms:([a-z0-9-]+):([0-9]{12}):key\/[a-f0-9-]{36}$/.exec(keyArn);
    if (
      !key ||
      key[1] !== stack.region ||
      key[2] !== owner ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
    )
      throw Error("Invalid vault destination");
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["kms:Sign"],
        resources: [keyArn],
        conditions: signCondition,
      }),
    );
    const resources = ["arn:aws:s3:::" + bucket + "/checkpoints/*"];
    this.role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObject"],
        resources,
        conditions: writeCondition,
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({ actions: readback, resources }),
    );
    const { signer, lagAlarm, failures, failureAlarm } = bindSigner(
      this,
      table,
      destination,
      alarmTopic,
      this.role,
    );
    this.failures = failures;
    this.failureAlarm = failureAlarm;
    this.signer = signer;
    this.lagAlarm = lagAlarm;
  }
}
