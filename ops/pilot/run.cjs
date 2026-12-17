const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const { SQSClient, SendMessageCommand } = require("@aws-sdk/client-sqs");
const {
  DynamoDBClient,
  GetItemCommand,
  ScanCommand,
} = require("@aws-sdk/client-dynamodb");
const { CloudStore } = require("../../dist/aws");
const {
  AgentSession,
  PendingEffectError,
  playback,
} = require("../../dist/agents");
const { digest, history, checkpoint, verifyHistory } = require("../../dist");
const { provider } = require("../../examples/pilot/provider.cjs");
const name = process.env.AP_PILOT;
assert.match(name, /^ActorPortPilot[a-f0-9]{12}$/);
assert.equal(process.env.AWS_REGION, "ap-northeast-2");
const { Actors, Receipts, Review, Stack } =
  require("../../.actorport/pilot/outputs.json")[name];
assert(
  Stack.includes(":stack/" + name + "/") &&
    Actors.startsWith(name + "-") &&
    Receipts.startsWith(name + "-") &&
    Review.split("/")
      .at(-1)
      .startsWith(name + "-"),
);
const db = new CloudStore(Actors);
const ticket = "ticket-14";
const session = new AgentSession(db, ticket, "pilot");
const model = provider(true);
const request = model.effect(
  "My order arrived damaged and the service was awful.",
);
async function main() {
  const child = process.argv[2] === "dispatch";
  let extraCalls = 0;
  if (!child) {
    assert.equal(await db.hasRecords(ticket), false);
    const result = spawnSync(process.execPath, [__filename, "dispatch"], {
      encoding: "utf8",
      timeout: 160000,
    });
    assert.equal(result.status, 37, result.stderr);
  }
  const decision = await session.run(1, request, async (input) => {
    if (!child) throw Error("Model called twice");
    return model.infer(input);
  });
  assert.equal(decision.label, "negative");
  const tool = {
    kind: "tool",
    name: "review",
    input: { ticket, label: decision.label },
  };
  const send = () =>
    session.run(2, tool, async (input, claim) => {
      if (!child) {
        extraCalls++;
        throw Error("Tool called twice");
      }
      const queue = new SQSClient({});
      await queue.send(
        new SendMessageCommand({
          QueueUrl: Review,
          MessageBody: JSON.stringify({ ...input, claim }),
          MessageGroupId: ticket,
          MessageDeduplicationId: claim,
        }),
      );
      process.exit(37);
    });
  if (child) {
    await send();
    throw Error("Expected process termination");
  }
  const client = new DynamoDBClient({});
  const claim = (await session.turns())[1].claim;
  await assert.rejects(
    send(),
    (e) => e instanceof PendingEffectError && e.claim === claim,
  );
  let receipt;
  for (let i = 0; i < 45; i++) {
    receipt = (
      await client.send(
        new GetItemCommand({
          TableName: Receipts,
          Key: { claim: { S: claim } },
          ConsistentRead: true,
        }),
      )
    ).Item;
    if (receipt) break;
    await wait(2000);
  }
  assert.equal(receipt?.fingerprint.S, digest(tool.input));
  assert.equal(receipt.destination.S, "review");
  await session.settle(2, tool, claim, { destination: "review" });
  assert.deepEqual(await send(), { destination: "review" });
  assert.equal(extraCalls, 0);
  const rows = await history(db, ticket);
  const keys = generateKeyPairSync("ed25519");
  assert.equal(
    verifyHistory(rows, checkpoint(rows, keys.privateKey), keys.publicKey)
      .version,
    4,
  );
  const saved = playback(rows);
  assert.equal(saved[1].completion.origin, "reconciled");
  const queueItems = await client.send(
    new ScanCommand({
      TableName: Receipts,
      ConsistentRead: true,
      Select: "COUNT",
      Limit: 2,
    }),
  );
  assert.equal(queueItems.Count, 1);
  console.log(
    JSON.stringify({
      model: model.name || request.name,
      versions: rows.length,
      receipts: queueItems.Count,
      workerExit: 37,
      settlement: saved[1].completion.origin,
      verified: true,
    }),
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
