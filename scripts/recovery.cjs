#!/usr/bin/env node
// Synthetic data only. This drill does not accept paths to existing databases.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const { copyFileSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { performance } = require("node:perf_hooks");
const { LocalStore } = require("../dist/local");
const {
  attempts,
  checkpoint,
  checkSource,
  checkReceipts,
  history,
  invoke,
  replay,
} = require("../dist");

const actor = "drill";
const reducer = { version: "counter-1", initial: 0, reduce: (a, b) => a + b };
const retry = (db) => invoke(db, reducer, actor, "second", 4, "operator");

async function withStore(file, action) {
  const db = new LocalStore(file);
  try {
    return await action(db);
  } finally {
    db.close();
  }
}

async function drill(dir) {
  const source = join(dir, "source.sqlite");
  const backup = join(dir, "backup.sqlite");
  const restored = join(dir, "restore.sqlite");
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
    const { LocalStore } = require("../dist/local");
    const { invoke } = require("../dist");
    const store = new LocalStore(process.argv[1]);
    const insert = store.insert.bind(store);
    store.insert = async (actor, items) => {
      const ok = await insert(actor, items);
      if (ok && items.csecond) process.exit(77);
      return ok;
    };
    const reducer = { version: "counter-1", initial: 0, reduce: (a,b) => a+b };
    invoke(store, reducer, "drill", "first", 3, "operator")
      .then(() => invoke(store, reducer, "drill", "second", 4, "operator"));
  `,
      source,
    ],
    { cwd: __dirname, timeout: 15000, encoding: "utf8" },
  );
  assert.equal(
    child.status,
    77,
    child.stderr || "Expected worker exit after commit",
  );

  // Use the same authority across restores. No signing material enters the backup.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const original = await withStore(source, (db) => history(db, actor));
  assert.deepEqual(
    original.map((e) => [e.id, e.state]),
    [
      ["first", 3],
      ["second", 7],
    ],
  );
  const proof = checkpoint(original, privateKey);
  // A quiescent copy is valid here because the only writer exited and the
  // connection that reopened the default journal-mode database is now closed.
  copyFileSync(source, backup);
  rmSync(source);

  async function verify(db) {
    const rows = await history(db, actor);
    const head = checkSource(
      actor,
      rows,
      proof,
      publicKey,
      await attempts(db, actor),
    );
    assert.deepEqual(await checkReceipts(db, actor), head);
    assert.equal(replay(reducer, rows), 7);
    return head;
  }

  const rejected = [];
  for (const [name, sql, reason] of [
    [
      "modified-state",
      "UPDATE records SET data=json_set(data,'$.state',99) WHERE k LIKE 'v%' ",
      /Invalid history/,
    ],
    [
      "missing-tail",
      "DELETE FROM records WHERE k=(SELECT max(k) FROM records WHERE k LIKE 'v%')",
      /Checkpoint mismatch/,
    ],
    [
      "missing-receipt",
      "DELETE FROM records WHERE k='csecond'",
      /Receipt mismatch/,
    ],
  ]) {
    const file = join(dir, name + ".sqlite");
    copyFileSync(backup, file);
    await withStore(file, async (db) => {
      assert.ok(db.db.prepare(sql).run().changes > 0);
      await assert.rejects(verify(db), reason);
      rejected.push(name);
    });
  }

  const start = performance.now();
  copyFileSync(backup, restored);
  return withStore(restored, async (db) => {
    const before = await verify(db);
    const restoreAndVerifyMs = performance.now() - start;
    assert.deepEqual(await retry(db), original[1]);
    const after = await verify(db);
    assert.deepEqual(after, before);
    const records = await attempts(db, actor);
    assert.equal(records.length, 3);
    const duplicates = records.filter(
      (a) => a.id === "second" && a.outcome === "duplicate",
    );
    assert.equal(duplicates.length, 1);
    return {
      scope: "local-sqlite",
      committedVersion: after.version,
      replayedState: replay(reducer, await history(db, actor)),
      retryOutcome: duplicates[0].outcome,
      lostVersions: proof.version - after.version,
      restoreAndVerifyMs,
      rejected,
    };
  });
}
const dir = mkdtempSync(join(tmpdir(), "actorport-recovery-"));
drill(dir)
  .then((result) => console.log(JSON.stringify(result)))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => rmSync(dir, { recursive: true, force: true }));
