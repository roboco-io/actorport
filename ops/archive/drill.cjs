const fs = require("node:fs");
const path = require("node:path");
const { createPublicKey } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { digest, inspect } = require("../../dist");
const { verifyArchivedHistory } = require("../../dist/audit");
const region = "ap-northeast-2";
function check(condition, message) {
  if (!condition) throw Error(message);
}
function validateName(name) {
  check(
    /^ActorPortArchive[a-f0-9]{12}$/.test(name),
    "Use ActorPortArchive plus twelve lowercase hex digits",
  );
}
function bind(name, conf, account, stack) {
  validateName(name);
  check(/^\d{12}$/.test(account), "Unexpected account");
  const prefix =
    "arn:aws:cloudformation:" + region + ":" + account + ":stack/" + name + "/";
  check(
    stack.StackName === name &&
      stack.StackId === conf.StackArn &&
      stack.StackId.startsWith(prefix) &&
      stack.Tags?.some(
        (t) => t.Key === "ActorPortArchiveTrial" && t.Value === name,
      ),
    "Trial stack identity mismatch",
  );
  const outputs = Object.fromEntries(
    stack.Outputs.map((o) => [o.OutputKey, o.OutputValue]),
  );
  for (const k of ["StackArn", "Worker", "Bucket", "KeyArn", "Table", "Signer"])
    check(
      typeof conf[k] === "string" && conf[k] && conf[k] === outputs[k],
      "Output mismatch: " + k,
    );
  // CloudFormation truncates stack prefixes to fit service name limits.
  const generated = (id, prefix) =>
    [prefix, prefix.slice(0, 25), prefix.slice(0, 26)].some((part) =>
      id.startsWith(part + "-"),
    );
  check(
    conf.KeyArn.startsWith("arn:aws:kms:" + region + ":" + account + ":key/") &&
      conf.Worker.startsWith(
        "arn:aws:lambda:" + region + ":" + account + ":function:",
      ) &&
      generated(conf.Worker.split(":").at(-1), name) &&
      conf.Table.startsWith(name + "-") &&
      generated(conf.Bucket, name.toLowerCase()),
    "Unexpected trial resources",
  );
}
const objectKey = (name) =>
  "checkpoints/" + digest(name) + "/0000000000000001.json";
function singleVersion(list, name) {
  const versions = list.Versions ?? [];
  check(
    !list.IsTruncated &&
      !list.NextToken &&
      !list.DeleteMarkers?.length &&
      versions.length <= 1,
    "Unexpected versions or delete markers",
  );
  const item = versions[0];
  if (item)
    check(
      item.Key === objectKey(name) &&
        item.VersionId &&
        item.VersionId !== "null" &&
        item.IsLatest,
      "Unexpected object",
    );
  return item;
}
function cli(...args) {
  return JSON.parse(
    execFileSync(
      "aws",
      [
        "--profile",
        "roboco",
        "--region",
        region,
        "--no-cli-pager",
        "--output",
        "json",
        ...args,
      ],
      { encoding: "utf8", timeout: 600000 },
    ) || "{}",
  );
}
async function run({ action, name, folder, aws = cli }) {
  validateName(name);
  check(
    ["prove", "status", "cleanup"].includes(action),
    "Use prove, status or cleanup",
  );
  const file = (s) => path.join(folder, s);
  const read = (s) => JSON.parse(fs.readFileSync(file(s), "utf8"));
  const save = (s, v) =>
    fs.writeFileSync(file(s), JSON.stringify(v, null, 2) + "\n", {
      mode: 0o600,
    });
  const conf = read("outputs.json")[name];
  const account = aws("sts", "get-caller-identity").Account;
  const target = ["--stack-name", conf.StackArn];
  const stack = aws("cloudformation", "describe-stacks", ...target).Stacks[0];
  bind(name, conf, account, stack);
  const bucket = ["--bucket", conf.Bucket, "--expected-bucket-owner", account];
  const list = () =>
    singleVersion(aws("s3api", "list-object-versions", ...bucket), name);
  if (action === "prove") {
    check(stack.StackStatus === "CREATE_COMPLETE", "Expected a fresh stack");
    const publicKey = aws("kms", "get-public-key", "--key-id", conf.KeyArn);
    check(
      publicKey.KeyId === conf.KeyArn &&
        publicKey.SigningAlgorithms.includes("RSASSA_PKCS1_V1_5_SHA_256"),
      "Unexpected KMS key",
    );
    const pem = createPublicKey({
      key: Buffer.from(publicKey.PublicKey, "base64"),
      format: "der",
      type: "spki",
    }).export({ type: "spki", format: "pem" });
    const request = {
      op: "call",
      actor: name,
      id: "trial-1",
      command: { add: 7 },
      caller: "synthetic",
    };
    function send() {
      const response = aws(
        "lambda",
        "invoke",
        "--function-name",
        conf.Worker,
        "--cli-binary-format",
        "raw-in-base64-out",
        "--payload",
        JSON.stringify(request),
        file("reply.json"),
      );
      check(
        !response.FunctionError && response.StatusCode === 200,
        "Worker failed",
      );
      return read("reply.json");
    }
    const entry = send();
    check(
      entry.actor === name &&
        entry.id === request.id &&
        entry.version === 1 &&
        entry.state === 7,
      "Unexpected synthetic result",
    );
    const expected = inspect([entry]);
    check(
      send().hash === expected.hash,
      "Retry did not return the original transition",
    );
    save("expected.json", expected);
    save("entries.json", [entry]);
    fs.writeFileSync(file("public.pem"), pem);
    let object = list();
    for (let i = 0; !object && i < 36; i++) {
      await wait(5000);
      object = list();
    }
    check(
      object,
      "No retained proof yet. Check the signer and rerun prove with this stack.",
    );
    const response = aws(
      "s3api",
      "get-object",
      ...bucket,
      "--key",
      object.Key,
      "--version-id",
      object.VersionId,
      file("proof.json"),
    );
    const until = Date.parse(response.ObjectLockRetainUntilDate);
    check(
      response.VersionId === object.VersionId &&
        response.ObjectLockMode === "COMPLIANCE" &&
        until > Date.now(),
      "Missing compliance retention",
    );
    verifyArchivedHistory([entry], read("proof.json"), pem, expected);
    const evidence = {
      versionId: object.VersionId,
      retainUntil: new Date(until).toISOString(),
      verified: true,
    };
    save("evidence.json", evidence);
    return evidence;
  }
  const object = list();
  const selector = object && [
    ...bucket,
    "--key",
    object.Key,
    "--version-id",
    object.VersionId,
  ];
  let until;
  if (object) {
    const head = aws("s3api", "head-object", ...selector);
    check(head.VersionId === object.VersionId, "Version mismatch");
    const evidence = fs.existsSync(file("evidence.json"))
      ? read("evidence.json")
      : null;
    if (evidence)
      check(evidence.versionId === object.VersionId, "Evidence mismatch");
    until = Date.parse(head.ObjectLockRetainUntilDate ?? evidence?.retainUntil);
    check(
      Number.isFinite(until) &&
        (head.ObjectLockMode === "COMPLIANCE" ||
          (!head.ObjectLockMode && evidence?.verified)),
      "Unknown retention",
    );
  }
  if (action === "status")
    return {
      versions: object ? 1 : 0,
      retainUntil: object ? new Date(until).toISOString() : null,
    };
  check(
    ["CREATE_COMPLETE", "DELETE_FAILED"].includes(stack.StackStatus),
    "Unsafe stack status",
  );
  if (object) {
    check(until < Date.now(), "Compliance retention is still active");
    aws("s3api", "delete-object", ...selector);
  }
  check(!list(), "Bucket not empty");
  aws("cloudformation", "delete-stack", ...target);
  aws("cloudformation", "wait", "stack-delete-complete", ...target);
  return { stackDeleted: true, keyDeletionWindowDays: 7 };
}
module.exports = { run, bind, singleVersion, validateName, objectKey };
if (require.main === module) {
  process.umask(0o077);
  const [action, name, confirmation, exact] = process.argv.slice(2);
  validateName(name);
  if (action !== "status")
    check(
      confirmation === "--confirm" && exact === name,
      "Use --confirm with the exact trial name",
    );
  run({ action, name, folder: path.join(".actorport", name) })
    .then((x) => console.log(JSON.stringify(x)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
