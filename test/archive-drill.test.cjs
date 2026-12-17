const { test } = require("node:test");
const assert = require("node:assert/strict");
const { App } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { create } = require("../ops/archive/stack.cjs");
const { run, objectKey } = require("../ops/archive/drill.cjs");
const { generateKeyPairSync, sign } = require("node:crypto");
const { canonical, digest, inspect } = require("../dist");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const name = "ActorPortArchive123456789abc",
  account = "000000000000";
test("isolated archive stack signs stream records and tears down after one day of retention", () => {
  const app = new App();
  const template = Template.fromStack(create(app, name));
  template.hasResource("AWS::DynamoDB::Table", {
    DeletionPolicy: "Delete",
    Properties: { StreamSpecification: { StreamViewType: "NEW_IMAGE" } },
  });
  template.hasResource("AWS::S3::Bucket", {
    DeletionPolicy: "Delete",
    Properties: {
      ObjectLockEnabled: true,
      ObjectLockConfiguration: {
        Rule: { DefaultRetention: { Days: 1, Mode: "COMPLIANCE" } },
      },
    },
  });
  template.hasResource("AWS::KMS::Key", {
    DeletionPolicy: "Delete",
    Properties: { PendingWindowInDays: 7, KeyUsage: "SIGN_VERIFY" },
  });
  for (const group of Object.values(
    template.findResources("AWS::Logs::LogGroup"),
  ))
    assert.equal(group.DeletionPolicy, "Delete");
});
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ap-archive-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const arn = (service) =>
    "arn:aws:" + service + ":ap-northeast-2:" + account + ":";
  const conf = {
    StackArn: arn("cloudformation") + "stack/" + name + "/unique",
    KeyArn: arn("kms") + "key/test",
    Worker: arn("lambda") + "function:" + name.slice(0, 26) + "-Lambda",
    Bucket: name.slice(0, 25).toLowerCase() + "-bucket",
    Table: name + "-table",
    Signer: "signer",
  };
  const stack = {
    StackId: conf.StackArn,
    StackName: name,
    StackStatus: "CREATE_COMPLETE",
    Tags: [{ Key: "ActorPortArchiveTrial", Value: name }],
    Outputs: Object.entries(conf).map(([OutputKey, OutputValue]) => ({
      OutputKey,
      OutputValue,
    })),
  };
  const json = (file, value) =>
    fs.writeFileSync(path.join(folder, file), JSON.stringify(value));
  json("outputs.json", { [name]: conf });
  const state = {
    versions: [],
    writes: [],
    stack,
    conf,
    until: Date.now() + 86400000,
  };
  const version = { Key: objectKey(name), VersionId: "pinned", IsLatest: true };
  function aws(service, op, ...args) {
    switch (op) {
      case "get-caller-identity":
        return { Account: account };
      case "describe-stacks":
        return { Stacks: [stack] };
      case "list-object-versions":
        return { Versions: state.versions };
      case "head-object":
        return {
          ObjectLockRetainUntilDate: new Date(state.until).toISOString(),
          ObjectLockMode: "COMPLIANCE",
          VersionId: "pinned",
        };
      case "delete-object":
        state.versions = [];
        break;
      case "delete-stack":
      case "wait":
        break;
      default:
        throw Error("Unexpected AWS call");
    }
    state.writes.push([op, ...args]);
  }
  return {
    state,
    folder,
    version,
    aws,
    run: (action, client = aws) => run({ folder, name, action, aws: client }),
  };
}
test("cleanup accepts an empty stack and targets its exact ARN", async (t) => {
  const f = fixture(t);
  await f.run("cleanup");
  assert.deepEqual(f.state.writes, [
    ["delete-stack", "--stack-name", f.state.conf.StackArn],
    ["wait", "stack-delete-complete", "--stack-name", f.state.conf.StackArn],
  ]);
});
test("cleanup refuses live retention, extra versions, unrelated objects and replacement stacks", async (t) => {
  const f = fixture(t);
  for (const versions of [
    [f.version],
    [f.version, f.version],
    [{ ...f.version, Key: "unexpected" }],
  ]) {
    f.state.versions = versions;
    await assert.rejects(f.run("cleanup"));
  }
  f.state.stack.StackId += "replaced";
  await assert.rejects(f.run("cleanup"), /identity/);
  assert.deepEqual(f.state.writes, []);
});
test("prove checks the retrieved KMS public key against the archived version and permits only expired cleanup", async (t) => {
  const f = fixture(t);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const data = {
    actor: name,
    id: "trial-1",
    caller: "synthetic",
    time: new Date().toISOString(),
    attempt: "unique",
    version: 1,
    command: { add: 7 },
    state: 7,
    previous: "",
    code: "counter-1",
  };
  const entry = { ...data, hash: digest(data) };
  const head = inspect([entry]);
  const proof = {
    ...head,
    signature: sign(
      "sha256",
      Buffer.from("ActorPort/checkpoint/v1\n" + canonical(head)),
      privateKey,
    ).toString("base64"),
  };
  const mock = (s, op, ...args) => {
    switch (op) {
      case "get-public-key":
        return {
          KeyId: f.state.conf.KeyArn,
          SigningAlgorithms: ["RSASSA_PKCS1_V1_5_SHA_256"],
          PublicKey: publicKey
            .export({ type: "spki", format: "der" })
            .toString("base64"),
        };
      case "invoke":
        fs.writeFileSync(args.at(-1), JSON.stringify(entry));
        f.state.versions = [f.version];
        return { StatusCode: 200 };
      case "get-object":
        fs.writeFileSync(args.at(-1), JSON.stringify(proof));
        return f.aws(s, "head-object");
      default:
        return f.aws(s, op, ...args);
    }
  };
  assert.equal((await f.run("prove", mock)).verified, true);
  proof.signature = "forged";
  await assert.rejects(f.run("prove", mock), /signature/);
  f.state.until = Date.now() - 1000;
  await f.run("cleanup");
  assert.deepEqual(f.state.writes[0].slice(-2), ["--version-id", "pinned"]);
});
