const test = require("node:test");
const assert = require("node:assert/strict");
const { estimate } = require("../ops/usage.cjs");
test("usage normalizes by commits, includes retries and rejects missing inputs", () => {
  const usage = {
    workerGBSeconds: 1,
    workerInvocations: 3,
    readUnits: 1,
    writeUnits: 1,
    signedCheckpoints: 2,
    logGiB: 1,
    storageGiBMonths: 1,
  };
  const rates = Object.fromEntries(Object.keys(usage).map((k) => [k, 1]));
  assert.equal(estimate({ usage, rates, commits: 2 }).perCommit, 5);
  assert.equal(estimate({ usage, rates, commits: 0 }).perCommit, null);
  assert.throws(() => estimate({ usage, rates: {}, commits: 2 }));
  assert.throws(() =>
    estimate({ usage: { ...usage, readUnits: -1 }, rates, commits: 2 }),
  );
});
