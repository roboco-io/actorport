const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");

function demo(...args) {
  return spawnSync(
    process.execPath,
    [resolve(__dirname, "../protocol/demo.cjs"), ...args],
    {
      encoding: "utf8",
      timeout: 300000,
    },
  );
}

test("developer CLI checks the complete assignment in all six engines", () => {
  const result = demo("all");
  assert.equal(result.status, 0, result.stderr);
  const { engines, reply } = JSON.parse(result.stdout);
  assert.deepEqual(engines, [
    "rust",
    "typescript",
    "python",
    "go",
    "java",
    "wasm",
  ]);
  assert.equal(reply.state, 7);
  assert.deepEqual(
    reply.plan.map((x) => [x.operation, x.input]),
    [
      ["total", 7],
      ["change", 3],
    ],
  );
});

test("unknown engines cannot fall back to the Rust example", () => {
  const result = demo("unknown");
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
});
