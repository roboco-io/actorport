const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync, randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
const { CloudStore } = require("../../dist/aws");
const {
  checkSource,
  checkpoint,
  checkReceipts,
  digest,
  replay,
} = require("../../dist");
const {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminInitiateAuthCommand,
  AdminSetUserPasswordCommand,
} = require("../../.actorport/identity/node_modules/@aws-sdk/client-cognito-identity-provider");

function binding(name, stack, conf) {
  assert.match(name, /^ActorPortIdentity[a-f0-9]{12}$/);
  assert.equal(stack.StackName, name);
  assert.equal(stack.StackStatus, "CREATE_COMPLETE");
  assert.equal(stack.StackId, conf.StackArnValue);
  assert.ok(
    stack.Tags.some(
      (t) => t.Key === "ActorPortIdentityTrial" && t.Value === name,
    ),
  );
  assert.deepEqual(
    Object.fromEntries(stack.Outputs.map((o) => [o.OutputKey, o.OutputValue])),
    conf,
  );
  assert.notEqual(conf.DestinationTableValue, conf.SourceTableValue);
  assert.notEqual(conf.DestinationValue, conf.SourceValue);
}

async function run() {
  const name = readFileSync(".actorport/identity/name", "utf8").trim();
  assert.match(name, /^ActorPortIdentity[a-f0-9]{12}$/);
  assert.equal(process.env.AWS_REGION, "ap-northeast-2");
  assert.ok(process.env.AWS_PROFILE);
  const conf = require("../../.actorport/identity/outputs.json")[name];
  const stack = JSON.parse(
    execFileSync("aws", [
      "cloudformation",
      "describe-stacks",
      "--stack-name",
      name,
      "--output",
      "json",
    ]),
  ).Stacks[0];
  binding(name, stack, conf);
  const cognito = new CognitoIdentityProviderClient({});
  const lambda = new LambdaClient({});
  async function auth(Username) {
    const Password = randomBytes(28).toString("hex") + "!Aa7";
    const user = { Username, UserPoolId: conf.PoolValue };
    await cognito.send(
      new AdminCreateUserCommand({ ...user, MessageAction: "SUPPRESS" }),
    );
    await cognito.send(
      new AdminSetUserPasswordCommand({ ...user, Password, Permanent: true }),
    );
    const token = (
      await cognito.send(
        new AdminInitiateAuthCommand({
          UserPoolId: conf.PoolValue,
          ClientId: conf.ClientValue,
          AuthFlow: "ADMIN_USER_PASSWORD_AUTH",
          AuthParameters: { USERNAME: Username, PASSWORD: Password },
        }),
      )
    ).AuthenticationResult.AccessToken;
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url"));
    assert.equal(payload.token_use, "access");
    assert.equal(payload.aud, conf.ClientValue);
    return token;
  }
  const red = await auth("red"),
    blue = await auth("blue"),
    reader = await auth("reader");
  const source = conf.SourceValue,
    dest = conf.DestinationValue;
  async function request(worker, token, op = "call", actor = "counter") {
    const input = {
      op,
      token,
      actor,
      id: "one",
      command: { add: 7 },
      caller: "client-label",
      tenant: "blue",
    };
    const r = await lambda.send(
      new InvokeCommand({
        FunctionName: worker,
        Payload: Buffer.from(JSON.stringify(input)),
      }),
    );
    const body = JSON.parse(Buffer.from(r.Payload));
    if (r.FunctionError)
      throw Error(
        body.errorMessage === "Unauthorized" ? "Unauthorized" : "Worker error",
      );
    return body;
  }
  const id = "tenant:red/counter";
  const c = JSON.parse(Buffer.from(red.split(".")[1], "base64url"));
  const original = await request(source, red);
  assert.equal(original.actor, id);
  assert.equal(original.caller, "subject:" + digest([c.iss, "red", c.sub]));
  assert.equal(original.state, 7);
  assert.deepEqual(await request(source, red), original);
  for (const args of [
    [reader],
    [reader, "attempts"],
    [red, "history", "another"],
    [null],
    [red.slice(0, -12) + "ABCDEFGHIJKL"],
  ]) {
    await assert.rejects(request(source, ...args), { message: "Unauthorized" });
  }
  assert.deepEqual(await request(source, blue, "history"), []);
  assert.deepEqual(await request(source, blue, "attempts"), []);
  const records = await request(source, reader, "history");
  assert.equal(records.length, 1);
  const attempts = await request(source, red, "attempts");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const proof = checkpoint(records, privateKey);
  const head = checkSource(id, records, proof, publicKey, attempts);
  assert.deepEqual(await request(source, red, "check-receipts"), head);
  console.log(
    "Access token verified, five denials, tenant isolation and source proof passed",
  );
  const src = new CloudStore(conf.SourceTableValue),
    dst = new CloudStore(conf.DestinationTableValue);
  assert.equal((await request(dest, red, "check-empty")).empty, true);
  // This bounded fixture contains exactly one actor with no messages or payloads.
  const items = {};
  for (const p of ["v", "a", "i", "c"])
    await src.list(id, p, false, (key, row) => {
      items[key] = row;
    });
  assert.ok(Object.keys(items).length <= 100);
  assert.ok(await dst.insert(id, items));
  assert.deepEqual(await checkReceipts(dst, id), head);
  assert.deepEqual(
    checkSource(
      id,
      await request(dest, red, "history"),
      proof,
      publicKey,
      await request(dest, red, "attempts"),
    ),
    head,
  );
  assert.deepEqual(await request(dest, red), original);
  assert.deepEqual(await request(dest, blue, "history"), []);
  await assert.rejects(request(dest, reader), { message: "Unauthorized" });
  // Route only a duplicate at the destination. No divergent commits to reconcile.
  assert.deepEqual(await request(source, red), original);
  assert.deepEqual(await request(source, red, "check-receipts"), head);
  assert.deepEqual(await request(dest, red, "check-receipts"), head);
  const state = replay(
    { version: "counter-1", initial: 0, reduce: (s, c) => s + c.add },
    await request(source, red, "history"),
  );
  assert.equal(state, 7);
  console.log(
    "Cutover and duplicate-only rollback passed. Version 1, state 7, six denials total.",
  );
}
module.exports = { binding };
if (require.main === module)
  run().catch((e) => {
    console.error(
      e.name,
      e.stack?.split("\n").find((l) => l.includes("prove.cjs:")),
    );
    process.exitCode = 1;
  });
