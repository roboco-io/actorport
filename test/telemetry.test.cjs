const test = require("node:test");
const assert = require("node:assert/strict");
const { invoke, digest, attempts } = require("../dist");
const { execute } = require("../dist/service");
const { LocalStore } = require("../dist/local");
const definition = {
  version: "private-code",
  initial: 0,
  reduce: (state, input) => state + input.delta,
};
const request = {
  op: "call",
  actor: "private-actor",
  id: "private-command",
  caller: "private-caller",
  command: { delta: 1, token: "private-token" },
};

function setup(t) {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const events = [];
  const send = (input = request, observer = (e) => events.push(e)) =>
    execute(db, definition, input, observer);
  return { db, send, events };
}

test("command observations distinguish retries without including raw identifiers or inputs", async (t) => {
  const { db, events, send } = setup(t);
  const first = await send();
  assert.deepEqual(await send(), first);
  await assert.rejects(send({ ...request, command: { delta: 2 } }), /conflict/);
  await send({ op: "history", actor: request.actor });
  assert.deepEqual(
    events.map((e) => e.outcome),
    ["committed", "duplicate", "conflict"],
  );
  assert.deepEqual(
    events.map((e) => e.version),
    [1, 1, undefined],
  );
  assert.equal(events[0].attemptId, first.attempt);
  const rows = await attempts(db, request.actor);
  assert.equal(new Set(events.map((e) => e.attemptId)).size, 3);
  for (const e of events) {
    assert.equal(e.commandHash, digest([request.actor, request.id]));
    assert.equal(
      rows.find((row) => row.attempt === e.attemptId).outcome,
      e.outcome,
    );
    assert.equal(e.retries, 0);
    for (const k of ["durationMs", "readMs", "reduceMs", "commitMs"])
      assert.ok(Number.isFinite(e[k]) && e[k] >= 0);
    assert.ok(e.durationMs >= e.readMs + e.reduceMs + e.commitMs - 0.0001);
  }
  assert.equal(events[1].reduceMs, 0);
  assert.doesNotMatch(JSON.stringify(events), /private-|delta|token/);
});

test("observer failures do not affect return values, failures or persistence", async (t) => {
  const { db, send, events } = setup(t);
  const first = await send(request, (e) => {
    events.push(e);
    throw Error("observer");
  });
  assert.deepEqual(
    await send(request, async (e) => {
      events.push(e);
      throw Error("observer");
    }),
    first,
  );
  const cause = Error("private-rejection");
  await assert.rejects(
    invoke(
      db,
      {
        ...definition,
        reduce() {
          throw cause;
        },
      },
      "counter",
      "rejected",
      1,
      "alice",
      (e) => {
        events.push(e);
        throw Error("observer");
      },
    ),
    (err) => err === cause,
  );
  db.get = async () => {
    throw Error("private-store");
  };
  await assert.rejects(send(), /private-store/);
  assert.deepEqual(
    events.map((e) => e.outcome),
    ["committed", "duplicate", "rejected", "error"],
  );
  assert.doesNotMatch(JSON.stringify(events), /private-/);
  assert.equal((await db.list(request.actor, "v")).length, 1);
});

test("conditional write retries are aggregated into one command event", async (t) => {
  const { db, send, events } = setup(t);
  const insert = db.insert.bind(db);
  let conflict = true;
  db.insert = (actor, items) => {
    if (conflict && Object.keys(items).some((k) => k.startsWith("v"))) {
      conflict = false;
      return Promise.resolve(false);
    }
    return insert(actor, items);
  };
  await send();
  assert.equal(events.length, 1);
  assert.equal(events[0].retries, 1);
  assert.equal(events[0].outcome, "committed");
});

test("integrity and unresolved flags distinguish damaged records from reducer and intake failures", async (t) => {
  const { db, send, events } = setup(t);
  await send();
  db.db.exec(
    "UPDATE records SET data=json_set(data,'$.state',999) WHERE k LIKE 'v%'",
  );
  await assert.rejects(send(), /integrity/);
  await assert.rejects(
    invoke(
      db,
      {
        ...definition,
        reduce() {
          throw Error("Stored entry integrity failure");
        },
      },
      "safe",
      "first",
      1,
      "alice",
      (e) => events.push(e),
    ),
    /integrity/,
  );
  db.insert = async () => {
    throw Error("intake offline");
  };
  await assert.rejects(send(), /intake offline/);
  assert.deepEqual(
    events.map((e) => [e.outcome, e.integrityFailure, e.unresolved]),
    [
      ["committed", false, false],
      ["error", true, true],
      ["rejected", false, false],
      ["error", false, false],
    ],
  );
});
test("exhausted writes report contention once with all actual retries", async (t) => {
  const { db, send, events } = setup(t);
  const insert = db.insert.bind(db);
  db.insert = (a, items) =>
    Object.keys(items).some((k) => k.startsWith("v"))
      ? Promise.resolve(false)
      : insert(a, items);
  await assert.rejects(send(), /Retry/);
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, "contention");
  assert.equal(events[0].retries, 15);
  assert.equal(events[0].unresolved, false);
  assert.equal((await db.list(request.actor, "v")).length, 0);
});
