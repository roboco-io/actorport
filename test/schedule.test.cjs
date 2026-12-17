const { test } = require("node:test");
const assert = require("node:assert/strict");
const { App, Stack } = require("aws-cdk-lib");
const { Template } = require("aws-cdk-lib/assertions");
const { ActorPort } = require("../dist/cdk");
const { DeliverySchedule, tick, startPoller } = require("../dist/schedule");
const { LocalStore } = require("../dist/local");
const { invoke, history } = require("../dist");
const source = {
  version: "out",
  initial: 0,
  reduce: (s) => s + 1,
  messages: (_, cmd) => [cmd],
};
const counter = { version: "counter", initial: 0, reduce: (s, c) => s + c };
test("an idle sender wakes without a new command, while a denied route stays pending", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const send = (s, to) =>
    invoke(
      db,
      source,
      s,
      "one",
      { to, command: 1, dueAt: Date.now() + 40 },
      "tester",
    );
  await send("blocked", "denied");
  await send("good", "allowed");
  const resolver = (to) => (to === "allowed" ? counter : undefined);
  assert.throws(
    () => startPoller(db, [], resolver, { intervalMs: 10 }),
    /sender/i,
  );
  const result = await tick(db, ["blocked", "good"], resolver, { now: 1 });
  assert.deepEqual(result, { failed: 0, delivered: 0 });
  let errors = 0;
  const stop = startPoller(db, ["blocked", "good"], resolver, {
    intervalMs: 30,
    onResult: (r) => {
      errors += r.failed;
    },
  });
  try {
    for (let i = 0; i < 100; i++) {
      await new Promise((r) => setTimeout(r, 20));
      if ((await history(db, "allowed")).length) break;
    }
  } finally {
    await stop();
  }
  assert.equal((await history(db, "allowed")).length, 1);
  assert.equal((await db.pending("good", 5)).length, 0);
  assert.equal((await db.pending("blocked", 5)).length, 1);
  assert.ok(errors > 0);
});
test("synthesizes a bounded independent dispatcher and keeps deletes off the ingress worker", () => {
  const stack = new Stack(new App(), "Scheduled");
  const runtime = new ActorPort(stack, "Trial", {
    entry: "examples/actor.ts",
    disposable: true,
  });
  const params = {
    table: runtime.table,
    senders: ["demo"],
    routes: "examples/delivery/routes.ts",
    minutes: 1,
  };
  assert.throws(
    () =>
      new DeliverySchedule(stack, "Bad", { ...params, senders: ["x", "x"] }),
    /sender/i,
  );
  const driver = new DeliverySchedule(stack, "Driver", params);
  const tpl = Template.fromStack(stack);
  tpl.resourceCountIs("AWS::Scheduler::Schedule", 1);
  const writers = Object.values(tpl.findResources("AWS::IAM::Policy")).filter(
    (p) => JSON.stringify(p).includes("dynamodb:DeleteItem"),
  );
  assert.equal(writers.length, 1);
  assert.equal(
    writers[0].Properties.Roles[0].Ref,
    stack.getLogicalId(driver.acknowledger.role.node.defaultChild),
  );
});
test("public commands cannot claim the driver's delivery namespace", async () => {
  const { execute } = require("../dist/service");
  const db = new LocalStore(":memory:");
  try {
    await assert.rejects(
      execute(db, counter, {
        op: "call",
        actor: "totals",
        id: "delivery:" + "a".repeat(64),
        caller: "test",
        command: 3,
      }),
      /Reserved delivery ID/,
    );
    assert.equal(await db.hasRecords("totals"), false);
  } finally {
    db.close();
  }
});
test("acknowledgement guard requires a durable delivery or cancellation and refuses unrelated keys", async (t) => {
  const { acknowledge } = require("../dist/delivery");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  await invoke(db, source, "demo", "one", { to: "target", command: 8 }, "test");
  const [key] = await db.pending("demo", 1);
  for (const [sender, k] of [
    ["other", key],
    ["demo", "v0000000000000001"],
    ["demo", key],
  ])
    await assert.rejects(acknowledge(db, ["demo"], sender, k));
  assert.equal((await db.pending("demo", 1)).length, 1);
  const dismiss = db.dismiss.bind(db);
  db.dismiss = async () => {};
  await tick(db, ["demo"], () => counter);
  db.dismiss = dismiss;
  await acknowledge(db, ["demo"], "demo", key);
  assert.deepEqual(await db.pending("demo", 1), []);
  assert.equal((await history(db, "demo")).length, 1);
});
test("an operator restores the denied first route before later work proceeds", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const sender = {
    ...source,
    messages: () => [
      { to: "first", command: 1 },
      { to: "second", command: 2 },
    ],
  };
  await invoke(db, sender, "demo", "one", 0, "operator");
  const broken = (name) => (name === "second" ? counter : undefined);
  assert.equal((await tick(db, ["demo"], broken)).failed, 1);
  assert.equal((await history(db, "second")).length, 0);
  const repaired = (name) =>
    ["first", "second"].includes(name) ? counter : undefined;
  assert.equal((await tick(db, ["demo"], repaired)).delivered, 2);
  assert.equal((await tick(db, ["demo"], repaired)).delivered, 0);
  for (const name of ["first", "second"])
    assert.equal((await history(db, name)).length, 1);
});
test("only the acknowledgement role can remove allowed sender pointers", () => {
  const stack = new Stack(new App(), "RoleCheck");
  const runtime = new ActorPort(stack, "Trial", {
    entry: "examples/actor.ts",
    disposable: true,
  });
  const driver = new DeliverySchedule(stack, "Fixed", {
    table: runtime.table,
    senders: ["demo"],
    routes: "examples/delivery/routes.ts",
  });
  const tpl = Template.fromStack(stack);
  const statements = Object.values(
    tpl.findResources("AWS::IAM::Policy"),
  ).flatMap((p) => p.Properties.PolicyDocument.Statement);
  const [deletion] = statements.filter(
    (s) => s.Action === "dynamodb:DeleteItem",
  );
  assert.deepEqual(
    deletion.Condition["ForAllValues:StringEquals"]["dynamodb:LeadingKeys"],
    ["demo"],
  );
  assert.equal(deletion.Condition.Null["dynamodb:LeadingKeys"], "false");
  assert.notEqual(driver.worker.role, driver.acknowledger.role);
});
