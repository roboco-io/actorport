const { test } = require("node:test");
const assert = require("node:assert/strict");
const { accept } = require("../ops/pilot/consumer.cjs");
test("queue redelivery validates the durable receipt instead of overwriting it", async () => {
  const input = {
    label: "negative",
    ticket: "ticket-14",
    claim: "12345678-1234-1234-1234-abcdef123456",
  };
  let saved;
  const store = {
    async send(cmd) {
      if (cmd.constructor.name === "GetItemCommand") return { Item: saved };
      assert.equal(
        cmd.input.ConditionExpression,
        "attribute_not_exists(claim)",
      );
      if (saved)
        throw Object.assign(Error("duplicate"), {
          name: "ConditionalCheckFailedException",
        });
      saved = cmd.input.Item;
    },
  };
  await accept(input, store);
  await accept(input, store);
  saved.destination.S = "unexpected";
  await assert.rejects(accept(input, store), /Mismatched/);
  await assert.rejects(
    accept({ ...input, ticket: "real" }, store),
    /synthetic/,
  );
});
test("the disposable pilot synthesizes an isolated queue and two tables", (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const folder = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "ap-synth-"),
  );
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const name = "ActorPortPilot123456789abc";
  require("node:child_process").execFileSync(
    process.execPath,
    ["ops/pilot/stack.cjs"],
    { env: { ...process.env, AP_PILOT: name, CDK_OUTDIR: folder } },
  );
  const template = JSON.parse(
    fs.readFileSync(path.join(folder, name + ".template.json")),
  );
  assert.deepEqual(Object.keys(template.Outputs).sort(), [
    "Actors",
    "Receipts",
    "Review",
    "Stack",
  ]);
  const resources = Object.values(template.Resources);
  const tables = resources.filter((x) => x.Type === "AWS::DynamoDB::Table");
  assert.equal(tables.length, 2);
  assert.ok(tables.every((t) => t.DeletionPolicy === "Delete"));
  assert.equal(
    resources.filter(
      (x) => x.Type === "AWS::SQS::Queue" && x.Properties.FifoQueue,
    ).length,
    2,
  );
});
