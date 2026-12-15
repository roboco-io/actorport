const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  invoke,
  inspect,
  replay,
  verifyHistory,
  checkpoint,
} = require("../dist");
const { LocalStore } = require("../dist/local");
const { generateKeyPairSync } = require("node:crypto");
const def = { version: "one", initial: 0, reduce: (s, c) => s + c };
test("concurrent retries, changed payload and caller, replay and independent proof", async () => {
  const db = new LocalStore(":memory:");
  try {
    const send = (id, n, caller = "a") =>
      invoke(db, def, "counter", id, n, caller);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => send("x", 2)),
    );
    assert.equal(new Set(results.map((x) => x.hash)).size, 1);
    await assert.rejects(send("x", 3), /conflict/);
    await assert.rejects(send("x", 2, "b"), /conflict/);
    await Promise.all([send("y", 3), send("z", 4)]);
    const logs = await db.list("counter", "a");
    assert.equal(logs.filter((x) => x.outcome === "duplicate").length, 7);
    assert.equal(logs.filter((x) => x.outcome === "conflict").length, 2);
    const rows = await db.list("counter", "v");
    assert.equal(rows.length, 3);
    assert.equal(replay(def, rows), 9);
    assert.equal(replay(def, rows, 1), 2);
    assert.throws(() => replay({ ...def, reduce: () => 0 }, rows), /diverged/);
    assert.throws(() => replay({ ...def, version: "two" }, rows), /version/);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const proof = checkpoint(rows, privateKey);
    assert.deepEqual(verifyHistory(rows, proof, publicKey), inspect(rows));
    for (const altered of [
      rows.slice(0, -1),
      [rows[0], rows[2]],
      rows.toReversed(),
      [{ ...rows[0], caller: "c" }, ...rows.slice(1)],
    ]) {
      assert.throws(() => verifyHistory(altered, proof, publicKey));
    }
    assert.throws(() =>
      verifyHistory(rows, { ...proof, version: 4 }, publicKey),
    );
  } finally {
    db.close();
  }
});
test("losing a conflicting receipt insert rolls back the whole write", async () => {
  const db = new LocalStore(":memory:");
  try {
    assert.ok(await db.insert("x", { c1: 1 }));
    assert.equal(await db.insert("x", { v1: 1, c1: 2 }), false);
    assert.equal(await db.get("x", "v1"), undefined);
  } finally {
    db.close();
  }
});
test("a fresh process can retry after exit between commit and acknowledgement", async (t) => {
  const fs = require("node:fs"),
    path = require("node:path");
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "ap-loss-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "actor.sqlite");
  const child = require("node:child_process").spawnSync(process.execPath, [
    "-e",
    `
 const {invoke}=require('./dist')
 const {LocalStore}=require('./dist/local')
 const db=new LocalStore(process.argv[1])
 const write=db.insert.bind(db)
 db.insert=async(...args)=>{ const ok=await write(...args);if(ok && Object.keys(args[1]).some(k=>k.startsWith("v")))process.exit(77);return ok }
 invoke(db,{version:'one',initial:0,reduce:(s,c)=>s+c},'counter','x',5,'a')
 `,
    file,
  ]);
  assert.equal(child.status, 77);
  const db = new LocalStore(file);
  try {
    assert.equal((await invoke(db, def, "counter", "x", 5, "a")).state, 5);
    assert.equal((await db.list("counter", "v")).length, 1);
    assert.equal((await db.list("counter", "a")).length, 2);
  } finally {
    db.close();
  }
});
test("receipt and head reads detect a modified state before returning or extending it", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  await invoke(db, def, "x", "first", 2, "a");
  db.db.exec(
    "UPDATE records SET data=json_set(data,'$.state',900) WHERE k LIKE 'v%'",
  );
  for (const id of ["first", "next"])
    await assert.rejects(invoke(db, def, "x", id, 2, "a"), /integrity/);
  assert.equal((await db.list("x", "v")).length, 1);
});
test("an attempt interrupted in the reducer leaves a durable intake record", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  let observed;
  await invoke(
    db,
    {
      ...def,
      reduce: () => {
        observed = db.db
          .prepare("SELECT COUNT(*) AS n FROM records WHERE k LIKE 'i%'")
          .get().n;
        return 1;
      },
    },
    "x",
    "first",
    1,
    "a",
  );
  assert.equal(observed, 1);
});
test("incomplete command intake remains visible after a store failure", async (t) => {
  const { attempts } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const write = db.insert.bind(db);
  db.insert = (a, items) =>
    Object.keys(items)[0].startsWith("v")
      ? Promise.reject(Error("interrupted"))
      : write(a, items);
  await assert.rejects(invoke(db, def, "x", "first", 2, "a"), /interrupted/);
  assert.equal((await attempts(db, "x"))[0].outcome, "unresolved");
  db.insert = write;
  assert.equal((await invoke(db, def, "x", "first", 2, "a")).state, 2);
  assert.deepEqual((await attempts(db, "x")).map((e) => e.outcome).sort(), [
    "committed",
    "unresolved",
  ]);
});
test("offline verification requires exactly one matching commit per transition", async (t) => {
  const { attempts } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  for (const id of ["one", "one", "two"])
    await invoke(db, def, "counter", id, 2, "a");
  const rows = await db.list("counter", "v");
  const logs = await attempts(db, "counter");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const proof = checkpoint(rows, privateKey);
  const verify = (records) => verifyHistory(rows, proof, publicKey, records);
  assert.deepEqual(verify(logs.toReversed()), inspect(rows));
  const retry = logs.find((a) => a.outcome === "duplicate");
  for (const outcome of [
    "duplicate",
    "conflict",
    "rejected",
    "contention",
    "unresolved",
  ]) {
    const changed = logs.map((a) =>
      a === retry ? { ...a, outcome, version: 1 } : a,
    );
    assert.throws(() => verify(changed), /Unexpected attempt version/);
  }
  for (const outcome of ["duplicated", undefined, ["duplicate"]]) {
    const changed = logs.map((a) => (a === retry ? { ...a, outcome } : a));
    assert.throws(() => verify(changed), /Unknown attempt outcome/);
  }
  for (const patch of [
    { id: "missing" },
    { id: "two" },
    { caller: "b" },
    { requestHash: "0".repeat(64) },
  ])
    assert.throws(
      () => verify(logs.map((a) => (a === retry ? { ...a, ...patch } : a))),
      /Duplicate attempt mismatch/,
    );
  const first = logs.find((a) => a.attempt === rows[0].attempt);
  const rest = logs.filter((a) => a !== first);
  for (const changed of [
    rest,
    [...logs, first],
    [...logs, { ...first, attempt: "extra" }],
    ...[
      { version: 2 },
      { caller: "b" },
      { time: "later" },
      { id: "two" },
      { requestHash: "changed" },
      { outcome: "unresolved" },
      { attempt: "other" },
    ].map((patch) => [...rest, { ...first, ...patch }]),
    null,
  ])
    assert.throws(() => verify(changed), /attempt/i);
});
test("offline conflicts require a committed ID and a different request", async (t) => {
  const { attempts } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const entry = await invoke(db, def, "counter", "one", 2, "a");
  for (const [command, caller] of [
    [3, "a"],
    [2, "b"],
  ])
    await assert.rejects(
      invoke(db, def, "counter", "one", command, caller),
      /Command ID conflict/,
    );
  assert.deepEqual(await invoke(db, def, "counter", "one", 2, "a"), entry);
  const rows = await db.list("counter", "v");
  assert.deepEqual(rows, [entry]);
  const logs = await attempts(db, "counter");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const proof = checkpoint(rows, privateKey);
  const verify = (records) => verifyHistory(rows, proof, publicKey, records);
  assert.deepEqual(verify(logs.toReversed()), inspect(rows));
  const conflicts = logs.filter((a) => a.outcome === "conflict");
  assert.equal(conflicts.length, 2);
  const retry = logs.find((a) => a.outcome === "duplicate");
  for (const patch of [
    { requestHash: retry.requestHash },
    { id: "missing" },
    { requestHash: "invalid" },
  ])
    assert.throws(
      () =>
        verify(logs.map((a) => (a === conflicts[0] ? { ...a, ...patch } : a))),
      /Conflict attempt mismatch/,
    );
});
test("offline continuity rejects signed rollbacks and replacement histories", async (t) => {
  const { verifyContinuity, checkSource, attempts } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const first = await invoke(db, def, "x", "one", 1, "a");
  const initialLogs = await attempts(db, "x");
  const rows = [first, await invoke(db, def, "x", "two", 2, "a")];
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const sign = (entries) => checkpoint(entries, privateKey);
  const prior = sign([first]);
  const latest = sign(rows);
  const logs = await attempts(db, "x");
  for (const signature of [
    latest.signature + "junk",
    latest.signature.replace(/=+$/, ""),
    [...Buffer.from(latest.signature, "base64")],
  ]) {
    const damaged = { ...latest, signature };
    assert.throws(
      () => checkSource("x", rows, damaged, publicKey, logs, prior),
      /Invalid signature/,
    );
    assert.throws(
      () => checkSource("x", rows, latest, publicKey, logs, damaged),
      /Invalid signature/,
    );
  }
  assert.deepEqual(
    checkSource("x", rows, latest, publicKey, logs, prior),
    inspect(rows),
  );
  assert.throws(
    () => checkSource("x", [first], prior, publicKey, initialLogs, latest),
    /Stale checkpoint/,
  );
  assert.deepEqual(verifyHistory([first], prior, publicKey), inspect([first]));
  assert.throws(
    () => verifyContinuity([first], prior, publicKey, latest),
    /Stale checkpoint/,
  );
  for (const anchor of [prior, latest])
    assert.deepEqual(
      verifyContinuity(rows, latest, publicKey, anchor),
      inspect(rows),
    );
  const other = new LocalStore(":memory:");
  t.after(() => other.close());
  const fork = [await invoke(other, def, "x", "one", 9, "a")];
  for (const id of ["two", "three"])
    fork.push(await invoke(other, def, "x", id, 2, "a"));
  const forkLogs = await attempts(other, "x");
  assert.throws(
    () => checkSource("x", fork, sign(fork), publicKey, forkLogs, prior),
    /Checkpoint mismatch/,
  );
  for (const candidate of [fork.slice(0, 1), fork])
    assert.throws(
      () => verifyContinuity(candidate, sign(candidate), publicKey, prior),
      /Checkpoint mismatch/,
    );
  for (const pair of [
    [prior, prior],
    [latest, latest],
  ])
    assert.throws(
      () =>
        verifyContinuity(
          rows,
          { ...latest, signature: pair[0].signature },
          publicKey,
          { ...prior, signature: pair[1].signature },
        ),
      /Invalid signature/,
    );
});

test("offline reconciliation distinguishes interrupted requests after restart", async (t) => {
  const { attempts, reconcileAttempts, checkSource } = require("../dist");
  const fs = require("node:fs");
  const path = require("node:path");
  const root = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "ap-intake-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "actor.sqlite");
  const child = require("node:child_process").spawnSync(process.execPath, [
    "-e",
    `
    const { invoke } = require("./dist");
    const db = new (require("./dist/local").LocalStore)(process.argv[1]);
    invoke(db, { version: "one", initial: 0, reduce: () => process.exit(77) },
      "x", "lost", 2, "a");
    `,
    file,
  ]);
  assert.equal(child.status, 77);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  for (const [command, caller, status] of [
    [2, "a", "matched"],
    [3, "a", "conflict"],
    [2, "b", "conflict"],
  ]) {
    const copy = path.join(root, command + caller);
    fs.cpSync(file, copy);
    const db = new LocalStore(copy);
    try {
      const [lost] = await attempts(db, "x");
      const first = await invoke(db, def, "x", "other", 1, "a");
      const before = [first];
      const report = (rows, logs) =>
        reconcileAttempts(rows, checkpoint(rows, privateKey), publicKey, logs);
      const item = { id: "lost", attempt: lost.attempt };
      const check = (rows, logs) =>
        checkSource("x", rows, checkpoint(rows, privateKey), publicKey, logs);
      const initialLogs = await attempts(db, "x");
      assert.throws(() => check(before, initialLogs), /Unresolved source attempts/);
      assert.deepEqual(report(before, initialLogs).unresolved, [
        { ...item, status: "absent" },
      ]);
      const retry = () => invoke(db, def, "x", "lost", command, caller);
      const entry = await retry();
      assert.deepEqual(await retry(), entry);
      const rows = await db.list("x", "v");
      const logs = await attempts(db, "x");
      assert.throws(() => check(rows, logs), /Unresolved source attempts/);
      assert.deepEqual(report(rows, logs.toReversed()), {
        head: inspect(rows),
        unresolved: [
          { ...item, status, version: 2, committedAttempt: entry.attempt },
        ],
      });
      assert.equal(replay(def, rows), 1 + command);
      assert.deepEqual(await attempts(db, "x"), logs);
      assert.throws(() => report(rows, [lost]), /Missing committed/);
      assert.throws(
        () =>
          reconcileAttempts(
            rows,
            checkpoint(before, privateKey),
            publicKey,
            logs,
          ),
        /Checkpoint mismatch/,
      );
    } finally {
      db.close();
    }
  }
});
test("source checks require complete attempt metadata after a rejection", async (t) => {
  const { attempts, checkSource } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const entry = await invoke(db, def, "x", "one", 2, "a");
  await assert.rejects(
    invoke(db, { ...def, version: "two" }, "x", "two", 3, "a"),
    /Actor code version changed/,
  );
  const rows = await db.list("x", "v");
  assert.deepEqual(rows, [entry]);
  const logs = await attempts(db, "x");
  const rejected = logs.find((a) => a.outcome === "rejected");
  assert.ok(rejected);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const proof = checkpoint(rows, privateKey);
  const check = (records) => checkSource("x", rows, proof, publicKey, records);
  assert.deepEqual(check(logs), inspect(rows));
  for (const patch of [
    { id: undefined },
    { caller: "" },
    { requestHash: "invalid" },
    { time: undefined },
    { time: "2026-02-30T00:00:00.000Z" },
    { attempt: " " },
  ])
    assert.throws(
      () => check(logs.map((a) => (a === rejected ? { ...a, ...patch } : a))),
      /Invalid attempt metadata/,
    );
  assert.deepEqual(await attempts(db, "x"), logs);
});
for (const prefix of ["i", "a"]) {
  test(`attempt export rejects repeated IDs within ${prefix} rows`, async (t) => {
    const { attempts } = require("../dist");
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const entry = await invoke(db, def, "x", "one", 3, "a");
    const row = await db.get("x", prefix + entry.attempt);
    assert.ok(await db.insert("x", { [prefix + "copy"]: row }));
    await assert.rejects(attempts(db, "x"), /Attempt integrity failure/);
    assert.deepEqual(await db.list("x", "v"), [entry]);
    assert.equal((await db.list("x", prefix)).length, 2);
  });
}
for (const field of ["outcome", "version"]) {
  test(`attempt export rejects ${field} on a matched intake`, async (t) => {
    const { attempts } = require("../dist");
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const entry = await invoke(db, def, "x", "one", 3, "a");
    const key = "i" + entry.attempt;
    const intake = await db.get("x", key);
    intake[field] = field === "outcome" ? "rejected" : 2;
    db.db
      .prepare("UPDATE records SET data=? WHERE actor=? AND k=?")
      .run(JSON.stringify(intake), "x", key);
    await assert.rejects(attempts(db, "x"), /Attempt integrity failure/);
    assert.deepEqual(await db.get("x", key), intake);
    assert.deepEqual(await db.list("x", "v"), [entry]);
  });
}

for (const field of [
  "state",
  "command",
  "code",
  "id",
  "caller",
  "attempt",
  "time",
]) {
  test(`restored entries require explicit ${field} even with a matching digest`, async (t) => {
    const { digest, history } = require("../dist");
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const actor = { version: "one", initial: null, reduce: () => null };
    const send = (id) => invoke(db, actor, "x", id, null, "a");
    const first = await send("first");
    assert.equal(replay(actor, await history(db, "x")), null);
    const { hash, ...data } = first;
    delete data[field];
    const broken = { ...data, hash: digest(data) };
    const receipt = await db.get("x", "cfirst");
    const update = db.db.prepare(
      "UPDATE records SET data=? WHERE actor='x' AND k=?",
    );
    update.run(JSON.stringify(broken), "v0000000000000001");
    update.run(JSON.stringify({ ...receipt, hash: broken.hash }), "cfirst");
    const { privateKey } = generateKeyPairSync("ed25519");
    assert.throws(() => checkpoint([broken], privateKey), /Invalid history/);
    assert.throws(() => replay(actor, [broken]), /Invalid history/);
    await assert.rejects(history(db, "x"), /Invalid history/);
    for (const id of ["first", "next"])
      await assert.rejects(send(id), /Stored entry integrity failure/);
    assert.deepEqual(await db.list("x", "v"), [broken]);
    assert.equal(await db.get("x", "cnext"), undefined);
    update.run(JSON.stringify(first), "v0000000000000001");
    update.run(JSON.stringify(receipt), "cfirst");
    assert.deepEqual(await send("first"), first);
    assert.equal((await send("next")).version, 2);
  });
}

for (const [version, previous] of [
  [1, "f".repeat(64)],
  [2, ""],
  [2, "f".repeat(64)],
]) {
  test(`restored version ${version} rejects an invalid previous hash "${previous}" on retry and append`, async (t) => {
    const { digest, history } = require("../dist");
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const send = (id) => invoke(db, def, "x", id, 1, "a");
    if (version === 2) await send("first");
    const original = await send("last");
    const receipt = await db.get("x", "clast");
    const update = db.db.prepare(
      "UPDATE records SET data=? WHERE actor='x' AND k=?",
    );
    const replace = (entry) => {
      update.run(
        JSON.stringify(entry),
        "v" + String(version).padStart(16, "0"),
      );
      update.run(JSON.stringify({ ...receipt, hash: entry.hash }), "clast");
    };
    const { hash, ...data } = original;
    data.previous = previous;
    const broken = { ...data, hash: digest(data) };
    replace(broken);
    await assert.rejects(history(db, "x"), /Invalid history/);
    for (const id of ["last", "next"])
      await assert.rejects(send(id), /Stored entry integrity failure/);
    assert.deepEqual(await db.list("x", "v", true), [broken]);
    assert.equal(await db.get("x", "cnext"), undefined);
    replace(original);
    assert.deepEqual(await send("last"), original);
    assert.equal((await send("next")).state, version + 1);
    assert.equal(replay(def, await history(db, "x")), version + 1);
  });
}

test("restored predecessor must match its own digest on retry and append", async (t) => {
  const { attempts, history } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const send = (id) => invoke(db, def, "x", id, 1, "a");
  const first = await send("first");
  const second = await send("second");
  const replace = db.db.prepare(
    "UPDATE records SET data=? WHERE actor='x' AND k='v0000000000000001'",
  );
  replace.run(JSON.stringify({ ...first, state: 99 }));
  for (const id of ["second", "third"])
    await assert.rejects(send(id), /Stored entry integrity failure/);
  const logs = await attempts(db, "x");
  assert.equal(logs.filter((a) => a.outcome === "unresolved").length, 2);
  replace.run(JSON.stringify(first));
  assert.deepEqual(await history(db, "x"), [first, second]);
  assert.deepEqual(await send("second"), second);
  assert.equal((await send("third")).state, 3);
  assert.equal(replay(def, await history(db, "x")), 3);
});

for (const damage of ["missing", "version", "hash", "requestHash"]) {
  test(`restored head receipt blocks writes when damaged (${damage})`, async (t) => {
    const { attempts, history } = require("../dist");
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const send = (id) => invoke(db, def, "x", id, 1, "a");
    const first = await send("first");
    const receipt = await db.get("x", "cfirst");
    const remove = db.db.prepare(
      "DELETE FROM records WHERE actor='x' AND k='cfirst'",
    );
    remove.run();
    if (damage === "missing") {
      await assert.rejects(send("first"), /Head receipt mismatch/);
    } else {
      await db.insert("x", {
        cfirst: {
          ...receipt,
          [damage]: damage === "version" ? 2 : "0".repeat(64),
        },
      });
    }
    await assert.rejects(send("next"), /Head receipt mismatch/);
    assert.deepEqual(await history(db, "x"), [first]);
    assert.equal(await db.get("x", "cnext"), undefined);
    const logs = await attempts(db, "x");
    assert.equal(
      logs.filter((a) => a.outcome === "unresolved").length,
      damage === "missing" ? 2 : 1,
    );
    remove.run();
    await db.insert("x", { cfirst: receipt });
    assert.deepEqual(await send("first"), first);
    assert.equal((await send("next")).state, 2);
    assert.equal(replay(def, await history(db, "x")), 2);
  });
}

test("cutover detects lost, misplaced and orphaned receipts before retry", async (t) => {
  const { attempts, checkReceipts, history } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const send = (id) => invoke(db, def, "x", id, 1, "a");
  const first = await send("first");
  const second = await send("second");
  const logs = await attempts(db, "x");
  const receipt = await db.get("x", "cfirst");
  const remove = db.db.prepare("DELETE FROM records WHERE actor='x' AND k=?");
  const scan = () => checkReceipts(db, "x");
  remove.run("cfirst");
  assert.deepEqual(await history(db, "x"), [first, second]);
  await assert.rejects(scan(), /Receipt mismatch/);
  await db.insert("x", { cother: receipt });
  await assert.rejects(scan(), /Receipt mismatch/);
  await db.insert("x", { cfirst: receipt });
  await assert.rejects(scan(), /Receipt mismatch/);
  remove.run("cother");
  for (const field of ["version", "hash", "requestHash"]) {
    remove.run("cfirst");
    await db.insert("x", {
      cfirst: { ...receipt, [field]: second[field] ?? second.hash },
    });
    await assert.rejects(scan(), /Receipt mismatch/);
  }
  remove.run("cfirst");
  await db.insert("x", { cfirst: receipt });
  assert.deepEqual(await scan(), inspect([first, second]));
  assert.deepEqual(await attempts(db, "x"), logs);
  assert.deepEqual(await send("first"), first);
  assert.equal(replay(def, await history(db, "x")), 2);
});

test("invoke snapshots nested commands before intake", async (t) => {
  const { attempts, checkReceipts, history } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const actor = { ...def, reduce: (state, command) => state + command.add[0] };
  const send = (command) => invoke(db, actor, "x", "one", command, "alice");
  const command = { add: [3] };
  const pending = send(command);
  command.add[0] = 9;
  const first = await pending;
  await checkReceipts(db, "x");
  assert.equal(first.state, 3);
  assert.deepEqual(await send({ add: [3] }), first);
  await assert.rejects(send(command), /Command ID conflict/);
  const entries = await history(db, "x");
  assert.deepEqual(entries, [first]);
  assert.equal(replay(actor, entries), 3);
  const outcomes = (await attempts(db, "x")).map((a) => a.outcome);
  assert.deepEqual(outcomes.sort(), ["committed", "conflict", "duplicate"]);
});

test("cutover rejects a reused attempt ID across nonadjacent commits", async (t) => {
  const { digest, history, checkReceipts } = require("../dist");
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const send = (id) => invoke(db, def, "x", id, 1, "a");
  const first = await send("first");
  const middle = await send(first.attempt); // Command and attempt IDs are independent.
  const last = await send("last");
  const receipt = await db.get("x", "clast");
  const { hash, ...data } = last;
  data.attempt = first.attempt;
  const broken = { ...data, hash: digest(data) };
  const update = db.db.prepare(
    "UPDATE records SET data=? WHERE actor='x' AND k=?",
  );
  function restore(entry) {
    update.run(JSON.stringify(entry), "v0000000000000003");
    update.run(JSON.stringify({ ...receipt, hash: entry.hash }), "clast");
  }
  restore(broken);
  const entries = [first, middle, broken];
  const { privateKey } = generateKeyPairSync("ed25519");
  const error = /Invalid history at version 3/;
  await assert.rejects(checkReceipts(db, "x"), error);
  await assert.rejects(history(db, "x"), error);
  assert.throws(() => checkpoint(entries, privateKey), error);
  assert.throws(() => replay(def, entries), error);

  restore(last);
  assert.equal((await checkReceipts(db, "x")).hash, hash);
  assert.deepEqual(await send("last"), last);
  assert.equal(replay(def, await history(db, "x")), 3);
});
