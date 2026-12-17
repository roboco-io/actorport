const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { invoke, history, attempts, replay } = require("../dist");
const { LocalStore } = require("../dist/local");
const counter = { version: "count", initial: 0, reduce: (s, n) => s + n };
const sender = {
  version: "send",
  initial: 0,
  reduce: (s) => s + 1,
  messages: (_, cmd) => cmd,
};
const run = (db, id, items, a = "src") =>
  invoke(db, sender, a, id, items, "app");
const setup = (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  return db;
};
test("outbox commit and replay include the exact message list", async (t) => {
  const db = setup(t);
  const messages = [{ to: "dest", command: 5 }];
  const entry = await run(db, "send", messages);
  assert.deepEqual(entry.messages, messages);
  assert.equal(replay(sender, [entry]), 1);
  assert.throws(
    () => replay({ ...sender, messages: () => [] }, [entry]),
    /diverged/,
  );
  assert.equal((await db.pending("src", 1)).length, 1);
});
const { cancel, drain } = require("../dist/delivery");
const resolve = (to) => (to === "dest" ? counter : undefined);
test("sender and outbox roll back together on an interrupted transaction", async (t) => {
  const db = setup(t);
  db.db.exec(
    "CREATE TRIGGER interrupt BEFORE INSERT ON records WHEN NEW.k LIKE 'v%' BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await assert.rejects(
    run(db, "x", [{ to: "dest", command: 1 }]),
    /interrupted/,
  );
  assert.deepEqual(await db.pending("src", 1), []);
  assert.deepEqual(await history(db, "src"), []);
});
test("recipient crash after commit preserves pending work; fresh drainer returns one effect", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-"));
  const path = join(dir, "db");
  let db = new LocalStore(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const items = [
    { to: "dest", command: 2 },
    { to: "dest", command: 5 },
  ];
  await run(db, "x", items);
  db.dismiss = async () => {
    throw Error("lost reply");
  };
  await assert.rejects(drain(db, "src", resolve), /lost reply/);
  db.close();
  db = new LocalStore(path);
  await run(db, "x", items);
  assert.equal((await drain(db, "src", resolve, { limit: 1 })).length, 1);
  assert.equal((await drain(db, "src", resolve)).length, 1);
  assert.deepEqual(
    (await history(db, "dest")).map((e) => e.state),
    [2, 7],
  );
  assert.equal(
    (await attempts(db, "dest")).filter((e) => e.outcome === "duplicate")
      .length,
    1,
  );
  assert.deepEqual(await db.pending("src", 10), []);
});
test("cancellation and concurrent expiry are mutually exclusive", async (t) => {
  const db = setup(t);
  const timer = { to: "dest", command: 1, dueAt: 500 };
  await run(db, "first", [timer, timer, timer]);
  assert.deepEqual(await drain(db, "src", resolve, { now: 499 }), []);
  assert.equal(await cancel(db, "src", 1, 0), true);
  assert.equal(await cancel(db, "src", 1, 0), true);
  const [, , won] = await Promise.all([
    drain(db, "src", resolve, { now: 500 }),
    drain(db, "src", resolve, { now: 500 }),
    cancel(db, "src", 1, 1),
  ]);
  assert.equal((await history(db, "dest")).length, won ? 1 : 2);
  assert.equal(await cancel(db, "src", 1, 2), false);
  assert.deepEqual(await db.pending("src", 10), []);
});
test("a failed recipient stays pending and blocks later effects", async (t) => {
  const db = setup(t);
  await run(db, "first", [
    { to: "dest", command: 3, dueAt: 200 },
    { to: "dest", command: 4, dueAt: 100 },
  ]);
  await assert.rejects(
    drain(db, "src", () => ({
      ...counter,
      reduce() {
        throw Error("unavailable");
      },
    })),
    /unavailable/,
  );
  assert.equal((await db.pending("src", 10)).length, 2);
  assert.equal(await cancel(db, "src", 1, 1), false);
  await drain(db, "src", resolve);
  assert.deepEqual(
    (await history(db, "dest")).map((e) => e.state),
    [4, 7],
  );
});
test("reject cross-tenant sends, restrict delivery to an approved recipient, bind qualified names", async (t) => {
  const db = setup(t);
  const src = "tenant:red/src";
  await assert.rejects(
    run(db, "x", [{ to: "tenant:blue/dest", command: 8 }], src),
    /unqualified/,
  );
  await run(db, "y", [{ to: "dest", command: 8 }], src);
  await assert.rejects(drain(db, src, resolve), /denied/);
  await drain(db, src, (to, from) =>
    to === "tenant:red/dest" && from === src ? counter : undefined,
  );
  assert.equal((await history(db, "tenant:red/dest"))[0].state, 8);
  assert.deepEqual(await history(db, "dest"), []);
});
test("reject oversized fanout and enforce backpressure with only one free slot", async (t) => {
  const db = setup(t);
  const item = { to: "dest", command: 1 };
  await assert.rejects(run(db, "bad", Array(17).fill(item)), /16 outbound/);
  await assert.rejects(run(db, "bad2", [{ ...item, dueAt: -1 }]), /deadline/);
  for (let n = 0; n < 4; n++)
    await run(db, "s" + n, Array(n === 3 ? 15 : 16).fill(item));
  const results = await Promise.allSettled([
    run(db, "one", [item]),
    run(db, "two", [item]),
  ]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((await db.pending("src", 100)).length, 64);
  await assert.rejects(drain(db, "src", resolve, { limit: 65 }), /bounds/);
  await drain(db, "src", resolve, { limit: 1 });
  await run(db, "three", [item]);
});
