const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  AgentSession,
  PendingEffectError,
  playback,
} = require("../dist/agents");
const { LocalStore } = require("../dist/local");
const { history } = require("../dist");
const model = { kind: "model", name: "draft", input: { message: "hi" } };
const tool = { kind: "tool", name: "post", input: { message: "hello" } };

test("one winner for racing callers, replayed model and tool results without I/O", async (t) => {
  const db = new LocalStore(":memory:");
  t.after(() => db.close());
  const s = new AgentSession(db, "bot", "member");
  let calls = 0;
  const fn = async () => {
    calls++;
    return "hello";
  };
  const r = await Promise.allSettled([
    s.run(1, model, fn),
    s.run(1, model, fn),
  ]);
  assert.equal(calls, 1);
  assert.ok(r.some((x) => x.status === "fulfilled"));
  assert.ok(
    r.every(
      (x) => x.status === "fulfilled" || x.reason instanceof PendingEffectError,
    ),
  );
  await s.run(2, tool, async () => {
    calls++;
    return null;
  });
  assert.equal(await s.run(1, model, fn), "hello");
  assert.equal(await s.run(2, tool, fn), null);
  const rows = await history(db, "bot");
  assert.deepEqual(
    playback(rows).map((t) => t.completion.result),
    ["hello", null],
  );
  assert.equal(calls, 2);
  await assert.rejects(s.run(1, tool, fn), /changed/);
  await assert.rejects(
    new AgentSession(db, "bot", "other").run(3, tool, fn),
    /caller/,
  );
  rows[1].command.result = "modified";
  assert.throws(() => playback(rows), /Invalid history/);
});
test("lost provider response blocks retries across restart until reconciled", async (t) => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-agent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "session.sqlite");
  const child = require("node:child_process").spawnSync(process.execPath, [
    "-e",
    `
 const {AgentSession}=require('./dist/agents')
 const {LocalStore}=require('./dist/local')
 new AgentSession(new LocalStore(process.argv[1]),'bot','member').run(1,${JSON.stringify(tool)},async(_,key)=>{
  require('node:fs').writeFileSync(process.argv[2],key)
  process.exit(35)
 })
 `,
    file,
    path.join(dir, "claim"),
  ]);
  assert.equal(child.status, 35);
  const claim = fs.readFileSync(path.join(dir, "claim"), "utf8");
  const db = new LocalStore(file);
  t.after(() => db.close());
  const s = new AgentSession(db, "bot", "member");
  let calls = 0;
  const fn = async () => {
    calls++;
    return true;
  };
  await assert.rejects(
    s.run(1, tool, fn),
    (e) => e instanceof PendingEffectError && e.claim === claim,
  );
  await assert.rejects(s.run(2, model, fn), /Out-of-order step/);
  await assert.rejects(s.settle(1, tool, "wrong", false), /claim/);
  await s.settle(1, tool, claim, false);
  await s.settle(1, tool, claim, false);
  assert.equal(await s.run(1, tool, fn), false);
  assert.equal(calls, 0);
  await assert.rejects(s.settle(1, tool, claim, true), /another result/);
  assert.equal(await s.run(2, model, fn), true);
  assert.equal((await s.turns())[0].completion.origin, "reconciled");
});
