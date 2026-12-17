// Deployed only for the disposable, tagged, one-object rehearsal.
const {
  S3Client,
  ListObjectVersionsCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const {
  CloudFormationClient,
  DescribeStacksCommand,
  DeleteStackCommand,
} = require("@aws-sdk/client-cloudformation");
async function cleanup(config, s3, cf, now) {
  const { stack, name, bucket, key, version, owner, until, cleaner } = config;
  if (
    !/^ActorPortArchive[a-f0-9]{12}$/.test(name) ||
    !stack.includes(":stack/" + name + "/") ||
    !cleaner.includes(":stack/" + name + "Expiry/") ||
    !Number.isFinite(until) ||
    !version ||
    version === "null"
  )
    throw Error("Invalid trial configuration");
  const describe = async (StackName) =>
    (await cf.send(new DescribeStacksCommand({ StackName }))).Stacks[0];
  const live = await describe(stack);
  if (
    live.StackId !== stack ||
    !live.Tags.some(
      (t) => t.Key === "ActorPortArchiveTrial" && t.Value === name,
    ) ||
    !live.Outputs.some(
      (o) => o.OutputKey === "Bucket" && o.OutputValue === bucket,
    )
  )
    throw Error("Stack identity changed");
  const params = { Bucket: bucket, ExpectedBucketOwner: owner };
  async function single() {
    const result = await s3.send(new ListObjectVersionsCommand(params));
    const objects = result.Versions ?? [];
    if (
      result.IsTruncated ||
      result.DeleteMarkers?.length ||
      objects.length > 1 ||
      objects.some(
        (o) => o.Key !== key || o.VersionId !== version || !o.IsLatest,
      )
    )
      throw Error("Unexpected archive contents");
    return objects.length;
  }
  if (await single()) {
    const target = { ...params, Key: key, VersionId: version };
    const head = await s3.send(new HeadObjectCommand(target));
    if (head.VersionId !== version || head.ObjectLockLegalHoldStatus === "ON")
      throw Error("Archive version changed or held");
    if (now <= until) return "retained";
    if (
      head.ObjectLockRetainUntilDate &&
      !(new Date(head.ObjectLockRetainUntilDate).getTime() < now)
    )
      throw Error("Retention extended");
    await s3.send(new DeleteObjectCommand(target));
  }
  if (now <= until || (await single())) throw Error("Cleanup not safe");
  await cf.send(new DeleteStackCommand({ StackName: stack }));
  return "deleting";
}
exports.cleanup = cleanup;
exports.handler = async () => {
  const config = JSON.parse(process.env.TRIAL);
  const cf = new CloudFormationClient({});
  const result = await cleanup(config, new S3Client({}), cf, Date.now());
  if (result === "deleting")
    await cf.send(new DeleteStackCommand({ StackName: config.cleaner }));
  return result;
};
