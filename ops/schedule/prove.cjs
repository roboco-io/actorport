const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const { CloudStore } = require("../../dist/aws");
const { history, checkReceipts, attempts } = require("../../dist");
const { cancel } = require("../../dist/delivery");
const { name, end } = require("../../.actorport/dispatch/config.json");
const { Worker, Table } = require("../../.actorport/dispatch/out.json")[name];
assert.match(name, /^ActorPortTimer[a-f0-9]{12}$/);
assert(Worker.startsWith(name + "-") && Table.startsWith(name + "-"));
assert.equal(process.env.AWS_REGION, "ap-northeast-2");
const client = new LambdaClient({ region: process.env.AWS_REGION });
const db = new CloudStore(Table);
async function send(id, dueAt, amount) {
  const request = {
    op: "call",
    actor: "demo",
    caller: "test",
    id,
    command: { amount, dueAt },
  };
  const r = await client.send(
    new InvokeCommand({
      FunctionName: Worker,
      Payload: Buffer.from(JSON.stringify(request)),
    }),
  );
  const entry = JSON.parse(Buffer.from(r.Payload).toString());
  if (r.FunctionError) throw Error(entry.errorMessage);
  return entry;
}
async function run() {
  assert(Date.now() + 180000 < end);
  assert.equal(await db.hasRecords("demo"), false);
  const dueAt = Date.now() + 75000;
  const cancelled = await send("cancel", dueAt, 100);
  assert.equal(await cancel(db, "demo", cancelled.version, 0), true);
  const committed = await send("live", dueAt, 7);
  assert.deepEqual(await send("live", dueAt, 7), committed);
  assert.equal((await db.pending("demo", 10)).length, 1);
  console.log("Pending timer and cancellation recorded", new Date(dueAt));
  for (let i = 0; i < 42; i++) {
    await wait(5000);
    if (!(await db.pending("demo", 10)).length) break;
  }
  const entries = await history(db, "totals");
  assert.equal(entries.length, 1);
  assert.equal(entries[0].state, 7);
  assert(Date.parse(entries[0].time) >= dueAt);
  assert.equal((await db.pending("demo", 10)).length, 0);
  assert.equal((await checkReceipts(db, "demo")).version, 2);
  assert.equal((await attempts(db, "demo")).length, 3);
  console.log(
    JSON.stringify({
      sourceVersions: 2,
      sourceAttempts: 3,
      pending: 0,
      recipientVersions: 1,
      state: 7,
      delayMs: Date.parse(entries[0].time) - dueAt,
    }),
  );
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
