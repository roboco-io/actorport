const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { LocalStore } = require("../dist/local");
const { invoke, history } = require("../dist");
const counter = {
  version: "add-1",
  initial: 0,
  reduce: (state, delta) => state + delta,
  messages: (state, delta) => [
    { to: "total", command: state },
    { to: "change", command: delta },
  ],
};

test("Rust and TypeScript agree on fixed counter histories", async (t) => {
  execFileSync("cargo", ["test", "--locked", "--offline", "--manifest-path",
    "rust/Cargo.toml", "--test", "counter"], { cwd: require("node:path").resolve(__dirname, "..") });
  for (const steps of require("../protocol/counter.json")) {
    const db = new LocalStore(":memory:");
    t.after(() => db.close());
    const entries = [];
    for (const [id, caller, delta, outcome, ...expected] of steps) {
      const call = invoke(db, counter, "counter", id, delta, caller);
      if (outcome === "conflict") {
        await assert.rejects(call, /Command ID conflict/);
      } else {
        const entry = await call;
        assert.deepEqual([entry.version, entry.state,
          entry.messages.map(m => [m.to, m.command])], expected);
        if (outcome === "committed") entries.push(entry);
        else assert.deepEqual(entry, entries[entry.version - 1]);
      }
      assert.deepEqual(await history(db, "counter"), entries);
    }
  }
});
