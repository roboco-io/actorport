const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateKeyPairSync } = require("node:crypto");
const { serveInspector } = require("../dist/console");
const { inspectLocal } = require("../dist/inspector");
const { LocalStore } = require("../dist/local");
const { invoke, history, checkpoint } = require("../dist");
test("read-only inspector gates requests and refuses stale proof", async (t) => {
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "ap-console-"),
  );
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "file.sqlite");
  const db = new LocalStore(file);
  t.after(() => db.close());
  const send = (id) =>
    invoke(
      db,
      { version: "v1", initial: 0, reduce: (x) => x + 1 },
      "tenant:a/counter",
      id,
      {},
      "test",
    );
  await send("one");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const trusted = {
    proof: checkpoint(await history(db, "tenant:a/counter"), privateKey),
    key: publicKey,
  };
  assert.match(
    await inspectLocal(file, "tenant:a/counter", trusted),
    /matches the supplied signed/,
  );
  const { url, server } = await serveInspector(file);
  t.after(() => server.close());
  assert.equal(server.address().address, "127.0.0.1");
  assert.match(await (await fetch(url)).text(), /tenant:a\/counter/);
  assert.equal((await fetch(new URL("/", url))).status, 404);
  assert.equal((await fetch(url, { method: "POST" })).status, 404);
  assert.equal(
    (await fetch(url, { headers: { Origin: "https://unrelated.example" } }))
      .status,
    404,
  );
  const get = () => fetch(url + "?actor=tenant%3Aa%2Fcounter");
  const result = await get();
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.match(await result.text(), /ActorPort Inspector/);
  await send("two");
  assert.equal((await get()).status, 200);
  await assert.rejects(
    inspectLocal(file, "tenant:a/counter", trusted),
    /Checkpoint mismatch/,
  );
});
