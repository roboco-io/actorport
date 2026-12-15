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
 db.insert=async(...args)=>{ if(await write(...args))process.exit(77);throw Error('setup') }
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
