const { invoke, replay } = require("../dist");
const { LocalStore } = require("../dist/local");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
async function run() {
  const [, , path, phase] = process.argv;
  if (!path) {
    const root = mkdtempSync(join(tmpdir(), "actorport-memory-"));
    try {
      const outputs = ["write", "recover"].map((p) =>
        JSON.parse(
          execFileSync(process.execPath, [__filename, join(root, "db"), p], {
            encoding: "utf8",
          }),
        ),
      );
      assert.deepEqual(outputs[0].state, outputs[1].state);
      console.log(JSON.stringify(outputs));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    return;
  }
  const def = {
    version: "memory-1",
    initial: null,
    reduce: (_, size) => {
      const data = Buffer.alloc(size * 1024 * 1024, 7);
      return {
        size,
        checksum: createHash("sha256").update(data).digest("hex"),
      };
    },
  };
  const db = new LocalStore(path);
  try {
    const state =
      phase === "write"
        ? (await invoke(db, def, "memory", "one", 1024, "test")).state
        : replay(def, await db.list("memory", "v"));
    assert.equal(state.size, 1024);
    console.log(
      JSON.stringify({ phase, state, peakKiB: process.resourceUsage().maxRSS }),
    );
  } finally {
    db.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
