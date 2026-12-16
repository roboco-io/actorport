const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { LocalStore } = require("../dist/local");
const { invoke } = require("../dist");
const { inspectLocal } = require("../dist/inspector");

function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ap-inspect-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return path.join(folder, "history.sqlite");
}
test("read-only inspector checks history and excludes command payloads and other actors", async (t) => {
  const dbPath = setup(t),
    db = new LocalStore(dbPath);
  const def = { version: "v1", initial: {}, reduce: (_, c) => c.state };
  const state = { label: "</script><img src=x onerror=alert(1)>" };
  const send = (actor, id, state) =>
    invoke(
      db,
      def,
      actor,
      id,
      { state, token: "secret-payload" },
      "sensitive-caller",
    );
  await send("counter", "c1", state);
  await send("counter", "c2", { label: "safe" });
  await send("counter", "c2", { label: "safe" });
  await send("second", "c2", { value: "unrelated" });
  await db.insert("counter", {
    iunknown: {
      attempt: "unknown",
      time: new Date().toISOString(),
      caller: "sensitive-caller",
      requestHash: "a".repeat(64),
      id: "c3",
    },
  });
  db.close();
  const before = fs.readFileSync(dbPath);
  const html = await inspectLocal(dbPath, "counter");
  assert.deepEqual(fs.readFileSync(dbPath), before);
  assert.doesNotMatch(
    html,
    /onerror=|sensitive-caller|secret-payload|https?:\/\//,
  );
  assert.match(html, /default-src 'none'/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(
    html.includes(
      "'sha256-" + createHash("sha256").update(script).digest("base64") + "'",
    ),
  );
  const decoded = Buffer.from(
    html.match(/<template id="snapshot">([^<]+)<\/template>/)[1],
    "base64",
  ).toString();
  assert.doesNotMatch(decoded, /secret-payload|unrelated/);
  const data = JSON.parse(decoded);
  assert.equal(data.entries.length, 2);
  assert.deepEqual(data.entries[0].state, state);
  assert.deepEqual(data.log.map((a) => a.outcome).sort(), [
    "committed",
    "committed",
    "duplicate",
    "unresolved",
  ]);
  assert.match(html, /No independent checkpoint/);
  assert.doesNotMatch(html, /<input[^>]*checked/);
});
test("inspection fails closed on missing files and corrupted history", async (t) => {
  const file = setup(t);
  await assert.rejects(inspectLocal(file, "a"));
  assert.equal(fs.existsSync(file), false);
  const db = new LocalStore(file);
  await invoke(
    db,
    { version: "v", initial: 0, reduce: () => 1 },
    "a",
    "command",
    {},
    "me",
  );
  db.db.exec(
    "UPDATE records SET data=json_set(data,'$.state',10) WHERE k LIKE 'v%'",
  );
  db.close();
  await assert.rejects(inspectLocal(file, "a"), /Invalid history/);
  await assert.rejects(inspectLocal(file, "other"), /No records/);
});
