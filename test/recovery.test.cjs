const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");

test("restore validates the independent checkpoint before admitting a retry", () => {
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [resolve(__dirname, "../scripts/recovery.cjs")],
      {
        encoding: "utf8",
        timeout: 30000,
      },
    ),
  );
  assert.equal(report.scope, "local-sqlite");
  assert.equal(report.committedVersion, 2);
  assert.equal(report.replayedState, 7);
  assert.equal(report.retryOutcome, "duplicate");
  assert.equal(report.lostVersions, 0);
  assert.deepEqual(report.rejected, [
    "modified-state",
    "missing-tail",
    "missing-receipt",
  ]);
  assert.ok(
    Number.isFinite(report.restoreAndVerifyMs) &&
      report.restoreAndVerifyMs >= 0,
  );
});
