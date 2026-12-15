// Finite correctness workload. Every distinct command and retry uses the public SDK.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { invoke, inspect, replay } = require("../dist");
const { LocalStore } = require("../dist/local");
const { execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");

async function run() {
  const mode = process.argv[2];
  assert(
    ["smoke", "million", "soak"].includes(mode),
    "Use smoke, million or soak",
  );
  const total = mode === "smoke" ? 1000 : 1000000;
  const duration = mode === "soak" ? 72 * 3600 * 1000 : 0;
  const actors = mode === "smoke" ? 10 : 1000;
  const dir = fs.mkdtempSync(path.resolve(".actorport/" + mode + "-"));
  const file = path.join(dir, "state.sqlite");
  const report = path.join(dir, "events.jsonl");
  const emit = (data) => {
    const line = JSON.stringify({ time: new Date().toISOString(), ...data });
    fs.appendFileSync(report, line + "\n");
    console.log(line);
  };
  const start = performance.now();
  emit({
    mode,
    total,
    actors,
    duration,
    dir,
    node: process.version,
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
  });
  let db = new LocalStore(file);
  const actor = { version: "counter-1", initial: 0, reduce: (a, b) => a + b };
  let retries = 0,
    maxGap = 0,
    previous = start;
  try {
    for (let i = 0; i < total; i++) {
      if (duration)
        await wait(
          Math.max(0, start + ((i + 1) * duration) / total - performance.now()),
        );
      const now = performance.now();
      maxGap = Math.max(maxGap, now - previous);
      previous = now;
      const key = "actor" + (i % actors);
      const send = () => invoke(db, actor, key, String(i), 1, "load");
      const e = await send();
      assert.equal(e.version, 1 + Math.floor(i / actors));
      assert.equal(e.state, e.version);
      if (i % 97 === 0) {
        assert.deepEqual(await send(), e);
        retries++;
      }
      if ((i + 1) % 1000 === 0) {
        emit({
          committed: i + 1,
          retries,
          maxGap,
          elapsed: performance.now() - start,
        });
        if (fs.existsSync(path.join(dir, "STOP")))
          throw Error("Stopped by operator");
      }
    }
    db.close();
    db = new LocalStore(file);
    for (let a = 0; a < actors; a++) {
      const key = "actor" + a;
      const rows = await db.list(key, "v");
      assert.equal(inspect(rows).version, total / actors);
      assert.equal(replay(actor, rows), total / actors);
      for (const [j, e] of rows.entries()) {
        assert.equal(e.id, String(a + j * actors));
        assert.equal(e.actor, key);
        assert.equal(e.state, j + 1);
      }
    }
    const elapsed = performance.now() - start;
    assert(elapsed >= duration);
    if (duration)
      assert(maxGap < 60000, "Soak interrupted for at least one minute");
    emit({
      result: "pass",
      committed: total,
      retries,
      elapsed,
      maxGap,
      bytes: fs.statSync(file).size,
    });
  } catch (e) {
    emit({ result: "fail", message: e.message });
    throw e;
  } finally {
    db.close();
  }
}
fs.mkdirSync(".actorport", { recursive: true });
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
